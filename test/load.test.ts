// Нагрузка на GitLab: очередь, паузы, фоновый опрос и чтение по частям
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { loadDeploys, matcher, refreshActive } from "../server/deploy.ts";
import { loadAll, makeClient, pool } from "../server/gitlab.ts";
import { start } from "../server/index.ts";
import type { Entity } from "../server/types.ts";
import { fakeGitLab, type Pipeline, type Place } from "./fake-gitlab.ts";

const open: { close: () => void }[] = [];
after(() => open.forEach((x) => x.close()));
const is = matcher();
const pipe = (id: number, ref: string, deploy: string): Pipeline => ({
  id,
  ref,
  status: "success",
  jobs: ["success", "success", deploy].map((status, i) => ({
    id: id * 10 + i,
    name: ["build", "test", "deploy"][i],
    stage: ["build", "test", "deploy"][i],
    status,
  })),
});

type Answer = { code?: number; headers?: Record<string, string>; ms?: number; body?: string };
/** Простой сервер: `answer` получает номер и адрес запроса */
async function plain(answer: (n: number, url: string) => Answer, timeout?: number) {
  const at: number[] = [];
  let now = 0,
    most = 0;
  const server = createServer(async (req, res) => {
    at.push(Date.now());
    most = Math.max(most, ++now);
    const { code = 200, headers = {}, ms = 0, body = "[]" } = answer(at.length, req.url!);
    await new Promise((ok) => setTimeout(ok, ms));
    now--;
    res.writeHead(code, headers).end(body);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  open.push({ close: () => (server.closeAllConnections(), server.close()) });
  const c = makeClient({ url: `http://127.0.0.1:${(server.address() as any).port}`, token: "x" }, undefined, timeout);
  return { c, at, most: () => most };
}

/** Считает чтения GitLab по адресам */
function spy(url: string) {
  const real = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (...a) => {
    if (String(a[0]).startsWith(url)) seen.push(String(a[0]).slice(url.length + "/api/v4".length));
    return real(...a);
  };
  open.push({ close: () => (globalThis.fetch = real) });
  return { take: () => seen.splice(0), stop: () => (globalThis.fetch = real) };
}

test("одновременно идёт не больше 6 запросов, и все доходят", async () => {
  const t = await plain(() => ({ ms: 15 }));
  await pool(Array.from({ length: 40 }), 40, async () => void (await t.c.call("GET", "/x")));
  assert.equal(t.at.length, 40);
  assert.equal(t.most(), 6);
});

test("429 останавливает все запросы, а не только получивший отказ", async () => {
  const t = await plain((n) => (n === 1 ? { code: 429, headers: { "Retry-After": "1" } } : { ms: 30 }));
  await pool(Array.from({ length: 20 }), 20, async () => void (await t.c.call("GET", "/x")));
  assert.equal(t.at.length, 21);
  const early = t.at.filter((x) => x < t.at[0] + 900).length;
  assert.ok(early <= 6, `до конца паузы ушли только уже начатые запросы: ${early}`);
});

test("запас лимита кончился: ждём его обновления, не дожидаясь отказа", async () => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const headers = {
    Date: new Date(now).toUTCString(),
    "RateLimit-Limit": "100",
    "RateLimit-Remaining": "0",
    "RateLimit-Reset": String(now / 1000 + 1),
  };
  const t = await plain((n) => (n === 1 ? { headers } : {}));
  await t.c.call("GET", "/x");
  await t.c.call("GET", "/x");
  assert.ok(t.at[1] - t.at[0] >= 900);
});

test("у самого лимита запросы не уходят пачкой", async () => {
  const now = Math.floor(Date.now() / 1000) * 1000;
  let left = 5;
  const t = await plain(() => ({
    headers: {
      Date: new Date(now).toUTCString(),
      "RateLimit-Limit": "100",
      "RateLimit-Remaining": String(Math.max(0, --left)),
      "RateLimit-Reset": String(now / 1000 + 2),
    },
  }));
  await t.c.call("GET", "/x");
  await pool(Array.from({ length: 12 }), 12, async () => void (await t.c.call("GET", "/x")));
  const early = t.at.filter((x) => x < t.at[0] + 1500).length;
  assert.ok(early <= 7, `до обновления лимита ушло ${early}`);
});

test("после ошибки новые задачи не начинаются", async () => {
  let n = 0;
  await assert.rejects(
    pool(Array.from({ length: 50 }), 4, async () => {
      n++;
      await new Promise((ok) => setTimeout(ok, 5));
      throw new Error("стоп");
    }),
  );
  await new Promise((ok) => setTimeout(ok, 30));
  assert.equal(n, 4);
});

test("фоновое обновление читает только ветку с идущим деплоем", async () => {
  const f = await fakeGitLab({
    groups: [],
    projects: [
      {
        id: 2,
        path: "a/p",
        vars: [],
        pipelines: [pipe(1, "master", "running"), pipe(2, "develop", "success"), pipe(3, "x", "running")],
      },
    ],
  });
  open.push(f);
  const c = makeClient({ url: f.url, token: "test-token" });
  const [s] = await loadDeploys(c, [{ id: "a/p", path: "a/p", t: "p", gid: 2, edit: true } satisfies Entity], is);
  f.projects[0].pipelines![0].jobs[2].status = "success";
  const calls = spy(f.url);
  await refreshActive(c, s, is, (ref) => ref === "x");
  assert.deepEqual(
    calls.take().map((x) => x.split("?")[0]),
    ["/projects/2/pipelines/1/jobs"],
  );
  calls.stop();
  assert.equal(s.branches[0].jobs[0].status, "success");
});

test("сервер: чтение по частям, общая загрузка вкладок, опрос не чаще срока", async () => {
  const f = await fakeGitLab({
    groups: [],
    projects: [
      { id: 2, path: "a/p", vars: [], pipelines: [pipe(1, "master", "running")] },
      { id: 3, path: "b/q", vars: [], pipelines: [pipe(2, "master", "manual")] },
    ],
  });
  open.push(f);
  const server = await start(async () => ({ url: f.url, token: "test-token" }), 0);
  open.push({ close: () => (server.closeAllConnections(), server.close()) });
  const at = `http://127.0.0.1:${(server.address() as any).port}`;
  const state = async () => (await (await fetch(at + "/api/state")).json()) as any;
  const ready = async () => {
    for (;;) {
      const s = await state();
      if (s.status !== "loading") return s;
    }
  };
  const post = (path: string, body: unknown) =>
    fetch(at + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: at }, body: JSON.stringify(body) });
  const load = async (services?: unknown) =>
    (await (await post("/api/deploy/load", { services })).text())
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
  await ready();
  const calls = spy(f.url);

  const two = await Promise.all([load(["a/p"]), load(["a/p"])]);
  for (const lines of two) {
    assert.deepEqual(lines[0].service.id, "a/p");
    assert.deepEqual(lines.at(-1), { done: true });
  }
  const read = calls.take();
  assert.equal(read.length, 2, "список пайплайнов и задачи прочитаны один раз на две вкладки");
  assert.ok(read.every((x) => x.startsWith("/projects/2/")));
  assert.deepEqual((await state()).read, ["a/p"]);

  await load(["b/q"]);
  assert.deepEqual((await state()).read, ["a/p", "b/q"], "загруженное раньше остаётся");
  await post("/api/refresh", {});
  assert.deepEqual((await ready()).read, ["a/p", "b/q"], "обновление переменных не сбрасывает деплой");
  assert.equal((await post("/api/deploy/load", { services: "a/p" })).status, 400);

  calls.take();
  const live = { services: ["a/p", "b/q"], live: true };
  await post("/api/deploy/status", live);
  await post("/api/deploy/status", live);
  assert.equal(calls.take().length, 1);
  await post("/api/deploy/status", { services: ["a/p"] });
  assert.equal(calls.take().length, 2, "перед запуском состояние читается всегда, вместе с задачами других пайплайнов");
  calls.stop();
});

test("итог сборки не пропадает, когда открывают другую группу; чтение во время запуска не сохраняется", async () => {
  const f = await fakeGitLab({
    groups: [],
    projects: [
      { id: 2, path: "a/p", vars: [], pipelines: [pipe(1, "master", "manual")] },
      { id: 3, path: "b/q", vars: [], pipelines: [pipe(2, "master", "manual")] },
    ],
  });
  open.push(f);
  const server = await start(async () => ({ url: f.url, token: "test-token" }), 0, 20);
  open.push({ close: () => (server.closeAllConnections(), server.close()) });
  const at = `http://127.0.0.1:${(server.address() as any).port}`;
  const post = async (path: string, body: unknown) =>
    (
      await fetch(at + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: at },
        body: JSON.stringify(body),
      })
    ).text();
  while (((await (await fetch(at + "/api/state")).json()) as any).status === "loading");
  const status = async (id: string) => JSON.parse(await post("/api/deploy/status", { services: [id], live: true })).services[0];
  await post("/api/deploy/load", { services: ["a/p"] });

  const sha = JSON.parse(await post("/api/deploy/tips", { branches: [{ service: "a/p", ref: "master" }] })).tips[0].sha;
  await post("/api/deploy/build", { builds: [{ service: "a/p", ref: "master", newest: 1, sha, jobs: [] }] });
  const made = f.projects[0].pipelines!.at(-1)!;
  Object.assign(made, { auto: false, status: "failed" });
  for (let i = 0; i < 100 && (await status("a/p")).builds[0].state === "run"; i++) await new Promise((ok) => setTimeout(ok, 20));
  await post("/api/deploy/load", { services: ["b/q"] });
  assert.equal((await status("a/p")).builds[0].note, "Сборка упала");

  // чтение началось до запуска или во время него, а закончилось после
  const real = globalThis.fetch;
  let hold = () => {};
  const held = new Promise<void>((ok) => (hold = ok));
  let asked = () => {};
  const started = new Promise<void>((ok) => (asked = ok));
  globalThis.fetch = async (...a) => {
    const r = await real(...a);
    if (String(a[0]).includes("/projects/3/pipelines?scope=branches")) {
      asked();
      await held;
    }
    return r;
  };
  try {
    const load = post("/api/deploy/load", { services: ["b/q"] });
    await started;
    const run = await post("/api/deploy/run", { jobs: [{ service: "b/q", job: 22, status: "manual", newest: 2 }] });
    assert.ok(JSON.parse(run).results[0].ok, run);
    hold();
    assert.match(await load, /Данные изменились/);
  } finally {
    globalThis.fetch = real;
  }
  assert.equal((await status("b/q")).branches[0].jobs[0].status, "running");
});

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

test("перегрузка (503) останавливает всю очередь, обычная ошибка 500 нет", async () => {
  for (const [code, headers, ms] of [
    [503, { "Retry-After": "1" }, 900],
    [502, {}, 400],
  ] as [number, Record<string, string>, number][]) {
    const t = await plain((n) => (n === 1 ? { code, headers } : { ms: 30 }));
    await pool(Array.from({ length: 20 }), 20, async () => void (await t.c.call("GET", "/x")));
    assert.equal(t.at.length, 21);
    const early = t.at.filter((x) => x < t.at[0] + ms).length;
    assert.ok(early <= 6, `${code}: до конца паузы ушло ${early}`);
  }
  const t = await plain((n) => (n === 1 ? { code: 500 } : {}));
  await pool(Array.from({ length: 20 }), 20, async () => void (await t.c.call("GET", "/x")));
  assert.ok(t.at[19] - t.at[0] < 450, "остальные не ждали");
  const w = await plain(() => ({ code: 503 }));
  await assert.rejects(w.c.call("POST", "/x", {}), /503/);
  assert.equal(w.at.length, 1, "запись не повторяется");
});

test("не успевший ответить GitLab спрашиваем ещё только раз", async () => {
  const t = await plain(() => ({ ms: 1500 }), 100);
  await assert.rejects(t.c.call("GET", "/x"), /не отвечает.*TimeoutError/);
  assert.equal(t.at.length, 2);
});

test("GitLab лежит: загрузка прекращается, а не обходит все проекты", async () => {
  const projects = JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ id: i + 1, path_with_namespace: "g/p" + i })));
  let down = true;
  const t = await plain((_, url) =>
    url.includes("/variables") ? (down ? { code: 503 } : {}) : { body: url.includes("/projects") ? projects : "[]" },
  );
  await assert.rejects(loadAll(t.c), /GitLab перегружен/);
  await wait(800);
  assert.ok(t.at.length <= 18, `запросов: ${t.at.length}`);
  down = false;
  assert.equal((await loadAll(t.c)).unread.length, 0, "повторная загрузка работает");
});

test("короткий сбой прокси на всех запросах сразу загрузку не обрывает", async () => {
  const projects = JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ id: i + 1, path_with_namespace: "g/p" + i })));
  let bad = 6;
  const t = await plain((_, url) =>
    url.includes("/variables") ? (bad-- > 0 ? { code: 502, ms: 20 } : {}) : { body: url.includes("/projects") ? projects : "[]" },
  );
  assert.equal((await loadAll(t.c)).unread.length, 0);
});

test("просьбу подождать дольше минуты выполняем: раньше срока не спрашиваем", async () => {
  for (const code of [429, 503]) {
    const t = await plain(() => ({ code, headers: { "Retry-After": "120" } }));
    await assert.rejects(t.c.call("GET", "/x"), /Повторите через 2 мин/);
    await assert.rejects(t.c.call("POST", "/x", {}), /Повторите через 2 мин/);
    await assert.rejects(loadAll(t.c), /Повторите через 2 мин/);
    assert.equal(t.at.length, 1);
  }
});

test("запуски по расписанию не заслоняют обычный пайплайн с деплоем", async () => {
  const night = (id: number): Pipeline => ({ ...pipe(id, "master", ""), source: "schedule", jobs: pipe(id, "", "").jobs.slice(0, 2) });
  const f = await fakeGitLab({ groups: [], projects: [{ id: 2, path: "a/p", vars: [], pipelines: [pipe(1, "master", "manual"), ...[2, 3, 4, 5].map(night)] }] });
  open.push(f);
  const [p] = await loadDeploys(makeClient({ url: f.url, token: "test-token" }), [{ id: "a/p", path: "a/p", t: "p", gid: 2, edit: true }], is);
  assert.equal(p.branches[0].pipeline.id, 1);
});

test("проект без деплоя: прежние пайплайны читаем только два, после падения ищем дальше", async () => {
  const bare = (id: number, status = "success"): Pipeline => ({ ...pipe(id, "master", ""), status, jobs: pipe(id, "", "").jobs.slice(0, 2) });
  const f = await fakeGitLab({
    groups: [],
    projects: [
      { id: 2, path: "a/p", vars: [], pipelines: [1, 2, 3, 4, 5, 6, 7].map((id) => bare(id)) },
      { id: 3, path: "a/q", vars: [], pipelines: [pipe(11, "master", "manual"), ...[12, 13, 14, 15].map((id) => bare(id, "failed"))] },
    ],
  });
  open.push(f);
  const calls = spy(f.url);
  const entities = f.projects.map((p): Entity => ({ id: p.path, path: p.path, t: "p", gid: p.id, edit: true }));
  const [, q] = await loadDeploys(makeClient({ url: f.url, token: "test-token" }), entities, is);
  const read = calls.take();
  calls.stop();
  assert.equal(read.filter((x) => /^\/projects\/2\/.*\/jobs/.test(x)).length, 3);
  assert.equal(q.branches[0].pipeline.id, 11);
});

/** Сервер программы поверх выдуманного GitLab */
async function app(projects: Place[], every?: number) {
  const f = await fakeGitLab({ groups: [], projects });
  const login = { url: f.url, token: "test-token" };
  const server = await start(async () => login, 0, every, async (v) => void (login.token = v.GITLAB_TOKEN));
  open.push(f, { close: () => (server.closeAllConnections(), server.close()) });
  const at = `http://127.0.0.1:${(server.address() as any).port}`;
  const post = (path: string, body: unknown, signal?: AbortSignal) =>
    fetch(at + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: at }, body: JSON.stringify(body), signal });
  while (((await (await fetch(at + "/api/state")).json()) as any).status === "loading") await wait(5);
  return { f, post };
}
const many = (n: number): Place[] =>
  Array.from({ length: n }, (_, i) => ({ id: i + 1, path: `g/p${i}`, vars: [], pipelines: [pipe(i + 1, "master", "manual")] }));
/** Задерживает ответы GitLab, чтобы успеть вмешаться посреди чтения */
function slow(url: string, ms: number) {
  const real = globalThis.fetch;
  globalThis.fetch = async (...a) => {
    if (String(a[0]).startsWith(url)) await wait(ms);
    return real(...a);
  };
  return () => void (globalThis.fetch = real);
}

test("перед запуском перечитываются только выбранные ветки", async () => {
  const { f, post } = await app([{ id: 2, path: "a/p", vars: [], pipelines: [pipe(1, "master", "manual"), pipe(2, "develop", "manual"), pipe(3, "x", "manual")] }]);
  await (await post("/api/deploy/load", {})).text();
  const calls = spy(f.url);
  const ask = async (refs?: unknown) => {
    const r = await post("/api/deploy/status", { services: ["a/p"], refs });
    await r.text();
    return [r.status, calls.take().length];
  };
  assert.deepEqual(await ask(), [200, 6]);
  assert.deepEqual(await ask({ "a/p": ["develop"] }), [200, 2]);
  assert.deepEqual(await ask({ "a/other": ["develop"] }), [200, 6]);
  for (const bad of [null, [], "x", { "a/p": "develop" }, { "a/p": [1] }]) assert.deepEqual(await ask(bad), [400, 0]);
  calls.stop();
});

test("страницу закрыли: новые проекты не читаются", async () => {
  const { f, post } = await app(many(60));
  const fast = slow(f.url, 30);
  const calls = spy(f.url);
  try {
    const stop = new AbortController();
    const load = post("/api/deploy/load", {}, stop.signal).then((r) => r.text());
    await wait(100);
    stop.abort();
    await assert.rejects(load);
    await wait(700);
  } finally {
    calls.stop();
    fast();
  }
  const n = calls.take().length;
  assert.ok(n > 0 && n < 60, `запросов: ${n} из 120`);
});

test("после выхода запросов с прежним токеном нет", async () => {
  const { f, post } = await app(many(60));
  const fast = slow(f.url, 60);
  const calls = spy(f.url);
  try {
    const load = post("/api/deploy/load", {}).then((r) => r.text());
    await wait(100);
    assert.equal((await post("/api/logout", {})).status, 200);
    await wait(20);
    calls.take();
    assert.match(await load, /Данные изменились/);
    await wait(200);
    assert.deepEqual(calls.take(), []);
  } finally {
    calls.stop();
    fast();
  }
});

test("если долго ничего не меняется, опрос становится реже, а перемена его возвращает", async () => {
  const every = 20;
  for (const kind of ["сборка", "деплой"]) {
    const { f, post } = await app([{ id: 2, path: "a/p", vars: [], pipelines: [pipe(1, "master", kind === "сборка" ? "manual" : "running")] }], every);
    await (await post("/api/deploy/load", {})).text();
    if (kind === "сборка") {
      const { tips } = (await (await post("/api/deploy/tips", { branches: [{ service: "a/p", ref: "master" }] })).json()) as any;
      await (await post("/api/deploy/build", { builds: [{ service: "a/p", ref: "master", newest: 1, sha: tips[0].sha, jobs: [] }] })).text();
    }
    const real = globalThis.fetch;
    const at: number[] = [];
    globalThis.fetch = (...a) => {
      if (String(a[0]).startsWith(f.url) && String(a[0]).includes("/jobs")) at.push(Date.now());
      return real(...a);
    };
    /** Промежутки между проверками за это время */
    const gaps = async (ms: number) => {
      at.length = 0;
      for (const end = Date.now() + ms; Date.now() < end; await wait(5))
        if (kind === "деплой") await (await post("/api/deploy/status", { services: ["a/p"], live: true })).text();
      return at.slice(1).map((x, i) => x - at[i]);
    };
    try {
      const often = await gaps(600);
      assert.ok(Math.min(...often) < every * 2.2, `${kind}: сначала часто: ${often}`);
      await gaps(1000);
      const rare = await gaps(400);
      assert.ok(rare.length > 0 && Math.min(...rare) > every * 2.2, `${kind}: потом реже: ${rare}`);
      const jobs = f.projects[0].pipelines!.at(-1)!.jobs;
      jobs.push({ ...jobs[2], id: 999, name: "deploy-2" });
      const again = await gaps(400);
      assert.ok(Math.min(...again) < every * 2.2, `${kind}: после перемены снова часто: ${again}`);
    } finally {
      globalThis.fetch = real;
    }
  }
});

test("поиск по многим проектам идёт с промежутками, по немногим без них", async () => {
  const { f, post } = await app(many(35), 100);
  const calls = spy(f.url);
  const find = async (n: number) => {
    const from = Date.now();
    const text = await (await post("/api/usage", { key: "K", projects: f.projects.slice(0, n).map((p) => p.path) })).text();
    assert.match(text, /"done":true/);
    assert.equal(calls.take().length, n);
    return Date.now() - from;
  };
  assert.ok((await find(35)) >= 34 * 20);
  assert.ok((await find(10)) < 9 * 20 + 400);
  calls.stop();
});
