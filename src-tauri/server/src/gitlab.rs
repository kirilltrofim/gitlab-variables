use crate::types::{Entity, Error, Kind, Result, Snapshot, Unread, VarType, Variable};
use crate::util::{compare, id, now_ms, pool, random, text, yes};
use futures_util::try_join;
use indexmap::IndexMap;
use reqwest::{Method, Response, header::HeaderMap};
use serde_json::Value;
use std::{cell::Cell, cell::RefCell, error::Error as _, io, rc::Rc, time::Duration};
use tokio::{sync::Semaphore, time::sleep};

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Config {
    pub url: String,
    pub token: String,
    pub deploy_jobs: String,
}

/// Столько запросов к GitLab идёт одновременно, сколько бы частей программы их ни просили
pub const LIMIT: usize = 6;
/// Дольше этого не ждём молча: говорим человеку, когда повторить
const MAX_PAUSE: f64 = 60_000.0;
/// Начатую замену переменной не бросаем и при долгой паузе: удалённое значение пропало бы
const HOLD: i64 = 60 * 60_000;
/// После стольких отказов подряд считаем, что GitLab лежит. Больше одной волны запросов: короткий сбой прокси ловят все шесть сразу
const TIRED: u32 = 12;
/// GitLab или прокси перед ним перегружены. Обычный 500 сюда не входит: это ошибка одного запроса.
fn overload(status: u16) -> bool {
    (502..=504).contains(&status)
}

/// Соединения с GitLab. При редиректе токен ушёл бы на другой адрес, поэтому за ними не идём.
pub fn connections() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .user_agent("gitlab-variables")
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
}

/// Ошибки GitLab приходят строкой, списком или объектом «поле: [причины]».
fn reason(m: &Value) -> String {
    let plain = |v: &Value| v.as_str().map_or_else(|| v.to_string(), String::from);
    let list = |v: &[Value], by: &str| v.iter().map(plain).collect::<Vec<_>>().join(by);
    match m {
        Value::Null | Value::Bool(false) => String::new(),
        Value::Array(a) => list(a, "; "),
        Value::Object(o) => o
            .iter()
            .map(|(k, v)| format!("{k}: {}", v.as_array().map_or_else(|| plain(v), |a| list(a, ", "))))
            .collect::<Vec<_>>()
            .join("; "),
        v => plain(v),
    }
}

fn explain(status: u16, body: &Value) -> String {
    let why = ["message", "error_description", "error"]
        .iter()
        .map(|k| &body[k])
        .find(|v| !v.is_null())
        .map_or(String::new(), reason);
    if status == 401 {
        return "GitLab не принял токен: возможно, он истёк, отозван или скопирован не полностью.".into();
    }
    match text(body, "error") {
        "insufficient_granular_scope" => {
            return format!("Токену не хватает точечных прав. {}", reason(&body["error_description"]));
        }
        "insufficient_scope" => return "Токену не хватает прав: для изменений нужен токен с правом api.".into(),
        _ => {}
    }
    if status == 403 {
        let tail = if why.is_empty() { why } else { format!(" Ответ GitLab: {why}") };
        return format!("Нет прав: для проекта нужна роль Maintainer, для группы Owner.{tail}");
    }
    if why.is_empty() { format!("GitLab ответил {status}") } else { format!("GitLab ответил {status}: {why}") }
}

/// GitLab не успел ответить
const LATE: &str = "TimeoutError";
/// Короткая причина сбоя сети и признак «дело в сертификате»
fn cause(e: &reqwest::Error) -> (String, bool) {
    if e.is_timeout() {
        return (LATE.into(), false);
    }
    let mut next = e.source();
    let mut last = e.to_string();
    while let Some(x) = next {
        // у io::Error `source` пропускает саму вложенную ошибку, поэтому смотрим и внутрь
        let inner = x.downcast_ref::<io::Error>().and_then(|io| io.get_ref());
        let tls = x.downcast_ref::<rustls::Error>().or_else(|| inner.and_then(|i| i.downcast_ref()));
        match tls {
            Some(rustls::Error::InvalidCertificate(why)) => return (format!("{why:?}"), true),
            Some(other) => return (other.to_string(), false),
            None => {}
        }
        if let Some(io) = x.downcast_ref::<io::Error>() {
            let code = match io.kind() {
                io::ErrorKind::ConnectionRefused => "ECONNREFUSED",
                io::ErrorKind::ConnectionReset => "ECONNRESET",
                io::ErrorKind::ConnectionAborted => "ECONNABORTED",
                io::ErrorKind::TimedOut => "ETIMEDOUT",
                io::ErrorKind::HostUnreachable => "EHOSTUNREACH",
                io::ErrorKind::NetworkUnreachable => "ENETUNREACH",
                _ => "",
            };
            if !code.is_empty() {
                return (code.into(), false);
            }
        }
        last = x.to_string();
        if last.contains("dns error") {
            return ("ENOTFOUND".into(), false);
        }
        next = x.source();
    }
    (last, false)
}

/// Как `Number(заголовок)`: нет заголовка или не число значит `None`
fn number(h: &HeaderMap, name: &str) -> Option<f64> {
    h.get(name)?.to_str().ok()?.trim().parse().ok().filter(|n: &f64| n.is_finite())
}

/// `url`: адрес, как его ввёл пользователь
pub struct Client {
    pub url: String,
    /// Адрес GitLab без косой черты и `/api/v4` в конце
    pub web: String,
    token: String,
    http: reqwest::Client,
    limit: usize,
    /// Общая очередь запросов
    places: Semaphore,
    /// Пауза, о которой попросил GitLab, действует сразу на все запросы: до этого времени молчим, мс
    resume: Cell<i64>,
    /// GitLab попросил паузу длиннее, чем мы готовы ждать: до этого времени новых запросов нет, мс
    until: Cell<i64>,
    /// Сколько раз подряд GitLab был перегружен или не успел ответить
    failures: Cell<u32>,
    stopped: Cell<bool>,
    /// Сколько замен переменных идёт: при них долгую паузу выжидаем
    held: Cell<u32>,
    /// Дольше этого не ждём молча, мс
    pub patience: Cell<f64>,
    /// Сколько ждём один ответ
    pub timeout: Cell<Duration>,
}

pub struct Hold<'a>(&'a Client);
impl Drop for Hold<'_> {
    fn drop(&mut self) {
        self.0.held.set(self.0.held.get() - 1);
    }
}

enum Failure {
    /// Ответа нет: причина и признак ошибки сертификата
    Net(String, bool),
    Known(Error),
}

impl Client {
    pub fn new(http: reqwest::Client, url: &str, token: &str, limit: usize) -> Rc<Self> {
        let web = url.trim_end_matches('/');
        Rc::new(Client {
            url: url.into(),
            web: web.strip_suffix("/api/v4").unwrap_or(web).into(),
            token: token.into(),
            http,
            limit,
            places: Semaphore::new(limit),
            resume: Cell::new(0),
            until: Cell::new(0),
            failures: Cell::new(0),
            stopped: Cell::new(false),
            held: Cell::new(0),
            patience: Cell::new(MAX_PAUSE),
            timeout: Cell::new(Duration::from_secs(30)),
        })
    }

    /// Новых запросов с этим токеном больше не будет
    pub fn stop(&self) {
        self.stopped.set(true);
    }

    /// Пока жив ответ, долгую паузу выжидаем, а не отказываем
    pub fn hold(&self) -> Hold<'_> {
        self.held.set(self.held.get() + 1);
        Hold(self)
    }

    /// GitLab попросил долгую паузу
    pub fn blocked(&self, status: u16) -> Result<()> {
        let left = self.until.get() - now_ms();
        if left <= 0 || (self.held.get() > 0 && left <= HOLD) {
            return Ok(());
        }
        let minutes = (left + 59_999) / 60_000;
        Err(Error::new(status, format!("GitLab просит подождать. Повторите через {minutes} мин.")))
    }

    /// Причина бросить долгое чтение: дальше будет то же самое
    fn trouble(&self) -> Result<()> {
        self.blocked(429)?;
        if self.failures.get() >= TIRED {
            return Err(Error::new(0, "GitLab перегружен или не отвечает. Повторите через несколько минут."));
        }
        Ok(())
    }

    /// `Retry-After` в секундах. Слишком долгую паузу не выжидаем, но и раньше срока не спрашиваем.
    fn later(&self, h: &HeaderMap, otherwise: f64) {
        let wait = number(h, "retry-after").filter(|w| *w > 0.0).map(|w| w * 1000.0);
        match wait {
            Some(ms) if ms > self.patience.get() => self.until.set(self.until.get().max(now_ms() + ms.min(1e12) as i64)),
            _ => self.pause(wait.unwrap_or(otherwise)),
        }
    }

    fn pause(&self, ms: f64) {
        self.resume.set(self.resume.get().max(now_ms() + ms.min(MAX_PAUSE).ceil() as i64));
    }

    /// Запас лимита кончается: растягиваем остаток до его обновления, не дожидаясь отказа.
    fn pace(&self, h: &HeaderMap) {
        let (Some(left), Some(limit), Some(reset)) =
            (number(h, "ratelimit-remaining"), number(h, "ratelimit-limit"), number(h, "ratelimit-reset"))
        else {
            return;
        };
        if left >= limit / 10.0 {
            return;
        }
        // время берём из ответа: часы компьютера и GitLab могут расходиться
        let date = h.get("date").and_then(|d| httpdate::parse_http_date(d.to_str().ok()?).ok());
        let now = date
            .and_then(|d| d.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(now_ms() as f64, |d| d.as_millis() as f64);
        let ms = reset * 1000.0 - now;
        // после паузы проснутся сразу все занятые места, поэтому она во столько же раз длиннее
        let active = (self.limit - self.places.available_permits()) as f64;
        if ms > 0.0 {
            self.pause(ms.min(ms * active / (left.max(0.0) + 1.0)));
        }
    }

    /// Один запрос вместе с чтением ответа: место в очереди занято, пока ответ не дошёл целиком.
    async fn send(&self, method: &Method, path: &str, body: Option<&Value>, attempt: u32, give_up: bool) -> Result<(u16, HeaderMap, String), Failure> {
        let _place = self.places.acquire().await.expect("очередь не закрывается");
        // за время ожидания паузу могли продлить
        loop {
            let long = self.until.get() - now_ms();
            let long = if self.held.get() > 0 && long <= HOLD { long } else { 0 };
            let ms = long.max(self.resume.get() - now_ms());
            if ms <= 0 {
                break;
            }
            sleep(Duration::from_millis(ms as u64)).await;
        }
        // пока ждали очереди, могли выйти из GitLab: прежний токен больше не используем
        if self.stopped.get() {
            return Err(Failure::Known(Error::new(409, "Данные изменились во время чтения. Обновите список.")));
        }
        if give_up { self.trouble() } else { self.blocked(429) }.map_err(Failure::Known)?;
        let mut req = self
            .http
            .request(method.clone(), format!("{}/api/v4{path}", self.web))
            .header("PRIVATE-TOKEN", &self.token)
            .timeout(self.timeout.get());
        if let Some(body) = body {
            req = req.header("Content-Type", "application/json").body(body.to_string());
        } else if method == Method::POST {
            // без длины некоторые прокси отвечают 411
            req = req.header("Content-Length", "0");
        }
        let res: Response = req.send().await.map_err(|e| {
            let (code, tls) = cause(&e);
            if e.is_timeout() {
                self.failures.set(self.failures.get() + 1);
            }
            Failure::Net(code, tls)
        })?;
        let (status, headers) = (res.status().as_u16(), res.headers().clone());
        // паузу ставим до освобождения места, иначе следующий запрос успел бы проскочить
        let over = overload(status);
        self.failures.set(if over { self.failures.get() + 1 } else { 0 });
        let times = f64::from(1 << attempt);
        if over {
            let mut spread = [0];
            let _ = random(&mut spread);
            self.later(&headers, 500.0 * times + f64::from(spread[0]));
        } else if status == 429 {
            self.later(&headers, 1000.0 * times);
        } else {
            self.pace(&headers);
        }
        let bytes = res
            .bytes()
            .await
            .map_err(|e| Failure::Known(Error::new(0, format!("Ответ GitLab оборвался ({}).", cause(&e).0))))?;
        Ok((status, headers, String::from_utf8_lossy(&bytes).into_owned()))
    }

    pub async fn call(&self, method: Method, path: &str, body: Option<Value>) -> Result<(Value, HeaderMap)> {
        self.request(method, path, body, false).await
    }

    /// `give_up`: не повторять и не ждать, когда GitLab лежит
    async fn request(&self, method: Method, path: &str, body: Option<Value>, give_up: bool) -> Result<(Value, HeaderMap)> {
        let get = method == Method::GET;
        let mut attempt = 0;
        loop {
            let again = async || sleep(Duration::from_millis(500 << attempt)).await;
            let (status, headers, text) = match self.send(&method, path, body.as_ref(), attempt, give_up).await {
                Ok(x) => x,
                Err(Failure::Known(e)) => return Err(e),
                Err(Failure::Net(code, tls)) => {
                    if give_up {
                        self.trouble()?;
                    }
                    // запись не повторяем: неизвестно, дошла ли она. Не успевшему за полминуты GitLab хватит одного повтора
                    let tries = if code == LATE { 1 } else { 2 };
                    if get && attempt < tries {
                        again().await;
                        attempt += 1;
                        continue;
                    }
                    return Err(Error::new(
                        0,
                        if tls {
                            format!("Сертификат GitLab не прошёл проверку ({code}).")
                        } else {
                            format!("GitLab не отвечает по адресу {} ({code}).", self.url)
                        },
                    ));
                }
            };
            let over = overload(status);
            if over || status == 429 {
                if give_up { self.trouble() } else { self.blocked(status) }?;
            }
            if status == 429 && attempt < 6 {
                attempt += 1;
                continue;
            }
            if status >= 500 && get && attempt < 2 {
                // при перегрузке ждёт вся очередь
                if !over {
                    again().await;
                }
                attempt += 1;
                continue;
            }
            if (300..400).contains(&status) {
                let to = headers.get("location").and_then(|v| v.to_str().ok()).unwrap_or("?");
                return Err(Error::new(
                    status,
                    format!("GitLab перенаправляет на другой адрес ({to}). Укажите в GITLAB_URL точный адрес."),
                ));
            }
            let ok = (200..300).contains(&status);
            let data = if text.is_empty() { Ok(Value::Null) } else { serde_json::from_str(&text) };
            return match data {
                Err(_) if ok => Err(self.stranger(status)),
                Ok(data) if ok => Ok((data, headers)),
                data => Err(Error::new(status, explain(status, &data.unwrap_or(Value::Null)))),
            };
        }
    }

    fn stranger(&self, status: u16) -> Error {
        Error::new(status, format!("По адресу {} отвечает не GitLab API.", self.url))
    }

    pub async fn get(&self, path: &str) -> Result<Value> {
        Ok(self.call(Method::GET, path, None).await?.0)
    }

    /// Одна страница списка
    pub async fn list(&self, path: &str) -> Result<Vec<Value>> {
        match self.get(path).await? {
            Value::Array(rows) => Ok(rows),
            _ => Err(self.stranger(200)),
        }
    }

    /// Все страницы списка
    pub async fn all(&self, path: &str) -> Result<Vec<Value>> {
        self.pages(path, false).await
    }
    async fn pages(&self, path: &str, give_up: bool) -> Result<Vec<Value>> {
        let mut rows = vec![];
        let mut page = String::from("1");
        let by = if path.contains('?') { '&' } else { '?' };
        while !page.is_empty() {
            let (data, headers) = self.request(Method::GET, &format!("{path}{by}per_page=100&page={page}"), None, give_up).await?;
            let Value::Array(more) = data else { return Err(self.stranger(200)) };
            rows.extend(more);
            page = headers.get("x-next-page").and_then(|v| v.to_str().ok()).unwrap_or("").trim().into();
        }
        Ok(rows)
    }
}

pub fn vars_path(e: &Entity) -> String {
    let place = if e.t == Kind::Group { "groups" } else { "projects" };
    format!("/{place}/{}/variables", e.gid)
}

fn from_gitlab(e: &str, r: &Value) -> Variable {
    let hidden = yes(r, "hidden");
    Variable {
        e: e.into(),
        key: text(r, "key").into(),
        value: if hidden { String::new() } else { text(r, "value").into() },
        env: r["environment_scope"].as_str().unwrap_or("*").into(),
        mask: yes(r, "masked"),
        prot: yes(r, "protected"),
        hidden,
        kind: if r["variable_type"] == "file" { VarType::File } else { VarType::EnvVar },
        raw: yes(r, "raw"),
        desc: text(r, "description").into(),
    }
}

fn to_vars(e: &Entity, rows: &[Value]) -> Vec<Variable> {
    rows.iter().map(|r| from_gitlab(&e.path, r)).collect()
}
pub async fn list_vars(c: &Client, e: &Entity) -> Result<Vec<Variable>> {
    Ok(to_vars(e, &c.all(&vars_path(e)).await?))
}

/// Все проекты с ролью Maintainer и группы с ролью Owner вместе с их переменными.
pub async fn load_all(c: &Client, progress: impl Fn(usize, usize)) -> Result<Snapshot> {
    // человек просит попробовать ещё раз: прежние отказы забыты
    c.failures.set(0);
    let (groups, projects) = try_join!(
        c.pages("/groups?min_access_level=50&order_by=id&sort=asc", true),
        c.pages("/projects?min_access_level=40&archived=false&simple=true&order_by=id&sort=asc", true),
    )?;
    let mut map = IndexMap::<String, Entity>::new();
    let entity = |path: &str, t, gid, edit| Entity { id: path.into(), path: path.into(), t, gid, edit };
    for (rows, name, t) in [(&groups, "full_path", Kind::Group), (&projects, "path_with_namespace", Kind::Project)] {
        for r in rows {
            map.insert(text(r, name).into(), entity(text(r, name), t, id(r), true));
        }
    }
    let readable: Vec<Entity> = map.values().cloned().collect();
    // родительские группы без роли Owner нужны, чтобы собрать дерево
    for e in &readable {
        for (at, _) in e.path.match_indices('/') {
            let p = &e.path[..at];
            if !map.contains_key(p) {
                map.insert(p.into(), entity(p, Kind::Group, 0, false));
            }
        }
    }

    let vars = RefCell::new(vec![]);
    let unread = RefCell::new(vec![]);
    let done = Cell::new(0);
    let total = readable.len();
    progress(0, total);
    pool(&readable, 12, async |e: &Entity| {
        match c.pages(&vars_path(e), true).await {
            Ok(rows) => vars.borrow_mut().extend(to_vars(e, &rows)),
            Err(err) if err.status == Some(401) => return Err(err),
            Err(err) => {
                c.trouble()?;
                unread.borrow_mut().push(Unread { path: e.path.clone(), error: err.message });
            }
        }
        done.set(done.get() + 1);
        progress(done.get(), total);
        Ok(())
    })
    .await?;
    let (mut vars, unread) = (vars.into_inner(), unread.into_inner());
    for u in &unread {
        map[&u.path].edit = false;
    }
    let mut entities: Vec<Entity> = map.into_values().collect();
    entities.sort_by(|a, b| compare(&a.path, &b.path));
    vars.sort_by(|a, b| compare(&a.e, &b.e).then_with(|| compare(&a.key, &b.key)).then_with(|| compare(&a.env, &b.env)));
    Ok(Snapshot { entities, vars, unread })
}
