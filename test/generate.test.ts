import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { test } from "node:test";
import { below, KINDS, settings, strength } from "../web/generate.js";
import { maskProblem } from "../web/core.js";

const kind = (id: string): any => KINDS.find((k) => k.id === id);
const make = (id: string, o = {}) => kind(id).make(settings(kind(id), o));

test("генератор: каждый вид с настройками по умолчанию подходит для маскируемой переменной", async () => {
  for (const k of KINDS as any[]) {
    if (k.id === "cert" || k.id === "num") continue;
    const got = await k.make(settings(k));
    for (const v of typeof got === "string" ? [got] : got.map((p: any) => p.store))
      assert.equal(maskProblem(v, true), "", `${k.id}: ${v}`);
  }
});
test("генератор: пароль содержит все выбранные наборы и ничего лишнего", () => {
  for (let i = 0; i < 300; i++) {
    const v = make("pw", { len: 8, symbols: "ci" });
    assert.equal(v.length, 8);
    for (const re of [/[a-z]/, /[A-Z]/, /[2-9]/, /[-_.~+=:@/]/]) assert.match(v, re);
    assert.doesNotMatch(v, /[0O1lI]/);
    assert.equal(maskProblem(v, false), "");
  }
  assert.match(make("pw", { lower: false, upper: false, alike: false }), /^\d{32}$/);
  assert.throws(() => make("pw", { lower: false, upper: false, digits: false }), /набор/);
});
test("генератор: форматы идентификаторов и токенов", () => {
  assert.match(make("uuid"), /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  const v7 = make("uuid", { ver: "7" });
  assert.match(v7, /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  assert.ok(Math.abs(parseInt(v7.replaceAll("-", "").slice(0, 12), 16) - Date.now()) < 5000);
  assert.match(make("uuid", { dash: false, upper: true }), /^[\dA-F]{32}$/);
  assert.match(make("ulid"), /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
  assert.match(make("token", { prefix: "glx-", len: 20 }), /^glx-[A-Za-z0-9]{20}$/);
  assert.equal(Buffer.from(make("b64", { len: 48 }), "base64").length, 48);
  assert.equal(Buffer.from(make("b64", { len: 48, abc: "url" }), "base64url").length, 48);
  assert.match(make("hex", { len: 16 }), /^[\da-f]{32}$/);
  assert.match(make("say", { len: 4, cap: true, digits: true }), /^([A-Z][a-z]{5}-){4}\d\d$/);
});
test("генератор: шаблон, свои символы и число", () => {
  assert.match(make("mask", { tpl: "\\A-AAa99-*#\\" }), /^A-[A-Z]{2}[a-z]\d\d-[A-Za-z0-9][\da-f]\\$/);
  assert.throws(() => make("mask", { tpl: "\\A--" }), /случайного/);
  assert.match(make("abc", { chars: "aab", len: 50 }), /^[ab]{50}$/);
  assert.throws(() => make("abc", { chars: "aaa" }), /два/);
  const seen = new Set(Array.from({ length: 300 }, () => make("num", { min: 3, max: 5 })));
  assert.deepEqual([...seen].sort(), ["3", "4", "5"]);
  assert.throws(() => make("num", { min: 9, max: 5 }), /больше/);
});
test("генератор: числа равномерны, настройки приводятся к допустимым", () => {
  const n = [0, 0, 0];
  for (let i = 0; i < 9000; i++) n[below(3)]++;
  for (const x of n) assert.ok(x > 2700 && x < 3300, String(n));
  const s = (o: any) => settings(kind("pw"), o);
  assert.equal(s({ len: "9999" }).len, 512);
  assert.equal(s({ len: "" }).len, 32);
  assert.equal(s({ len: 1, symbols: "zz", lower: "yes" }).symbols, "no");
  assert.equal(s({ lower: "yes" }).lower, true);
  assert.equal(s(null).len, 32);
  assert.match(strength(200), /200 бит/);
});
test("генератор: пары ключей рабочие, SSH собран по формату", async () => {
  for (const alg of ["rsa2048", "p256", "p384", "ed"]) {
    const [a, b] = await make("pem", { alg });
    assert.equal(a.suffix, "PRIVATE_KEY_BASE64");
    const key = createPrivateKey(Buffer.from(a.store, "base64").toString()),
      pub = createPublicKey(b.value),
      hash = alg === "ed" ? null : "sha256";
    assert.ok(verify(hash, Buffer.from("x"), pub, sign(hash, Buffer.from("x"), key)), alg);
  }
  const [a, b] = await make("ssh", { form: "raw", note: "сборка" });
  assert.match(a.store, /^-----BEGIN OPENSSH PRIVATE KEY-----\n[\s\S]+\n-----END OPENSSH PRIVATE KEY-----\n$/);
  const raw = Buffer.from(a.store.replace(/-----.*-----/g, ""), "base64"),
    blob = Buffer.from(b.value.split(" ")[1], "base64");
  assert.ok(raw.includes(blob));
  assert.match(b.value, /^ssh-ed25519 \S+ сборка\n$/);
});
