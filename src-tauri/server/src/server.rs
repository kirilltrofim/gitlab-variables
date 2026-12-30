use crate::apply::apply;
use crate::build::{self, BuildRequest, Builds, State as BuildState, run_builds, step_build, tip_of};
use crate::cert::{create_pfx, parse_request};
use crate::deploy::{DeployRequest, InProgress, IsDeploy, Service, deploy_jobs, load_deploys, own_jobs, refresh_active, refresh_service, run_deploys};
use crate::gitlab::{Client, Config, LIMIT, load_all};
use crate::lang::tr;
use crate::types::{Entity, Error, Item, Result, Snapshot, Variable};
use crate::usage::find_usage;
use crate::util::{id, text, compare, each, iso, now_ms};
use bytes::Bytes;
use futures_util::{
    FutureExt,
    future::{LocalBoxFuture, Shared},
};
use http_body_util::{BodyExt, Full, StreamBody, combinators::UnsyncBoxBody};
use hyper::{Request, Response, StatusCode, body::Frame, body::Incoming, header::HeaderMap, server::conn::http1, service::service_fn};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet},
    convert::Infallible,
    net::{Ipv4Addr, SocketAddr},
    rc::Rc,
    time::Duration,
};
use tokio::{net::TcpListener, sync::mpsc, task::JoinHandle, task::spawn_local, time::sleep};

mod files {
    include!(concat!(env!("OUT_DIR"), "/files.rs"));
}

/// Где лежат адрес GitLab и токен
pub trait Store {
    fn load(&self) -> LocalBoxFuture<'_, Result<Config>>;
    /// `url: None` значит «адрес не меняется»
    fn save(&self, url: Option<String>, token: String) -> LocalBoxFuture<'_, Result<()>>;
}

pub struct Options {
    pub port: u16,
    /// Как часто смотрим в GitLab на сборки и идущий деплой
    pub every: Duration,
    /// Соединения с GitLab
    pub http: reqwest::Client,
    /// Ключ страницы. Без него сервер отвечает любой программе этого компьютера.
    pub key: Option<String>,
    /// Показывает уведомление: заголовок и текст. Без него за итогом деплоя следит только страница.
    pub notify: Option<Notify>,
}
pub type Notify = Rc<dyn Fn(&str, &str)>;

/// Чем закончилась работа, о которой человеку стоит узнать
struct News {
    title: String,
    text: String,
    ok: bool,
}
/// Деплой, который запустили кнопкой: ждём его конца ради уведомления
#[derive(Clone)]
struct Launched {
    service: String,
    gid: i64,
    name: String,
    pipeline: i64,
    job: String,
    lost: u32,
    /// С какого времени и сколько раз подряд GitLab не ответил
    silent: Option<(i64, u32)>,
    /// Задача упала, но GitLab ещё может повторить её сам: ждём второго подтверждения
    failed: bool,
    /// Состояния задач пайплайна на прошлой проверке
    view: String,
}
impl Launched {
    fn same(&self, x: &Launched) -> bool {
        self.gid == x.gid && self.pipeline == x.pipeline && self.job == x.job
    }
    fn news(&self, title: &str, tail: &str) -> News {
        News { title: title.into(), text: format!("{}, {}: {}{tail}", self.service, self.name, self.job), ok: title == PASSED }
    }
}
const PASSED: &str = "Деплой прошёл";
const FAILED: &str = "Деплой упал";
const CANCELED: &str = "Деплой отменён";

/// Задачи, которые сборка запустила, но итога не дождалась
fn unfinished(b: &build::Build) -> Vec<Launched> {
    let known = |job: &String| b.done.contains(job) || b.note.starts_with(&format!("{job}: "));
    let make = |job: &String| Launched {
        service: b.service.clone(),
        gid: b.gid,
        name: b.name.clone(),
        pipeline: b.id,
        job: job.clone(),
        lost: 0,
        silent: None,
        failed: false,
        view: String::new(),
    };
    b.played.iter().filter(|x| !known(x)).map(make).collect()
}
/// Сколько GitLab может молчать, прежде чем перестанем ждать итог, мс
const SILENCE: i64 = 30 * 60_000;
/// Сколько раз подряд он может ответить, но не показать задачу
const LOST: u32 = 6;

fn news_of(b: &build::Build) -> News {
    let title = match b.state {
        BuildState::Done if b.done.is_empty() => "Сборка готова",
        BuildState::Done => PASSED,
        _ if b.note.contains("деплой упал") => FAILED,
        _ if b.note.starts_with("Сборка упала") => "Сборка упала",
        _ => "Сборка или деплой остановились",
    };
    News { title: title.into(), text: format!("{}, {}. {}", b.service, b.name, b.note), ok: b.state == BuildState::Done }
}

#[derive(Serialize)]
struct LogItem {
    s: &'static str,
    hv: bool,
    b: Option<Variable>,
    a: Variable,
}
#[derive(Serialize)]
struct LogEntry {
    t: String,
    note: String,
    items: Vec<LogItem>,
}
#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Setup,
    Loading,
    Ready,
    Error,
}
#[derive(Clone, Serialize)]
struct Progress {
    status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    done: usize,
    total: usize,
}
impl Progress {
    fn of(status: Status) -> Self {
        Progress { status, error: None, done: 0, total: 0 }
    }
    fn failed(error: String) -> Self {
        Progress { error: Some(error), ..Self::of(Status::Error) }
    }
}

/// За чем следим: вид на прошлой проверке, с какого времени он не меняется и когда спрашивали GitLab, мс
#[derive(Default)]
struct Calm {
    view: String,
    since: i64,
    asked: i64,
}

/// Проект, пайплайн и имя задачи
type JobKey = (i64, i64, String);

struct App {
    store: Rc<dyn Store>,
    http: reqwest::Client,
    every: Duration,
    key: Option<String>,
    notify: Option<Notify>,
    launched: RefCell<Vec<Launched>>,
    /// Задачи, за которыми следим отдельно, и заголовок уведомления об итоге
    followed: RefCell<HashMap<JobKey, Option<&'static str>>>,
    follower: RefCell<Option<JoinHandle<()>>>,
    port: Cell<u16>,
    state: RefCell<Progress>,
    host: RefCell<String>,
    address: RefCell<String>,
    /// Адрес для формы подключения: остаётся после выхода
    form_url: RefCell<String>,
    /// Растёт при смене GitLab или токена: начатое раньше чтение уже не к месту
    session: Cell<u64>,
    data: RefCell<Snapshot>,
    client: RefCell<Option<Rc<Client>>>,
    client_token: RefCell<String>,
    /// Отдельная очередь для поиска по коду: его лимит в GitLab мал и не должен задерживать деплой
    search: RefCell<Option<(Rc<Client>, Rc<Client>)>>,
    /// Загрузка и применение идут строго по одному.
    busy: Cell<bool>,
    log: RefCell<Vec<LogEntry>>,
    services: RefCell<Vec<Rc<Service>>>,
    deploying: Cell<bool>,
    /// Сколько раз запускали деплой или сборку: прочитанное до запуска уже устарело
    launches: Cell<u64>,
    reading: InProgress,
    calm: RefCell<HashMap<String, Calm>>,
    builds: Builds,
    ticking: RefCell<Shared<LocalBoxFuture<'static, ()>>>,
    timer: RefCell<Option<JoinHandle<()>>>,
    /// Кто-то ждёт конца шага: новых запусков в нём уже не начинаем
    waiting: Cell<u32>,
}

/// Загрузка или применение: пока живо, других не начинаем
struct Lock(Rc<App>);
impl Drop for Lock {
    fn drop(&mut self) {
        self.0.busy.set(false);
    }
}
/// Запуск деплоя или сборки
struct Launch(Rc<App>);
impl Drop for Launch {
    fn drop(&mut self) {
        // чтение, начатое во время запуска, тоже могло застать прежнее состояние
        self.0.outdate();
        self.0.deploying.set(false);
    }
}

type Body = UnsyncBoxBody<Bytes, Infallible>;
type Reply = Response<Body>;

const HEADERS: [(&str, &str); 4] = [
    ("Cache-Control", "no-store"),
    (
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    ),
    ("X-Content-Type-Options", "nosniff"),
    ("Referrer-Policy", "no-referrer"),
];
fn reply(code: u16, kind: &str, body: Body) -> Reply {
    let mut r = Response::builder().status(StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR));
    for (name, value) in HEADERS {
        r = r.header(name, value);
    }
    r.header("Content-Type", kind).body(body).expect("заголовки верные")
}
fn full(bytes: impl Into<Bytes>) -> Body {
    Full::new(bytes.into()).boxed_unsync()
}
fn send(code: u16, body: impl Serialize) -> Reply {
    reply(code, "application/json", full(serde_json::to_vec(&body).unwrap_or_default()))
}
fn no<T>(code: u16, error: &str) -> Result<T> {
    Err(Error::new(code, error))
}
fn parse<T: DeserializeOwned>(v: &Value) -> Result<T> {
    T::deserialize(v).or_else(|_| no(400, "Неверный запрос."))
}
const BUSY: &str = "Сервер занят. Повторите через несколько секунд.";
const STALE: &str = "Данные изменились во время чтения. Обновите список.";
/// Ошибку GitLab показываем как есть, подробности своей только в журнале
fn public(e: Error) -> String {
    if e.status.is_some() {
        return e.message;
    }
    eprintln!("{}", e.message);
    "Внутренняя ошибка сервера.".into()
}

/// Ответ по строке JSON, чтобы таблица заполнялась сразу
#[derive(Clone)]
struct Lines(mpsc::UnboundedSender<Bytes>);
impl Lines {
    fn new() -> (Self, Reply) {
        let (tx, mut rx) = mpsc::unbounded_channel::<Bytes>();
        let stream = futures_util::stream::poll_fn(move |cx| rx.poll_recv(cx).map(|b| b.map(|b| Ok(Frame::data(b)))));
        (Lines(tx), reply(200, "application/x-ndjson", StreamBody::new(stream).boxed_unsync()))
    }
    fn line(&self, x: impl Serialize) {
        let mut text = serde_json::to_vec(&x).unwrap_or_default();
        text.push(b'\n');
        let _ = self.0.send(text.into());
    }
    /// Страница закрылась
    fn gone(&self) -> bool {
        self.0.is_closed()
    }
}

/// Проверяет форму подключения. Кавычки, пробелы и # сломали бы строку в .env.
fn parse_login(body: &Value) -> Result<(String, String)> {
    let get = |k: &str| body[k].as_str().unwrap_or("").trim().to_string();
    let (url, token) = (get("url"), get("token"));
    let quotes = |c: char| "\"'`#".contains(c);
    if !web(&url) || url.contains(|c: char| c.is_whitespace() || quotes(c)) {
        return no(400, "Адрес GitLab должен начинаться с https:// или http://");
    }
    if token.is_empty() {
        return no(400, "Введите токен.");
    }
    if token.contains(|c: char| !c.is_ascii_graphic() || quotes(c)) {
        return no(400, "В токене есть лишние символы. Скопируйте его ещё раз.");
    }
    Ok((url, token))
}
/// Имя переменной. С `..` вместо имени запрос на удаление ушёл бы по адресу самого проекта.
fn is_key(key: &str) -> bool {
    (1..=255).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}
fn web(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|u| ["http", "https"].contains(&u.scheme()))
}
/// Имя узла с портом, если он не обычный
fn host_of(url: &str) -> String {
    let Ok(u) = url::Url::parse(url) else { return String::new() };
    let host = u.host_str().unwrap_or("");
    u.port().map_or(host.into(), |p| format!("{host}:{p}"))
}

impl App {
    fn status(&self) -> Status {
        self.state.borrow().status
    }
    fn client(&self) -> Option<Rc<Client>> {
        self.client.borrow().clone()
    }
    /// Клиент, если переменные прочитаны
    fn ready(&self) -> Result<Rc<Client>> {
        self.client().filter(|_| self.status() == Status::Ready).ok_or_else(|| Error::new(409, BUSY))
    }
    fn is_client(&self, c: &Rc<Client>) -> bool {
        self.client.borrow().as_ref().is_some_and(|x| Rc::ptr_eq(x, c))
    }
    fn connect(&self, url: &str, token: &str, limit: usize) -> Rc<Client> {
        Client::new(self.http.clone(), url, token, limit)
    }

    fn lock(self: &Rc<Self>) -> Lock {
        self.busy.set(true);
        Lock(self.clone())
    }
    fn outdate(&self) {
        self.launches.set(self.launches.get() + 1);
        self.reading.borrow_mut().clear();
    }
    fn launch(self: &Rc<Self>) -> Launch {
        self.deploying.set(true);
        self.outdate();
        Launch(self.clone())
    }

    fn with_builds(&self, s: &Service) -> Value {
        let builds = self.builds.borrow();
        let own: Vec<_> = builds.values().filter(|b| b.borrow().service == s.id).collect();
        let mut out = json!(s);
        out["builds"] = json!(own);
        out
    }
    fn services_of(&self, wanted: impl Fn(&str) -> bool) -> Vec<Rc<Service>> {
        self.services.borrow().iter().filter(|s| wanted(&s.id)).cloned().collect()
    }
    fn show(&self, wanted: impl Fn(&str) -> bool) -> Vec<Value> {
        self.services_of(wanted).iter().map(|s| self.with_builds(s)).collect()
    }
    fn running(&self, service: &str, name: &str) -> bool {
        self.builds.borrow().get(&build::key(service, name)).is_some_and(|b| b.borrow().state == BuildState::Run)
    }

    /// Пора ли спросить GitLab. При обычном `every` через 10 минут без изменений спрашиваем раз в 30 секунд, через час раз в минуту.
    fn due(&self, id: String, view: String) -> bool {
        let (now, every) = (now_ms(), self.every.as_millis() as f64);
        let mut calm = self.calm.borrow_mut();
        let x = calm.entry(id).or_default();
        if x.view != view {
            (x.view, x.since) = (view, now);
        }
        let quiet = (now - x.since) as f64;
        let times = if quiet > 360.0 * every { 6.0 } else if quiet > 60.0 * every { 3.0 } else { 1.0 };
        let due = (now - x.asked) as f64 >= every * times * 0.9;
        if due {
            x.asked = now;
        }
        due
    }

    /// Следит за запущенными сборками, пока они есть.
    fn watch(self: &Rc<Self>) {
        if let Some(old) = self.timer.take() {
            old.abort();
        }
        if !self.builds.borrow().values().any(|b| b.borrow().state == BuildState::Run) {
            return;
        }
        let app = self.clone();
        let timer = spawn_local(async move {
            sleep(app.every).await;
            // шаг идёт отдельной задачей: новый таймер не должен его оборвать
            let own = app.clone();
            let step = spawn_local(async move {
                own.tick().await;
                own.watch();
            });
            *app.ticking.borrow_mut() = step.map(drop).boxed_local().shared();
        });
        *self.timer.borrow_mut() = Some(timer);
    }

    async fn tick(self: &Rc<Self>) {
        let Some(c) = self.client() else { return };
        let may = || {
            !self.busy.get()
                && !self.deploying.get()
                && self.waiting.get() == 0
                && self.is_client(&c)
                && self.status() == Status::Ready
        };
        if !may() {
            return;
        }
        let mut mine: Vec<_> = self
            .builds
            .borrow()
            .iter()
            .filter(|(_, b)| b.borrow().state == BuildState::Run)
            .map(|(k, b)| (k.clone(), b.clone()))
            .collect();
        let is = match self.store.load().await.and_then(|x| IsDeploy::new(&x.deploy_jobs)) {
            Ok(is) => is,
            Err(e) => {
                let (mut news, mut left) = (vec![], vec![]);
                for (_, b) in mine {
                    let mut b = b.borrow_mut();
                    b.state = BuildState::Stop;
                    b.jobs.clear();
                    b.note = format!("Автодеплой отменён. {}", e.message);
                    news.push(news_of(&b));
                    left.extend(self.untold(&b));
                }
                self.follow(left);
                self.tell(news);
                return;
            }
        };
        mine.retain(|(key, b)| {
            let view = build::Build { seen: 0, misses: 0, ..b.borrow().clone() };
            let branch = self.services_of(|id| id == view.service).pop().and_then(|s| s.branch(&view.name));
            self.due(key.clone(), json!([view, branch]).to_string())
        });
        let news = RefCell::new(vec![]);
        each(mine, 6, async |(key, b)| {
            let current = || self.builds.borrow().get(&key).is_some_and(|x| Rc::ptr_eq(x, &b));
            let fresh = step_build(&c, &b, &is, || may() && current()).await;
            if current() && b.borrow().state != BuildState::Run {
                if !self.told_by_jobs(&b.borrow()) {
                    news.borrow_mut().push(news_of(&b.borrow()));
                }
                self.follow(self.untold(&b.borrow()));
            }
            let s = self.services_of(|id| id == b.borrow().service).pop();
            // за это время ветку могли собрать ещё раз или открыть другой GitLab
            if let (Some(fresh), Some(s), true) = (fresh, s, current()) {
                // ветку заменяем целиком: параллельное чтение не должно вписать в неё задачи прежнего пайплайна
                let fresh = Rc::new(RefCell::new(fresh));
                for x in s.branches.borrow_mut().iter_mut() {
                    if x.borrow().name == b.borrow().name {
                        *x = fresh.clone();
                    }
                }
            }
        })
        .await;
        self.tell(news.into_inner());
    }

    fn stop_clients(&self) {
        if let Some(c) = self.client.take() {
            c.stop();
        }
        if let Some((_, c)) = self.search.take() {
            c.stop();
        }
    }

    /// Забывает всё, что прочитано и сделано с прежним токеном.
    fn forget(&self) {
        self.session.set(self.session.get() + 1);
        self.address.take();
        self.host.take();
        self.stop_clients();
        self.data.take();
        self.log.take();
        self.services.take();
        self.builds.take();
        self.reading.borrow_mut().clear();
        self.calm.take();
        self.launched.take();
        self.followed.take();
    }

    /// Много итогов сразу показываем одним уведомлением.
    fn tell(&self, news: Vec<News>) {
        let Some(notify) = &self.notify else { return };
        let notify = |title: &str, text: &str| notify(&tr(title), &tr(text));
        if news.len() <= 3 {
            return news.iter().for_each(|x| notify(&x.title, &x.text));
        }
        let ok = news.iter().filter(|x| x.ok).count();
        let bad: Vec<_> = news.iter().filter(|x| !x.ok).map(|x| x.text.as_str()).collect();
        if bad.is_empty() {
            notify("Деплой и сборки закончились", &format!("Успешно: {ok}."));
        } else {
            notify("Есть неудачные деплои или сборки", &format!("Успешно: {ok}, неудачно: {}. {}", bad.len(), bad[0]));
        }
    }

    /// Об итоге этой сборки сообщило или сообщит слежение за отдельными задачами
    fn told_by_jobs(&self, b: &build::Build) -> bool {
        let followed = self.followed.borrow();
        // `None`: итога ещё нет, о нём сообщат
        let told = |job: &str, title: &str| {
            followed.get(&(b.gid, b.id, job.to_string())).is_some_and(|x| x.is_none_or(|x| x == title))
        };
        let passed = b.done.iter().all(|x| told(x, PASSED));
        match b.state {
            BuildState::Done => !b.done.is_empty() && passed,
            _ => passed && [("упал", FAILED), ("отменён", CANCELED)].iter().any(|(end, title)| {
                b.note.split_once(&format!(": деплой {end}")).is_some_and(|(job, _)| told(job, title))
            }),
        }
    }

    /// Запущенные сборкой задачи, за которыми ещё никто не следит
    fn untold(&self, b: &build::Build) -> Vec<Launched> {
        let followed = self.followed.borrow();
        unfinished(b).into_iter().filter(|x| !followed.contains_key(&(x.gid, x.pipeline, x.job.clone()))).collect()
    }

    /// Ждёт конца запущенных деплоев, даже если страница свёрнута.
    fn follow(self: &Rc<Self>, list: Vec<Launched>) {
        if self.notify.is_none() || list.is_empty() {
            return;
        }
        {
            self.followed.borrow_mut().extend(list.iter().map(|x| ((x.gid, x.pipeline, x.job.clone()), None)));
            let mut all = self.launched.borrow_mut();
            all.retain(|x| !list.iter().any(|y| x.same(y)));
            all.extend(list);
        }
        if self.follower.borrow().as_ref().is_some_and(|x| !x.is_finished()) {
            return;
        }
        let app = self.clone();
        let task = spawn_local(async move {
            while !app.launched.borrow().is_empty() {
                sleep(app.every).await;
                app.check_launched().await;
            }
        });
        *self.follower.borrow_mut() = Some(task);
    }

    /// Задачи этой ветки уже читает слежение за запущенным деплоем
    fn watched(&self, s: &Service, name: &str) -> bool {
        let Some(b) = s.branch(name) else { return false };
        let pipeline = b.borrow().pipeline.brief.id;
        self.launched.borrow().iter().any(|x| x.gid == s.gid && x.pipeline == pipeline)
    }

    async fn check_launched(&self) {
        // те же задачи показывает таблица: второй раз за ними не ходим
        let is = self.store.load().await.and_then(|x| IsDeploy::new(&x.deploy_jobs)).ok();
        let Some(c) = self.client() else { return };
        // во время запуска задачи меняются: посмотрим в следующий раз
        if self.deploying.get() {
            return;
        }
        let (session, launches) = (self.session.get(), self.launches.get());
        let mut pipelines: HashMap<(i64, i64), String> =
            self.launched.borrow().iter().map(|x| ((x.gid, x.pipeline), x.view.clone())).collect();
        pipelines.retain(|(gid, pipeline), view| self.due(format!("{gid} {pipeline}"), view.clone()));
        let shown: Vec<_> = self
            .services_of(|_| true)
            .iter()
            .flat_map(|s| s.branches.borrow().iter().map(|b| (s.gid, b.clone())).collect::<Vec<_>>())
            .map(|(gid, b)| ((gid, b.borrow().pipeline.brief.id), b.borrow().jobs.clone(), b.clone()))
            .filter(|(at, ..)| pipelines.contains_key(at))
            .collect();
        let read = RefCell::new(HashMap::new());
        each(pipelines.into_keys(), 6, async |at: (i64, i64)| {
            let rows = own_jobs(&c, at.0, at.1).await;
            read.borrow_mut().insert(at, rows);
        })
        .await;
        // за это время могли выйти или запустить задачу ещё раз
        if self.session.get() != session || self.launches.get() != launches {
            return;
        }
        let (read, mut news) = (read.into_inner(), vec![]);
        for (at, was, b) in shown {
            // пока читали, запуск мог записать более новое состояние
            if let (Some(is), Some(Ok(rows))) = (&is, read.get(&at))
                && Rc::ptr_eq(&b.borrow().jobs, &was)
            {
                b.borrow_mut().jobs = Rc::new(deploy_jobs(rows, is));
            }
        }
        self.launched.borrow_mut().retain_mut(|x| {
            // этот пайплайн давно не меняется, его очередь ещё не подошла
            let Some(answer) = read.get(&(x.gid, x.pipeline)) else { return true };
            let rows = answer.as_ref().ok();
            if let Some(rows) = rows {
                x.view = rows.iter().map(|r| format!("{} {} ", id(r), text(r, "status"))).collect();
            }
            let job = rows.and_then(|r| r.iter().filter(|j| text(j, "name") == x.job).max_by_key(|j| id(j)));
            let idle = job.is_some_and(|j| text(j, "status") == "manual");
            let Some(job) = job.filter(|_| !idle) else {
                let refused = answer.as_ref().map_or_else(|e| matches!(e.status, Some(401 | 403 | 404)), |_| true);
                let (over, why) = if refused {
                    x.lost += 1;
                    (x.lost >= LOST, if idle { "Задача так и не запустилась" } else { "GitLab не показывает эту задачу" })
                } else {
                    x.lost = 0;
                    let (since, times) = x.silent.get_or_insert_with(|| (now_ms(), 0));
                    *times += 1;
                    // компьютер мог спать: одного времени мало, нужны и сами попытки
                    (now_ms() - *since > SILENCE && *times >= LOST, "GitLab не отвечает")
                };
                if over {
                    // если сборка всё же дождётся итога, она о нём сообщит
                    self.followed.borrow_mut().remove(&(x.gid, x.pipeline, x.job.clone()));
                    news.push(x.news("Итог деплоя неизвестен", &format!(". {why}, проверьте деплой там.")));
                }
                return !over;
            };
            (x.lost, x.silent) = (0, None);
            let status = text(job, "status");
            if !std::mem::replace(&mut x.failed, status == "failed") && status == "failed" {
                return true;
            }
            let title = match status {
                "success" => PASSED,
                "failed" => FAILED,
                "canceled" => CANCELED,
                "skipped" => "Деплой пропущен",
                _ => return true,
            };
            self.followed.borrow_mut().insert((x.gid, x.pipeline, x.job.clone()), Some(title));
            news.push(x.news(title, ""));
            false
        });
        self.tell(news);
    }

    fn refresh(self: &Rc<Self>) {
        let lock = self.lock();
        *self.state.borrow_mut() = Progress::of(Status::Loading);
        spawn_local(async move {
            let app = &lock.0;
            let next = app.read_all().await.unwrap_or_else(|e| Progress::failed(e.message));
            *app.state.borrow_mut() = next;
        });
    }

    async fn read_all(&self) -> Result<Progress> {
        let Config { url, token, .. } = self.store.load().await?;
        *self.form_url.borrow_mut() = url.clone();
        if url.is_empty() || token.is_empty() {
            return Ok(Progress::of(Status::Setup));
        }
        if !web(&url) {
            return Ok(Progress::failed("GITLAB_URL в файле .env должен начинаться с https:// или http://".into()));
        }
        // история другого GitLab здесь не к месту: её значения могли бы попасть в чужие проекты
        if *self.address.borrow() != url {
            self.forget();
        }
        *self.host.borrow_mut() = host_of(&url);
        *self.address.borrow_mut() = url.clone();
        // клиент держит очередь и паузы, поэтому без нужды его не меняем
        let kept = self.client().filter(|_| *self.client_token.borrow() == token);
        let c = kept.unwrap_or_else(|| {
            self.stop_clients();
            let c = self.connect(&url, &token, LIMIT);
            *self.client.borrow_mut() = Some(c.clone());
            *self.client_token.borrow_mut() = token;
            self.reading.borrow_mut().clear();
            c
        });
        let progress = |done, total| *self.state.borrow_mut() = Progress { done, total, ..Progress::of(Status::Loading) };
        let data = load_all(&c, progress).await?;
        *self.data.borrow_mut() = data;
        Ok(Progress::of(Status::Ready))
    }

    fn show_state(&self) -> Value {
        let state = self.state.borrow();
        let mut out = json!(*state);
        if state.status != Status::Ready {
            out["url"] = json!(*self.form_url.borrow());
            return out;
        }
        let data = self.data.borrow();
        out["host"] = json!(*self.host.borrow());
        out["url"] = json!(*self.address.borrow());
        out["entities"] = json!(data.entities);
        out["vars"] = json!(data.vars);
        out["unread"] = json!(data.unread);
        out["log"] = json!(*self.log.borrow());
        // по каким сервисам уже прочитаны пайплайны
        out["read"] = self.services.borrow().iter().map(|s| s.id.as_str()).collect();
        out
    }

    async fn apply(&self, body: &Value) -> Result<Reply> {
        let items: Vec<Item> = parse(&body["items"])?;
        let whole = |x: &Item| match (&x.before, &x.after) {
            (None, None) => false,
            (Some(b), Some(a)) => a.e == b.e,
            _ => true,
        };
        if !items.iter().all(whole) || !items.iter().flat_map(|x| x.before.iter().chain(&x.after)).all(|v| is_key(&v.key)) {
            return no(400, "Неверный запрос.");
        }
        let c = self.ready()?;
        let entities = self.data.borrow().entities.clone();
        let applied = apply(&c, &entities, &items).await;
        {
            let vars = &mut self.data.borrow_mut().vars;
            vars.retain(|v| !applied.fresh.contains_key(&v.e));
            vars.extend(applied.fresh.values().flatten().cloned());
        }
        let bare = |v: &Variable| Variable { value: if v.hidden { String::new() } else { v.value.clone() }, ..v.clone() };
        let done: Vec<LogItem> = items
            .iter()
            .zip(&applied.results)
            .filter(|(_, r)| r.ok)
            .filter_map(|(Item { before: b, after: a, .. }, _)| {
                Some(LogItem {
                    s: match (b, a) {
                        (None, _) => "new",
                        (_, None) => "del",
                        _ => "chg",
                    },
                    hv: b.as_ref().is_some_and(|b| b.hidden) && a.as_ref().is_some_and(|a| !a.value.is_empty()),
                    b: b.as_ref().map(bare),
                    a: bare(a.as_ref().or(b.as_ref())?),
                })
            })
            .collect();
        if !done.is_empty() {
            let note = body["note"].as_str().unwrap_or("").chars().take(500).collect();
            let entry = LogEntry { t: iso(time::OffsetDateTime::now_utc()), note, items: done };
            self.log.borrow_mut().insert(0, entry);
        }
        Ok(send(200, json!({ "results": applied.results, "fresh": applied.fresh, "log": *self.log.borrow() })))
    }

    async fn login(&self, url: String, token: String) -> Result<()> {
        // прежний токен заменяем, только когда GitLab принял новый
        self.connect(&url, &token, LIMIT)
            .list("/projects?min_access_level=40&simple=true&per_page=1")
            .await
            .map_err(|e| Error::new(400, e.message))?;
        self.store.save(Some(url), token).await?;
        self.forget();
        Ok(())
    }

    async fn usage(self: &Rc<Self>, body: &Value) -> Result<Reply> {
        #[derive(Deserialize)]
        struct Ask {
            key: String,
            projects: HashSet<String>,
        }
        let Ask { key, projects } = parse(body)?;
        if !is_key(&key) {
            return no(400, "Неверный запрос.");
        }
        let c = self.ready()?;
        let kept = self.search.borrow().as_ref().filter(|(of, _)| Rc::ptr_eq(of, &c)).map(|(_, s)| s.clone());
        let search = kept.unwrap_or_else(|| {
            let s = self.connect(&self.address.borrow(), &self.client_token.borrow(), 2);
            *self.search.borrow_mut() = Some((c, s.clone()));
            s
        });
        let entities: Vec<Entity> =
            self.data.borrow().entities.iter().filter(|e| projects.contains(&e.path)).cloned().collect();
        let (out, reply) = Lines::new();
        let (app, from, pace) = (self.clone(), self.session.get(), self.every / 5);
        spawn_local(async move {
            let on = |usage, total| out.line(json!({ "usage": usage, "total": total }));
            let done = find_usage(&search, &entities, &key, on, || out.gone() || from != app.session.get(), pace).await;
            out.line(match done {
                Err(e) => json!({ "error": public(e) }),
                Ok(()) if from == app.session.get() => json!({ "done": true }),
                Ok(()) => json!({ "error": "Подключение к GitLab сменилось во время поиска." }),
            });
        });
        Ok(reply)
    }

    fn load(self: &Rc<Self>, body: &Value, c: Rc<Client>, is: IsDeploy) -> Result<Reply> {
        let only = body.get("services");
        let wanted: Option<HashSet<String>> = only.map(parse).transpose()?;
        let (from, before) = (self.session.get(), self.launches.get());
        let included = move |id: &str| wanted.as_ref().is_none_or(|w| w.contains(id));
        // итоги сборок остальных групп на экране ещё нужны
        self.builds.borrow_mut().retain(|_, b| b.borrow().state == BuildState::Run || !included(&b.borrow().service));
        let entities: Vec<Entity> = self.data.borrow().entities.iter().filter(|e| included(&e.path)).cloned().collect();
        let (out, reply) = Lines::new();
        let app = self.clone();
        spawn_local(async move {
            let on = |s: &Rc<Service>, total| {
                // вышли из GitLab: дочитывать остальное с прежним токеном незачем
                if from != app.session.get() {
                    return no(409, STALE);
                }
                out.line(json!({ "service": app.with_builds(s), "total": total }));
                Ok(())
            };
            out.line(match load_deploys(&c, &entities, &is, on, &app.reading, || out.gone()).await {
                Err(e) => json!({ "error": public(e) }),
                Ok(_) if from != app.session.get() || before != app.launches.get() => json!({ "error": STALE }),
                Ok(got) => {
                    // остальные прочитанные раньше сервисы остаются
                    let mut services = app.services.borrow_mut();
                    services.retain(|s| !got.iter().any(|g| g.id == s.id));
                    services.extend(got);
                    services.sort_by(|a, b| compare(&a.id, &b.id));
                    json!({ "done": true })
                }
            });
        });
        Ok(reply)
    }

    async fn deploy(self: &Rc<Self>, path: &str, body: &Value) -> Result<Reply> {
        if self.deploying.get() {
            return no(409, BUSY);
        }
        self.ready()?;
        let is = IsDeploy::new(&self.store.load().await?.deploy_jobs)?;
        // пока читали настройки, могли выйти
        let c = self.ready()?;
        match path {
            "load" => self.load(body, c, is),
            "status" => {
                let refs: Option<HashMap<String, Vec<String>>> = body.get("refs").map(parse).transpose()?;
                let wanted: HashSet<&str> = body["services"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                let list = self.services_of(|id| wanted.contains(id));
                // сбой одного проекта не должен останавливать обновление остальных
                let failed = RefCell::new(vec![]);
                // `live`: страница сама следит за идущим деплоем. Сколько бы вкладок ни спрашивало, в GitLab ходим раз в `every`
                let live = body["live"] == true;
                each(&list, 8, async |s: &Rc<Service>| {
                    if live && !self.due(s.id.clone(), json!(s.branches).to_string()) {
                        return;
                    }
                    let done = if live {
                        refresh_active(&c, s, &is, |name| self.running(&s.id, name) || self.watched(s, name)).await
                    } else {
                        refresh_service(&c, s, &is, refs.as_ref().and_then(|x| x.get(&s.id))).await
                    };
                    if done.is_err() {
                        failed.borrow_mut().push(s.id.clone());
                    }
                })
                .await;
                let services: Vec<Value> = list.iter().map(|s| self.with_builds(s)).collect();
                Ok(send(200, json!({ "services": services, "failed": failed })))
            }
            "tips" => {
                #[derive(Deserialize)]
                struct Ask {
                    service: String,
                    #[serde(rename = "ref")]
                    name: String,
                }
                let list: Vec<Ask> = parse(&body["branches"])?;
                if list.iter().any(|q| q.service.is_empty() || q.name.is_empty()) {
                    return no(400, "Неверный запрос.");
                }
                let tips = RefCell::new(vec![]);
                each(list, 8, async |Ask { service, name }| {
                    let s = self.services_of(|id| id == service).pop().filter(|s| s.branch(&name).is_some());
                    let tip = match s {
                        Some(s) => tip_of(&c, s.gid, &name).await.map_err(|e| e.message),
                        None => Err("Ветка уже не та, что на экране. Обновите список.".into()),
                    };
                    let mut out = tip.map_or_else(|e| json!({ "error": e }), |t| json!(t));
                    out["service"] = json!(service);
                    out["ref"] = json!(name);
                    tips.borrow_mut().push(out);
                })
                .await;
                Ok(send(200, json!({ "tips": tips })))
            }
            "build" => {
                let list: Vec<BuildRequest> = parse(&body["builds"])?;
                let keys: HashSet<String> = list.iter().map(|q| build::key(&q.service, &q.name)).collect();
                let blank = |q: &BuildRequest| {
                    [&q.service, &q.name, &q.sha].into_iter().chain(&q.jobs).any(|x| x.is_empty())
                };
                if list.is_empty() || keys.len() < list.len() || list.iter().any(blank) {
                    return no(400, "Неверный запрос.");
                }
                let launch = self.launch_now()?;
                let services = self.services.borrow().clone();
                let session = self.session.get();
                let old: Vec<_> = keys.iter().filter_map(|k| Some((k, self.builds.borrow().get(k)?.clone()))).collect();
                let results = run_builds(&c, &services, &list, &self.builds).await;
                if self.session.get() == session {
                    // прежняя сборка ветки забыта, но запущенный ею деплой ещё идёт
                    let gone = |k: &String, b: &build::BuildRef| {
                        b.borrow().state == BuildState::Run && !self.builds.borrow().get(k).is_some_and(|x| Rc::ptr_eq(x, b))
                    };
                    self.follow(old.iter().filter(|(k, b)| gone(k, b)).flat_map(|(_, b)| self.untold(&b.borrow())).collect());
                }
                let shown = self.show(|id| list.iter().any(|q| q.service == id));
                drop(launch);
                self.watch();
                Ok(send(200, json!({ "results": results, "services": shown })))
            }
            "run" => {
                let list: Vec<DeployRequest> = parse(&body["jobs"])?;
                let ids: HashSet<i64> = list.iter().map(|q| q.job).collect();
                if list.is_empty() || ids.len() < list.len() {
                    return no(400, "Неверный запрос.");
                }
                let launch = self.launch_now()?;
                let session = self.session.get();
                let services = self.services.borrow().clone();
                let mut wanted: HashMap<i64, Launched> = list.iter().filter_map(|q| Some((q.job, launched(&services, q)?))).collect();
                let results = run_deploys(&c, &services, &list, &is).await;
                drop(launch);
                if self.session.get() == session {
                    self.follow(results.iter().filter(|r| r.ok).filter_map(|r| wanted.remove(&r.request.job)).collect());
                }
                let shown = self.show(|id| list.iter().any(|q| q.service == id));
                Ok(send(200, json!({ "results": results, "services": shown })))
            }
            _ => no(404, "Не найдено."),
        }
    }

    /// Во время применения переменных деплой мог бы взять половину старых значений
    fn launch_now(self: &Rc<Self>) -> Result<Launch> {
        if self.busy.get() || self.deploying.get() {
            return no(409, "Сейчас применяются переменные. Повторите через несколько секунд.");
        }
        Ok(self.launch())
    }

    /// Отмена меняет только память, поэтому доступна всегда
    fn cancel(&self, body: &Value) -> Reply {
        let name = |k: &str| body[k].as_str().unwrap_or("");
        let found = self.builds.borrow().get(&build::key(name("service"), name("ref"))).cloned();
        let Some(b) = found else { return send(200, json!({ "services": [] })) };
        {
            let b = &mut *b.borrow_mut();
            if b.state == BuildState::Run && !b.jobs.is_empty() {
                // уже отправленный запуск не остановить, отменяем только будущие
                b.canceled = true;
                b.jobs.retain(|x| b.played.contains(x));
                let left = !b.jobs.is_empty();
                b.note = if left { "Деплой уже запущен, остановить его можно в GitLab" } else { "Автодеплой отменён" }.into();
            }
        }
        let service = b.borrow().service.clone();
        send(200, json!({ "services": self.show(|id| id == service) }))
    }

    async fn post(self: &Rc<Self>, path: &str, body: &Value) -> Result<Reply> {
        // начатый шаг автодеплоя должен закончиться до применения и до ручного запуска
        if ["/api/apply", "/api/deploy/run", "/api/deploy/build", "/api/login", "/api/logout"].contains(&path) {
            self.waiting.set(self.waiting.get() + 1);
            let ticking = self.ticking.borrow().clone();
            ticking.await;
            self.waiting.set(self.waiting.get() - 1);
        }
        let taken = self.busy.get() || self.deploying.get();
        match path {
            "/api/cert" => {
                let q = parse_request(body)?;
                // ключ RSA считается долго: остальные запросы его не ждут
                let made = tokio::task::spawn_blocking(move || create_pfx(&q)).await;
                Ok(send(200, made.map_err(|e| Error::own(e.to_string()))??))
            }
            "/api/refresh" => {
                if !self.busy.get() {
                    self.refresh();
                }
                Ok(send(202, json!({})))
            }
            "/api/apply" => {
                if taken || self.status() != Status::Ready {
                    return no(409, "Сервер занят загрузкой или применением. Повторите через несколько секунд.");
                }
                let _lock = self.lock();
                self.apply(body).await
            }
            "/api/login" | "/api/logout" if taken => no(409, BUSY),
            "/api/logout" => {
                let _lock = self.lock();
                self.store.save(None, String::new()).await?;
                self.forget();
                *self.state.borrow_mut() = Progress::of(Status::Setup);
                Ok(send(200, json!({})))
            }
            "/api/login" => {
                let (url, token) = parse_login(body)?;
                let lock = self.lock();
                self.login(url, token).await?;
                drop(lock);
                self.refresh();
                Ok(send(202, json!({})))
            }
            "/api/deploy/cancel" => Ok(self.cancel(body)),
            "/api/usage" => self.usage(body).await,
            _ => match path.strip_prefix("/api/deploy/") {
                Some(path) => self.deploy(path, body).await,
                None => no(404, "Не найдено."),
            },
        }
    }

    async fn answer(self: &Rc<Self>, req: Request<Incoming>) -> Result<Reply> {
        let path = req.uri().path().to_string();
        let head = |name: &str| header(req.headers(), name);
        // Чужая страница в обычном браузере не должна получить ответ:
        // Host защищает от подмены DNS, Origin от запросов с других сайтов.
        let port = self.port.get();
        let host = head("host");
        if host != format!("127.0.0.1:{port}") && host != format!("localhost:{port}") {
            return no(403, "Неверный адрес.");
        }
        if let Some(key) = &self.key {
            // cookie общие для всех портов: с портом в имени две копии программы не мешают друг другу
            let name = format!("key{port}=");
            let given = |x: &str| aws_lc_rs::constant_time::verify_slices_are_equal(x.as_bytes(), key.as_bytes()).is_ok();
            if path.strip_prefix("/open/").is_some_and(given) {
                let mut r = reply(303, "text/plain", full(""));
                let cookie = format!("{name}{key}; HttpOnly; SameSite=Strict; Path=/");
                r.headers_mut().insert("Location", "/".parse().expect("верный заголовок"));
                r.headers_mut().insert("Set-Cookie", cookie.parse().expect("ключ из букв и цифр"));
                return Ok(r);
            }
            if !head("cookie").split("; ").filter_map(|c| c.strip_prefix(name.as_str())).any(given) {
                return no(403, "Откройте программу, а не её адрес.");
            }
        }
        // язык выбирают на странице, а нужен он и уведомлениям, и окну с вопросом
        if let Some(x) = head("cookie").split("; ").find_map(|c| c.strip_prefix("lang=")) {
            crate::lang::set(x == "en");
        }
        let get = req.method() == hyper::Method::GET;
        if get && let Some((_, kind, file)) = files::FILES.iter().find(|f| f.0 == path) {
            return Ok(reply(200, &format!("{kind}; charset=utf-8"), full(*file)));
        }
        if get && path == "/api/state" {
            return Ok(send(200, self.show_state()));
        }
        if req.method() != hyper::Method::POST {
            return no(404, "Не найдено.");
        }
        if head("origin") != format!("http://{host}") || !head("content-type").starts_with("application/json") {
            return no(403, "Запрос с другой страницы.");
        }
        let body = read_json(req.into_body()).await?;
        self.post(&path, &body).await
    }
}

fn launched(services: &[Rc<Service>], q: &DeployRequest) -> Option<Launched> {
    let s = services.iter().find(|s| s.id == q.service)?;
    s.branches.borrow().iter().find_map(|b| {
        let b = b.borrow();
        let job = b.jobs.iter().find(|j| j.id == q.job)?.name.clone();
        Some(Launched { service: s.id.clone(), gid: s.gid, name: b.name.clone(), pipeline: b.pipeline.brief.id, job, lost: 0, silent: None, failed: false, view: String::new() })
    })
}

fn header<'a>(h: &'a HeaderMap, name: &str) -> &'a str {
    h.get(name).and_then(|v| v.to_str().ok()).unwrap_or("")
}

async fn read_json(mut body: Incoming) -> Result<Value> {
    let mut all = vec![];
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|_| Error::new(400, "Запрос оборвался."))?;
        if let Some(part) = frame.data_ref() {
            if all.len() + part.len() > 50_000_000 {
                return no(413, "Слишком большой запрос.");
            }
            all.extend_from_slice(part);
        }
    }
    if all.is_empty() {
        return Ok(json!({}));
    }
    // текст ошибки не показываем: в нём может оказаться значение
    serde_json::from_slice(&all).map_err(|_| Error::new(400, "Неверный JSON в запросе."))
}

/// Работающий сервер. `close` останавливает приём запросов.
pub struct Server {
    app: Rc<App>,
    pub address: SocketAddr,
    accept: JoinHandle<()>,
}
impl Server {
    /// Идёт применение или запуск, или программа ещё должна запустить деплой после сборки
    pub fn working(&self) -> bool {
        let a = &self.app;
        let waits = |b: &build::BuildRef| b.borrow().state == BuildState::Run && !b.borrow().jobs.is_empty();
        (a.busy.get() && a.status() == Status::Ready) || a.deploying.get() || a.builds.borrow().values().any(waits)
    }
    pub fn close(&self) {
        self.accept.abort();
        if let Some(timer) = self.app.timer.take() {
            timer.abort();
        }
        if let Some(follower) = self.app.follower.take() {
            follower.abort();
        }
    }
}

/// Запускать внутри `tokio::task::LocalSet`: сервер живёт в одном потоке.
pub async fn start(store: Rc<dyn Store>, options: Options) -> std::io::Result<Server> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, options.port)).await?;
    let address = listener.local_addr()?;
    let app = Rc::new(App {
        store,
        http: options.http,
        every: options.every,
        key: options.key,
        notify: options.notify,
        launched: RefCell::default(),
        followed: RefCell::default(),
        follower: RefCell::default(),
        port: Cell::new(address.port()),
        state: RefCell::new(Progress::of(Status::Loading)),
        host: RefCell::default(),
        address: RefCell::default(),
        form_url: RefCell::default(),
        session: Cell::default(),
        data: RefCell::default(),
        client: RefCell::default(),
        client_token: RefCell::default(),
        search: RefCell::default(),
        busy: Cell::default(),
        log: RefCell::default(),
        services: RefCell::default(),
        deploying: Cell::default(),
        launches: Cell::default(),
        reading: InProgress::default(),
        calm: RefCell::default(),
        builds: Builds::default(),
        ticking: RefCell::new(async {}.boxed_local().shared()),
        timer: RefCell::default(),
        waiting: Cell::default(),
    });
    app.refresh();
    let own = app.clone();
    let accept = spawn_local(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                sleep(Duration::from_millis(50)).await;
                continue;
            };
            let app = own.clone();
            let service = service_fn(move |req| {
                let app = app.clone();
                async move {
                    // отдельной задачей: если страница закроется, применение всё равно дойдёт до конца
                    let done = spawn_local(async move { app.answer(req).await }).await;
                    Ok::<_, Infallible>(match done.unwrap_or_else(|e| Err(Error::own(e.to_string()))) {
                        Ok(r) => r,
                        Err(e) => send(e.status.filter(|s| *s >= 400).unwrap_or(500), json!({ "error": public(e) })),
                    })
                }
            });
            spawn_local(async move {
                let _ = http1::Builder::new().timer(TokioTimer::new()).serve_connection(TokioIo::new(stream), service).await;
            });
        }
    });
    Ok(Server { app, address, accept })
}

/// Новый ключ страницы: 32 случайных байта
pub fn page_key() -> Result<String> {
    let mut bytes = [0; 32];
    crate::util::random(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
