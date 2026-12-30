import assert from "node:assert/strict";
import { after, test } from "node:test";
import { buildKey, runBuilds, stepBuild, tipOf, type Build } from "../server/build.ts";
import { loadDeploys, matcher } from "../server/deploy.ts";
import { makeClient } from "../server/gitlab.ts";
import { start } from "../server/index.ts";
import type { Entity } from "../server/types.ts";
import { fakeGitLab, type Pipeline } from "./fake-gitlab.ts";

const open: { close: () => void }[] = [];
after(() => open.forEach((x) => x.close()));
const is = matcher();
const pipe = (id: number, ref: string, status = "success"): Pipeline => ({
  id,
  ref,
  status,
  jobs: ["build", "test", "deploy"].map((name, i) => ({ id: id * 10 + i, name, stage: name, status: "success" })),
});

async function setup(pipelines: Pipeline[]) {
  const f = await fakeGitLab({ groups: [], projects: [{ id: 2, path: "a/p", vars: [], pipelines }] });
  open.push(f);
  const c = makeClient({ url: f.url, token: "test-token" });
  const entities = f.projects.map((p): Entity => ({ id: p.path, path: p.path, t: "p", gid: p.id, edit: true }));
  const services = await loadDeploys(c, entities, is);
  const builds = new Map<string, Build>();
  const run = async (ref: string, jobs = ["deploy"]) => {
    const { sha } = await tipOf(c, 2, ref);
    const newest = services[0].branches.find((b) => b.ref === ref)!.newest.id;
    return (await runBuilds(c, services, [{ service: "a/p", ref, newest, sha, jobs }], builds))[0];
  };
  const get = (ref: string) => builds.get(buildKey({ service: "a/p", ref }))!;
  const made = () => f.projects[0].pipelines!.at(-1)!;
  /** Дальше состояние задач тест задаёт сам */
  const set = (status: string, ...jobs: string[]) => {
    const p = made();
    p.auto = false;
    p.status = status;
    jobs.forEach((s, i) => (p.jobs[i].status = s));
  };
  const step = (ref: string, may = true) => stepBuild(c, get(ref), is, () => may);
  const plays = () => f.calls.filter((x) => x.path.endsWith("/play")).length;
  return { f, c, services, builds, run, get, made, set, step, plays };
}

test("сборка идёт из последнего коммита, деплой запускается один раз после тестов", async () => {
  const t = await setup([pipe(1, "feature/x")]);
  assert.ok((await t.run("feature/x")).ok);
  assert.deepEqual(t.f.calls[0], { method: "POST", path: "/api/v4/projects/2/pipeline", body: { ref: "feature/x" } });
  t.set("running", "success", "running", "created");
  assert.equal((await t.step("feature/x"))!.pipeline.id, 2);
  assert.equal(t.plays(), 0);
  t.set("manual", "success", "success", "manual");
  await t.step("feature/x", false);
  assert.equal(t.plays(), 0, "пока применяются переменные, запуска нет");
  await t.step("feature/x");
  await t.step("feature/x");
  assert.equal(t.plays(), 1);
  assert.equal(t.get("feature/x").state, "run");
  t.set("success", "success", "success", "success");
  await t.step("feature/x");
  assert.equal(t.get("feature/x").state, "done");
  assert.match(t.get("feature/x").note, /Задеплоено: deploy/);
});

test("без галочки сборка только собирает", async () => {
  const t = await setup([pipe(1, "master")]);
  await t.run("master", []);
  t.set("manual", "success", "success", "manual");
  await t.step("master");
  assert.equal(t.plays(), 0);
  assert.equal(t.get("master").note, "Сборка готова");
});

test("упавшие тесты отменяют автодеплой, но только когда пайплайн закончился", async () => {
  const t = await setup([pipe(1, "develop")]);
  await t.run("develop");
  t.set("running", "success", "failed", "created");
  await t.step("develop");
  assert.equal(t.get("develop").state, "run");
  t.set("failed", "success", "failed", "skipped");
  const b = await t.step("develop");
  assert.equal(t.get("develop").state, "stop");
  assert.match(t.get("develop").note, /Не пройдено: test/);
  assert.equal(b!.pipeline.id, 1, "снова предлагается прежняя рабочая сборка");
  assert.equal(t.plays(), 0);
});

test("новый пайплайн в ветке отменяет автодеплой", async () => {
  const t = await setup([pipe(1, "develop")]);
  await t.run("develop");
  t.set("manual", "success", "success", "manual");
  t.f.projects[0].pipelines!.push(pipe(9, "develop"));
  await t.step("develop");
  assert.match(t.get("develop").note, /более новый пайплайн, автодеплой отменён/);
  assert.equal(t.plays(), 0);
});

test("два ручных этапа идут по очереди, чужая ручная задача останавливает", async () => {
  const p = pipe(1, "develop");
  p.jobs.push({ id: 13, name: "deploy-prod", stage: "prod", status: "success" });
  const t = await setup([p]);
  await t.run("develop", ["deploy-prod", "deploy"]);
  t.set("manual", "success", "success", "manual", "created");
  await t.step("develop");
  assert.equal(t.plays(), 1);
  assert.equal(t.get("develop").state, "run");
  t.set("manual", "success", "success", "success", "manual");
  await t.step("develop");
  assert.equal(t.plays(), 2);

  const x = await setup([structuredClone(p)]);
  await x.run("develop", ["deploy-prod"]);
  x.set("manual", "success", "success", "manual", "created");
  await x.step("develop");
  assert.match(x.get("develop").note, /ждёт ручного запуска deploy/);
  assert.equal(x.plays(), 0);
});

test("необязательные ручные этапы тоже идут по очереди, после падения следующий не запускается", async () => {
  // обычная when: manual в GitLab не блокирует следующие этапы: обе задачи готовы сразу
  const p = pipe(1, "develop");
  p.jobs[2].allow_failure = true;
  p.jobs.push({ id: 13, name: "deploy-prod", stage: "prod", status: "success", allow_failure: true });
  const t = await setup([p]);
  await t.run("develop", ["deploy-prod", "deploy"]);
  t.set("success", "success", "success", "manual", "manual");
  await t.step("develop");
  assert.deepEqual(
    t.f.calls.filter((x) => x.path.endsWith("/play")).map((x) => x.path),
    [`/api/v4/projects/2/jobs/${t.made().jobs[2].id}/play`],
  );
  t.set("running", "success", "success", "failed", "manual");
  await t.step("develop");
  assert.equal(t.plays(), 1);
  t.set("success", "success", "success", "failed", "manual");
  await t.step("develop");
  assert.equal(t.plays(), 1);
  assert.match(t.get("develop").note, /deploy: деплой упал/);
});

test("после долгого перерыва автодеплой не срабатывает", async () => {
  const t = await setup([pipe(1, "master")]);
  await t.run("master");
  t.set("manual", "success", "success", "manual");
  t.get("master").seen -= 60 * 60_000;
  await t.step("master");
  assert.equal(t.plays(), 0);
  assert.match(t.get("master").note, /перерыв/);
});

test("автодеплой можно отменить, даже когда обновление списка не удалось", async () => {
  const t = await setup([pipe(1, "master")]);
  let token = "test-token";
  const server = await start(async () => ({ url: t.f.url, token }), 0, 20);
  open.push({ close: () => (server.closeAllConnections(), server.close()) });
  const at = `http://127.0.0.1:${(server.address() as any).port}`;
  const post = async (path: string, body: unknown) => {
    const r = await fetch(at + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: at },
      body: JSON.stringify(body),
    });
    return { code: r.status, text: await r.text() };
  };
  const settled = async () => {
    let s: any;
    do s = await (await fetch(at + "/api/state")).json();
    while (s.status === "loading");
    return s.status;
  };
  await settled();
  await post("/api/deploy/load", {});
  const { sha } = await tipOf(t.c, 2, "master");
  await post("/api/deploy/build", { builds: [{ service: "a/p", ref: "master", newest: 1, sha, jobs: ["deploy"] }] });
  token = "bad";
  await post("/api/refresh", {});
  assert.equal(await settled(), "error");
  t.set("manual", "success", "success", "manual");
  await new Promise((ok) => setTimeout(ok, 100));
  const r = await post("/api/deploy/cancel", { service: "a/p", ref: "master" });
  assert.equal(r.code, 200);
  assert.deepEqual(JSON.parse(r.text).services[0].builds[0].jobs, []);
  assert.equal(t.plays(), 0);
});

test("ответ на запуск потерялся: второй раз не запускаем", async () => {
  const t = await setup([pipe(1, "develop")]);
  await t.run("develop");
  t.set("manual", "success", "success", "manual");
  t.f.drop = () => true;
  await t.step("develop");
  t.set("manual", "success", "success", "manual");
  for (let i = 0; i < 12; i++) await t.step("develop");
  assert.equal(t.plays(), 1);
  assert.equal(t.get("develop").state, "stop");
  assert.match(t.get("develop").note, /не подтвердился/);
});

test("сборка не запускается, если код или пайплайн уже другие", async () => {
  const t = await setup([pipe(1, "master"), pipe(2, "develop")]);
  const q = { service: "a/p", ref: "master", newest: 1, sha: "старый", jobs: [] };
  assert.match((await runBuilds(t.c, t.services, [q], t.builds))[0].error!, /новый коммит/);
  t.f.projects[0].pipelines!.push(pipe(9, "develop"));
  assert.match((await t.run("develop")).error!, /более новый пайплайн/);
  t.f.denyPipeline = true;
  assert.match((await t.run("master")).error!, /не только при push/);
  assert.equal(t.builds.size, 0);
});

test("через сервер: сборка сама доходит до деплоя, отмена его снимает", async () => {
  const t = await setup([pipe(1, "master"), pipe(2, "develop")]);
  t.f.jobTime = 30;
  const server = await start(async () => ({ url: t.f.url, token: "test-token" }), 0, 20);
  open.push({ close: () => (server.closeAllConnections(), server.close()) });
  const at = `http://127.0.0.1:${(server.address() as any).port}`;
  const post = async (path: string, body: unknown) => {
    const r = await fetch(at + "/api/deploy/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: at },
      body: JSON.stringify(body),
    });
    return { code: r.status, text: await r.text() };
  };
  while (((await (await fetch(at + "/api/state")).json()) as any).status === "loading");
  await post("load", {});
  const branches = ["master", "develop"].map((ref) => ({ service: "a/p", ref }));
  const { tips } = JSON.parse((await post("tips", { branches })).text);
  const builds = tips.map((x: any) => ({ ...x, newest: x.ref === "master" ? 1 : 2, jobs: ["deploy"] }));
  assert.equal((await post("build", { builds: [builds[0], builds[0]] })).code, 400);
  assert.equal((await post("build", { builds: [{ ...builds[0], jobs: [1] }] })).code, 400);
  const r = JSON.parse((await post("build", { builds })).text);
  assert.ok(r.results.every((x: any) => x.ok));
  await post("cancel", { service: "a/p", ref: "master" });
  let list: any[] = [];
  for (const until = Date.now() + 5000; Date.now() < until; await new Promise((ok) => setTimeout(ok, 20))) {
    list = JSON.parse((await post("status", { services: ["a/p"] })).text).services[0].builds;
    if (list.every((b) => b.state !== "run")) break;
  }
  const by = Object.fromEntries(list.map((b) => [b.ref, b.note]));
  assert.match(by.develop, /Задеплоено: deploy/);
  assert.equal(by.master, "Сборка готова. Автодеплой отменён");
  assert.equal(t.plays(), 1);
});

test("GitLab просит долго подождать: автодеплой не отменяется и запускается после паузы", async () => {
  const t = await setup([pipe(1, "feature/x")]);
  await t.run("feature/x");
  t.set("manual", "success", "success", "manual");
  // запуск деплоя отклонён, секунда здесь длиннее терпения
  const c = makeClient({ url: t.f.url, token: "test-token" }, undefined, undefined, 100);
  const step = () => stepBuild(c, t.get("feature/x"), is, () => true);
  t.f.later = (method) => (method === "POST" ? 1 : 0);
  await step();
  // пока молчим, перерыв считается: через полчаса автодеплой отменится, как после сна компьютера
  const seen = (t.get("feature/x").seen -= 60_000);
  for (let i = 0; i < 12; i++) await step();
  assert.equal(t.get("feature/x").seen, seen);
  assert.equal(t.get("feature/x").state, "run");
  t.f.later = () => 0;
  await new Promise((ok) => setTimeout(ok, 1100));
  const before = t.plays();
  await step();
  assert.equal(t.plays(), before + 1);
  assert.equal(t.get("feature/x").state, "run");
});

test("отмена, пока GitLab отклоняет запуск: деплой потом не запускается", async () => {
  const t = await setup([pipe(1, "master")]);
  const server = await start(async () => ({ url: t.f.url, token: "test-token" }), 0, 20);
  open.push({ close: () => (server.closeAllConnections(), server.close()) });
  const at = `http://127.0.0.1:${(server.address() as any).port}`;
  const post = async (path: string, body: unknown) =>
    (await fetch(at + "/api/deploy/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: at },
      body: JSON.stringify(body),
    })).text();
  while (((await (await fetch(at + "/api/state")).json()) as any).status === "loading");
  await post("load", {});
  const { sha } = await tipOf(t.c, 2, "master");
  await post("build", { builds: [{ service: "a/p", ref: "master", newest: 1, sha, jobs: ["deploy"] }] });
  // столько отказов подряд клиент терпит внутри одного запуска
  let refuse = 7;
  t.f.later = (method) => (method === "POST" && refuse-- > 0 ? 0.05 : 0);
  t.set("manual", "success", "success", "manual");
  while (!t.plays()) await new Promise((ok) => setTimeout(ok, 5));
  await post("cancel", { service: "a/p", ref: "master" });
  while (refuse > 0) await new Promise((ok) => setTimeout(ok, 20));
  await new Promise((ok) => setTimeout(ok, 400));
  assert.equal(t.plays(), 7);
  const [b] = JSON.parse(await post("status", { services: ["a/p"] })).services[0].builds;
  assert.deepEqual([b.jobs, /Автодеплой отменён/.test(b.note)], [[], true]);
});
