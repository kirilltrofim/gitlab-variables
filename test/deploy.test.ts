import assert from "node:assert/strict";
import { after, test } from "node:test";
import { deployJobs, loadDeploys, matcher, refreshService, runDeploys } from "../server/deploy.ts";
import { makeClient } from "../server/gitlab.ts";
import { start } from "../server/index.ts";
import type { Entity } from "../server/types.ts";
import { fakeGitLab, type Job, type Pipeline } from "./fake-gitlab.ts";

const open: { close: () => void }[] = [];
after(() => open.forEach((x) => x.close()));
const is = matcher();
const j = (id: number, stage: string, status: string, name = stage, x: Partial<Job> = {}): Job => ({
  id,
  name,
  stage,
  status,
  ...x,
});
const pipe = (id: number, ref: string, deploy: string, check = "success"): Pipeline => ({
  id,
  ref,
  status: "success",
  jobs: [j(id * 10, "build", "success"), j(id * 10 + 1, "test", check), j(id * 10 + 2, "deploy", deploy)],
});

async function setup(pipelines: Pipeline[], more: Pipeline[] = []) {
  const f = await fakeGitLab({
    groups: [],
    projects: [
      { id: 2, path: "a/p", vars: [], pipelines },
      { id: 3, path: "a/q", vars: [], pipelines: more },
    ],
  });
  open.push(f);
  const c = makeClient({ url: f.url, token: "test-token" });
  const entities = f.projects.map((p): Entity => ({ id: p.path, path: p.path, t: "p", gid: p.id, edit: true }));
  const load = () => loadDeploys(c, entities, is);
  const posts = () => f.calls.map((x) => x.path.replace("/api/v4", ""));
  return { f, c, load, posts };
}

test("берутся последние пайплайны master, develop и самой свежей другой ветки", async () => {
  const t = await setup([
    pipe(1, "master", "success"),
    pipe(2, "feature/old", "manual"),
    pipe(3, "develop", "manual"),
    pipe(4, "feature/new", "manual"),
    pipe(5, "master", "manual"),
  ]);
  const [p, q] = await t.load();
  assert.deepEqual(
    p.branches.map((b) => [b.kind, b.ref, b.pipeline.id]),
    [
      ["main", "master", 5],
      ["dev", "develop", 3],
      ["feature", "feature/new", 4],
    ],
  );
  assert.deepEqual(q.branches, []);
  t.f.projects[1].deny = "read";
  assert.equal((await t.load())[1].error, "Пайплайны недоступны");
});

test("последний упал до деплоя: берётся прежний с пройденными этапами, новый виден", async () => {
  const t = await setup(
    [pipe(1, "master", "success"), pipe(2, "master", "skipped", "failed")],
    [pipe(3, "main", "skipped", "failed")],
  );
  const [p, q] = await t.load();
  assert.equal(p.branches[0].pipeline.id, 1);
  assert.equal(p.branches[0].newest.id, 2);
  assert.ok(p.branches[0].jobs[0].ready);
  assert.equal(q.branches[0].pipeline.id, 3);
  assert.equal(q.branches[0].jobs[0].why, "Не пройдено: test");
});

test("готовность: порядок этапов, повторы, допустимые падения, проверки после деплоя", () => {
  const why = (...rows: Job[]) => deployJobs(rows, is).map((x) => x.why);
  assert.deepEqual(why(j(1, "build", "failed"), j(2, "deploy", "failed"), j(3, "build", "success")), [""]);
  assert.deepEqual(why(j(1, "build", "failed", "lint", { allow_failure: true }), j(2, "deploy", "manual")), [""]);
  assert.deepEqual(why(j(1, "build", "success"), j(2, "deploy", "failed"), j(3, "smoke", "failed"), j(4, "deploy", "success")), [
    "",
  ]);
  assert.deepEqual(why(j(1, "build", "success"), j(2, "deploy", "manual"), j(3, "smoke", "created")), [""]);
  assert.deepEqual(why(j(1, "build", "running"), j(2, "deploy", "manual")), ["Ещё не пройдено: build"]);
  assert.deepEqual(why(j(1, "build", "success"), j(2, "deploy", "running")), ["Уже выполняется"]);
  assert.deepEqual(why(j(1, "approve", "manual"), j(2, "deploy", "manual")), ["Не пройдено: approve"]);
  assert.deepEqual(why(j(1, "approve", "manual", "approve", { allow_failure: true }), j(2, "deploy", "manual")), [""]);
  assert.deepEqual(why(j(1, "test", "success"), j(2, "test", "skipped", "report-failure"), j(3, "deploy", "manual")), [""]);
  assert.deepEqual(
    deployJobs([j(1, "deploy", "manual"), j(2, "prod", "created", "deploy-prod"), j(3, "smoke", "skipped")], is)[0].after,
    ["deploy-prod", "smoke"],
  );
});

test("что считается деплоем", () => {
  const yes = (name: string, stage = "x") => is({ name, stage });
  assert.ok(yes("deploy-prod") && yes("prod", "Deploy") && yes("Деплой"));
  for (const [n, st] of [
    ["review", "undeploy"],
    ["stopReview", "deploy"],
    ["shutdown-prod", "deploy"],
    ["smoke", "post-deploy"],
    ["test", "pre-deploy"],
  ])
    assert.ok(!yes(n, st), n);
  assert.ok(!yes("stop_review", "deploy") && !yes("undeploy") && !yes("rollback", "deploy") && !yes("build"));
  assert.ok(matcher("^release$")({ name: "release", stage: "x" }));
  assert.throws(() => matcher("("), /DEPLOY_JOBS/);
});

test("запускается только деплой: ждущий через play, выполненный через retry", async () => {
  const t = await setup([pipe(1, "master", "manual"), pipe(2, "develop", "success")], [pipe(3, "master", "failed")]);
  const s = await t.load();
  const r = await runDeploys(
    t.c,
    s,
    [
      { service: "a/p", job: 12, status: "manual", newest: 1 },
      { service: "a/p", job: 22, status: "success", newest: 2 },
      { service: "a/q", job: 32, status: "failed", newest: 3 },
    ],
    is,
  );
  assert.ok(r.every((x) => x.ok));
  assert.deepEqual(t.posts().sort(), ["/projects/2/jobs/12/play", "/projects/2/jobs/22/retry", "/projects/3/jobs/32/retry"]);
  assert.deepEqual(
    s[0].branches.map((b) => b.jobs[0].status),
    ["running", "running"],
  );
});

test("ничего не запускается, если на экране устаревшие данные", async () => {
  const t = await setup([pipe(1, "master", "manual"), pipe(2, "develop", "manual")]);
  const s = await t.load();
  t.f.projects[0].pipelines!.push(pipe(9, "master", "manual"));
  t.f.projects[0].pipelines![1].jobs[2].status = "success";
  const r = await runDeploys(
    t.c,
    s,
    [
      { service: "a/p", job: 12, status: "manual", newest: 1 },
      { service: "a/p", job: 22, status: "manual", newest: 2 },
      { service: "a/p", job: 11, status: "success", newest: 1 },
      { service: "нет", job: 1, status: "manual", newest: 0 },
    ],
    is,
  );
  assert.ok(r.every((x) => !x.ok));
  assert.match(r.find((x) => x.job === 12)!.error!, /более новый/);
  assert.deepEqual(t.posts(), []);
});

test("ответ потерялся: запуск не повторяется, но распознаётся", async () => {
  const t = await setup([pipe(1, "master", "success")]);
  const s = await t.load();
  t.f.drop = () => true;
  const [r] = await runDeploys(t.c, s, [{ service: "a/p", job: 12, status: "success", newest: 1 }], is);
  assert.ok(r.ok);
  assert.equal(t.posts().length, 1);
});

test("отказ GitLab объясняется", async () => {
  const t = await setup([pipe(1, "master", "manual")]);
  const s = await t.load();
  t.f.denyJobs = true;
  const [r] = await runDeploys(t.c, s, [{ service: "a/p", job: 12, status: "manual", newest: 1 }], is);
  assert.match(r.error!, /не разрешил запуск/);
});

test("деплой через сервер: чтение, запуск, состояние", async () => {
  const t = await setup([pipe(1, "master", "manual")]);
  const server = await start(async () => ({ url: t.f.url, token: "test-token" }), 0);
  open.push({ close: () => (server.closeAllConnections(), server.close()) });
  const at = `http://127.0.0.1:${(server.address() as any).port}`;
  const post = async (path: string, body: unknown, origin = at) => {
    const r = await fetch(at + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify(body),
    });
    return { code: r.status, body: (await r.json()) as any };
  };
  while (((await (await fetch(at + "/api/state")).json()) as any).status === "loading");
  const loaded = await fetch(at + "/api/deploy/load", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: at },
    body: "{}",
  });
  const lines = (await loaded.text())
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  assert.equal(lines.length, 3);
  assert.equal(lines.find((x) => x.service?.id === "a/p").service.branches[0].jobs[0].ready, true);
  assert.deepEqual(lines.at(-1), { done: true });
  assert.equal((await post("/api/deploy/run", { jobs: [] })).code, 400);
  const jobs = [{ service: "a/p", job: 12, status: "manual", newest: 1 }];
  assert.equal((await post("/api/deploy/run", { jobs }, "http://evil.test")).code, 403);
  assert.deepEqual(t.posts(), []);
  const two = await Promise.all([post("/api/deploy/run", { jobs }), post("/api/deploy/run", { jobs })]);
  assert.equal(two.filter((x) => x.body.results?.[0].ok).length, 1);
  assert.equal(t.posts().length, 1);
  assert.equal((await post("/api/deploy/status", { services: ["a/p"] })).body.services[0].branches[0].jobs[0].status, "running");
});

test("пайплайны merge request не мешают деплою ветки и не подменяют её", async () => {
  const mr = (id: number, status: string): Pipeline => ({ ...pipe(id, "refs/merge-requests/1/head", status), mr: "develop" });
  const t = await setup([
    pipe(1, "develop", "manual"),
    mr(2, "manual"),
    pipe(3, "develop", "skipped", "failed"),
    mr(4, "manual"),
  ]);
  const s = await t.load();
  assert.deepEqual(
    s[0].branches.map((b) => [b.kind, b.pipeline.id, b.newest.id]),
    [["dev", 1, 3]],
  );
  const [r] = await runDeploys(t.c, s, [{ service: "a/p", job: 12, status: "manual", newest: 3 }], is);
  assert.ok(r.ok, r.error);
});

test("пока прежний пайплайн деплоится, код ещё старше не предлагается", async () => {
  const t = await setup([pipe(1, "master", "success"), pipe(2, "master", "manual"), pipe(3, "master", "skipped", "failed")]);
  await runDeploys(t.c, await t.load(), [{ service: "a/p", job: 22, status: "manual", newest: 3 }], is);
  const [p] = await t.load();
  assert.equal(p.branches[0].pipeline.id, 2);
  assert.equal(p.branches[0].jobs[0].ready, false);
});

test("предупреждение видит задачи того же этапа и запуск других пайплайнов", async () => {
  const p = pipe(1, "master", "manual");
  const x = await setup([p]);
  p.jobs.push(j(13, "deploy", "created", "deploy-prod"), j(14, "next", "created", "deploy-other-repo", { bridge: true }));
  const [s] = await x.load();
  await refreshService(x.c, s, is);
  assert.deepEqual(
    s.branches[0].jobs.map((x) => x.name),
    ["deploy", "deploy-prod"],
  );
  assert.deepEqual(s.branches[0].jobs[0].after, ["deploy-prod", "deploy-other-repo"]);
});

test("повторное чтение не запрашивает неизменившиеся пайплайны, но видит изменения", async () => {
  const t = await setup([pipe(1, "master", "manual"), pipe(2, "develop", "success")]);
  const real = globalThis.fetch;
  let jobs = 0;
  globalThis.fetch = (...a) => ((jobs += String(a[0]).includes("/jobs") ? 1 : 0), real(...a));
  try {
    await t.load();
    assert.equal(jobs, 2);
    await t.load();
    assert.equal(jobs, 2);
    t.f.projects[0].pipelines![0].jobs[2].status = "success";
    const [p] = await t.load();
    assert.equal(jobs, 3);
    assert.equal(p.branches[0].jobs[0].status, "success");
  } finally {
    globalThis.fetch = real;
  }
});
