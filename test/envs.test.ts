import assert from "node:assert/strict";
import { test } from "node:test";
import { envPick, envStrip, kind, propsView, termView } from "../web/envs.js";

const log = (x = {}) => termView({ key: "TOKEN", value: "secret-value", envs: ["production"], vis: "m", prot: false, file: false, expand: false, ...x });

test("рисунок окружения выбирается по имени", () => {
  const got = ["*", "production", "prod-eu", "live", "staging", "preprod", "dev", "qa", "review/*", "demo", "product-demo"].map(kind);
  assert.deepEqual(got, ["all", "prod", "prod", "prod", "stag", "stag", "dev", "dev", "rev", "oth", "oth"]);
});

test("имена окружений и ключ экранируются", () => {
  const bad = '"><img src=x>';
  for (const html of [envPick([bad], bad, (e: string) => e), envStrip([bad]), log({ key: bad, envs: [bad] }), log({ vis: "v", value: bad })])
    assert.ok(!html.includes("<img"));
});

test("пример лога: значение попадает в разметку, только если оно видно в логах", () => {
  for (const vis of ["m", "h"]) assert.ok(!log({ vis }).includes("secret-value"));
  assert.ok(log({ vis: "v" }).includes("secret-value"));
});

test("«Скрыта навсегда» есть только при создании и у уже скрытой", () => {
  const has = (v: object) => propsView(v).includes('value="h"');
  assert.deepEqual([has({}), has({ exists: true }), has({ exists: true, lock: true, hidden: true })], [true, false, true]);
});
