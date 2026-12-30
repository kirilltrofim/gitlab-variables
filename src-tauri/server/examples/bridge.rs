//! Мост для сверки с версией на Node: тесты из `test/` вызывают через него функции этого сервера.
//! По строке JSON на вызов и на ответ. Настройки сервер спрашивает у теста встречным вызовом.
use futures_util::future::{FutureExt, LocalBoxFuture};
use gitlab_variables_server::{
    apply::apply,
    build::{Build, Builds, key, run_builds, step_build, tip_of},
    cert::{create_pfx, parse_request},
    deploy::{IsDeploy, Service, deploy_jobs, load_deploys, refresh_active, refresh_service, run_deploys},
    env::{get_env, set_env},
    gitlab::{Client, Config, connections, load_all},
    server::{Options, Server, Store, start},
    types::{Entity, Error, Item, Result},
    usage::hits,
    util::compare,
};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::{cell::RefCell, collections::HashMap, io::Write, rc::Rc, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::oneshot,
    task::LocalSet,
};

fn say(x: Value) {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{x}").and_then(|_| out.flush()).expect("тест закрылся");
}
fn arg<T: DeserializeOwned>(v: &Value, k: &str) -> T {
    serde_json::from_value(v[k].clone()).unwrap_or_else(|e| panic!("{k}: {e}"))
}

#[derive(Default)]
struct Bridge {
    http: RefCell<Option<reqwest::Client>>,
    clients: RefCell<HashMap<i64, Rc<Client>>>,
    servers: RefCell<HashMap<i64, Server>>,
    asked: RefCell<HashMap<u64, oneshot::Sender<Value>>>,
    next: RefCell<u64>,
}

/// Настройки хранит тест
struct Remote(Rc<Bridge>, i64);
impl Remote {
    async fn ask(&self, what: &str, args: Value) -> Result<Value> {
        let (tx, rx) = oneshot::channel();
        let n = {
            let mut n = self.0.next.borrow_mut();
            *n += 1;
            *n
        };
        self.0.asked.borrow_mut().insert(n, tx);
        say(json!({ "ask": n, "server": self.1, "what": what, "args": args }));
        rx.await.map_err(|_| Error::own("тест закрылся"))
    }
}
impl Store for Remote {
    fn load(&self) -> LocalBoxFuture<'_, Result<Config>> {
        async {
            let v = self.ask("config", json!({})).await?;
            let get = |k: &str| v[k].as_str().unwrap_or("").to_string();
            Ok(Config { url: get("url"), token: get("token"), deploy_jobs: get("deployJobs") })
        }
        .boxed_local()
    }
    fn save(&self, url: Option<String>, token: String) -> LocalBoxFuture<'_, Result<()>> {
        async move {
            let mut v = json!({ "GITLAB_TOKEN": token });
            if let Some(url) = url {
                v["GITLAB_URL"] = json!(url);
            }
            self.ask("save", v).await.map(drop)
        }
        .boxed_local()
    }
}

async fn call(b: Rc<Bridge>, what: &str, v: &Value) -> Result<Value> {
    let client = || b.clients.borrow()[&arg::<i64>(v, "client")].clone();
    let http = || b.http.borrow().clone().expect("сначала proxy");
    let is = || IsDeploy::new(v["deploy"].as_str().unwrap_or(""));
    Ok(match what {
        "proxy" => {
            let proxy = reqwest::Proxy::http(arg::<String>(v, "url")).expect("адрес посредника");
            *b.http.borrow_mut() = Some(connections().proxy(proxy).build().expect("соединения"));
            Value::Null
        }
        "client" => {
            let c = Client::new(http(), &arg::<String>(v, "url"), &arg::<String>(v, "token"), arg(v, "limit"));
            c.timeout.set(Duration::from_millis(arg(v, "timeout")));
            c.patience.set(arg(v, "patience"));
            b.clients.borrow_mut().insert(arg(v, "client"), c);
            Value::Null
        }
        "call" => {
            let method = arg::<String>(v, "method").parse().expect("метод");
            client().call(method, &arg::<String>(v, "path"), v.get("body").cloned()).await?.0
        }
        "loadAll" => json!(load_all(&client(), |_, _| {}).await?),
        "apply" => json!(apply(&client(), &arg::<Vec<Entity>>(v, "entities"), &arg::<Vec<Item>>(v, "items")).await),
        "matcher" => is().map(|_| Value::Null)?,
        "isDeploy" => json!(is()?.test(&arg::<String>(v, "name"), &arg::<String>(v, "stage"))),
        "deployJobs" => json!(deploy_jobs(&arg::<Vec<Value>>(v, "rows"), &is()?)),
        "loadDeploys" => {
            let entities: Vec<Entity> = arg(v, "entities");
            json!(load_deploys(&client(), &entities, &is()?, |_, _| Ok(()), &Default::default(), || false).await?)
        }
        "refreshService" => {
            let s: Service = arg(v, "service");
            refresh_service(&client(), &s, &is()?, arg::<Option<Vec<String>>>(v, "refs").as_ref()).await?;
            json!(s)
        }
        "refreshActive" => {
            let (s, skip): (Service, Vec<String>) = (arg(v, "service"), arg(v, "skip"));
            refresh_active(&client(), &s, &is()?, |name| skip.iter().any(|x| x == name)).await?;
            json!(s)
        }
        "runDeploys" => {
            let services: Vec<Rc<Service>> = arg(v, "services");
            let results = run_deploys(&client(), &services, &arg::<Vec<_>>(v, "list"), &is()?).await;
            json!({ "results": results, "services": services })
        }
        "tipOf" => json!(tip_of(&client(), arg(v, "gid"), &arg::<String>(v, "ref")).await?),
        "runBuilds" => {
            let builds: Builds = arg(v, "builds");
            let results = run_builds(&client(), &arg::<Vec<_>>(v, "services"), &arg::<Vec<_>>(v, "list"), &builds).await;
            json!({ "results": results, "builds": builds })
        }
        "stepBuild" => {
            let (build, may): (Rc<RefCell<Build>>, bool) = (arg(v, "build"), arg(v, "may"));
            let branch = step_build(&client(), &build, &is()?, || may).await;
            json!({ "branch": branch, "build": build })
        }
        "buildKey" => json!(key(&arg::<String>(v, "service"), &arg::<String>(v, "ref"))),
        "hits" => json!(hits(&arg::<Vec<Value>>(v, "rows"), &arg::<String>(v, "key"), &arg::<String>(v, "web"))),
        "sort" => {
            let mut list: Vec<String> = arg(v, "list");
            list.sort_by(|a, b| compare(a, b));
            json!(list)
        }
        "parseRequest" => parse_request(&v["x"]).map(|_| v["x"].clone())?,
        "createPfx" => create_pfx(&parse_request(&v["x"])?)?,
        "setEnv" => {
            let values: indexmap::IndexMap<String, String> = arg(v, "values");
            let list: Vec<(&str, &str)> = values.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
            json!(set_env(&arg::<String>(v, "text"), &list))
        }
        "getEnv" => json!(get_env(&arg::<String>(v, "text"), &arg::<String>(v, "key"))),
        "start" => {
            let id: i64 = arg(v, "server");
            let every = Duration::from_millis(arg(v, "every"));
            let key = v["key"].as_str().map(String::from);
            let notify = Rc::new(move |title: &str, text: &str| say(json!({ "event": [title, text], "server": id })));
            let notify = (v["notify"] == true).then_some(notify as gitlab_variables_server::server::Notify);
            let store = Rc::new(Remote(b.clone(), id));
            let options = Options { port: arg(v, "port"), every, http: http(), key, notify };
            let s = start(store, options).await.map_err(|e| Error::own(e.to_string()))?;
            let port = s.address.port();
            b.servers.borrow_mut().insert(id, s);
            json!(port)
        }
        "working" => json!(b.servers.borrow()[&arg::<i64>(v, "server")].working()),
        "close" => {
            if let Some(s) = b.servers.borrow_mut().remove(&arg::<i64>(v, "server")) {
                s.close();
            }
            Value::Null
        }
        x => panic!("неизвестный вызов {x}"),
    })
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    LocalSet::new()
        .run_until(async {
            let b = Rc::new(Bridge::default());
            let mut tasks = tokio::task::JoinSet::new();
            let mut lines = BufReader::new(tokio::io::stdin()).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let v: Value = serde_json::from_str(&line).expect("строка JSON");
                if let Some(n) = v["answer"].as_u64() {
                    if let Some(tx) = b.asked.borrow_mut().remove(&n) {
                        let _ = tx.send(v["value"].clone());
                    }
                    continue;
                }
                let b = b.clone();
                tasks.spawn_local(async move {
                    let done = call(b, v["do"].as_str().unwrap_or(""), &v["args"]).await;
                    say(match done {
                        Ok(x) => json!({ "id": v["id"], "value": x }),
                        Err(e) => json!({ "id": v["id"], "error": e.message, "status": e.status }),
                    });
                });
                while tasks.try_join_next().is_some() {}
            }
            // ввод мог закрыться раньше, чем готов ответ на последнюю строку. Долго не ждём: тест мог и закончиться
            let _ = tokio::time::timeout(std::time::Duration::from_secs(5), async { while tasks.join_next().await.is_some() {} }).await;
        })
        .await;
}
