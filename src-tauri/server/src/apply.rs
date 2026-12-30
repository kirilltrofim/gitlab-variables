use crate::gitlab::{Client, list_vars, vars_path};
use crate::types::{Entity, Error, Item, ItemResult, Kind, Need, Result, Variable, slot};
use crate::util::{each, encode};
use indexmap::{IndexMap, IndexSet};
use reqwest::Method;
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    rc::Rc,
};

type Slots = HashMap<String, Variable>;

const NO_SCOPES: &str = "GitLab не сохранил окружение: у групп оно доступно только в Premium и Ultimate.";
const BUSY: &str = "Место занято другой переменной. Сначала примените правку, которая его освобождает.";
const GONE: &str = "Пока вы правили, переменную удалили в GitLab.";
const KEPT: &str = "Не удалено: другая правка не прошла, поэтому прежние значения оставлены.";

/// Место и ключ у сравниваемых переменных уже совпадают; значения скрытых неизвестны.
fn same(a: &Variable, b: &Variable) -> bool {
    ((a.hidden && b.hidden) || a.value == b.value)
        && (&a.env, a.mask, a.prot, a.hidden, a.kind, a.raw, &a.desc)
            == (&b.env, b.mask, b.prot, b.hidden, b.kind, b.raw, &b.desc)
}

fn body(v: &Variable) -> Value {
    json!({
        "value": v.value,
        "environment_scope": v.env,
        "masked": v.mask,
        "protected": v.prot,
        "raw": v.raw,
        "variable_type": v.kind,
        "description": v.desc,
    })
}

/// Запись в один проект или группу. После неясного ответа перечитывает GitLab, а не гадает, дошла ли она.
struct Writer<'a> {
    c: &'a Client,
    entity: &'a Entity,
}

impl Writer<'_> {
    fn one(&self, v: &Variable) -> String {
        format!("{}/{}?filter[environment_scope]={}", vars_path(self.entity), encode(&v.key), encode(&v.env))
    }

    async fn read(&self) -> Result<Slots> {
        Ok(list_vars(self.c, self.entity).await?.into_iter().map(|v| (v.slot(), v)).collect())
    }

    async fn attempt(&self, method: Method, path: &str, body: Option<Value>, done: impl Fn(&Slots) -> bool) -> Result<()> {
        let Err(e) = self.c.call(method, path, body).await else { return Ok(()) };
        // 4xx значит «GitLab отказал, ничего не изменилось»; 404 при удалении может значить «уже удалено»
        if e.refused(400) && e.status != Some(404) {
            return Err(e);
        }
        match self.read().await {
            Ok(now) if done(&now) => Ok(()),
            _ => Err(e),
        }
    }

    async fn remove(&self, v: &Variable) -> Result<()> {
        self.attempt(Method::DELETE, &self.one(v), None, |now| !now.contains_key(&v.slot())).await
    }

    /// Если переменной группы с таким окружением уже нет, GitLab молча изменит другую с тем же ключом.
    async fn present(&self, v: &Variable) -> Result<()> {
        if self.entity.t == Kind::Group && !self.read().await?.contains_key(&v.slot()) {
            return Err(Error::own(GONE));
        }
        Ok(())
    }

    async fn update(&self, v: &Variable) -> Result<()> {
        self.present(v).await?;
        let done = |now: &Slots| now.get(&v.slot()).is_some_and(|n| same(n, v));
        self.attempt(Method::PUT, &self.one(v), Some(body(v)), done).await
    }

    /// `known` это то, что было в GitLab до создания: чужое при уборке не трогаем.
    async fn create(&self, v: &Variable, known: &RefCell<Slots>) -> Result<()> {
        let mut post = body(v);
        post["key"] = json!(v.key);
        if v.hidden {
            post["masked_and_hidden"] = json!(true);
        }
        let cause = match self.c.call(Method::POST, &vars_path(self.entity), Some(post)).await {
            Ok((data, _)) if data["environment_scope"] == v.env.as_str() => {
                known.borrow_mut().insert(v.slot(), v.clone());
                return Ok(());
            }
            Ok(_) => Error::own(NO_SCOPES),
            Err(e) if e.refused(400) => return Err(e),
            Err(e) => e,
        };
        let Ok(now) = self.read().await else {
            return Err(Error::own(format!(
                "{} Неизвестно, создалась ли переменная: проверьте её в GitLab.",
                cause.message
            )));
        };
        if now.get(&v.slot()).is_some_and(|got| same(got, v)) {
            known.borrow_mut().insert(v.slot(), v.clone());
            return Ok(());
        }
        // GitLab без Premium молча отбрасывает окружение у групп: значение ушло бы во все окружения
        let stray = Variable { env: "*".into(), ..v.clone() };
        let new = !known.borrow().contains_key(&stray.slot());
        if v.env != "*" && new && now.get(&stray.slot()).is_some_and(|found| same(found, &stray)) {
            if self.remove(&stray).await.is_err() && self.remove(&stray).await.is_err() {
                return Err(Error::own(format!(
                    "GitLab сохранил {} для всех окружений вместо {}, и убрать её не получилось. Удалите её в GitLab вручную.",
                    v.key, v.env
                )));
            }
            return Err(Error::own(NO_SCOPES));
        }
        Err(cause)
    }

    /// Признак «скрыта» ставится только при создании, поэтому переменную приходится пересоздать.
    async fn hide(&self, old: &Variable, v: &Variable, known: &RefCell<Slots>) -> Result<()> {
        // без Premium группа не примет окружение, и вернуть удалённую было бы нельзя
        if self.entity.t == Kind::Group && v.env != "*" {
            return Err(Error::own(
                "Чтобы скрыть переменную группы с отдельным окружением, сначала удалите её и примените, затем создайте скрытую. Значение сохраните заранее.",
            ));
        }
        self.c.blocked(429)?;
        let _hold = self.c.hold();
        self.remove(old).await?;
        known.borrow_mut().remove(&old.slot());
        let Err(e) = self.create(v, known).await else { return Ok(()) };
        let there = self.read().await.is_ok_and(|now| now.contains_key(&old.slot()));
        if !there && self.create(old, known).await.is_err() {
            return Err(Error::own(format!(
                "{} Прежнюю переменную вернуть не удалось. Её значение осталось в черновике: не закрывайте страницу и примените ещё раз.",
                e.message
            )));
        }
        Err(e)
    }

    /// Пустое значение значит «оставить прежнее»: само оно нам неизвестно.
    async fn update_hidden(&self, old: &Variable, v: &Variable) -> Result<()> {
        self.present(old).await?;
        if old.env != v.env {
            // сначала только окружение: без Premium GitLab его отбросит, и новое значение ушло бы не туда
            let scope = json!({ "environment_scope": v.env });
            self.attempt(Method::PUT, &self.one(old), Some(scope), |now| now.contains_key(&v.slot())).await?;
            let now = self.read().await?;
            if !now.contains_key(&v.slot()) || now.contains_key(&old.slot()) {
                return Err(Error::own(NO_SCOPES));
            }
        }
        let mut rest = body(v);
        let fields = rest.as_object_mut().expect("это объект");
        fields.remove("environment_scope");
        if v.value.is_empty() {
            fields.remove("value");
        }
        self.c.call(Method::PUT, &self.one(v), Some(rest)).await.map(drop)
    }
}

/// Родительские группы от ближней к дальней
fn parents(path: &str) -> Vec<&str> {
    path.rmatch_indices('/').map(|(at, _)| &path[..at]).collect()
}

/// Правка, прошедшая проверку: её можно записывать
struct Job<'a> {
    i: usize,
    w: Rc<Writer<'a>>,
    fresh: Rc<RefCell<Slots>>,
}

struct Apply<'a> {
    c: &'a Client,
    items: &'a [Item],
    by_path: HashMap<&'a str, &'a Entity>,
    results: RefCell<Vec<Option<ItemResult>>>,
    /// Скрытые значения, записанные прямо сейчас: прочитать их обратно нельзя.
    written: RefCell<HashMap<String, String>>,
    /// Какие правки записывают это значение
    writers: HashMap<&'a str, Vec<usize>>,
}

fn place(v: &Variable) -> String {
    format!("{}\n{}", v.e, v.slot())
}

/// Группирует по ключу, сохраняя порядок
fn group<K: std::hash::Hash + Eq, T>(list: impl IntoIterator<Item = T>, key: impl Fn(&T) -> K) -> IndexMap<K, Vec<T>> {
    let mut out = IndexMap::<K, Vec<T>>::new();
    for x in list {
        out.entry(key(&x)).or_default().push(x);
    }
    out
}

impl<'a> Apply<'a> {
    fn at(&self, i: usize) -> &'a Variable {
        let Item { before, after, .. } = &self.items[i];
        after.as_ref().or(before.as_ref()).expect("пустые правки отсеяны до применения")
    }
    fn before(&self, i: usize) -> Option<&'a Variable> {
        self.items[i].before.as_ref()
    }
    fn after(&self, i: usize) -> Option<&'a Variable> {
        self.items[i].after.as_ref()
    }
    fn settled(&self, i: usize) -> bool {
        self.results.borrow()[i].is_some()
    }
    fn any_failed(&self) -> bool {
        self.results.borrow().iter().flatten().any(|r| !r.ok)
    }
    fn fail(&self, i: usize, error: impl Into<String>) {
        self.results.borrow_mut()[i] = Some(ItemResult { ok: false, error: Some(error.into()) });
    }
    fn pass(&self, i: usize) {
        self.results.borrow_mut()[i] = Some(ItemResult { ok: true, error: None });
    }

    /// Создаёт переменную на новом месте
    fn creates(&self, i: usize) -> bool {
        match (self.before(i), self.after(i)) {
            (_, None) => false,
            (None, _) => true,
            (Some(b), Some(a)) => !b.hidden && b.slot() != a.slot(),
        }
    }

    /// Правки, которые записывают в другое место значение, стираемое правкой `i` (например, KEY в KEY_OLD).
    /// Короткие значения вроде true часто совпадают случайно, поэтому их не связываем.
    fn savers(&self, i: usize) -> Vec<usize> {
        let Some(b) = self.before(i) else { return vec![] };
        if b.value.encode_utf16().count() < 8 || self.after(i).is_some_and(|a| a.value == b.value) {
            return vec![];
        }
        let all = self.writers.get(b.value.as_str()).map_or(&[][..], |w| w);
        all.iter().copied().filter(|&k| k != i).collect()
    }
    fn unsaved(&self, i: usize) -> Vec<usize> {
        let written = self.written.borrow();
        let missing = |k: &usize| self.after(*k).is_some_and(|a| !written.contains_key(&place(a)));
        self.savers(i).into_iter().filter(missing).collect()
    }

    /// Значения меняются местами по кругу: первая же запись стёрла бы одно из них.
    fn circular(&self, start: usize) -> bool {
        let mut seen = HashSet::new();
        let mut todo = self.savers(start);
        while let Some(k) = todo.pop() {
            if k == start {
                return true;
            }
            if seen.insert(k) {
                todo.extend(self.savers(k));
            }
        }
        false
    }

    /// Проверяет правки одного места и раскладывает их: что записывать сейчас, что ждёт освобождения места.
    async fn check(&self, path: &'a str, own: Vec<usize>, jobs: &RefCell<Vec<Job<'a>>>, waiting: &RefCell<Vec<usize>>) {
        let fail_all = |error: &str| own.iter().for_each(|&i| self.fail(i, error));
        let Some(entity) = self.by_path.get(path).copied().filter(|e| e.edit) else {
            return fail_all("Нет прав на изменение этого места.");
        };
        let w = Rc::new(Writer { c: self.c, entity });
        let fresh = match w.read().await {
            Ok(x) => Rc::new(RefCell::new(x)),
            Err(e) => return fail_all(&e.message),
        };
        // места, которые освободит другая правка из черновика
        let leaving: HashMap<String, usize> = own
            .iter()
            .filter_map(|&i| {
                let b = self.before(i)?.slot();
                (self.after(i).map(Variable::slot).as_ref() != Some(&b)).then_some((b, i))
            })
            .collect();
        // правки ждут друг друга по кругу: такой обмен без потери значения за один раз не сделать
        let swaps = |i: usize| {
            let follow = |k: usize| self.after(k).and_then(|a| leaving.get(&a.slot()).copied());
            let mut next = follow(i);
            for _ in 0..own.len() {
                match next {
                    Some(k) if k != i => next = follow(k),
                    _ => break,
                }
            }
            next == Some(i)
        };
        for &i in &own {
            let (before, after) = (self.before(i), self.after(i));
            let now = before.and_then(|b| fresh.borrow().get(&b.slot()).cloned());
            if let Some(b) = before {
                match &now {
                    None if after.is_some() => {
                        self.fail(i, GONE);
                        continue;
                    }
                    None => {
                        self.pass(i);
                        continue;
                    }
                    Some(n) if !same(b, n) => {
                        self.fail(i, "Пока вы правили, переменную изменили в GitLab. Сейчас показано новое исходное значение, проверьте и примените ещё раз.");
                        continue;
                    }
                    _ => {}
                }
            }
            if let Some(a) = after {
                if before.is_some_and(|b| b.hidden && b.key != a.key) {
                    self.fail(i, "Скрытую переменную нельзя переименовать.");
                    continue;
                }
                let to = a.slot();
                if fresh.borrow().contains_key(&to) && before.map(Variable::slot).as_ref() != Some(&to) {
                    let drafted = |x: &Item| x.before.as_ref().is_some_and(|b| b.e == path && b.slot() == to);
                    if !leaving.contains_key(&to) {
                        let busy = self.items.iter().any(drafted);
                        self.fail(i, if busy { BUSY } else { "Такая переменная с этим окружением уже появилась в GitLab." });
                    } else if swaps(i) {
                        self.fail(i, "Переменные меняются местами. Сделайте перенос в два шага.");
                    } else {
                        waiting.borrow_mut().push(i);
                    }
                    continue;
                }
            }
            jobs.borrow_mut().push(Job { i, w: w.clone(), fresh: fresh.clone() });
        }
    }

    fn by_place<'j>(&self, t: Kind, list: impl IntoIterator<Item = &'j Job<'a>>) -> Vec<Vec<&'j Job<'a>>>
    where
        'a: 'j,
    {
        let of = list.into_iter().filter(|j| self.by_path.get(self.at(j.i).e.as_str()).is_some_and(|e| e.t == t));
        group(of, |j| self.at(j.i).e.as_str()).into_values().collect()
    }

    /// Пока не все новые значения записаны, удаляем только то, что освобождает им место.
    fn postponed(&self, i: usize, queue: &[usize]) -> bool {
        let gone = self.before(i).expect("удаляем только существующее");
        // переезжающая копия того же значения цела, пока не записана на новое место: ждать её незачем
        let moving = |k: usize| self.before(k).is_some_and(|b| b.value == gone.value);
        if self.unsaved(i).into_iter().any(|k| !self.settled(k) && !moving(k)) {
            return true;
        }
        let frees = queue.iter().any(|&q| self.after(q).is_some_and(|a| a.e == gone.e && a.slot() == gone.slot()));
        let copied = queue
            .iter()
            .any(|&q| self.before(q).is_none() && self.after(q).is_some_and(|a| a.value == gone.value));
        !queue.is_empty() && (!frees || copied)
    }

    async fn write<'j>(
        &self,
        list: Vec<&'j Job<'a>>,
        queue: &[usize],
        removals: &RefCell<Vec<&'j Job<'a>>>,
        waiting: &RefCell<Vec<usize>>,
    ) {
        for j in list {
            let (before, after) = (self.before(j.i), self.after(j.i));
            let Some(after) = after else {
                if self.postponed(j.i, queue) {
                    waiting.borrow_mut().push(j.i);
                } else {
                    removals.borrow_mut().push(j);
                }
                continue;
            };
            let pending = self.unsaved(j.i);
            if pending.iter().any(|&k| self.settled(k)) {
                self.fail(j.i, "Не изменено: прежнее значение не удалось сохранить на новом месте.");
                continue;
            }
            if !pending.is_empty() {
                waiting.borrow_mut().push(j.i);
                continue;
            }
            let moves = before.is_some_and(|b| !b.hidden && b.slot() != after.slot());
            let done = match before {
                Some(b) if b.hidden => j.w.update_hidden(b, after).await,
                Some(b) if !moves && after.hidden => j.w.hide(b, after, &j.fresh).await,
                Some(_) if !moves => j.w.update(after).await,
                _ => j.w.create(after, &j.fresh).await,
            };
            if let Err(e) = done {
                self.fail(j.i, e.message);
                continue;
            }
            self.written.borrow_mut().insert(place(after), after.value.clone());
            if moves {
                removals.borrow_mut().push(j);
            } else {
                self.pass(j.i);
            }
        }
    }

    async fn erase(&self, list: Vec<&Job<'a>>) {
        for j in list {
            // прочитать результаты нужно прямо перед удалением: отказ мог случиться только что
            if self.any_failed() {
                self.fail(j.i, KEPT);
                continue;
            }
            match j.w.remove(self.before(j.i).expect("удаляем только существующее")).await {
                Ok(()) => self.pass(j.i),
                Err(e) => self.fail(j.i, e.message),
            }
        }
    }

    /// Один проход. Правки, чьё место ещё не освободилось, ждут следующего.
    async fn round(&self, ids: &[usize]) -> Vec<usize> {
        let waiting = RefCell::new(vec![]);
        let jobs = RefCell::new(vec![]);
        let places = group(ids.iter().copied(), |&i| self.at(i).e.as_str());
        each(places, 8, async |(path, own)| self.check(path, own, &jobs, &waiting).await).await;

        let jobs = jobs.into_inner();
        let removals = RefCell::new(vec![]);
        let queue = waiting.borrow().clone();
        // сначала всё новое, потом правки, которые стирают прежнее значение
        for first in [true, false] {
            for t in [Kind::Group, Kind::Project] {
                let list = self.by_place(t, jobs.iter().filter(|j| self.creates(j.i) == first));
                each(list, 4, async |list| self.write(list, &queue, &removals, &waiting).await).await;
            }
        }

        let removals = removals.into_inner();
        each(self.by_place(Kind::Group, removals.iter().copied()), 4, async |list| self.erase(list).await).await;
        self.check_needs(&removals.iter().map(|j| j.i).collect::<Vec<_>>()).await;
        let mut allowed: Vec<&Job> = removals.into_iter().filter(|j| !self.settled(j.i)).collect();
        // общую копию убираем раньше копий для окружений: при обрыве у окружения останется его значение
        allowed.sort_by_key(|j| self.at(j.i).env != "*");
        if self.any_failed() {
            allowed.iter().for_each(|j| self.fail(j.i, KEPT));
        } else {
            each(self.by_place(Kind::Project, allowed), 4, async |list| self.erase(list).await).await;
        }
        waiting.into_inner()
    }

    /// Группы от проекта до самой дальней из тех, откуда он должен получить значение
    fn chain(&self, i: usize) -> Vec<&'a str> {
        let mut up = parents(&self.at(i).e);
        let need = self.items[i].need.as_deref().unwrap_or(&[]);
        let top = need.iter().filter_map(|n| up.iter().position(|p| *p == n.e)).max();
        up.truncate(top.map_or(0, |t| t + 1));
        up
    }

    /// Копию в проекте удаляем, только если проект прямо сейчас получит из групп ровно то, что видел пользователь.
    async fn check_needs(&self, ids: &[usize]) {
        let list: Vec<usize> = ids.iter().copied().filter(|&i| self.items[i].need.is_some() && !self.settled(i)).collect();
        let now = RefCell::new(HashMap::<&str, Vec<Variable>>::new());
        let paths: IndexSet<&str> =
            list.iter().flat_map(|&i| [self.at(i).e.as_str()].into_iter().chain(self.chain(i))).collect();
        each(paths, 8, async |path| {
            if let Some(e) = self.by_path.get(path).filter(|e| e.edit)
                && let Ok(l) = list_vars(self.c, e).await
            {
                now.borrow_mut().insert(path, l);
            }
        })
        .await;
        let now = now.into_inner();
        let written = |v: &Variable, value: &str| self.written.borrow().get(&place(v)).is_some_and(|w| w == value);
        let fits = |v: &Variable, n: &Need| {
            (v.prot, v.kind, v.raw, v.hidden) == (n.prot, n.kind, n.raw, n.hidden)
                && if v.hidden { n.value.is_empty() || written(v, &n.value) } else { v.value == n.value }
        };
        for &i in &list {
            let groups = self.chain(i);
            let need = self.items[i].need.as_deref().unwrap_or(&[]);
            let key = &self.at(i).key;
            let have: Vec<&Variable> =
                groups.iter().filter_map(|g| now.get(g)).flatten().filter(|v| v.key == *key).collect();
            let ok = !groups.is_empty()
                && groups.iter().all(|g| now.contains_key(g))
                && have.len() == need.len()
                && have.iter().all(|v| need.iter().any(|n| n.e == v.e && slot(&n.key, &n.env) == v.slot() && fits(v, n)));
            if !ok {
                self.fail(i, "Не удалено: общая переменная в группах сейчас не такая, какой была при подготовке. Если она верна, нажмите «Вернуть» и удалите копию отдельно.");
            }
        }
        // оставшаяся в проекте копия перекрыла бы группу, поэтому копии одного ключа удаляем только все вместе
        let of = |i: usize| (self.at(i).e.as_str(), self.at(i).key.as_str());
        let partial: HashSet<_> = list
            .iter()
            .map(|&i| of(i))
            .filter(|&(e, key)| {
                let gone: Vec<String> =
                    list.iter().filter(|&&k| !self.settled(k) && of(k) == (e, key)).map(|&k| self.at(k).slot()).collect();
                now.get(e).is_none_or(|l| l.iter().any(|v| v.key == key && !gone.contains(&v.slot())))
            })
            .collect();
        for &i in &list {
            if !self.settled(i) && partial.contains(&of(i)) {
                self.fail(i, "Не удалено: в проекте остаётся другая копия этой переменной, и она перекрыла бы общую.");
            }
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Applied {
    pub results: Vec<ItemResult>,
    /// Что реально оказалось в GitLab
    pub fresh: IndexMap<String, Vec<Variable>>,
}

/// Применяет черновик. Общей транзакции в GitLab нет, поэтому правила такие:
/// поверх занятого места не пишем, прежнее удаляем только после записи нового,
/// а если не прошла хоть одна правка, не удаляем ничего.
pub async fn apply(c: &Client, entities: &[Entity], items: &[Item]) -> Applied {
    let mut run = Apply {
        c,
        items,
        by_path: entities.iter().map(|e| (e.path.as_str(), e)).collect(),
        results: RefCell::new(vec![None; items.len()]),
        written: RefCell::default(),
        writers: HashMap::new(),
    };
    let all = 0..items.len();
    for i in all.clone() {
        if let Some(a) = run.after(i)
            && (run.creates(i) || run.before(i).is_none_or(|b| b.value != a.value))
        {
            run.writers.entry(&a.value).or_default().push(i);
        }
    }
    for i in all.clone().filter(|&i| run.after(i).is_some() && run.circular(i)) {
        run.fail(i, "Значения меняются местами. Сделайте это в два шага, чтобы ни одно не потерялось.");
    }
    // копии, которые заменяет общая переменная, удаляются последними, когда группы уже в итоговом виде
    let (copies, rest): (Vec<usize>, Vec<usize>) = all.clone().partition(|&i| items[i].need.is_some());
    let rest = rest.into_iter().filter(|&i| !run.settled(i)).collect();
    for mut left in [rest, copies] {
        while !left.is_empty() {
            let next = run.round(&left).await;
            if next.len() == left.len() {
                for i in next {
                    run.fail(i, if items[i].after.is_some() { BUSY } else { "Не удалено: новые значения ещё не записаны." });
                }
                break;
            }
            left = next;
        }
    }

    let fresh = RefCell::new(IndexMap::new());
    let touched: IndexSet<&str> = all.map(|i| run.at(i).e.as_str()).collect();
    each(touched, 8, async |path| {
        if let Some(e) = run.by_path.get(path).filter(|e| e.edit)
            && let Ok(list) = list_vars(c, e).await
        {
            fresh.borrow_mut().insert(path.to_string(), list);
        }
    })
    .await;
    let skipped = ItemResult { ok: false, error: Some("Правка не выполнена.".into()) };
    let results = run.results.into_inner().into_iter().map(|r| r.unwrap_or_else(|| skipped.clone())).collect();
    Applied { results, fresh: fresh.into_inner() }
}
