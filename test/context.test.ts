import assert from "node:assert/strict";
import { test } from "node:test";
import { clean, menuHtml, placeInfo } from "../web/context.js";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const v = { e: "acme/api", key: "TOKEN", value: "secret-value", env: "*", mask: true, prot: false, hidden: false, type: "env_var", raw: true, desc: "" };
const extra = { group: false, draft: "", same: 0, over: "", gets: "", places: (n: number) => n + " мест", secret: true };
const info = (x = {}, y = {}) => new Map(placeInfo({ ...v, ...x }, { ...extra, ...y }).filter(Boolean).map((r: any) => [r[0], r[1]]));

test("меню: разделители не стоят по краям и подряд", () => {
  const f = () => {};
  const got = clean([false, null, ["a", f], null, false, null, ["b", f], null, undefined]);
  assert.deepEqual(got.map((x: any) => x && x[0]), ["a", null, "b"]);
});

test("меню: чужой текст экранируется, номера действий совпадают со списком", () => {
  const bad = "<img src=x>";
  const html = menuHtml(esc, { title: bad, code: true, info: [[bad, bad, true]], items: [[bad, () => {}], null, ["Удалить", () => {}, "bad"]] });
  assert.ok(!html.includes("<img"));
  assert.match(html, /data-i="2">Удалить/);
});

test("сведения о переменной не содержат значения", () => {
  for (const x of [{}, { mask: false }, { hidden: true, value: "" }]) assert.ok(![...info(x).values()].join().includes("secret-value"));
  assert.equal(info().get("Длина"), "12");
  assert.equal(info({ hidden: true }).has("Длина"), false);
  assert.equal(info({ mask: false }).get("Видимость"), "секрет виден в логах");
  assert.equal(info({}, { draft: "chg" }).get("Черновик"), "изменена");
});
