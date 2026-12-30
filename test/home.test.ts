import assert from "node:assert/strict";
import { test } from "node:test";
import { branchState, homeView, summary } from "../web/home.js";

const job = (status: string, name = "deploy") => ({ id: 1, name, stage: "deploy", status, at: "2026-12-30T10:00:00Z" });
const branch = (kind: string, ref: string, jobs: object[], newest = "success", old = false) => ({
  kind,
  ref,
  jobs,
  newest: { id: 2, status: newest },
  pipeline: { id: old ? 1 : 2 },
});
const service = (id: string, ...branches: object[]) => ({ id, branches });
const text = (html: string) =>
  html
    .replace(/<svg.*?<\/svg>/gs, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");

const view = (x: Record<string, any> = {}) =>
  homeView({
    esc: (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";"),
    icons: new Proxy({}, { get: () => "" }),
    scope: "",
    projects: 2,
    counts: { vars: 5, places: 2, many: 0, open: 0 },
    drafts: [],
    unread: [],
    log: [],
    ...x,
    deploy: { list: [], loading: false, error: "", got: 0, total: 0, ...x.deploy },
  }) as string;

test("главная: у ветки видна самая важная задача деплоя", () => {
  assert.equal(branchState(branch("dev", "develop", [job("success"), job("manual")])).state, "wait");
  assert.equal(branchState(branch("dev", "develop", [job("manual"), job("failed")])).state, "failed");
  assert.equal(branchState(branch("dev", "develop", [job("manual"), job("pending")])).state, "run");
  assert.equal(branchState(branch("dev", "develop", [])).state, "none");
});
test("главная: упавшая до деплоя сборка не прячется за прежним пайплайном", () => {
  assert.equal(branchState(branch("main", "master", [job("manual")], "failed", true)).state, "broken");
  assert.equal(branchState(branch("main", "master", [job("failed")], "failed")).state, "failed");
});
test("главная: проблемные сервисы первые, без пайплайнов последние", () => {
  const s = summary([
    service("a/empty"),
    service("a/ok", branch("main", "master", [job("success")])),
    service("a/wait", branch("main", "master", [job("manual")])),
    service("a/bad", branch("main", "master", [job("success")]), branch("dev", "develop", [job("failed"), job("manual")])),
  ]);
  assert.deepEqual(
    s.rows.map((r: any) => r.s.id),
    ["a/bad", "a/wait", "a/ok", "a/empty"],
  );
  assert.deepEqual(s.failed, ["bad develop"]);
  assert.deepEqual(s.wait, ["bad develop", "wait master"]);
});
test("главная: без группы пайплайны не обещаются, а предлагаются", () => {
  const t = text(view());
  assert.match(t, /Выберите группу или проект слева/);
  assert.match(t, /Загрузить все: 2 проекта/);
  assert.match(t, /Деплои появятся здесь/);
  assert.match(text(view({ deploy: { error: "Нет связи" } })), /Нет связи Повторить/);
});
test("главная: нули не показываются, остальное ведёт в раздел с фильтром", () => {
  const quiet = view({ projects: 1, deploy: { list: [service("a/ok", branch("main", "master", [job("success")]))] } });
  assert.match(text(quiet), /Всё спокойно/);
  assert.doesNotMatch(quiet, /val:many|key:open|dep:wait|data-a="review"|data-a="unread"/);
  const busy = view({
    deploy: { list: [service("a/w", branch("main", "master", [job("manual")]))] },
    counts: { vars: 5, places: 2, many: 3, open: 1 },
    drafts: ["A", "A"],
    unread: ["a/x"],
  });
  for (const k of ["val:many", "key:open", "dep:wait"]) assert.ok(busy.includes(`data-k="${k}"`), k);
  assert.match(text(busy), /2 правки в черновике A Проверить/);
});
test("главная: чужие названия экранируются, список ограничен", () => {
  const x = "<img src=x>";
  const html = view({
    projects: 12,
    deploy: { list: [...Array(12)].map((_, i) => service(`a/s${i}${x}`, branch("main", x, [job("failed")]))) },
    drafts: [x],
    unread: [x],
    log: [1, 2, 3, 4].map(() => ({ t: "2026-12-30T10:00:00Z", note: x, items: [1] })),
  });
  assert.ok(!html.includes(x));
  assert.equal(html.match(/class="gk"/g)!.length, 10);
  assert.equal(html.match(/data-a="log"/g)!.length, 3);
  assert.match(html, /10 из 12/);
});
test("главная: падение после удачного деплоя не выдаётся за упавшую сборку", () => {
  assert.equal(branchState(branch("main", "master", [job("success")], "failed")).state, "success");
  assert.equal(branchState(branch("main", "master", [job("manual")], "failed")).state, "wait");
  assert.equal(branchState(branch("main", "master", [job("skipped")], "failed")).state, "broken");
});
test("главная: пока идёт сборка, деплой её ждёт", () => {
  const list = [service("a/p", branch("main", "master", [job("created")], "running"))];
  assert.match(text(view({ projects: 1, deploy: { list } })), /Ждёт сборку/);
});
test("главная: непрочитанное видно и не выдаётся за спокойствие", () => {
  const ok = service("a/ok", branch("main", "master", [job("success")]));
  const lost = { ...service("a/z"), error: "Пайплайны недоступны" };
  assert.deepEqual(
    summary([ok, lost]).rows.map((r: any) => r.s.id),
    ["a/z", "a/ok"],
  );
  assert.match(text(view({ deploy: { list: [ok, lost] } })), /Пайплайны не прочитаны: 1 сервис z/);
  const part = view({ projects: 3, deploy: { list: [ok] } });
  assert.match(text(part), /В загруженных сервисах всё спокойно: 1 из 3/);
  assert.match(part, /data-a="dmore"/);
  const failed = view({ projects: 1, deploy: { list: [ok], error: "Нет связи" } });
  assert.match(text(failed), /прежнее состояние. Нет связи Повторить/);
  assert.doesNotMatch(text(failed), /Всё спокойно/);
});
