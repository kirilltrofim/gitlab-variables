// Уведомления есть только в программе на Rust: сравнивать не с чем, проверяем сами.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fakeGitLab, type Pipeline } from "../fake-gitlab.ts";
import { start } from "./bridge.ts";

const open: { close: () => void }[] = [];
after(() => open.forEach((x) => x.close()));

async function setup(count = 1, every = 40) {
  const pipe = (id: number): Pipeline => ({
    id, ref: "develop", status: "manual", updated_at: "u",
    jobs: [
      { id: id * 10, name: "build", stage: "build", status: "success" },
      { id: id * 10 + 1, name: "deploy", stage: "deploy", status: "manual" },
    ],
  });
  const f = await fakeGitLab({
    groups: [],
    projects: Array.from({ length: count }, (_, i) => ({ id: i + 1, path: `g/p${i + 1}`, vars: [], pipelines: [pipe(i + 1)] })),
  });
  const seen: string[] = [];
  const s = await start(async () => ({ url: f.url, token: "test-token" }), 0, every, undefined, undefined, (a, b) => seen.push(`${a} | ${b}`));
  open.push(f, s);
  const at = `http://127.0.0.1:${s.address().port}`;
  const post = async (path: string, body: unknown) => {
    const r = await fetch(at + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: at }, body: JSON.stringify(body) });
    const t = await r.text();
    assert.equal(r.status, 200, t);
    return t;
  };
  while ((await (await fetch(at + "/api/state")).json()).status !== "ready") await sleep(5);
  await post("/api/deploy/load", {});
  /** Ставит состояние последней задаче деплоя проекта */
  const finish = (n: number, status: string) => {
    const x = f.projects[n - 1].pipelines![0];
    const j = x.jobs.findLast((j: any) => j.name === "deploy")!;
    delete (j as any).until;
    j.status = status;
  };
  const run = (...list: number[]) =>
    post("/api/deploy/run", { jobs: list.map((n) => ({ service: `g/p${n}`, job: n * 10 + 1, status: "manual", newest: n })) });
  return { f, seen, at, post, finish, run };
}
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
async function until(f: () => boolean) {
  for (let i = 0; i < 200 && !f(); i++) await sleep(20);
}

test("об удачном и упавшем деплое приходит по одному уведомлению", async () => {
  const { seen, finish, run } = await setup(2);
  assert.ok(!(await run(1, 2)).includes('"ok":false'));
  finish(1, "running");
  finish(2, "running");
  await sleep(150);
  assert.deepEqual(seen, [], "деплой ещё идёт");
  finish(1, "success");
  await until(() => seen.length > 0);
  finish(2, "failed");
  await until(() => seen.length > 1);
  await sleep(150);
  assert.deepEqual(seen, ["Деплой прошёл | g/p1, develop: deploy", "Деплой упал | g/p2, develop: deploy"]);
});

test("много итогов сразу приходят одним уведомлением", async () => {
  const { seen, finish, run } = await setup(5, 500);
  for (const n of [1, 2, 3, 4, 5]) finish(n, "manual");
  await run(1, 2, 3, 4, 5);
  for (const n of [1, 2, 3, 4, 5]) finish(n, n === 5 ? "canceled" : "success");
  await until(() => seen.length > 0);
  await sleep(150);
  assert.deepEqual(seen, ["Есть неудачные деплои или сборки | Успешно: 4, неудачно: 1. g/p5, develop: deploy"]);
});

test("задача, которую GitLab повторил сам, упавшей не считается", async () => {
  const { f, seen, finish, run } = await setup(1, 1000);
  await run(1);
  finish(1, "failed");
  // меньше срока опроса: упавшую задачу увидят не больше одного раза
  await sleep(600);
  f.projects[0].pipelines![0].jobs.push({ id: 99, name: "deploy", stage: "deploy", status: "running" });
  await sleep(2200);
  assert.deepEqual(seen, [], "повтор ещё идёт");
  finish(1, "success");
  await until(() => seen.length > 0);
  assert.deepEqual(seen, ["Деплой прошёл | g/p1, develop: deploy"]);
});

test("пропавшую задачу не ждём вечно", async () => {
  const { f, seen, run } = await setup();
  await run(1);
  f.projects[0].pipelines = [];
  await until(() => seen.length > 0);
  assert.deepEqual(seen, ["Итог деплоя неизвестен | g/p1, develop: deploy. GitLab не показывает эту задачу, проверьте деплой там."]);
});

for (const [what, status, want] of [
  ["автодеплой и новый пайплайн", "failed", ["Деплой упал | g/p1, develop: deploy", "Сборка или деплой остановились | "]],
  ["ждёт", "success", ["Деплой прошёл | g/p1, develop: deploy"]],
  ["ждёт", "failed", ["Деплой упал | g/p1, develop: deploy"]],
  ["отменили", "success", ["Деплой прошёл | g/p1, develop: deploy", "Сборка готова | "]],
  ["новый пайплайн", "success", ["Деплой прошёл | g/p1, develop: deploy", "Сборка или деплой остановились | "]],
] as const)
  test(`деплой и сборка (${what}, ${status}): итог приходит один раз`, async () => {
    const { f, seen, post } = await setup(1, 700);
    const [{ sha }] = JSON.parse(await post("/api/deploy/tips", { branches: [{ service: "g/p1", ref: "develop" }] })).tips;
    await post("/api/deploy/build", { builds: [{ service: "g/p1", ref: "develop", newest: 1, sha, jobs: ["deploy"] }] });
    const pipes = f.projects[0].pipelines!;
    const x = pipes.reduce((a, b) => (a.id > b.id ? a : b));
    const set = (name: string, status: string) => {
      const j: any = x.jobs.find((j) => j.name === name);
      delete j.until;
      j.status = status;
      x.status = x.jobs.some((j) => j.status === "running") ? "running" : x.jobs.some((j) => j.status === "failed") ? "failed" : "success";
    };
    set("build", "running");
    // новый пайплайн появляется на экране после первого шага слежения
    for (let i = 0; i < 100; i++) {
      const { services } = JSON.parse(await post("/api/deploy/status", { services: ["g/p1"], live: true }));
      if (services[0].branches[0].pipeline.id === x.id) break;
      await sleep(20);
    }
    set("build", "success");
    set("deploy", "manual");
    const deploy = x.jobs.find((j) => j.name === "deploy")!;
    if (what.startsWith("автодеплой")) await until(() => deploy.status !== "manual");
    else {
      const r = await post("/api/deploy/run", { jobs: [{ service: "g/p1", job: deploy.id, status: "manual", newest: x.id }] });
      assert.ok(!r.includes('"ok":false'), r);
    }
    set("deploy", "running");
    if (what === "отменили") await post("/api/deploy/cancel", { service: "g/p1", ref: "develop" });
    if (what.endsWith("новый пайплайн")) pipes.push({ ...x, id: x.id + 1, jobs: x.jobs.map((j) => ({ ...j, id: j.id + 50 })) });
    await sleep(900);
    set("deploy", status);
    await until(() => seen.length >= want.length);
    await sleep(1600);
    const got = [...seen].sort();
    assert.equal(got.length, want.length, got.join("; "));
    want.forEach((w, i) => assert.ok(got[i].startsWith(w), got.join("; ")));
  });

test("после выхода уведомлений о прежних деплоях нет", async () => {
  const { seen, post, finish, run } = await setup();
  await run(1);
  finish(1, "running");
  await post("/api/logout", {});
  finish(1, "success");
  await sleep(250);
  assert.deepEqual(seen, []);
});

test("итог сборки с автодеплоем тоже приходит", async () => {
  const { f, seen, post } = await setup();
  const tips = JSON.parse(await post("/api/deploy/tips", { branches: [{ service: "g/p1", ref: "develop" }] })).tips;
  const r = await post("/api/deploy/build", { builds: [{ service: "g/p1", ref: "develop", newest: 1, sha: tips[0].sha, jobs: ["deploy"] }] });
  assert.ok(!r.includes('"ok":false'), r);
  for (let i = 0; i < 100 && !seen.length; i++) {
    const x = f.projects[0].pipelines!.reduce((a: any, b: any) => (a.id > b.id ? a : b));
    for (const j of x.jobs) if (j.status !== "manual" || j.name !== "deploy") (delete (j as any).until, (j.status = j.name === "deploy" && j.status === "created" ? "manual" : "success"));
    await sleep(40);
  }
  await sleep(100);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /^Деплой прошёл \| g\/p1, develop\. Задеплоено: deploy/);
});

test("уведомления приходят на языке страницы", async () => {
  const { seen, at, finish, run } = await setup();
  const page = (lang: string) => fetch(at + "/api/state", { headers: { Cookie: `a=1; lang=${lang}` } });
  await page("en");
  try {
    await run(1);
    finish(1, "failed");
    await until(() => seen.length > 0);
    assert.deepEqual(seen, ["Deploy failed | g/p1, develop: deploy"]);
  } finally {
    await page("ru");
  }
});

test("открытая страница и уведомления делят одно чтение идущего деплоя", async () => {
  const every = 200;
  const { f, seen, post, finish, run } = await setup(3, every);
  await run(1, 2, 3);
  for (const n of [1, 2, 3]) finish(n, "running");
  const real = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = (...a) => ((reads += String(a[0]).startsWith(f.url) ? 1 : 0), real(...a));
  const show = async () =>
    JSON.parse(await post("/api/deploy/status", { services: ["g/p1", "g/p2", "g/p3"], live: true })).services.map(
      (s: any) => s.branches[0].jobs[0].status,
    );
  try {
    const from = Date.now();
    while (Date.now() - from < 1100) (await show(), await sleep(20));
    const ticks = Math.ceil((Date.now() - from) / every);
    assert.ok(reads > 3 && reads <= 3 * ticks, `чтений ${reads}, проверок ${ticks}`);
    finish(1, "success");
    await until(() => seen.length > 0);
    assert.deepEqual(await show(), ["success", "running", "running"], "страница видит то, что прочитали для уведомления");
  } finally {
    globalThis.fetch = real;
  }
});
