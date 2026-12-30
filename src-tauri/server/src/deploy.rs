use crate::gitlab::Client;
use crate::types::{Entity, Error, Kind, Result};
use crate::util::{compare, encode, id, pool, short, text, yes};
use futures_util::{
    FutureExt,
    future::{LocalBoxFuture, Shared, join_all, try_join_all},
    try_join,
};
use indexmap::IndexMap;
use regress::Regex;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{cell::RefCell, cmp::Reverse, collections::HashMap, rc::Rc};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DeployJob {
    pub id: i64,
    pub name: String,
    pub stage: String,
    pub status: String,
    /// Когда задача закончилась или создана
    pub at: String,
    /// Когда задача началась: в этот момент она получает переменные
    pub start: String,
    pub ready: bool,
    /// Почему запустить нельзя
    pub why: String,
    /// Незапущенные задачи этого и следующих этапов: после деплоя GitLab может запустить их сам
    pub after: Vec<String>,
    /// Задача прежнего этапа, которая не пройдена и сама уже не пройдёт
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stuck: Option<Stuck>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Stuck {
    pub name: String,
    pub status: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Brief {
    pub id: i64,
    pub status: String,
    pub url: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Pipeline {
    #[serde(flatten)]
    pub brief: Brief,
    pub sha: String,
    pub title: String,
}
type Jobs = Rc<Vec<DeployJob>>;
#[derive(Debug, Serialize, Deserialize)]
pub struct Branch {
    /// main, dev или feature
    pub kind: String,
    #[serde(rename = "ref")]
    pub name: String,
    /// Самый новый пайплайн ветки на момент чтения. Перед запуском сверяем, что он всё ещё последний.
    pub newest: Brief,
    pub pipeline: Pipeline,
    pub jobs: Jobs,
}
/// Ветку держат по ссылке: пока один читает её задачи, другой может заменить её в сервисе целиком.
pub type BranchRef = Rc<RefCell<Branch>>;
#[derive(Debug, Serialize, Deserialize)]
pub struct Service {
    pub id: String,
    pub gid: i64,
    pub branches: RefCell<Vec<BranchRef>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}
impl Service {
    fn list(&self) -> Vec<BranchRef> {
        self.branches.borrow().clone()
    }
    pub fn branch(&self, name: &str) -> Option<BranchRef> {
        self.branches.borrow().iter().find(|b| b.borrow().name == name).cloned()
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DeployRequest {
    pub service: String,
    pub job: i64,
    pub status: String,
    pub newest: i64,
}
#[derive(Debug, Serialize)]
pub struct DeployResult {
    #[serde(flatten)]
    pub request: DeployRequest,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

const MAIN: &[&str] = &["master", "main"];
const DEV: &[&str] = &["develop", "dev", "development"];
/// Ручная ждёт запуска, остальные уже выполнялись: их GitLab повторяет отдельно от пайплайна.
pub const PLAY: &[&str] = &["manual", "scheduled"];
const RETRY: &[&str] = &["success", "failed", "canceled"];
const ACTIVE: &[&str] = &["running", "pending", "preparing", "waiting_for_resource", "waiting_for_callback", "canceling"];
pub fn active(status: &str) -> bool {
    ACTIVE.contains(&status)
}

/// Решает, какие задачи считать деплоем. Правила пользователя пишутся как в JavaScript.
#[derive(Clone)]
pub enum IsDeploy {
    Usual { yes: Rc<Regex>, no: Rc<Regex> },
    Custom(Rc<Regex>),
}

/// Вставляет дефис между строчной и заглавной буквой: stopReview это два слова.
fn words(s: &str) -> String {
    let small = |c: char| c.is_ascii_lowercase() || ('а'..='я').contains(&c);
    let big = |c: char| c.is_ascii_uppercase() || ('А'..='Я').contains(&c);
    let mut out = String::new();
    let mut last = ' ';
    for c in s.chars() {
        if small(last) && big(c) {
            out.push('-');
        }
        out.push(c);
        last = c;
    }
    out
}

impl IsDeploy {
    pub fn new(custom: &str) -> Result<Self> {
        let re = |s: &str| Regex::with_flags(s, "i").map(Rc::new);
        let known = "вшитое выражение верное";
        if custom.is_empty() {
            return Ok(IsDeploy::Usual {
                yes: re("deploy|деплой|rollout").expect(known),
                no: re("undeploy|(pre|post|before|after)[-_ ]?deploy|rollback|откат|destroy|teardown|shutdown|clean|delete|remove|(^|[^a-z])(stop|down)([^a-z]|$)").expect(known),
            });
        }
        re(custom)
            .map(IsDeploy::Custom)
            .map_err(|_| Error::new(400, "DEPLOY_JOBS в файле .env: неверное регулярное выражение."))
    }
    pub fn test(&self, name: &str, stage: &str) -> bool {
        match self {
            IsDeploy::Custom(re) => re.find(name).is_some(),
            IsDeploy::Usual { yes, no } => {
                let all = [words(name), words(stage)];
                !all.iter().any(|x| no.find(x).is_some()) && all.iter().any(|x| yes.find(x).is_some())
            }
        }
    }
}

/// Первое непустое поле
fn first<'a>(r: &'a Value, keys: &[&str]) -> &'a str {
    keys.iter().find_map(|k| r[*k].as_str()).unwrap_or("")
}

/// Задачи деплоя пайплайна по порядку этапов. `rows` вместе с повторёнными: по ним виден порядок этапов.
pub fn deploy_jobs(rows: &[Value], is: &IsDeploy) -> Vec<DeployJob> {
    // повтор получает новый номер, поэтому порядок этапа задаёт самая первая его задача
    let mut order = HashMap::<&str, i64>::new();
    let mut last = IndexMap::<&str, &Value>::new();
    for r in rows {
        let at = order.entry(text(r, "stage")).or_insert(i64::MAX);
        *at = id(r).min(*at);
        let name = text(r, "name");
        if last.get(name).is_none_or(|x| id(r) > id(x)) {
            last.insert(name, r);
        }
    }
    let rank = |r: &Value| order[text(r, "stage")];
    let mut now: Vec<&Value> = last.into_values().collect();
    now.sort_by_key(|r| (rank(r), id(r)));
    now.iter()
        .filter(|r| !yes(r, "bridge") && is.test(text(r, "name"), text(r, "stage")))
        .map(|r| {
            let status = text(r, "status");
            let before = || now.iter().filter(|x| rank(x) < rank(r));
            // skipped не мешает: так GitLab отмечает и задачи «только при падении», когда всё прошло
            let bad = before().find(|x| {
                let s = text(x, "status");
                (["failed", "canceled"].contains(&s) || PLAY.contains(&s)) && !yes(x, "allow_failure")
            });
            let wait = before().find(|x| text(x, "status") == "created" || active(text(x, "status")));
            let why = if active(status) {
                "Уже выполняется".into()
            } else if let Some(x) = bad {
                format!("Не пройдено: {}", text(x, "name"))
            } else if let Some(x) = wait {
                format!("Ещё не пройдено: {}", text(x, "name"))
            } else if PLAY.contains(&status) || RETRY.contains(&status) {
                String::new()
            } else {
                "Предыдущие этапы не пройдены".into()
            };
            DeployJob {
                id: id(r),
                name: text(r, "name").into(),
                stage: text(r, "stage").into(),
                status: status.into(),
                at: first(r, &["finished_at", "started_at", "created_at"]).into(),
                start: text(r, "started_at").into(),
                ready: why.is_empty(),
                why,
                stuck: bad.map(|x| Stuck { name: text(x, "name").into(), status: text(x, "status").into() }),
                after: now
                    .iter()
                    .filter(|x| id(x) != id(r) && rank(x) >= rank(r) && ["created", "skipped"].contains(&text(x, "status")))
                    .map(|x| text(x, "name").into())
                    .collect(),
            }
        })
        .collect()
}

pub fn brief(p: &Value) -> Brief {
    Brief { id: id(p), status: text(p, "status").into(), url: text(p, "web_url").into() }
}
pub fn title(rows: &[Value]) -> &str {
    rows.first().and_then(|r| r["commit"]["title"].as_str()).unwrap_or("")
}
pub async fn own_jobs(c: &Client, gid: i64, pipeline: i64) -> Result<Vec<Value>> {
    c.all(&format!("/projects/{gid}/pipelines/{pipeline}/jobs?include_retried=true")).await
}
/// Задачи, запускающие другие пайплайны: сами они не деплой, но могут держать его или сработать следом.
pub async fn bridges_of(c: &Client, gid: i64, pipeline: i64) -> Result<Vec<Value>> {
    match c.all(&format!("/projects/{gid}/pipelines/{pipeline}/bridges")).await {
        Ok(mut rows) => {
            rows.iter_mut().for_each(|r| r["bridge"] = json!(true));
            Ok(rows)
        }
        Err(e) if matches!(e.status, Some(403 | 404)) => Ok(vec![]),
        Err(e) => Err(e),
    }
}
/// Полная картина пайплайна: нужна перед запуском.
async fn jobs_of(c: &Client, gid: i64, pipeline: i64) -> Result<Vec<Value>> {
    let (mut own, bridges) = try_join!(own_jobs(c, gid, pipeline), bridges_of(c, gid, pipeline))?;
    own.extend(bridges);
    Ok(own)
}

/// Законченный пайплайн, прочитанный раньше
struct Seen {
    at: String,
    title: String,
    rows: Vec<Value>,
}
thread_local! {
    /// Законченный пайплайн не меняется, пока не изменится его updated_at, поэтому при обновлении списка его не перечитываем.
    /// Перед самим запуском состояние всегда читается заново.
    static CACHE: RefCell<IndexMap<String, Rc<Seen>>> = RefCell::default();
}

struct Read {
    pipeline: Pipeline,
    jobs: Jobs,
}
impl Read {
    fn usable(&self) -> bool {
        self.jobs.iter().any(|j| j.ready || active(&j.status))
    }
}

async fn read(c: &Client, gid: i64, p: &Value, is: &IsDeploy) -> Result<Read> {
    let key = format!("{} {gid} {}", c.url, id(p));
    let (status, updated) = (text(p, "status"), text(p, "updated_at"));
    let at = format!("{status} {updated}");
    let hit = CACHE.with_borrow(|m| m.get(&key).filter(|h| h.at == at).cloned());
    let hit = match hit {
        Some(hit) => hit,
        None => {
            let rows = own_jobs(c, gid, id(p)).await?;
            const KEEP: [&str; 8] =
                ["id", "name", "stage", "status", "allow_failure", "finished_at", "started_at", "created_at"];
            let slim = |r: &Value| Value::Object(KEEP.iter().map(|k| (k.to_string(), r[*k].clone())).collect());
            let hit = Rc::new(Seen { at, title: title(&rows).into(), rows: rows.iter().map(slim).collect() });
            CACHE.with_borrow_mut(|m| {
                m.shift_remove(&key);
                if !updated.is_empty() && !active(status) && status != "created" {
                    m.insert(key, hit.clone());
                }
                if m.len() > 2000 {
                    m.shift_remove_index(0);
                }
            });
            hit
        }
    };
    Ok(Read {
        pipeline: Pipeline {
            brief: brief(p),
            sha: short(text(p, "sha")),
            title: hit.title.clone(),
        },
        jobs: Rc::new(deploy_jobs(&hit.rows, is)),
    })
}

/// По имени ветки GitLab отдаёт и пайплайны её merge request, а там другой код: оставляем только саму ветку.
async fn of_ref(c: &Client, gid: i64, name: &str, query: &str) -> Result<Vec<Value>> {
    let mut rows = c.list(&format!("/projects/{gid}/pipelines?ref={}&{query}", encode(name))).await?;
    rows.retain(|p| p["ref"] == name);
    Ok(rows)
}
pub async fn newest_of(c: &Client, gid: i64, name: &str) -> Result<Option<Value>> {
    Ok(of_ref(c, gid, name, "scope=branches&per_page=20").await?.into_iter().next())
}

pub async fn load_branch(c: &Client, gid: i64, kind: &str, newest: &Value, is: &IsDeploy) -> Result<Branch> {
    let name = text(newest, "ref");
    let mut got = read(c, gid, newest, is).await?;
    // последний не дошёл до деплоя: берём ближайший прежний, у которого этапы пройдены
    if !got.usable() {
        let rows = of_ref(c, gid, name, "per_page=50").await?;
        // прошёл целиком и без деплоя: скорее всего, его нет и в прежних, далеко не ищем
        let near = text(newest, "status") == "success" && got.jobs.is_empty();
        // ночные запуски по расписанию часто без деплоя: они не должны заслонить обычный пайплайн
        let older = rows.iter().filter(|p| id(p) < id(newest) && !(near && text(p, "source") == "schedule"));
        for p in older.take(if near { 2 } else { 5 }) {
            let older = read(c, gid, p, is).await?;
            // идущий деплой тоже останавливает поиск: иначе предложили бы код ещё старше
            if older.usable() {
                got = older;
                break;
            }
        }
    }
    Ok(Branch { kind: kind.into(), name: name.into(), newest: brief(newest), pipeline: got.pipeline, jobs: got.jobs })
}

async fn load_service(c: &Client, e: &Entity, is: &IsDeploy) -> Result<Service> {
    // scope=branches отдаёт по одному последнему пайплайну на каждую существующую ветку
    let mut list = c.list(&format!("/projects/{}/pipelines?scope=branches&per_page=100", e.gid)).await?;
    list.sort_by_key(|p| Reverse(id(p)));
    // давно не запускавшиеся master и develop могли не попасть в первую сотню
    let find = async |names: &[&str]| -> Result<Option<Value>> {
        let hit = list.iter().find(|p| names.contains(&text(p, "ref"))).cloned();
        if hit.is_some() || list.len() < 100 {
            return Ok(hit);
        }
        for n in names {
            if let Some(p) = newest_of(c, e.gid, n).await? {
                return Ok(Some(p));
            }
        }
        Ok(None)
    };
    let (main, dev) = try_join!(find(MAIN), find(DEV))?;
    let feature = list.iter().find(|p| !MAIN.contains(&text(p, "ref")) && !DEV.contains(&text(p, "ref"))).cloned();
    let top = [("main", main), ("dev", dev), ("feature", feature)];
    let load = top.iter().filter_map(|(kind, p)| Some(load_branch(c, e.gid, kind, p.as_ref()?, is)));
    let branches = try_join_all(load).await?.into_iter().map(|b| Rc::new(RefCell::new(b))).collect();
    Ok(Service { id: e.path.clone(), gid: e.gid, branches: RefCell::new(branches), error: None })
}

type Reading = Shared<LocalBoxFuture<'static, Result<Rc<Service>>>>;
/// Что читается прямо сейчас: две вкладки делят одно чтение.
pub type InProgress = Rc<RefCell<HashMap<String, Reading>>>;

/// Убирает своё чтение из общего списка, даже если ждать его перестали
struct Forget<'a>(&'a InProgress, &'a str, &'a Reading);
impl Drop for Forget<'_> {
    fn drop(&mut self) {
        let mut list = self.0.borrow_mut();
        if list.get(self.1).is_some_and(|p| p.ptr_eq(self.2)) {
            list.remove(self.1);
        }
    }
}

/// `on_service` получает сервисы по мере чтения, не дожидаясь остальных.
/// `stopped`: ответ больше никому не нужен. Начатое дочитываем: его может ждать другая вкладка.
pub async fn load_deploys(
    c: &Rc<Client>,
    entities: &[Entity],
    is: &IsDeploy,
    on_service: impl Fn(&Rc<Service>, usize) -> Result<()>,
    reading: &InProgress,
    stopped: impl Fn() -> bool,
) -> Result<Vec<Rc<Service>>> {
    let out = RefCell::new(vec![]);
    let projects: Vec<&Entity> = entities.iter().filter(|e| e.t == Kind::Project && e.gid != 0).collect();
    let total = projects.len();
    let read = |e: &Entity| -> Reading {
        let (c, e, is) = (c.clone(), e.clone(), is.clone());
        // отдельной задачей: чтение доходит до конца, даже если первая вкладка закрылась
        let task = tokio::task::spawn_local(async move {
            match load_service(&c, &e, &is).await {
                Ok(s) => Ok(Rc::new(s)),
                Err(err) if err.status == Some(401) => Err(err),
                Err(err) => {
                    let denied = matches!(err.status, Some(403 | 404));
                    let error = if denied { "Пайплайны недоступны".into() } else { err.message };
                    Ok(Rc::new(Service { id: e.path, gid: e.gid, branches: RefCell::default(), error: Some(error) }))
                }
            }
        });
        async move { task.await.unwrap_or_else(|_| Err(Error::own("Чтение прервано."))) }.boxed_local().shared()
    };
    pool(projects, 8, async |e: &Entity| {
        if stopped() {
            return Ok(());
        }
        let p = reading.borrow_mut().entry(e.path.clone()).or_insert_with(|| read(e)).clone();
        let _forget = Forget(reading, &e.path, &p);
        let s = p.clone().await?;
        out.borrow_mut().push(s.clone());
        on_service(&s, total)
    })
    .await?;
    let mut out = out.into_inner();
    out.sort_by(|a, b| compare(&a.id, &b.id));
    Ok(out)
}

/// Перечитывает состояние показанных пайплайнов, не переходя на более новые. `only`: только эти ветки.
pub async fn refresh_service(c: &Client, s: &Service, is: &IsDeploy, only: Option<&Vec<String>>) -> Result<()> {
    let mut list = s.list();
    list.retain(|b| only.is_none_or(|x| x.contains(&b.borrow().name)));
    let all = list.iter().map(async |b| reread(c, s.gid, b, is).await.map(drop));
    join_all(all).await.into_iter().collect()
}

/// Фоновое обновление: читает только ветки, где деплой идёт прямо сейчас, и без задач других пайплайнов.
/// Ветки из `skip` не трогает: за ними уже следит сборка.
pub async fn refresh_active(c: &Client, s: &Service, is: &IsDeploy, skip: impl Fn(&str) -> bool) -> Result<()> {
    let mut list = s.list();
    list.retain(|b| !skip(&b.borrow().name) && b.borrow().jobs.iter().any(|j| active(&j.status)));
    let all = list.iter().map(async |b| {
        let (was, pipeline) = (b.borrow().jobs.clone(), b.borrow().pipeline.brief.id);
        let jobs = deploy_jobs(&own_jobs(c, s.gid, pipeline).await?, is);
        // пока читали, запуск мог записать более новое состояние
        if Rc::ptr_eq(&b.borrow().jobs, &was) {
            b.borrow_mut().jobs = Rc::new(jobs);
        }
        Ok(())
    });
    join_all(all).await.into_iter().collect()
}

async fn reread(c: &Client, gid: i64, b: &BranchRef, is: &IsDeploy) -> Result<Jobs> {
    let pipeline = b.borrow().pipeline.brief.id;
    let jobs = Rc::new(deploy_jobs(&jobs_of(c, gid, pipeline).await?, is));
    b.borrow_mut().jobs = jobs.clone();
    Ok(jobs)
}

pub fn explain_run(e: &Error) -> String {
    if !e.message.starts_with("Нет прав:") {
        return e.message.clone();
    }
    let answer = e.message.find(" Ответ GitLab: ").map_or("", |at| &e.message[at..]);
    format!(
        "GitLab не разрешил запуск. Возможно, у вас нет прав на эту ветку или окружение, или в проекте запрещён повтор устаревшего деплоя.{answer}"
    )
}

/// `Ok(())`, если задача запущена. Ошибка несёт только текст для пользователя.
async fn run_one(c: &Client, s: &Service, q: &DeployRequest, is: &IsDeploy) -> Result<()> {
    let no = |m: &str| Err(Error::own(m));
    let Some(b) = s.list().into_iter().find(|b| b.borrow().jobs.iter().any(|j| j.id == q.job)) else {
        return no("Задача уже не та, что на экране. Обновите список.");
    };
    let name = b.borrow().name.clone();
    let newest = newest_of(c, s.gid, &name).await?.map(|p| id(&p));
    if newest != Some(b.borrow().newest.id) || newest != Some(q.newest) {
        return no("В ветке появился более новый пайплайн. Обновите список.");
    }
    let jobs = reread(c, s.gid, &b, is).await?;
    let Some(job) = jobs.iter().find(|j| j.id == q.job && j.status == q.status) else {
        return no("Задачу уже запустил кто-то другой, или её состояние изменилось.");
    };
    if !job.ready {
        return Err(Error::own(format!("{}.", job.why)));
    }
    let act = if PLAY.contains(&job.status.as_str()) { "play" } else { "retry" };
    let run = c.call(Method::POST, &format!("/projects/{}/jobs/{}/{act}", s.gid, job.id), None).await;
    let error = run.as_ref().err().map(explain_run);
    // ответа нет: задача могла запуститься, поэтому смотрим, что с ней стало
    if let (Err(e), Some(why)) = (&run, &error)
        && !e.refused(300)
    {
        let now = reread(c, s.gid, &b, is).await;
        let started = now.is_ok_and(|now| {
            now.iter().find(|j| j.name == job.name).is_some_and(|x| x.id != job.id || active(&x.status))
        });
        return if started {
            Ok(())
        } else {
            Err(Error::own(format!("{why} Задача могла запуститься: проверьте её в GitLab, прежде чем повторять.")))
        };
    }
    let _ = reread(c, s.gid, &b, is).await;
    error.map_or(Ok(()), |e| Err(Error::own(e)))
}

/// Запускает только выбранные задачи. Внутри сервиса строго по порядку, сервисы параллельно.
pub async fn run_deploys(c: &Client, services: &[Rc<Service>], list: &[DeployRequest], is: &IsDeploy) -> Vec<DeployResult> {
    let mut by = IndexMap::<&str, Vec<&DeployRequest>>::new();
    for q in list {
        by.entry(&q.service).or_default().push(q);
    }
    let results = RefCell::new(vec![]);
    crate::util::each(by, 6, async |(name, list)| {
        let s = services.iter().find(|s| s.id == name);
        for q in list {
            let error = match s {
                Some(s) => run_one(c, s, q, is).await.err().map(|e| e.message),
                None => Some("Сервис не найден. Обновите список.".into()),
            };
            results.borrow_mut().push(DeployResult { request: q.clone(), ok: error.is_none(), error });
        }
    })
    .await;
    results.into_inner()
}
