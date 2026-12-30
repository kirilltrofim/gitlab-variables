import assert from "node:assert/strict";
import { test } from "node:test";
import { bare, forEnv, maskProblem, openValue, parseEnvText, planPromote, quoteEnv, rebase, secretTitle, strayLines } from "../web/core.js";

test(".env: кавычки, export, комментарии, несколько строк", () => {
  const text = `# c\nexport A=1 # note\nB="x \\"y\\"\\nz"\nC='a#b'\nD=\nE=a#b\r\nF="l1\nl2"\nA=2`;
  assert.deepEqual(parseEnvText(text), [
    ["A", "2"],
    ["B", 'x "y"\nz'],
    ["C", "a#b"],
    ["D", ""],
    ["E", "a#b"],
    ["F", "l1\nl2"],
  ]);
});
test(".env: экспорт читается обратно", () => {
  for (const v of ["", "a b", 'q"\\', "l1\r\nl2", "#x", "$A", "p@ss=="])
    assert.deepEqual(parseEnvText("K=" + quoteEnv(v)), [["K", v]]);
});

const v = (key: string, value: string, x = {}) => ({
  id: 1,
  e: "a/p",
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
let id = 100;
const go = (base: any[], items: any[]) =>
  rebase(base, items, () => id++).map((x: any) => [x.key, x.env, x.value, !!x.del, !!x.fail]);

test("перенос черновика: правка, удаление, создание", () => {
  const base = [v("A", "1"), v("B", "1", { id: 2 })];
  assert.deepEqual(
    go(base, [
      { before: bare(base[0]), after: { ...bare(base[0]), value: "2" } },
      { before: bare(base[1]), after: null },
      { before: null, after: bare(v("C", "3")) },
    ]),
    [
      ["A", "*", "2", false, false],
      ["B", "*", "1", true, false],
      ["C", "*", "3", false, false],
    ],
  );
});
test("перенос черновика: чужое изменение видно", () => {
  assert.deepEqual(go([v("A", "other")], [{ before: bare(v("A", "1")), after: bare(v("A", "2")) }]), [
    ["A", "*", "2", false, true],
  ]);
  assert.deepEqual(go([], [{ before: bare(v("A", "1")), after: bare(v("A", "2")) }]), [["A", "*", "2", false, true]]);
});
test("перенос черновика: наполовину прошедшая смена окружения и обмен", () => {
  const base = [v("A", "1"), v("A", "1", { id: 2, env: "dev" })];
  assert.deepEqual(go(base, [{ before: bare(base[0]), after: { ...bare(base[0]), env: "dev" }, error: "x" }]), [
    ["A", "*", "1", true, true],
    ["A", "dev", "1", false, false],
  ]);
  const b2 = [v("A", "1"), v("A", "2", { id: 2, env: "dev" })];
  assert.deepEqual(
    go(b2, [
      { before: bare(b2[0]), after: { ...bare(b2[0]), env: "dev" } },
      { before: bare(b2[1]), after: { ...bare(b2[1]), env: "*" } },
    ]),
    [
      ["A", "dev", "1", false, false],
      ["A", "*", "2", false, false],
    ],
  );
});

test(".env: обратная косая черта без известной пары остаётся", () => {
  assert.deepEqual(parseEnvText('A="C:\\temp\\x"'), [["A", "C:\\temp\\x"]]);
});
test("перенос черновика: скрытую нельзя перенести на занятое место и потерять", () => {
  const h = { hidden: true, mask: true };
  const base = [v("K", "", h), v("K", "", { ...h, id: 2, env: "dev" })];
  const item = { before: bare(base[0]), after: { ...bare(base[0]), env: "dev" } };
  const r = go(base, [item]);
  assert.ok(
    r.every((x: any) => !x[3]),
    "ничего не удаляется",
  );
  assert.equal(r[0][4], true);
});
test("перенос черновика: создание поверх чужой переменной видно", () => {
  assert.deepEqual(go([v("K", "someone")], [{ before: null, after: bare(v("K", "mine")) }]), [["K", "*", "mine", false, true]]);
  assert.deepEqual(go([v("K", "same")], [{ before: null, after: bare(v("K", "same")) }]), [["K", "*", "same", false, false]]);
});

const at = (e: string, value: string, env = "*", x = {}) => v("K", value, { e, env, id: id++, ...x });
const plain = (p: any) => ({ prot: false, type: "env_var", raw: true, ...p });
const promote = (vars: any[], picks: any[], keep = true) => {
  const r = planPromote(vars, "K", "g", picks.map(plain), ["g/one", "g/two", "g/new", "x/other"], keep);
  return { remove: r.remove.map((x: any) => x.e + " " + x.env), changed: r.changed, gained: r.gained };
};
test("общая переменная: копия для * нужна, если остаётся своя для production", () => {
  const vars = [at("g/one", "y"), at("g/one", "PROD", "production"), at("g/two", "y")];
  assert.deepEqual(promote(vars, [{ env: "*", value: "y" }]), { remove: ["g/two *"], changed: [], gained: ["g/new"] });
});
test("общая переменная: чужое значение production не подменяет своё *", () => {
  const vars = [at("g/one", "y"), at("g/two", "y"), at("g/two", "PROD", "production")];
  const picks = [
    { env: "*", value: "y" },
    { env: "production", value: "PROD" },
  ];
  assert.deepEqual(promote(vars, picks), { remove: ["g/two *", "g/two production"], changed: [], gained: ["g/new"] });
  assert.deepEqual(promote(vars, picks, false).changed, ["g/one"]);
});
test("общая переменная: своё значение подгруппы важнее", () => {
  const vars = [at("g", "old"), at("g/sub", "sub"), at("g/sub/p", "y")];
  const r = planPromote(vars, "K", "g", [plain({ env: "*", value: "y" })], ["g/sub/p", "g/q"], true);
  assert.deepEqual([r.remove.length, r.changed], [0, ["g/q"]]);
});

test("общая переменная: защита и тип тоже считаются отличием", () => {
  for (const x of [{ prot: true }, { type: "file" }, { raw: false }]) {
    const vars = [at("g/one", "y"), at("g/two", "y", "*", x)];
    const pick = { env: "*", value: "y", ...x };
    assert.deepEqual(promote(vars, [pick]).remove, ["g/two *"]);
    assert.deepEqual(promote(vars, [pick], false).changed, ["g/one"]);
  }
});
test("окружение: точное, затем длинный шаблон, затем *", () => {
  const vars = ["*", "review/*", "review/main"].map((env) => ({ env }));
  assert.deepEqual(
    ["review/main", "review/x", "dev", "a.b"].map((e) => forEnv(vars, e)?.env),
    ["review/main", "review/*", "*", "*"],
  );
  assert.equal(forEnv([{ env: "a.*" }], "abc"), undefined);
});
test("перенос черновика: новый конфликт виден и при старой ошибке", () => {
  const r: any = rebase(
    [v("K", "someone")],
    [{ before: null, after: bare(v("K", "mine")), error: "GitLab ответил 502" }],
    () => id++,
  );
  assert.match(r[0].fail, /уже появилась.*502/);
  const e: any = rebase(
    [v("K", "x")],
    [{ before: bare(v("K", "old")), after: bare(v("K", "mine")), error: "GitLab ответил 502" }],
    () => id++,
  );
  assert.match(e[0].fail, /изменили.*502/);
});
test(".env: нераспознанные строки считаются", () => {
  assert.equal(strayLines('# c\nA=1\n\nB="x\ny" # n\n'), 0);
  assert.equal(strayLines("PEM=-----BEGIN\nabc\n-----END"), 2);
});

test("общая переменная: без «не менять» копия не исчезает, если её окружение не переносят", () => {
  const vars = ["g/one", "g/two"].flatMap((e) => [at(e, "d", "dev"), at(e, "PROD-" + e, "production")]);
  assert.deepEqual(promote(vars, [{ env: "dev", value: "d" }], false).remove, []);
  const both = [
    { env: "dev", value: "d" },
    { env: "production", value: "PROD-g/one" },
  ];
  const r = promote(vars, both, false);
  assert.deepEqual([r.remove.length, r.changed], [4, ["g/two"]]);
});
test(".env: решётка в начале значения и незакрытая кавычка", () => {
  assert.deepEqual(parseEnvText("A=#secret1\nB= #note\nC="), [
    ["A", "#secret1"],
    ["B", ""],
    ["C", ""],
  ]);
  assert.equal(strayLines('A="abc'), 1);
  assert.equal(strayLines('A="abc" # x\nB=\'y\'\nC="l1\nl2"'), 0);
});

test("маскировка: те же правила, что в GitLab", () => {
  assert.deepEqual(
    [
      ["Pa55!word", false],
      ["Pa55!word", true],
      ["Pa55word@:.~-_+=/", false],
      ["short", true],
      ["with space", true],
      ["line1line\nx", true],
    ].map(([v, raw]: any) => maskProblem(v, raw)),
    ["expand", "", "", "short", "short", "short"],
  );
});

test("одинаковые значения: видно, если хоть одно место без маскировки", () => {
  const v = (id: number, value: string, mask: boolean) => ({ id, value, mask, hidden: false });
  assert.equal(openValue("a", [v(1, "a", true), v(2, "a", false)]), true);
  assert.equal(openValue("a", [v(1, "a", true)]), false);
  // маскировку сняли вместе с заменой значения: прежнее значение не раскрываем
  assert.equal(openValue("a", [v(1, "b", false)], () => v(1, "a", true) as any), false);
  // открытое место правят в черновике: подпись группы не меняется
  assert.equal(openValue("a", [v(1, "b", false)], () => v(1, "a", false) as any), true);
});

test("одинаковые значения: скрытая группа подписана ключами и местом", () => {
  const v = (key: string, e: string, del = false) => ({ key, e, del, value: "secret-value" });
  assert.deepEqual(secretTitle([v("A", "x/api")]), { keys: "A", where: "api" });
  assert.deepEqual(secretTitle([v("A", "x/api"), v("B", "x/web"), v("C", "x/web"), v("D", "x/old", true)]), { keys: "A, B и ещё 1", where: "api и ещё 1" });
  assert.deepEqual(secretTitle([v("A", "x/api", true)]), { keys: "A", where: "api" });
});
