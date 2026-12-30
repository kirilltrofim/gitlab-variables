import assert from "node:assert/strict";
import { after, test } from "node:test";
import { apply } from "../server/apply.ts";
import { createPfx, parseRequest } from "../server/cert.ts";
import { loadAll, makeClient } from "../server/gitlab.ts";
import { setEnv, start } from "../server/index.ts";
import type { Item, Variable } from "../server/types.ts";
import { fakeGitLab, row } from "./fake-gitlab.ts";

const open: { close: () => void }[] = [];
after(() => open.forEach((x) => x.close()));
const P = "a/b/p",
  Q = "a/b/q",
  G = "a/b";

async function setup(p: ReturnType<typeof row>[] = [], q: ReturnType<typeof row>[] = [], g: ReturnType<typeof row>[] = []) {
  const f = await fakeGitLab({
    groups: [{ id: 1, path: G, vars: g }],
    projects: [
      { id: 2, path: P, vars: p },
      { id: 3, path: Q, vars: q },
    ],
  });
  open.push(f);
  const c = makeClient({ url: f.url, token: "test-token" });
  const s = await loadAll(c);
  const get = (e: string, key: string, env = "*") => s.vars.find((v) => v.e === e && v.key === key && v.env === env)!;
  const run = (...items: [Variable | null, Variable | null][]) =>
    apply(
      c,
      s.entities,
      items.map(([before, after]) => ({ before, after })),
    );
  const values = (e: string) => Object.fromEntries(f.find(e).vars.map((v) => [`${v.key} ${v.environment_scope}`, v.value]));
  return { f, c, s, get, run, values };
}
const make = (e: string, key: string, value: string, x: Partial<Variable> = {}): Variable => ({
  e,
  key,
  value,
  env: "*",
  mask: false,
  prot: false,
  hidden: false,
  type: "env_var",
  raw: true,
  desc: "",
  ...x,
});

test("загрузка: страницы, 429, недоступный проект и родительские группы", async () => {
  const f = await fakeGitLab({
    groups: [{ id: 1, path: G, vars: [] }],
    projects: [
      { id: 2, path: P, vars: Array.from({ length: 250 }, (_, i) => row("K" + i, "v")) },
      { id: 3, path: Q, vars: [], deny: "read" },
    ],
    limitFirst: 1,
  });
  open.push(f);
  const s = await loadAll(makeClient({ url: f.url + "/", token: "test-token" }));
  assert.equal(s.vars.length, 250);
  assert.deepEqual(
    s.unread.map((x) => x.path),
    [Q],
  );
  assert.deepEqual(
    s.entities.map((e) => [e.path, e.edit]),
    [
      ["a", false],
      [G, true],
      [P, true],
      [Q, false],
    ],
  );
});

test("неверный токен даёт понятную ошибку", async () => {
  const f = await fakeGitLab({ groups: [], projects: [] });
  open.push(f);
  await assert.rejects(loadAll(makeClient({ url: f.url, token: "bad" })), /не принял токен/);
});

test("правка сохраняет описание, тип и raw и попадает в нужное окружение", async () => {
  const t = await setup([
    row("K", "one", { environment_scope: "staging" }),
    row("K", "two", { environment_scope: "production", raw: false, variable_type: "file", description: "d" }),
  ]);
  const b = t.get(P, "K", "production");
  const { results } = await t.run([b, { ...b, value: "new" }]);
  assert.deepEqual(results, [{ ok: true }]);
  assert.deepEqual(t.values(P), { "K staging": "one", "K production": "new" });
  assert.partialDeepStrictEqual(t.f.find(P).vars[1], { raw: false, variable_type: "file", description: "d" });
});

test("изменённое в GitLab не затирается", async () => {
  const t = await setup([row("K", "old"), row("D", "old")]);
  t.f.find(P).vars.forEach((v) => (v.value = "someone"));
  const { results, fresh } = await t.run(
    [t.get(P, "K"), { ...t.get(P, "K"), value: "mine" }],
    [t.get(P, "D"), null],
    [null, make(P, "N", "1")],
  );
  assert.deepEqual(
    results.map((r) => r.ok),
    [false, false, true],
  );
  assert.deepEqual(t.values(P), { "K *": "someone", "D *": "someone", "N *": "1" });
  assert.equal(fresh[P].length, 3);
});

test("создание поверх появившейся переменной это конфликт", async () => {
  const t = await setup();
  t.f.find(P).vars.push(row("K", "someone"));
  const { results } = await t.run([null, make(P, "K", "mine")]);
  assert.equal(results[0].ok, false);
  assert.deepEqual(t.values(P), { "K *": "someone" });
});

test("занятие места, которое освобождает удаление", async () => {
  const t = await setup([row("X", "gone"), row("X", "moved", { environment_scope: "dev" })]);
  const [x, d] = [t.get(P, "X"), t.get(P, "X", "dev")];
  const { results } = await t.run([x, null], [d, { ...d, env: "*" }]);
  assert.ok(
    results.every((r) => r.ok),
    JSON.stringify(results),
  );
  assert.deepEqual(t.values(P), { "X *": "moved" });
});

test("перенос в группу: при отказе группы копии остаются", async () => {
  const t = await setup([row("K", "v")], [row("K", "v")]);
  const move: [Variable | null, Variable | null][] = [
    [null, make(G, "K", "v")],
    [t.get(P, "K"), null],
    [t.get(Q, "K"), null],
  ];
  t.f.find(G).deny = "write";
  const bad = await t.run(...move);
  assert.ok(bad.results.every((r) => !r.ok));
  assert.deepEqual([t.values(P), t.values(Q)], [{ "K *": "v" }, { "K *": "v" }]);
  delete t.f.find(G).deny;
  assert.ok((await t.run(...move)).results.every((r) => r.ok));
  assert.deepEqual([t.values(G), t.values(P), t.values(Q)], [{ "K *": "v" }, {}, {}]);
});

test("переименование: если новая не создалась, старая остаётся", async () => {
  const t = await setup([row("OLD", "short")]);
  const { results } = await t.run([t.get(P, "OLD"), null], [null, make(P, "NEW", "short", { mask: true })]);
  assert.deepEqual(
    results.map((r) => r.ok),
    [false, false],
  );
  assert.deepEqual(t.values(P), { "OLD *": "short" });
});

test("скрытая: меняется окружение без значения, замена, удаление", async () => {
  const t = await setup([
    row("H", "secret-value", { hidden: true, masked: true }),
    row("Z", "secret-value", { hidden: true, masked: true }),
  ]);
  const h = t.get(P, "H");
  assert.equal(h.value, "");
  const moved = { ...h, env: "production", desc: "x" };
  assert.deepEqual((await t.run([h, moved], [t.get(P, "Z"), null])).results, [{ ok: true }, { ok: true }]);
  assert.deepEqual(t.values(P), { "H production": "secret-value" });
  await t.run([moved, { ...moved, value: "another-value" }]);
  assert.deepEqual(t.values(P), { "H production": "another-value" });
});

test("правка на место скрытой, перенос которой не прошёл, её не затирает", async () => {
  const t = await setup([
    row("K", "secret-value", { hidden: true, masked: true }),
    row("K", "plain", { environment_scope: "dev" }),
  ]);
  const [h, d] = [t.get(P, "K"), t.get(P, "K", "dev")];
  const { results } = await t.run([h, { ...h, env: "dev" }], [d, { ...d, env: "*" }]);
  assert.deepEqual(
    results.map((r) => r.ok),
    [false, false],
  );
  assert.deepEqual(t.values(P), { "K *": "secret-value", "K dev": "plain" });
});

test("цепочка: если дальняя запись не прошла, ближняя её не затирает", async () => {
  const t = await setup([row("K", "s", { environment_scope: "staging" }), row("K", "p", { environment_scope: "production" })]);
  const [s, p] = [t.get(P, "K", "staging"), t.get(P, "K", "production")];
  t.f.failPost = () => true;
  const bad = await t.run([s, { ...s, env: "production" }], [p, { ...p, env: "dev" }]);
  assert.ok(bad.results.every((r) => !r.ok));
  assert.deepEqual(t.values(P), { "K staging": "s", "K production": "p" });
  t.f.failPost = () => false;
  const good = await t.run([s, { ...s, env: "production" }], [p, { ...p, env: "dev" }]);
  assert.ok(good.results.every((r) => r.ok));
  assert.deepEqual(t.values(P), { "K production": "s", "K dev": "p" });
});

test("обмен местами не выполняется, и вместе с ним ничего не удаляется", async () => {
  const t = await setup([
    row("K", "long-value-1", { environment_scope: "a" }),
    row("K", "long-value-2", { environment_scope: "b" }),
    row("X", "x"),
  ]);
  const [a, b] = [t.get(P, "K", "a"), t.get(P, "K", "b")];
  const { results } = await t.run([a, { ...a, env: "b" }], [b, { ...b, env: "a" }], [t.get(P, "X"), null]);
  assert.ok(results.every((r) => !r.ok));
  assert.match(results[0].error!, /меняются местами/);
  assert.deepEqual(t.values(P), { "K a": "long-value-1", "K b": "long-value-2", "X *": "x" });
});

test("ответ потерян, но запись прошла: это не ошибка и не потеря", async () => {
  const t = await setup([row("A", "old"), row("B", "move-me"), row("C", "del"), row("D", "long-secret")]);
  const [a, b, c, d] = ["A", "B", "C", "D"].map((k) => t.get(P, k));
  t.f.drop = () => true;
  const { results } = await t.run(
    [a, { ...a, value: "new" }],
    [b, { ...b, env: "dev" }],
    [c, null],
    [d, { ...d, mask: true, hidden: true }],
  );
  assert.ok(
    results.every((r) => r.ok),
    JSON.stringify(results),
  );
  assert.deepEqual(t.values(P), { "A *": "new", "B dev": "move-me", "D *": "long-secret" });
});

test("если копия в другом проекте не создалась, исходная не удаляется", async () => {
  const t = await setup([row("K", "v")]);
  t.f.find(Q).deny = "write";
  const { results } = await t.run([null, make(Q, "K", "v")], [t.get(P, "K"), null]);
  assert.ok(results.every((r) => !r.ok));
  assert.deepEqual(t.values(P), { "K *": "v" });
});

test("если место не освободилось, удаление под него тоже отменено", async () => {
  const t = await setup([row("K", "b", { environment_scope: "b" }), row("K", "a", { environment_scope: "a" })], [row("Z", "z")]);
  const [b, a] = [t.get(P, "K", "b"), t.get(P, "K", "a")];
  t.f.find(Q).deny = "write";
  const { results } = await t.run([b, null], [a, { ...a, env: "b" }], [null, make(Q, "N", "n")]);
  assert.ok(results.every((r) => !r.ok));
  assert.deepEqual(t.values(P), { "K b": "b", "K a": "a" });
});

test("группа без Premium: ни смена окружения скрытой, ни потерянный ответ не меняют значение для всех", async () => {
  const t = await setup([], [], [row("H", "old-secret-1", { hidden: true, masked: true })]);
  t.f.free = true;
  const h = t.get(G, "H");
  assert.equal((await t.run([h, { ...h, env: "production", value: "PROD-secret" }])).results[0].ok, false);
  assert.deepEqual(t.values(G), { "H *": "old-secret-1" });
  t.f.drop = (method) => method === "POST";
  const { results } = await t.run([null, make(G, "N", "PROD", { env: "production" })]);
  assert.match(results[0].error!, /не отвечает|Premium/);
  assert.deepEqual(t.values(G), { "H *": "old-secret-1" });
});

test("группа без Premium: значение одного окружения не уходит во все", async () => {
  const t = await setup([row("K", "PROD", { environment_scope: "production" })]);
  t.f.free = true;
  const k = t.get(P, "K", "production");
  const { results } = await t.run([null, make(G, "K", "PROD", { env: "production" })], [k, null]);
  assert.deepEqual(
    results.map((r) => r.ok),
    [false, false],
  );
  assert.match(results[0].error!, /Premium/);
  assert.deepEqual([t.values(G), t.values(P)], [{}, { "K production": "PROD" }]);
});

const need = (x = {}) => ({
  e: G,
  key: "K",
  env: "*",
  value: "v",
  prot: false,
  hidden: false,
  type: "env_var" as const,
  raw: true,
  ...x,
});
const drop = (t: Awaited<ReturnType<typeof setup>>, ...more: Item[]) =>
  apply(t.c, t.s.entities, [{ before: t.get(P, "K"), after: null, need: [need()] }, ...more]);

test("копия удаляется, только если общая переменная сейчас именно такая", async () => {
  for (const [vars, ok] of [
    [[], false],
    [[row("K", "other")], false],
    [[row("K", "v", { protected: true })], false],
    [[row("K", "v", { hidden: true, masked: true })], false],
    [[row("K", "v"), row("K", "extra", { environment_scope: "dev" })], false],
    [[row("K", "v")], true],
  ] as const) {
    const t = await setup([row("K", "v")], [], [...vars]);
    assert.equal((await drop(t)).results[0].ok, ok);
    assert.deepEqual(t.values(P), ok ? {} : { "K *": "v" });
  }
});

test("копия не удаляется, если в том же черновике общую переменную убрали", async () => {
  const t = await setup([row("K", "v")], [], [row("K", "v")]);
  const { results } = await drop(t, { before: t.get(G, "K"), after: null });
  assert.deepEqual(
    results.map((r) => r.ok),
    [false, true],
  );
  assert.deepEqual(t.values(P), { "K *": "v" });
});

test("копия не удаляется, если значение появилось в подгруппе посередине", async () => {
  const f = await fakeGitLab({
    groups: [
      { id: 1, path: G, vars: [row("K", "v")] },
      { id: 4, path: "a/b/s", vars: [] },
    ],
    projects: [{ id: 2, path: "a/b/s/p", vars: [row("K", "v")] }],
  });
  open.push(f);
  const c = makeClient({ url: f.url, token: "test-token" });
  const s = await loadAll(c);
  const items = [{ before: s.vars.find((v) => v.e === "a/b/s/p")!, after: null, need: [need()] }];
  f.find("a/b/s").vars.push(row("K", "SUBGROUP"));
  assert.equal((await apply(c, s.entities, items)).results[0].ok, false);
  f.find("a/b/s").vars.length = 0;
  f.find("a/b/s").deny = "read";
  assert.equal((await apply(c, s.entities, items)).results[0].ok, false);
  assert.equal(f.find("a/b/s/p").vars.length, 1);
});

test("скрытая общая переменная подходит, только если её значение записано сейчас", async () => {
  const t = await setup([row("K", "new-value")], [], [row("K", "OLD-OLD-OLD", { hidden: true, masked: true })]);
  const g = t.get(G, "K");
  const items: Item[] = [{ before: t.get(P, "K"), after: null, need: [need({ hidden: true, value: "new-value" })] }];
  assert.equal((await apply(t.c, t.s.entities, items)).results[0].ok, false);
  items.push({ before: g, after: { ...g, value: "new-value" } });
  assert.ok((await apply(t.c, t.s.entities, items)).results.every((r) => r.ok));
  assert.deepEqual([t.values(P), t.values(G)], [{}, { "K *": "new-value" }]);
});

test("обычная переменная становится скрытой, а при отказе возвращается", async () => {
  const t = await setup([row("K", "long-secret")]);
  const k = t.get(P, "K");
  t.f.failPost = (v) => v.hidden;
  assert.equal((await t.run([k, { ...k, mask: true, hidden: true }])).results[0].ok, false);
  assert.deepEqual(t.values(P), { "K *": "long-secret" });
  t.f.failPost = () => false;
  assert.equal((await t.run([k, { ...k, mask: true, hidden: true }])).results[0].ok, true);
  assert.equal(t.f.find(P).vars[0].hidden, true);
});

test("обычная становится скрытой: просьбу долго подождать выжидаем, чтобы значение не пропало", async () => {
  const t = await setup([row("K", "long-secret")]);
  const k = t.get(P, "K");
  // секунда здесь длиннее терпения: в программе так выглядит пауза больше минуты
  const c = makeClient({ url: t.f.url, token: "test-token" }, undefined, undefined, 100);
  let asked = 0;
  t.f.later = (method) => (method === "POST" && !asked++ ? 1 : 0);
  const { results } = await apply(c, t.s.entities, [{ before: k, after: { ...k, mask: true, hidden: true } }]);
  assert.deepEqual([results[0].ok, t.f.find(P).vars[0].hidden], [true, true]);
});

test("токен только на чтение: ничего не меняется и видна причина", async () => {
  const t = await setup([row("K", "v")]);
  t.f.readOnly = true;
  const { results } = await t.run([t.get(P, "K"), null]);
  assert.match(results[0].error!, /правом api/);
  assert.deepEqual(t.values(P), { "K *": "v" });
});

test("сертификат: проверка полей и размер", async () => {
  assert.throws(() => parseRequest({ cn: "", dns: [], days: 1, key: "ec" }));
  assert.throws(() => parseRequest({ cn: "a", dns: ["b c"], days: 1, key: "ec" }));
  assert.throws(() => parseRequest({ cn: "a", dns: [], days: 0, key: "ec" }));
  const r = await createPfx(parseRequest({ cn: "Сервис заказов", dns: ["a.test", "a.test", "::1"], days: 30, key: "4096" }));
  assert.ok(r.pfx.length < 10_000 && !/\s/.test(r.pfx));
  assert.equal(r.password.length, 32);
});

test("сервер: чужие Host и Origin отклоняются, токен наружу не выходит", async () => {
  const t = await setup([row("K", "v")]);
  const s = await start(async () => ({ url: t.f.url, token: "test-token" }), 0);
  open.push({
    close: () => {
      s.closeAllConnections();
      s.close();
    },
  });
  const base = `http://127.0.0.1:${(s.address() as any).port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", Origin: base, ...headers },
    });
  let state: any;
  for (let i = 0; i < 50 && state?.status !== "ready"; i++) state = await (await fetch(base + "/api/state")).json();
  assert.equal(state.vars.length, 1);
  assert.ok(!JSON.stringify(state).includes("test-token"));
  assert.equal((await post("/api/refresh", {}, { Origin: "https://evil.test" })).status, 403);
  assert.equal((await post("/api/apply", { items: [{ before: null }] })).status, 400);
  assert.equal((await fetch(base + "/../.env")).status, 404);
  const { get } = await import("node:http");
  const code = await new Promise((ok) =>
    get(base + "/api/state", { headers: { Host: "evil.test" } }, (r) => {
      r.resume();
      ok(r.statusCode);
    }),
  );
  assert.equal(code, 403);
  const done: any = await (
    await post("/api/apply", { note: "n", items: [{ before: state.vars[0], after: { ...state.vars[0], value: "w" } }] })
  ).json();
  assert.equal(done.log[0].items[0].s, "chg");
  assert.deepEqual(t.values(P), { "K *": "w" });
});

test("вход и выход: токен проверяется до записи, выход всё забывает", async () => {
  const t = await setup([row("K", "v")]);
  const login = { url: t.f.url, token: "test-token" };
  const s = await start(async () => login, 0, undefined, async (v) => {
    login.url = v.GITLAB_URL ?? login.url;
    login.token = v.GITLAB_TOKEN;
  });
  open.push({
    close: () => {
      s.closeAllConnections();
      s.close();
    },
  });
  const base = `http://127.0.0.1:${(s.address() as any).port}`;
  const post = (path: string, body: unknown) =>
    fetch(base + path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", Origin: base },
    });
  const settled = async () => {
    for (;;) {
      const x: any = await (await fetch(base + "/api/state")).json();
      if (x.status !== "loading") return x;
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const before = await settled();
  await post("/api/apply", { items: [{ before: before.vars[0], after: { ...before.vars[0], value: "w" } }] });
  assert.equal((await settled()).log.length, 1);

  // неверный токен не заменяет рабочий
  const bad = await post("/api/login", { url: t.f.url, token: "wrong" });
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as any).error, /не принял токен/);
  assert.equal(login.token, "test-token");
  assert.equal((await settled()).status, "ready");
  for (const body of [{}, { url: "ftp://x", token: "a" }, { url: t.f.url, token: "a\nPORT=1" }, { url: t.f.url, token: "" }])
    assert.equal((await post("/api/login", body)).status, 400);

  assert.equal((await post("/api/logout", {})).status, 200);
  assert.equal(login.token, "");
  assert.deepEqual(await settled(), { status: "setup", done: 0, total: 0, url: t.f.url });
  assert.equal((await post("/api/apply", { items: [] })).status, 409);

  assert.equal((await post("/api/login", { url: t.f.url, token: " test-token " })).status, 202);
  const again = await settled();
  assert.equal(again.vars[0].value, "w");
  assert.equal(again.log.length, 0);
  assert.ok(!JSON.stringify(again).includes("test-token"));
});

test(".env: меняются только нужные строки", () => {
  assert.equal(
    setEnv("# GITLAB_TOKEN здесь\r\nGITLAB_TOKEN=old\r\nPORT=1\r\n", { GITLAB_TOKEN: "a$&b" }),
    "# GITLAB_TOKEN здесь\r\nGITLAB_TOKEN=a$&b\r\nPORT=1\r\n",
  );
  assert.equal(setEnv("PORT=1", { GITLAB_TOKEN: "x" }), "PORT=1\nGITLAB_TOKEN=x\n");
  assert.equal(setEnv("GITLAB_TOKEN=\nPORT=1\n", { GITLAB_TOKEN: "x" }), "GITLAB_TOKEN=x\nPORT=1\n");
});

test("старое значение не стирается, пока не сохранено на новом месте", async () => {
  const t = await setup([row("R", "OLDSECRET"), row("B", "b-value")], []);
  const [r, b] = [t.get(P, "R"), t.get(P, "B")];
  for (const place of [P, Q]) {
    t.f.failPost = () => true;
    const bad = await t.run([r, { ...r, value: "NEW" }], [null, make(place, "R_OLD", "OLDSECRET")]);
    assert.ok(bad.results.every((x) => !x.ok));
    assert.equal(t.values(P)["R *"], "OLDSECRET");
  }
  t.f.failPost = () => false;
  const good = await t.run([r, { ...r, value: "NEW" }], [null, make(P, "R_OLD", "OLDSECRET")], [b, { ...b, value: "b2" }]);
  assert.ok(good.results.every((x) => x.ok));
  assert.deepEqual(t.values(P), { "R *": "NEW", "R_OLD *": "OLDSECRET", "B *": "b2" });
});

test("копии удаляются только все вместе: оставшаяся перекрыла бы группу", async () => {
  const prod = { environment_scope: "production" };
  const t = await setup([row("K", "v"), row("K", "PROD", prod)], [], [row("K", "v"), row("K", "PROD", prod)]);
  const list = [need(), need({ env: "production", value: "PROD" })];
  const [a, b] = ["*", "production"].map((env) => ({ before: t.get(P, "K", env), after: null, need: list }));
  assert.equal((await apply(t.c, t.s.entities, [b])).results[0].ok, false);
  assert.equal(t.f.find(P).vars.length, 2);
  assert.ok((await apply(t.c, t.s.entities, [b, a])).results.every((x) => x.ok));
  assert.deepEqual(t.values(P), {});
  assert.deepEqual(
    t.f.calls.map((x) => /environment_scope]=(.*)/.exec(x.path)?.[1]),
    ["*", "production"],
  );
});

test("группа: удалённая коллегой переменная не подменяется другой с тем же ключом", async () => {
  const t = await setup([], [], [row("K", "all"), row("K", "p", { environment_scope: "production" })]);
  const k = t.get(G, "K", "production");
  t.f.failPost = () => {
    t.f.find(G).vars.splice(1, 1);
    return false;
  };
  // создание идёт первым и «в это время» коллега удаляет production
  const { results } = await t.run([null, make(G, "N", "n")], [k, { ...k, value: "NEW" }]);
  assert.deepEqual(
    results.map((x) => x.ok),
    [true, false],
  );
  assert.equal(t.values(G)["K *"], "all");
});

test("группа: переменную с отдельным окружением пересоздать скрытой нельзя", async () => {
  const t = await setup([], [], [row("K", "long-value", { environment_scope: "dev" })]);
  const k = t.get(G, "K", "dev");
  assert.equal((await t.run([k, { ...k, mask: true, hidden: true }])).results[0].ok, false);
  assert.deepEqual(t.values(G), { "K dev": "long-value" });
});

test("ротация: текущее значение не стирается, пока не записано в другую переменную", async () => {
  const t = await setup([row("KEY", "CURRENT-1"), row("KEY_OLD", "PREVIOUS-1")], [row("KEY", "OTHER-111")]);
  const [k, o, q] = [t.get(P, "KEY"), t.get(P, "KEY_OLD"), t.get(Q, "KEY")];
  t.f.find(P).vars[1].value = "colleague";
  const one = await t.run([k, { ...k, value: "NEW-11111" }], [o, { ...o, value: "CURRENT-1" }]);
  assert.ok(one.results.every((r) => !r.ok));
  assert.deepEqual(t.values(P), { "KEY *": "CURRENT-1", "KEY_OLD *": "colleague" });
  t.f.find(P).vars[1].value = "PREVIOUS-1";
  t.f.find(Q).deny = "write";
  const two = await t.run([k, { ...k, value: "NEW-11111" }], [q, { ...q, value: "CURRENT-1" }]);
  assert.ok(two.results.every((r) => !r.ok));
  assert.equal(t.values(P)["KEY *"], "CURRENT-1");
  // удаление исходной тоже ждёт
  const del = await t.run([k, null], [q, { ...q, value: "CURRENT-1" }]);
  assert.ok(del.results.every((r) => !r.ok));
  assert.equal(t.values(P)["KEY *"], "CURRENT-1");
  delete t.f.find(Q).deny;
  const ok = await t.run([k, { ...k, value: "NEW-11111" }], [o, { ...o, value: "CURRENT-1" }]);
  assert.ok(ok.results.every((r) => r.ok));
  assert.deepEqual(t.values(P), { "KEY *": "NEW-11111", "KEY_OLD *": "CURRENT-1" });
});

test("цепочка переименований: отказ в конце останавливает всё", async () => {
  const t = await setup([row("A", "value-of-a"), row("B", "value-of-b")]);
  const [a, b] = [t.get(P, "A"), t.get(P, "B")];
  const draft: [Variable | null, Variable | null][] = [
    [a, { ...a, value: "brand-new-a" }],
    [b, { ...b, value: "value-of-a" }],
    [null, make(P, "C", "value-of-b")],
  ];
  t.f.failPost = () => true;
  assert.ok((await t.run(...draft)).results.every((r) => !r.ok));
  assert.deepEqual(t.values(P), { "A *": "value-of-a", "B *": "value-of-b" });
  t.f.failPost = () => false;
  assert.ok((await t.run(...draft)).results.every((r) => r.ok));
  assert.deepEqual(t.values(P), { "A *": "brand-new-a", "B *": "value-of-a", "C *": "value-of-b" });
});

test("обмен значениями: длинные не меняем за раз, короткие вроде true не мешают", async () => {
  const t = await setup([row("A", "long-value-a"), row("B", "long-value-b"), row("F1", "true"), row("F2", "false")]);
  const [a, b, f1, f2] = ["A", "B", "F1", "F2"].map((k) => t.get(P, k));
  assert.ok((await t.run([a, { ...a, value: b.value }], [b, { ...b, value: a.value }])).results.every((r) => !r.ok));
  t.f.find(Q).deny = "write";
  const { results } = await t.run([f1, { ...f1, value: "false" }], [f2, { ...f2, value: "true" }], [null, make(Q, "X", "true")]);
  assert.deepEqual(
    results.map((r) => r.ok),
    [true, true, false],
  );
  assert.deepEqual(t.values(P), { "A *": "long-value-a", "B *": "long-value-b", "F1 *": "false", "F2 *": "true" });
});

test("равные значения: удаление и перенос на освободившееся место", async () => {
  for (const refuse of [true, false]) {
    const t = await setup([row("K", "same-value"), row("K", "same-value", { environment_scope: "production" })]);
    const [a, p] = [t.get(P, "K"), t.get(P, "K", "production")];
    t.f.failPost = () => refuse;
    const { results } = await t.run([a, null], [p, { ...p, env: "*" }]);
    assert.equal(results[1].ok, !refuse);
    assert.deepEqual(t.values(P), refuse ? { "K production": "same-value" } : { "K *": "same-value" });
  }
});

test("ключ страницы: без него сервер не отвечает, ссылка из терминала его ставит", async () => {
  const t = await setup([row("K", "v")]);
  const key = "0123456789abcdef".repeat(4);
  const s = await start(async () => ({ url: t.f.url, token: "test-token" }), 0, undefined, undefined, key);
  open.push({ close: () => (s.closeAllConnections(), s.close()) });
  const port = (s.address() as any).port,
    base = `http://127.0.0.1:${port}`;
  const get = (path: string, cookie = "") => fetch(base + path, { redirect: "manual", headers: { Cookie: cookie } });
  for (const [path, cookie] of [["/", ""], ["/api/state", `key${port}=x`], ["/app.js", `key${port}=${key}1`], ["/open/", ""], ["/open/ы", ""], [`/open/${key}1`, ""]]) {
    const r = await get(path, cookie);
    assert.equal(r.status, 403, path);
    assert.match(((await r.json()) as any).error, /^Откройте/);
  }
  const r = await get("/open/" + key);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), "/");
  assert.equal(r.headers.get("set-cookie"), `key${port}=${key}; HttpOnly; SameSite=Strict; Path=/`);
  assert.equal((await get("/", `lang=ru; key${port}=${key}`)).status, 200);
  assert.equal((await get("/api/state", `key1=old; key${port}=old; key${port}=${key}`)).status, 200);
});

test("неверный запрос: имя переменной с точками, обрывок JSON, адрес", async () => {
  const t = await setup([row("K", "v")]);
  const s = await start(async () => ({ url: t.f.url, token: "test-token" }), 0);
  open.push({ close: () => (s.closeAllConnections(), s.close()) });
  const base = `http://127.0.0.1:${(s.address() as any).port}`;
  while (((await (await fetch(base + "/api/state")).json()) as any).status !== "ready");
  const post = async (path: string, body: string) => {
    const r = await fetch(base + path, { method: "POST", body, headers: { "Content-Type": "application/json", Origin: base } });
    return [r.status, ((await r.json()) as any).error];
  };
  const good = make(P, "K", "v");
  for (const key of ["..", "", "a/b", "K%2e", "К", "K\n", "K".repeat(256)])
    for (const item of [
      { before: { ...good, key }, after: null },
      { before: good, after: { ...good, key } },
    ])
      assert.deepEqual(await post("/api/apply", JSON.stringify({ items: [item] })), [400, "Неверный запрос."]);
  assert.deepEqual(t.f.calls, []);
  assert.deepEqual(await post("/api/apply", '{"value":"secret'), [400, "Неверный JSON в запросе."]);
  assert.deepEqual(await post("/api/login", '{"url":"ftp://x","token":"a"}'), [400, "Адрес GitLab должен начинаться с https:// или http://"]);
});
