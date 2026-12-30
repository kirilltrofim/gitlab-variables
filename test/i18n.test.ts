// Каждый русский текст страницы должен иметь английскую пару. Один файл: FILES=deploy.js node --test test/i18n.test.ts
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "acorn";

const RU = /[а-яё]/i;
const web = new URL("../web/", import.meta.url);
const files = process.env.FILES?.split(",") ?? readdirSync(web).filter((f) => f.endsWith(".js") && f !== "messages.js");
const holes = (n: any): number => (n?.type === "TemplateLiteral" ? n.expressions.length : 0);

for (const file of files)
  test(`переведён весь текст: ${file}`, () => {
    const source = readFileSync(new URL(file, web), "utf8");
    const lost: string[] = [];
    const walk = (n: any, ru = false, en = false) => {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) return n.forEach((x) => walk(x, ru, en));
      const text = n.type === "Literal" && !n.regex ? String(n.value) : n.type === "TemplateElement" ? n.value.raw : "";
      if (RU.test(text) && !ru) lost.push(`${n.loc.start.line}: ${en ? "русский текст в английском: " : ""}${text.trim().slice(0, 90)}`);
      if (n.type === "CallExpression" && ["t", "count"].includes(n.callee.name)) {
        const from = n.callee.name === "t" ? 0 : 1;
        if (n.arguments.length !== from + 2) lost.push(`${n.loc.start.line}: нужна пара текстов`);
        if (from) walk(n.arguments[0]);
        walk(n.arguments[from], true);
        walk(n.arguments[from + 1], false, true);
        if (holes(n.arguments[from]) !== holes(n.arguments[from + 1])) lost.push(`${n.loc.start.line}: в паре разное число подстановок`);
        return;
      }
      for (const k in n) if (k !== "loc") walk(n[k], ru, en);
    };
    walk(parse(source, { ecmaVersion: "latest", sourceType: "module", locations: true }));
    assert.deepEqual(lost, []);
  });

test("переведены все сообщения серверов", async () => {
  const { english } = await import("../web/messages.js");
  const { stripTypeScriptTypes } = await import("node:module");
  const lost: string[] = [];
  // начала и концы сообщений, которые сервер ищет или приклеивает; целые сообщения проверяет следующий тест
  const PARTS = [", автодеплой отменён", "деплой упал", "деплой отменён", "упал", "отменён", ": деплой X", "Нет прав:"];
  PARTS.push("Ответ GitLab:", "Ответ GitLab: X", "Прежний токен мог остаться в хранилище.", "Неверный адрес страницы.", "вшитое выражение верное", "Неизвестный текст");
  const check = (at: string, text: string) => {
    if (PARTS.includes(text.trim())) return;
    // хвост в конце строки в Rust: либо пустой, либо отдельное сообщение
    if (at.endsWith(".rs") && text.endsWith("X") && !RU.test(english(text.slice(0, -1)))) return;
    if (RU.test(text) && RU.test(english(text))) lost.push(`${at}: ${text.slice(0, 120)}`);
  };
  const server = new URL("../server/", import.meta.url);
  for (const f of readdirSync(server)) {
    const walk = (n: any) => {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) return n.forEach(walk);
      // это печатается в консоль, а не на странице
      if (n.type === "CallExpression" && n.callee.object?.name === "console") return;
      if (n.type === "Literal" && typeof n.value === "string") check(f, n.value);
      if (n.type === "TemplateLiteral") check(f, n.quasis.map((q: any) => q.value.cooked).join("X"));
      for (const k in n) walk(n[k]);
    };
    walk(parse(stripTypeScriptTypes(readFileSync(new URL(f, server), "utf8")), { ecmaVersion: "latest", sourceType: "module" }));
  }
  // в Rust тексты достаём проще: строки в кавычках без проверок «такого не бывает»
  for (const dir of ["../src-tauri/server/src/", "../src-tauri/src/"]) {
    const src = new URL(dir, import.meta.url);
    for (const f of readdirSync(src).filter((x) => x.endsWith(".rs")))
      for (const line of readFileSync(new URL(f, src), "utf8").split("\n"))
        if (!/^\s*\/\/|expect\(|eprintln!|unreachable!/.test(line))
          for (const [, text] of line.matchAll(/"((?:[^"\\]|\\.)*)"/g)) check(f, text.replace(/\{\w*\}/g, "X"));
  }
  assert.deepEqual(lost, []);
});

test("составные сообщения переводятся целиком", async () => {
  const { english, translated } = await import("../web/messages.js");
  const same = (ru: string, en: string) => assert.equal(english(ru), en);
  same("В ветке появился более новый пайплайн, автодеплой отменён", "The branch has a newer pipeline, auto-deploy canceled");
  same(
    "GitLab ответил 502 Сборка могла запуститься: проверьте в GitLab, прежде чем повторять.",
    "GitLab answered 502 The build may have started: check GitLab before you try again.",
  );
  same(
    "Не удалось узнать состояние. GitLab не отвечает по адресу https://gitlab.test (ETIMEDOUT).",
    "Could not check the status. GitLab does not respond at https://gitlab.test (ETIMEDOUT).",
  );
  same("deploy-prod: деплой упал. Уже задеплоено: deploy-dev, deploy-stage", "deploy-prod: deploy failed. Already deployed: deploy-dev, deploy-stage");
  same("Задеплоено: deploy-dev. Собирается более новый коммит, автодеплой отключён", "Deployed: deploy-dev. A newer commit is being built, auto-deploy is off");
  same("acme/api, main: deploy-prod. GitLab не отвечает, проверьте деплой там.", "acme/api, main: deploy-prod. GitLab does not respond, check the deploy there.");
  same("acme/api, main. Сборка упала", "acme/api, main. Build failed");
  same(
    "Успешно: 2, неудачно: 2. acme/api, main. deploy-prod: деплой отменён",
    "Succeeded: 2, failed: 2. acme/api, main. deploy-prod: deploy canceled",
  );
  same(
    "Автодеплой отменён: ждёт ручного запуска approve. Уже задеплоено: deploy-dev",
    "Auto-deploy canceled: approve is waiting for a manual start. Already deployed: deploy-dev",
  );
  const refused = "GitLab не разрешил запуск. Возможно, у вас нет прав на эту ветку или окружение, или в проекте запрещён повтор устаревшего деплоя.";
  const refusedEn =
    "GitLab did not allow the start. You may lack permission for this branch or environment, or the project may forbid repeating an outdated deploy.";
  same(`deploy-prod: ${refused}`, `deploy-prod: ${refusedEn}`);
  same(
    `acme/api, main. deploy-prod: ${refused} Ответ GitLab: 403. Уже задеплоено: deploy-dev`,
    `acme/api, main. deploy-prod: ${refusedEn} GitLab answered: 403. Already deployed: deploy-dev`,
  );
  same(
    "deploy: Токену не хватает прав: для изменений нужен токен с правом api.",
    "deploy: The token lacks permission: making changes needs a token with the api scope.",
  );
  same("deploy: GitLab ответил 400: bad request", "deploy: GitLab answered 400: bad request");
  same("Предыдущие этапы не пройдены.", "Previous stages have not passed.");
  same("Неизвестный текст", "Неизвестный текст");
  // значения, описания и комментарии человека не трогаем
  const answer = { error: "Не найдено.", items: [{ value: "Не найдено.", desc: "Закрыть", why: "Уже выполняется" }], log: [{ note: "Сборка упала" }] };
  assert.deepEqual(translated(answer), {
    error: "Not found.",
    items: [{ value: "Не найдено.", desc: "Закрыть", why: "Already running" }],
    log: [{ note: "Сборка упала" }],
  });
});

test("у русских текстов index.html есть английская пара", () => {
  const html = readFileSync(new URL("index.html", web), "utf8").replace(/<title>.*?<\/title>/, "");
  const lost: string[] = [];
  for (const [tag, attrs] of html.matchAll(/<\w+((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>/g))
    for (const [, name, text] of attrs.matchAll(/([\w-]+)="([^"]*)"/g))
      if (RU.test(text) && !name.startsWith("data-en") && !attrs.includes(`data-en-${name}="`)) lost.push(tag);
  // текст кнопки стоит после значка, поэтому ищем ближайший открытый тег с data-en
  const open: string[] = [];
  for (const [, close, tag, empty, text] of html.matchAll(/<(\/?)([^>]*?)(\/?)>([^<]*)/g)) {
    if (close) open.pop();
    else if (!empty && !/^(!|meta|link|input)/.test(tag)) open.push(tag);
    if (RU.test(text) && !/ data-en="/.test(open.at(-1) ?? "")) lost.push(text.trim());
  }
  assert.deepEqual(lost, []);
});
