import assert from "node:assert/strict";
import { test } from "node:test";
import { affected, describe, outdated, remember, settled, suggested } from "../web/affected.js";

const v = (e: string, key: string, value: string, x: object = {}) => ({
  ...{ e, key, value, env: "*", mask: false, prot: false, hidden: false, type: "env_var", raw: true, desc: "" },
  ...x,
});
const PROJECTS = ["g/one", "g/two", "g/sub/three", "h/four"];
/** Правка `was` на `now` при остальных переменных `rest` */
const run = (was: object | null, now: object | null, rest: object[] = []) => {
  const got = affected([...rest, was].filter(Boolean), [...rest, now].filter(Boolean), [{ before: was, after: now }], PROJECTS);
  return Object.fromEntries([...got].map(([p, keys]: any) => [p, [...keys].map(([k, envs]: any) => [k, ...envs])]));
};

test("затронуты: своя правка касается только своего проекта", () => {
  assert.deepEqual(run(v("g/one", "A", "1"), v("g/one", "A", "2")), { "g/one": [["A", "*"]] });
});
test("затронуты: групповая правка доходит до проектов, которые её не перекрывают", () => {
  const rest = [v("g/two", "A", "own")];
  assert.deepEqual(Object.keys(run(v("g", "A", "1"), v("g", "A", "2"), rest)), ["g/one", "g/sub/three"]);
});
test("затронуты: защищённая переменная не закрывает групповую от обычных веток", () => {
  const rest = [v("g/two", "A", "own", { prot: true })];
  assert.ok(run(v("g", "A", "1"), v("g", "A", "2"), rest)["g/two"]);
});
test("затронуты: описание и маскировка деплоя не требуют", () => {
  const a = v("g/one", "A", "12345678");
  assert.deepEqual(run(a, { ...a, desc: "x", mask: true }), {});
});
test("затронуты: перенос в группу без смены значения деплоя не требует", () => {
  const copy = v("g/one", "A", "1");
  const shared = v("g", "A", "1");
  const got = affected([copy], [shared], [{ before: copy, after: null }, { before: null, after: shared }], ["g/one"]);
  assert.equal(got.size, 0);
});
test("затронуты: видно окружение, удаление и переименование", () => {
  assert.deepEqual(run(v("g/one", "A", "1", { env: "production" }), null), { "g/one": [["A", "production"]] });
  assert.deepEqual(run(v("g/one", "A", "1"), v("g/one", "B", "1"))["g/one"].map((x: string[]) => x[0]), ["A", "B"]);
});
test("затронуты: замену скрытого значения видно, хотя прочитать его нельзя", () => {
  const h = v("g/one", "A", "", { hidden: true, mask: true });
  const items = (value: string) => [{ before: h, after: { ...h, value, desc: "x" } }];
  assert.equal(affected([h], [h], items("new-secret"), PROJECTS).size, 1);
  assert.equal(affected([h], [h], items(""), PROJECTS).size, 0);
});

const T = Date.parse("2026-12-30T10:00:00Z");
const mark = (...envs: string[]) => ({ at: T, keys: new Map([["A", new Set(envs)]]) });
const job = (id: number, x: object = {}) => ({
  ...{ id, name: "deploy", stage: "deploy", status: "success", at: "2026-12-30T09:00:00Z", ready: true },
  ...x,
});
test("напоминание: правки складываются, время берётся последнее", () => {
  const one = remember(new Map(), new Map([["p", new Map([["A", new Set(["dev"])]])]]), 1);
  const two = remember(one, new Map([["p", new Map([["A", new Set(["production"])], ["B", new Set(["*"])]])]]), 2);
  assert.equal(two.get("p").at, 2);
  assert.equal(describe(two.get("p")), "A (dev, production), B");
  assert.equal(describe(one.get("p")), "A (dev)");
});
test("до правки: только выполненные раньше задачи", () => {
  assert.ok(outdated(job(1), mark("*")));
  assert.ok(!outdated(job(1, { at: "2026-12-30T10:01:00Z" }), mark("*")));
  assert.ok(!outdated(job(1, { status: "manual" }), mark("*")));
  assert.ok(!outdated(job(1), undefined));
});
test("заранее отмечается только develop и только не прод", () => {
  const s = {
    branches: [
      { kind: "main", jobs: [job(1)] },
      { kind: "dev", jobs: [job(2), job(3, { name: "deploy-production" }), job(4, { ready: false }), job(5, { status: "manual" })] },
      { kind: "feature", jobs: [job(6)] },
    ],
  };
  const ids = (m: any) => suggested(s, m).map((j: any) => j.id);
  assert.deepEqual(ids(mark("*")), [2]);
  assert.deepEqual(ids(mark("production")), []);
  assert.deepEqual(ids(mark("productionEU")), []);
  for (const name of ["deployProd", "DeployProduction", "deploytoprod", "deploy-prd", "deploy-release", "deploy-master", "deploy-main"])
    assert.deepEqual(suggested({ branches: [{ kind: "dev", jobs: [job(1, { name })] }] }, mark("*")), [], name);
  assert.deepEqual(ids(undefined), []);
});
test("деплой, шедший во время правки, считается сделанным до неё", () => {
  assert.ok(outdated(job(1, { start: "2026-12-30T09:59:00Z", at: "2026-12-30T10:01:00Z" }), mark("*")));
});
test("напоминание уходит только после удачного деплоя", () => {
  const s = (...jobs: object[]) => ({ branches: [{ kind: "dev", jobs }] });
  const fresh = { start: "2026-12-30T10:05:00Z", at: "2026-12-30T10:06:00Z" };
  assert.ok(settled(s(job(1, fresh)), mark("*")));
  assert.ok(!settled(s(job(1, fresh), job(2)), mark("*")));
  for (const status of ["running", "failed", "created", "manual"]) assert.ok(!settled(s(job(1, { ...fresh, status })), mark("*")), status);
});
