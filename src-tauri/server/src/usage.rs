use crate::gitlab::Client;
use crate::types::{Entity, Error, Kind, Result};
use crate::util::{compare, encode, now_ms, pool};
use serde::Serialize;
use serde_json::Value;
use std::{cell::Cell, cell::RefCell, collections::BTreeMap, time::Duration};

#[derive(Debug, Serialize)]
pub struct Line {
    pub n: i64,
    pub text: String,
}
#[derive(Debug, Serialize)]
pub struct Hit {
    pub path: String,
    pub url: String,
    pub lines: Vec<Line>,
}
/// `more`: совпадений больше, чем GitLab отдал за один запрос
#[derive(Debug, Serialize)]
pub struct Usage {
    pub project: String,
    pub files: Vec<Hit>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub more: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

const PER_PAGE: usize = 100;
const MAX_LINE: usize = 200;
/// До стольких проектов ищем без пауз: GitLab обычно разрешает 30 поисков в минуту
const FREE: usize = 30;

/// Где в строке имя стоит целиком: номер байта
fn whole(line: &str, key: &str) -> Option<usize> {
    let word = |b: Option<&u8>| b.is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_');
    let bytes = line.as_bytes();
    line.match_indices(key)
        .map(|(at, _)| at)
        .find(|&at| !word(at.checked_sub(1).and_then(|i| bytes.get(i))) && !word(bytes.get(at + key.len())))
}

/// Из кусков файлов, найденных GitLab, оставляет строки, где имя стоит целиком: он ищет и по части слова.
pub fn hits(rows: &[Value], key: &str, web: &str) -> Vec<Hit> {
    let mut files = BTreeMap::<&str, (&str, BTreeMap<i64, String>)>::new();
    for r in rows {
        let path = r["path"].as_str().or(r["filename"].as_str()).unwrap_or("");
        for (i, line) in r["data"].as_str().unwrap_or("").split('\n').enumerate() {
            let Some(at) = whole(line, key) else { continue };
            let (_, lines) = files.entry(path).or_insert_with(|| (r["ref"].as_str().unwrap_or("HEAD"), BTreeMap::new()));
            // в длинной строке показываем место вокруг имени
            let at = line[..at].chars().count();
            let from = if at + key.len() > MAX_LINE { at.saturating_sub(40) } else { 0 };
            let text: String = line.chars().skip(from).take(MAX_LINE).collect();
            let cut = line.chars().count() > from + MAX_LINE;
            lines.insert(
                r["startline"].as_i64().unwrap_or(1) + i as i64,
                format!("{}{}{}", if from > 0 { "…" } else { "" }, text.trim(), if cut { "…" } else { "" }),
            );
        }
    }
    let part = |s: &str| s.split('/').map(encode).collect::<Vec<_>>().join("/");
    let mut out: Vec<Hit> = files
        .into_iter()
        .map(|(path, (name, lines))| Hit {
            path: path.into(),
            url: format!("{web}/-/blob/{}/{}", part(name), part(path)),
            lines: lines.into_iter().map(|(n, text)| Line { n, text }).collect(),
        })
        .collect();
    out.sort_by(|a, b| compare(&a.path, &b.path));
    out
}

fn why(e: Error) -> String {
    if e.status == Some(404) || (e.status == Some(403) && e.message.starts_with("Нет прав:")) {
        "Код недоступен".into()
    } else {
        e.message
    }
}

/// Ищет имя переменной в основной ветке каждого проекта.
/// `c` должен быть отдельным клиентом: лимит поиска в GitLab маленький, и ожидание не должно задерживать остальное.
/// `pace`: промежуток между запросами, когда проектов много.
pub async fn find_usage(
    c: &Client,
    entities: &[Entity],
    key: &str,
    on: impl FnMut(Usage, usize),
    stopped: impl Fn() -> bool,
    pace: Duration,
) -> Result<()> {
    let projects: Vec<&Entity> = entities.iter().filter(|e| e.t == Kind::Project && e.gid != 0).collect();
    let total = projects.len();
    let on = RefCell::new(on);
    let next = Cell::new(0);
    pool(projects, 2, async |e: &Entity| {
        if stopped() {
            return Ok(());
        }
        if total > FREE {
            let now = now_ms();
            let at = next.get().max(now);
            next.set(at + pace.as_millis() as i64);
            tokio::time::sleep(Duration::from_millis((at - now) as u64)).await;
            if stopped() {
                return Ok(());
            }
        }
        let path = format!("/projects/{}/search?scope=blobs&search={}&per_page={PER_PAGE}", e.gid, encode(key));
        let project = e.path.clone();
        let usage = match c.get(&path).await {
            Ok(data) => {
                let rows = data.as_array().map_or(&[][..], |r| r);
                let files = hits(rows, key, &format!("{}/{}", c.web, e.path));
                Usage { project, files, more: rows.len() >= PER_PAGE, error: None }
            }
            Err(e) if e.status == Some(401) => return Err(e),
            Err(e) => {
                c.blocked(429)?;
                Usage { project, files: vec![], more: false, error: Some(why(e)) }
            }
        };
        if !stopped() {
            on.borrow_mut()(usage, total);
        }
        Ok(())
    })
    .await
}
