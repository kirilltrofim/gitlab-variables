import assert from "node:assert/strict";
import { after, test } from "node:test";
import { start } from "../server/index.ts";
import { hits } from "../server/usage.ts";
import { usageView } from "../web/usage.js";
import { fakeGitLab, type Place } from "./fake-gitlab.ts";

const open: { close: () => void }[] = [];
after(() => open.forEach((x) => x.close()));

test("поиск: только целое имя, строки из соседних кусков не повторяются", () => {
  const at = (startline: number, data: string) => ({ path: "a b/c#.yml", ref: "feature/x", startline, data });
  const got = hits([at(4, "SUPPORT: 1\nuse $PORT\nport"), at(5, "use $PORT\nport\n${PORT}"), at(9, "MY_PORT PORT2")], "PORT", "http://g/p");
  assert.deepEqual(got, [
    {
      path: "a b/c#.yml",
      url: "http://g/p/-/blob/feature/x/a%20b/c%23.yml",
      lines: [
        { n: 5, text: "use $PORT" },
        { n: 7, text: "${PORT}" },
      ],
    },
  ]);
});
test("поиск: в длинной строке видно место с именем", () => {
  const [f] = hits([{ path: "x", ref: "m", startline: 1, data: "z".repeat(500) + " KEY " + "y".repeat(500) }], "KEY", "");
  assert.match(f.lines[0].text, /^….*KEY.*…$/);
  assert.ok(f.lines[0].text.length < 210);
});

test("поиск через сервер: проекты, ошибки, проверка запроса", async () => {
  const place = (id: number, path: string, x: Partial<Place> = {}): Place => ({ id, path, vars: [], ...x });
  const f = await fakeGitLab({
    groups: [],
    projects: [
      place(1, "a/one", { files: { ".gitlab-ci.yml": "script:\n  - echo $KEY\n  - echo $KEY_2" } }),
      place(2, "a/two", { files: { x: "MONKEY" } }),
      place(3, "a/three", { deny: "read" }),
      place(4, "a/other", { files: { x: "KEY" } }),
    ],
  });
  open.push(f);
  const server = await start(async () => ({ url: f.url, token: "test-token" }), 0);
  open.push({ close: () => (server.closeAllConnections(), server.close()) });
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  while ((await (await fetch(base + "/api/state")).json()).status !== "ready") await new Promise((ok) => setTimeout(ok, 10));
  const post = (body: unknown) =>
    fetch(base + "/api/usage", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify(body),
    });
  assert.equal((await post({ key: "a.*", projects: [] })).status, 400);
  assert.equal((await post({ key: "KEY" })).status, 400);
  const lines = (await (await post({ key: "KEY", projects: ["a/one", "a/two", "a/three"] })).text())
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  assert.deepEqual(lines.pop(), { done: true });
  assert.ok(lines.every((x) => x.total === 3));
  const by = Object.fromEntries(lines.map((x) => [x.usage.project, x.usage]));
  assert.deepEqual(by["a/one"].files[0].lines, [{ n: 2, text: "- echo $KEY" }]);
  assert.equal(by["a/one"].files[0].url, `${f.url}/a/one/-/blob/master/.gitlab-ci.yml`);
  assert.deepEqual(by["a/two"].files, []);
  assert.equal(by["a/three"].error, "Код недоступен");
  for (const p of ["/usage.js", "/affected.js"]) assert.equal((await fetch(base + p)).status, 200);
});

test("окно поиска: чужой текст экранируется, «не найдено» не обещает лишнего", () => {
  const x = "<img src=x>";
  const view = (list: object[], more = {}) =>
    usageView({
      esc: (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";"),
      list,
      total: 2,
      done: false,
      error: "",
      ...more,
    }) as string;
  const found = view([{ project: x, files: [{ path: x, url: x, lines: [{ n: 1, text: x }] }] }, { project: "p", files: [], error: x }], {
    done: true,
  });
  assert.ok(!found.includes(x));
  assert.match(view([{ project: "p", files: [] }], { done: true }), /Имя не найдено.*ещё не значит/s);
  assert.match(view([{ project: "p", files: [], more: true }], { done: true }), /Слишком много похожих имён/);
  assert.match(view([{ project: "p", files: [] }]), /Проверено 1 из 2/);
});
