use crate::deploy::{
    Branch, IsDeploy, PLAY, Pipeline, Service, active, bridges_of, brief, deploy_jobs, explain_run, load_branch, newest_of,
    own_jobs, title,
};
use crate::gitlab::Client;
use crate::types::{Error, Result};
use crate::util::{each, encode, id, now_ms, short, text};
use futures_util::try_join;
use indexmap::IndexMap;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{cell::RefCell, rc::Rc};

/// Сборка, которую запустила эта программа. Живёт в памяти.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Build {
    pub service: String,
    pub gid: i64,
    pub kind: String,
    #[serde(rename = "ref")]
    pub name: String,
    pub id: i64,
    pub url: String,
    pub sha: String,
    pub title: String,
    /// Задачи деплоя, которые ещё нужно запустить или дождаться
    pub jobs: Vec<String>,
    pub done: Vec<String>,
    /// Уже отправленные запуски: второй раз не отправляем, даже если ответ потерялся
    pub played: Vec<String>,
    /// Человек отменил автодеплой, пока запуск ждал ответа GitLab
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub canceled: bool,
    pub misses: u32,
    /// Когда смотрели в последний раз, мс
    pub seen: i64,
    pub state: State,
    pub note: String,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Run,
    Done,
    Stop,
}
pub type BuildRef = Rc<RefCell<Build>>;
/// Сборки по `key`
pub type Builds = RefCell<IndexMap<String, BuildRef>>;

#[derive(Debug, Serialize)]
pub struct Tip {
    pub sha: String,
    pub title: String,
}
#[derive(Clone, Debug, Deserialize)]
pub struct BuildRequest {
    pub service: String,
    #[serde(rename = "ref")]
    pub name: String,
    pub newest: i64,
    pub sha: String,
    pub jobs: Vec<String>,
}
#[derive(Debug, Serialize)]
pub struct BuildResult {
    pub service: String,
    #[serde(rename = "ref")]
    pub name: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn key(service: &str, name: &str) -> String {
    format!("{service} {name}")
}
/// Столько неудачных шагов подряд терпим, прежде чем бросить слежение
const PATIENCE: u32 = 10;
/// После такого перерыва (компьютер спал) человек деплоя уже не ждёт, мс
const GAP: i64 = 30 * 60_000;

/// Последний коммит ветки: именно он попадёт в сборку.
pub async fn tip_of(c: &Client, gid: i64, name: &str) -> Result<Tip> {
    match c.get(&format!("/projects/{gid}/repository/branches/{}", encode(name))).await {
        Ok(data) => Ok(Tip { sha: text(&data["commit"], "id").into(), title: text(&data["commit"], "title").into() }),
        Err(e) if e.status == Some(404) => Err(Error::new(404, "Ветки больше нет.")),
        Err(e) => Err(e),
    }
}

async fn build_one(c: &Client, s: &Service, q: &BuildRequest, builds: &Builds) -> Result<()> {
    let no = |m: String| Err(Error::own(m));
    let Some(branch) = s.branch(&q.name) else {
        return no("Ветка уже не та, что на экране. Обновите список.".into());
    };
    let (newest, tip) = try_join!(newest_of(c, s.gid, &q.name), tip_of(c, s.gid, &q.name))?;
    if newest.map(|p| id(&p)) != Some(q.newest) {
        return no("В ветке появился более новый пайплайн. Обновите список.".into());
    }
    if tip.sha != q.sha {
        return no("В ветке появился новый коммит. Откройте окно сборки ещё раз.".into());
    }
    let p = match c.call(Method::POST, &format!("/projects/{}/pipeline", s.gid), Some(json!({ "ref": q.name }))).await {
        Ok((p, _)) => p,
        Err(e) => {
            // точный отказ это только 3xx и 4xx, в остальных случаях пайплайн мог создаться
            if !e.refused(300) {
                return no(format!("{} Сборка могла запуститься: проверьте в GitLab, прежде чем повторять.", e.message));
            }
            let low = e.message.to_lowercase();
            if e.status == Some(403) || low.contains("insufficient permission") {
                return no("GitLab не разрешил создать пайплайн. Проверьте права токена и право запускать пайплайны на этой ветке, если она защищена.".into());
            }
            if ["will not run", "rules", "trigger", "no stages", "no jobs"].iter().any(|x| low.contains(x)) {
                return no(format!("{} Проверьте, что .gitlab-ci.yml разрешает запуск не только при push.", e.message));
            }
            return Err(e);
        }
    };
    // коммит мог смениться между проверкой и запуском: непоказанный код сами не деплоим
    let same = p["sha"] == q.sha.as_str();
    let note = if same || q.jobs.is_empty() { "" } else { "Собирается более новый коммит, автодеплой отключён" };
    let build = Build {
        service: s.id.clone(),
        gid: s.gid,
        kind: branch.borrow().kind.clone(),
        name: q.name.clone(),
        id: id(&p),
        url: text(&p, "web_url").into(),
        sha: short(text(&p, "sha")),
        title: if same { tip.title } else { String::new() },
        jobs: if same { q.jobs.clone() } else { vec![] },
        done: vec![],
        played: vec![],
        canceled: false,
        misses: 0,
        seen: now_ms(),
        state: State::Run,
        note: note.into(),
    };
    builds.borrow_mut().insert(key(&q.service, &q.name), Rc::new(RefCell::new(build)));
    Ok(())
}

pub async fn run_builds(c: &Client, services: &[Rc<Service>], list: &[BuildRequest], builds: &Builds) -> Vec<BuildResult> {
    let results = RefCell::new(vec![]);
    each(list, 6, async |q: &BuildRequest| {
        let error = match services.iter().find(|s| s.id == q.service) {
            Some(s) => build_one(c, s, q, builds).await.err().map(|e| e.message),
            None => Some("Сервис не найден. Обновите список.".into()),
        };
        let (service, name) = (q.service.clone(), q.name.clone());
        results.borrow_mut().push(BuildResult { service, name, ok: error.is_none(), error });
    })
    .await;
    results.into_inner()
}

impl Build {
    fn end(&mut self, state: State, note: impl Into<String>) {
        self.state = state;
        self.note = note.into();
        if state == State::Stop && !self.done.is_empty() {
            self.note = format!("{}. Уже задеплоено: {}", self.note, self.done.join(", "));
        }
        self.jobs.clear();
    }
    fn miss(&mut self, why: impl Into<String>) {
        self.misses += 1;
        if self.misses >= PATIENCE {
            self.end(State::Stop, why);
        }
    }
}

/// Один шаг слежения: читает пайплайн и запускает то, что дождалось своей очереди.
/// `may` спрашиваем прямо перед запуском: в это время могли начать применять переменные.
/// Возвращает новое состояние ветки для таблицы.
pub async fn step_build(c: &Client, b: &BuildRef, is: &IsDeploy, may: impl Fn() -> bool) -> Option<Branch> {
    let seen = {
        let mut b = b.borrow_mut();
        if !b.jobs.is_empty() && now_ms() - b.seen > GAP {
            b.jobs.clear();
            b.note = "Был долгий перерыв, автодеплой отменён".into();
        }
        std::mem::replace(&mut b.seen, now_ms())
    };
    match step(c, b, is, may).await {
        Ok(branch) => branch,
        Err(e) => {
            // GitLab попросил подождать: сами молчим, поэтому это не промах, и автодеплой дождётся, но не дольше GAP
            if c.blocked(429).is_ok() {
                b.borrow_mut().miss(format!("Не удалось узнать состояние. {}", e.message));
            } else {
                b.borrow_mut().seen = seen;
            }
            None
        }
    }
}

async fn step(c: &Client, b: &BuildRef, is: &IsDeploy, may: impl Fn() -> bool) -> Result<Option<Branch>> {
    let (gid, build, kind, name) = {
        let b = b.borrow();
        (b.gid, b.id, b.kind.clone(), b.name.clone())
    };
    let newest = match newest_of(c, gid, &name).await? {
        Some(p) if id(&p) >= build => p,
        _ => {
            b.borrow_mut().miss("Пайплайн или ветка пропали из GitLab");
            return Ok(None);
        }
    };
    if id(&newest) > build {
        let tail = if b.borrow().jobs.is_empty() { "" } else { ", автодеплой отменён" };
        b.borrow_mut().end(State::Stop, format!("В ветке появился более новый пайплайн{tail}"));
        return load_branch(c, gid, &kind, &newest, is).await.map(Some);
    }
    // пока пайплайн идёт, упавшую задачу GitLab ещё может повторить сам
    let status = text(&newest, "status");
    let over = !active(status) && status != "created" && status != "scheduled";
    let mut rows = own_jobs(c, gid, build).await?;
    // задачи других пайплайнов влияют только на решение о запуске, поэтому до него их не читаем
    let decide = {
        let wanted = &b.borrow().jobs;
        let waits = |r| text(r, "status") == "manual" && wanted.iter().any(|j| j == text(r, "name"));
        !wanted.is_empty() && (over || rows.iter().any(waits))
    };
    if decide {
        rows.extend(bridges_of(c, gid, build).await?);
    }
    let jobs = deploy_jobs(&rows, is);
    let mut missed = String::new();
    let lost = b.borrow().jobs.iter().find(|n| !jobs.iter().any(|j| j.name == **n)).cloned();
    if let Some(lost) = lost
        && (!rows.is_empty() || over)
    {
        b.borrow_mut().end(State::Stop, format!("В новом пайплайне нет задачи {lost}"));
    }
    // Обычная ручная задача в GitLab не держит следующие этапы, поэтому очередь соблюдаем сами:
    // дальше первого этапа с незаконченным деплоем не идём.
    let mut stage = "";
    let wanted = b.borrow().jobs.clone();
    for j in jobs.iter().filter(|j| wanted.contains(&j.name)) {
        let name = &j.name;
        let status = j.status.as_str();
        if !stage.is_empty() && j.stage != stage {
            break;
        }
        if status != "success" {
            stage = &j.stage;
        }
        if status == "success" {
            let mut b = b.borrow_mut();
            b.jobs.retain(|x| x != name);
            b.done.push(name.clone());
        } else if active(status) || status == "scheduled" {
            continue;
        } else if status == "manual" && j.ready {
            if b.borrow().played.contains(name) {
                missed = format!("Запуск {name} не подтвердился, проверьте его в GitLab");
            } else if now_ms() - b.borrow().seen > GAP {
                // компьютер уснул посреди шага: следующий шаг прочитает всё заново и отменит автодеплой
                b.borrow_mut().seen = 0;
                return Ok(None);
            } else if may() && b.borrow().jobs.contains(name) {
                b.borrow_mut().played.push(name.clone());
                // без ответа неизвестно, дошёл ли запуск: следующий шаг увидит это по состоянию задачи
                if let Err(e) = c.call(Method::POST, &format!("/projects/{gid}/jobs/{}/play", j.id), None).await
                    && e.refused(300)
                {
                    // 429 точно не дошёл: повторим, когда GitLab разрешит
                    if e.status == Some(429) {
                        let mut b = b.borrow_mut();
                        b.played.retain(|x| x != name);
                        if b.canceled {
                            b.jobs.retain(|x| x != name);
                            b.note = "Автодеплой отменён".into();
                        }
                    } else {
                        b.borrow_mut().end(State::Stop, format!("{name}: {}", explain_run(&e)));
                    }
                }
            }
        } else if !over {
            continue;
        } else if status == "failed" || status == "canceled" {
            let what = if status == "failed" { "деплой упал" } else { "деплой отменён" };
            b.borrow_mut().end(State::Stop, format!("{name}: {what}"));
        } else if let Some(s) = j.stuck.as_ref().filter(|s| PLAY.contains(&s.status.as_str())) {
            // чужую ручную задачу за человека не нажимаем
            b.borrow_mut().end(State::Stop, format!("Автодеплой отменён: ждёт ручного запуска {}", s.name));
        } else if j.stuck.is_some() || status == "skipped" {
            b.borrow_mut().end(State::Stop, format!("Автодеплой отменён. {}", j.why));
        } else {
            missed = format!("{name} так и не запустилась");
        }
        if b.borrow().state != State::Run {
            break;
        }
    }
    {
        let mut b = b.borrow_mut();
        if missed.is_empty() {
            b.misses = 0;
        } else {
            b.miss(missed);
        }
        if b.state == State::Run && b.jobs.is_empty() {
            let note = b.note.clone();
            let tail = if note.is_empty() { note } else { format!(". {note}") };
            if !b.done.is_empty() {
                let text = format!("Задеплоено: {}{tail}", b.done.join(", "));
                b.end(State::Done, text);
            } else if over {
                match status {
                    "failed" => b.end(State::Stop, "Сборка упала"),
                    "canceled" => b.end(State::Stop, "Сборка отменена"),
                    _ => b.end(State::Done, format!("Сборка готова{tail}")),
                }
            }
        }
    }
    if b.borrow().state != State::Run {
        return load_branch(c, gid, &kind, &newest, is).await.map(Some);
    }
    let b = b.borrow();
    let title = if b.title.is_empty() { title(&rows).into() } else { b.title.clone() };
    Ok(Some(Branch {
        kind,
        name,
        newest: brief(&newest),
        pipeline: Pipeline { brief: brief(&newest), sha: b.sha.clone(), title },
        jobs: Rc::new(jobs),
    }))
}
