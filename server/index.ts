import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { apply } from "./apply.ts";
import { buildKey, runBuilds, stepBuild, tipOf, type Build, type BuildRequest } from "./build.ts";
import { createPfx, parseRequest } from "./cert.ts";
import { loadDeploys, matcher, refreshActive, refreshService, runDeploys, type DeployRequest, type Service } from "./deploy.ts";
import { loadAll, makeClient, pool, type Config } from "./gitlab.ts";
import type { Item, Snapshot, Variable } from "./types.ts";
import { findUsage } from "./usage.ts";

type LogEntry = {
  t: string;
  note: string;
  items: { s: "new" | "del" | "chg"; hv: boolean; b: Variable | null; a: Variable }[];
};
type State = { status: "setup" | "loading" | "ready" | "error"; error?: string; done: number; total: number };

const ENV_FILE = new URL("../.env", import.meta.url);

/** Читаем файл при каждом обновлении: после правки .env перезапуск не нужен. */
async function readConfig(): Promise<Config & { port: number; deployJobs: string }> {
  const file = parseEnv(await readFile(ENV_FILE, "utf8").catch(() => "")) as Record<string, string>;
  const get = (k: string) => (process.env[k] ?? file[k] ?? "").trim();
  return {
    url: get("GITLAB_URL"),
    token: get("GITLAB_TOKEN"),
    port: Number(get("PORT")) || 4180,
    deployJobs: get("DEPLOY_JOBS"),
  };
}

/** Меняет строки .env, не трогая остальные и комментарии. */
export function setEnv(text: string, values: Record<string, string>): string {
  for (const [key, value] of Object.entries(values)) {
    const line = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=.*$`, "gm");
    if (text.search(line) >= 0) text = text.replace(line, () => `${key}=${value}`);
    else text += (text && !text.endsWith("\n") ? "\n" : "") + `${key}=${value}\n`;
  }
  return text;
}

type Login = { GITLAB_URL?: string; GITLAB_TOKEN: string };
async function saveConfig(values: Login) {
  const fixed = Object.keys(values).find((k) => process.env[k]);
  if (fixed)
    throw Object.assign(new Error(`${fixed} задан переменной окружения. Уберите её и перезапустите программу.`), { status: 409 });
  try {
    const text = await readFile(ENV_FILE, "utf8").catch((e) => {
      if (e.code === "ENOENT") return "";
      throw e;
    });
    // `mode` действует только на новый файл. Где прав нет вовсе (диск Windows в WSL), вход это не останавливает
    await chmod(ENV_FILE, 0o600).catch(() => {});
    await writeFile(ENV_FILE, setEnv(text, values), { mode: 0o600 });
  } catch (e: any) {
    throw Object.assign(new Error(`Не удалось записать файл .env (${e.code}).`), { status: 500 });
  }
}

/** Проверяет форму подключения. Кавычки, пробелы и # сломали бы строку в .env. */
function parseLogin(body: any): Config {
  const bad = (m: string) => Object.assign(new Error(m), { status: 400 });
  const url = String(body?.url ?? "").trim(),
    token = String(body?.token ?? "").trim();
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol) || /[\s"'`#]/.test(url))
    throw bad("Адрес GitLab должен начинаться с https:// или http://");
  if (!token) throw bad("Введите токен.");
  if (!/^[\x21-\x7e]+$/.test(token) || /["'`#]/.test(token)) throw bad("В токене есть лишние символы. Скопируйте его ещё раз.");
  return { url, token };
}

const FILES: Record<string, [string, string]> = {
  "/": ["index.html", "text/html"],
  "/app.css": ["app.css", "text/css"],
  "/app.js": ["app.js", "text/javascript"],
  "/context.js": ["context.js", "text/javascript"],
  "/core.js": ["core.js", "text/javascript"],
  "/deploy.js": ["deploy.js", "text/javascript"],
  "/home.js": ["home.js", "text/javascript"],
  "/envs.js": ["envs.js", "text/javascript"],
  "/generate.js": ["generate.js", "text/javascript"],
  "/affected.js": ["affected.js", "text/javascript"],
  "/usage.js": ["usage.js", "text/javascript"],
  "/i18n.js": ["i18n.js", "text/javascript"],
  "/messages.js": ["messages.js", "text/javascript"],
};
const HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

/** Имя переменной. С `..` вместо имени запрос на удаление ушёл бы по адресу самого проекта. */
const KEY = /^[A-Za-z0-9_]{1,255}$/;

const hash = (s: string) => createHash("sha256").update(s).digest();
/** Сравнение, время которого не зависит от того, сколько символов совпало */
const equal = (a: string, b: string) => timingSafeEqual(hash(a), hash(b));

/**
 * `every`: как часто смотрим в GitLab на сборки и идущий деплой, мс.
 * `key`: ключ страницы. Без него сервер отвечает любой программе этого компьютера.
 */
export function start(
  config: () => Promise<Config & { deployJobs?: string }>,
  port: number,
  every = 10_000,
  save: (values: Login) => Promise<void> = saveConfig,
  key?: string,
) {
  let state: State = { status: "loading", done: 0, total: 0 };
  let host = "";
  let address = "";
  /** Адрес для формы подключения: остаётся после выхода */
  let formUrl = "";
  /** Растёт при смене GitLab или токена: начатое раньше чтение уже не к месту */
  let session = 0;
  let data: Snapshot = { entities: [], vars: [], unread: [] };
  let client: ReturnType<typeof makeClient> | null = null;
  let clientToken = "";
  /** Отдельная очередь для поиска по коду: его лимит в GitLab мал и не должен задерживать деплой */
  let search: Record<"of" | "client", ReturnType<typeof makeClient>> | undefined;
  let busy: Promise<unknown> | null = null;
  const log: LogEntry[] = [];
  let services: Service[] = [];
  let deploying = false;
  /** Сколько раз запускали деплой или сборку: прочитанное до запуска уже устарело */
  let launches = 0;
  /** Что читается прямо сейчас: две вкладки не читают один проект дважды */
  const reading = new Map<string, Promise<Service>>();
  /** За чем следим: вид на прошлой проверке, с какого времени он не меняется и когда спрашивали GitLab, мс */
  const calm = new Map<string, { text: string; since: number; asked: number }>();
  /** Пора ли спросить GitLab. При обычном `every` через 10 минут без изменений спрашиваем раз в 30 секунд, через час раз в минуту. */
  const due = (id: string, view: unknown) => {
    const text = JSON.stringify(view),
      now = Date.now();
    let x = calm.get(id);
    if (x?.text !== text) calm.set(id, (x = { text, since: now, asked: x?.asked ?? 0 }));
    const quiet = (now - x.since) / every;
    if (now - x.asked < every * (quiet > 360 ? 6 : quiet > 60 ? 3 : 1) * 0.9) return false;
    x.asked = now;
    return true;
  };
  const launch = () => {
    deploying = true;
    launches++;
    reading.clear();
  };
  /** Чтение, начатое во время запуска, тоже могло застать прежнее состояние */
  const landed = () => {
    launches++;
    reading.clear();
    deploying = false;
  };
  const builds = new Map<string, Build>();
  const withBuilds = (s: Service) => ({ ...s, builds: [...builds.values()].filter((b) => b.service === s.id) });
  let ticking: Promise<unknown> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  /** Кто-то ждёт конца шага: новых запусков в нём уже не начинаем */
  let waiting = 0;

  /** Следит за запущенными сборками, пока они есть. */
  const watch = () => {
    clearTimeout(timer);
    if (![...builds.values()].some((b) => b.state === "run")) return;
    timer = setTimeout(() => {
      ticking = tick()
        .catch((e) => console.error(e.name, e.message))
        .finally(watch);
    }, every);
    timer.unref();
  };
  async function tick() {
    const c = client;
    const may = () => !busy && !deploying && !waiting && client === c && state.status === "ready";
    if (!c || !may()) return;
    const mine = [...builds].filter(([, b]) => b.state === "run");
    let isDeploy: ReturnType<typeof matcher>;
    try {
      isDeploy = matcher((await config()).deployJobs);
    } catch (e: any) {
      for (const [, b] of mine) Object.assign(b, { state: "stop", jobs: [], note: `Автодеплой отменён. ${e.message}` });
      return;
    }
    const branch = (b: Build) => services.find((s) => s.id === b.service)?.branches.find((x) => x.ref === b.ref);
    const ready = mine.filter(([key, b]) => due(key, [{ ...b, seen: 0, misses: 0 }, branch(b)]));
    await pool(ready, 6, async ([key, b]) => {
      const fresh = await stepBuild(c, b, isDeploy, () => may() && builds.get(key) === b);
      const s = services.find((s) => s.id === b.service);
      // за это время ветку могли собрать ещё раз или открыть другой GitLab
      if (!fresh || !s || builds.get(key) !== b) return;
      // объект заменяем целиком: параллельное чтение не должно вписать в него задачи прежнего пайплайна
      s.branches = s.branches.map((x) => (x.ref === b.ref ? fresh : x));
    });
  }

  /** Загрузка и применение идут строго по одному. */
  const lock = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = fn().finally(() => (busy = null));
    busy = p;
    return p;
  };

  /** Забывает всё, что прочитано и сделано с прежним токеном. */
  const forget = () => {
    session++;
    address = host = "";
    client?.stop();
    search?.client.stop();
    client = null;
    search = undefined;
    data = { entities: [], vars: [], unread: [] };
    log.length = 0;
    services = [];
    builds.clear();
    reading.clear();
    calm.clear();
  };

  const refresh = () =>
    lock(async () => {
      state = { status: "loading", done: 0, total: 0 };
      try {
        const { url, token } = await config();
        formUrl = url;
        if (!url || !token) return void (state = { status: "setup", done: 0, total: 0 });
        if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol))
          return void (state = {
            status: "error",
            error: "GITLAB_URL в файле .env должен начинаться с https:// или http://",
            done: 0,
            total: 0,
          });
        // история другого GitLab здесь не к месту: её значения могли бы попасть в чужие проекты
        if (address !== url) forget();
        address = url;
        host = new URL(url).host;
        // клиент держит очередь и паузы, поэтому без нужды его не меняем
        if (!client || clientToken !== token) {
          client?.stop();
          search?.client.stop();
          client = makeClient({ url, token });
          clientToken = token;
          reading.clear();
        }
        data = await loadAll(client, (done, total) => (state = { status: "loading", done, total }));
        state = { status: "ready", done: 0, total: 0 };
      } catch (e: any) {
        state = { status: "error", error: e.message, done: 0, total: 0 };
      }
    });

  async function doApply(body: any) {
    const items = body?.items as Item[];
    const ok = (v: any) =>
      v === null ||
      (v &&
        ["e", "key", "value", "env", "desc"].every((k) => typeof v[k] === "string") &&
        KEY.test(v.key) &&
        ["mask", "prot", "hidden", "raw"].every((k) => typeof v[k] === "boolean") &&
        ["env_var", "file"].includes(v.type));
    if (
      !Array.isArray(items) ||
      !items.every(
        (x) =>
          x &&
          ok(x.before) &&
          ok(x.after) &&
          (x.before || x.after) &&
          (!x.before || !x.after || x.before.e === x.after.e) &&
          (x.need === undefined ||
            (Array.isArray(x.need) &&
              x.need.every(
                (n) =>
                  n &&
                  [n.e, n.key, n.env, n.value, n.type].every((v) => typeof v === "string") &&
                  [n.prot, n.hidden, n.raw].every((v) => typeof v === "boolean"),
              ))),
      )
    )
      throw Object.assign(new Error("Неверный запрос."), { status: 400 });
    const { results, fresh } = await apply(client!, data.entities, items);
    data.vars = [...data.vars.filter((v) => !fresh[v.e]), ...Object.values(fresh).flat()];
    const done = items.filter((_, i) => results[i].ok);
    const bare = (v: Variable) => ({ ...v, value: v.hidden ? "" : v.value });
    if (done.length)
      log.unshift({
        t: new Date().toISOString(),
        note: String(body.note ?? "").slice(0, 500),
        items: done.map(({ before: b, after: a }) => ({
          s: !b ? "new" : !a ? "del" : "chg",
          hv: !!(b?.hidden && a?.value),
          b: b && bare(b),
          a: bare((a ?? b)!),
        })),
      });
    return { results, fresh, log };
  }

  const json = async (req: IncomingMessage) => {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const p of req) {
      if ((size += p.length) > 50e6) throw Object.assign(new Error("Слишком большой запрос."), { status: 413 });
      parts.push(p);
    }
    try {
      return JSON.parse(Buffer.concat(parts).toString() || "{}");
    } catch {
      // текст ошибки не показываем: в нём может оказаться значение
      throw Object.assign(new Error("Неверный JSON в запросе."), { status: 400 });
    }
  };

  const server = createServer(async (req, res) => {
    const send = (code: number, body: unknown) =>
      res.writeHead(code, { ...HEADERS, "Content-Type": "application/json" }).end(JSON.stringify(body));
    try {
      // Входа нет, поэтому чужая страница в том же браузере не должна получить ответ:
      // Host защищает от подмены DNS, Origin от запросов с других сайтов.
      const real = (server.address() as any).port;
      const hosts = [`127.0.0.1:${real}`, `localhost:${real}`];
      if (!hosts.includes(req.headers.host ?? "")) return send(403, { error: "Неверный адрес." });
      const path = (req.url ?? "/").split("?")[0];
      if (key) {
        if (path.startsWith("/open/") && equal(path.slice(6), key))
          return res
            .writeHead(303, { ...HEADERS, Location: "/", "Set-Cookie": `key${real}=${key}; HttpOnly; SameSite=Strict; Path=/` })
            .end();
        // cookie общие для всех портов: с портом в имени две копии программы не мешают друг другу
        const name = `key${real}=`;
        const cookies = (req.headers.cookie ?? "").split("; ").filter((x) => x.startsWith(name));
        if (!cookies.some((x) => equal(x.slice(name.length), key)))
          return send(403, { error: "Откройте ссылку из терминала, где запущена программа. После каждого запуска она новая." });
      }
      if (req.method === "GET" && FILES[path]) {
        const [name, type] = FILES[path];
        const file = await readFile(new URL("../web/" + name, import.meta.url));
        return res.writeHead(200, { ...HEADERS, "Content-Type": type + "; charset=utf-8" }).end(file);
      }
      if (req.method === "GET" && path === "/api/state")
        // `read`: по каким сервисам уже прочитаны пайплайны
        return send(
          200,
          state.status === "ready"
            ? { ...state, host, url: address, ...data, log, read: services.map((s) => s.id) }
            : { ...state, url: formUrl },
        );
      if (req.method !== "POST") return send(404, { error: "Не найдено." });
      if (req.headers.origin !== `http://${req.headers.host}` || !req.headers["content-type"]?.startsWith("application/json"))
        return send(403, { error: "Запрос с другой страницы." });
      const body = await json(req);
      if (path === "/api/cert") {
        let q;
        try {
          q = parseRequest(body);
        } catch (e: any) {
          return send(400, { error: e.message });
        }
        return send(200, await createPfx(q));
      }
      if (path === "/api/refresh") {
        if (!busy) void refresh();
        return send(202, {});
      }
      // начатый шаг автодеплоя должен закончиться до применения и до ручного запуска
      if (["/api/apply", "/api/deploy/run", "/api/deploy/build", "/api/login", "/api/logout"].includes(path)) {
        waiting++;
        await ticking;
        waiting--;
      }
      if (path === "/api/apply") {
        if (busy || deploying || state.status !== "ready")
          return send(409, { error: "Сервер занят загрузкой или применением. Повторите через несколько секунд." });
        return send(200, await lock(() => doApply(body)));
      }
      if (path === "/api/login" || path === "/api/logout") {
        if (busy || deploying) return send(409, { error: "Сервер занят. Повторите через несколько секунд." });
        if (path === "/api/logout") {
          await lock(async () => {
            await save({ GITLAB_TOKEN: "" });
            forget();
            state = { status: "setup", done: 0, total: 0 };
          });
          return send(200, {});
        }
        const next = parseLogin(body);
        await lock(async () => {
          // прежний токен заменяем, только когда GitLab принял новый
          await makeClient(next)
            .call("GET", "/projects?min_access_level=40&simple=true&per_page=1")
            .then(({ data }) => {
              if (!Array.isArray(data)) throw new Error(`По адресу ${next.url} отвечает не GitLab API.`);
            })
            .catch((e) => {
              throw Object.assign(new Error(e.message), { status: 400 });
            });
          await save({ GITLAB_URL: next.url, GITLAB_TOKEN: next.token });
          forget();
        });
        void refresh();
        return send(202, {});
      }
      // отмена меняет только память, поэтому доступна всегда
      if (path === "/api/deploy/cancel") {
        const b = builds.get(buildKey({ service: String(body?.service), ref: String(body?.ref) }));
        if (b?.state === "run" && b.jobs.length) {
          // уже отправленный запуск не остановить, отменяем только будущие
          b.canceled = true;
          b.jobs = b.jobs.filter((x) => b.played.includes(x));
          b.note = b.jobs.length ? "Деплой уже запущен, остановить его можно в GitLab" : "Автодеплой отменён";
        }
        return send(200, { services: services.filter((s) => s.id === b?.service).map(withBuilds) });
      }
      if (path === "/api/usage") {
        const key = body?.key,
          only = body?.projects;
        if (
          typeof key !== "string" ||
          !KEY.test(key) ||
          !(Array.isArray(only) && only.every((x) => typeof x === "string"))
        )
          return send(400, { error: "Неверный запрос." });
        if (!client || state.status !== "ready") return send(409, { error: "Сервер занят. Повторите через несколько секунд." });
        if (search?.of !== client) search = { of: client, client: makeClient({ url: address, token: clientToken }, 2) };
        const from = session,
          wanted = new Set<string>(only);
        let gone = false;
        res.on("close", () => (gone = true));
        res.writeHead(200, { ...HEADERS, "Content-Type": "application/x-ndjson" });
        const line = (x: unknown) => res.write(JSON.stringify(x) + "\n");
        try {
          await findUsage(
            search.client,
            data.entities.filter((e) => wanted.has(e.path)),
            key,
            (usage, total) => line({ usage, total }),
            () => gone || from !== session,
            every / 5,
          );
          line(from === session ? { done: true } : { error: "Подключение к GitLab сменилось во время поиска." });
        } catch (e: any) {
          line({ error: e.status !== undefined ? e.message : "Внутренняя ошибка сервера." });
        }
        return res.end();
      }
      if (path.startsWith("/api/deploy/")) {
        if (!client || state.status !== "ready" || deploying)
          return send(409, { error: "Сервер занят. Повторите через несколько секунд." });
        const isDeploy = matcher((await config()).deployJobs);
        const c = client;
        if (path === "/api/deploy/load") {
          const only = body?.services;
          if (only !== undefined && !(Array.isArray(only) && only.every((x) => typeof x === "string")))
            return send(400, { error: "Неверный запрос." });
          const wanted = only && new Set<string>(only);
          const from = session,
            before = launches;
          // итоги сборок остальных групп на экране ещё нужны
          for (const [k, b] of builds) if (b.state !== "run" && (!wanted || wanted.has(b.service))) builds.delete(k);
          // по строке JSON на сервис, чтобы таблица заполнялась сразу
          res.writeHead(200, { ...HEADERS, "Content-Type": "application/x-ndjson" });
          const line = (x: unknown) => res.write(JSON.stringify(x) + "\n");
          let gone = false;
          res.on("close", () => (gone = true));
          try {
            const got = await loadDeploys(
              c,
              data.entities.filter((e) => !wanted || wanted.has(e.path)),
              isDeploy,
              (service, total) => {
                // вышли из GitLab: дочитывать остальное с прежним токеном незачем
                if (from !== session)
                  throw Object.assign(new Error("Данные изменились во время чтения. Обновите список."), { status: 409 });
                line({ service: withBuilds(service), total });
              },
              reading,
              () => gone,
            );
            if (from !== session || before !== launches) line({ error: "Данные изменились во время чтения. Обновите список." });
            else {
              // остальные прочитанные раньше сервисы остаются
              const fresh = new Set(got.map((s) => s.id));
              services = [...services.filter((s) => !fresh.has(s.id)), ...got].sort((a, b) => a.id.localeCompare(b.id));
              line({ done: true });
            }
          } catch (e: any) {
            line({ error: e.status !== undefined ? e.message : "Внутренняя ошибка сервера." });
          }
          return res.end();
        }
        if (path === "/api/deploy/status") {
          const refs = body?.refs;
          const strings = (x: unknown) => Array.isArray(x) && x.every((r) => typeof r === "string");
          if (refs !== undefined && !(refs && typeof refs === "object" && !Array.isArray(refs) && Object.values(refs).every(strings)))
            return send(400, { error: "Неверный запрос." });
          const list = services.filter((s) => Array.isArray(body?.services) && body.services.includes(s.id));
          // сбой одного проекта не должен останавливать обновление остальных
          const failed: string[] = [];
          // `live`: страница сама следит за идущим деплоем. Сколько бы вкладок ни спрашивало, в GitLab ходим раз в `every`
          const live = body?.live === true;
          await pool(list, 8, async (s) => {
            if (live && !due(s.id, s.branches)) return;
            const built = (ref: string) => builds.get(buildKey({ service: s.id, ref }))?.state === "run";
            await (live ? refreshActive(c, s, isDeploy, built) : refreshService(c, s, isDeploy, refs?.[s.id])).catch(() => failed.push(s.id));
          });
          return send(200, { services: list.map(withBuilds), failed });
        }
        const text = (...v: unknown[]) => v.every((x) => typeof x === "string" && x);
        if (path === "/api/deploy/tips") {
          const list = body?.branches as { service: string; ref: string }[];
          if (!Array.isArray(list) || !list.every((q) => q && text(q.service, q.ref)))
            return send(400, { error: "Неверный запрос." });
          const tips: unknown[] = [];
          await pool(list, 8, async ({ service, ref }) => {
            const s = services.find((s) => s.id === service && s.branches.some((b) => b.ref === ref));
            const tip = s
              ? await tipOf(c, s.gid, ref).catch((e: any) => ({ error: e.message as string }))
              : { error: "Ветка уже не та, что на экране. Обновите список." };
            tips.push({ service, ref, ...tip });
          });
          return send(200, { tips });
        }
        if (path === "/api/deploy/build") {
          const list = body?.builds as BuildRequest[];
          if (
            !Array.isArray(list) ||
            !list.length ||
            !list.every(
              (q) =>
                q &&
                text(q.service, q.ref, q.sha) &&
                Number.isInteger(q.newest) &&
                Array.isArray(q.jobs) &&
                q.jobs.every((x) => text(x)),
            ) ||
            new Set(list.map(buildKey)).size < list.length
          )
            return send(400, { error: "Неверный запрос." });
          if (busy || deploying) return send(409, { error: "Сейчас применяются переменные. Повторите через несколько секунд." });
          launch();
          try {
            const results = await runBuilds(c, services, list, builds);
            const ids = new Set(list.map((q) => q.service));
            return send(200, { results, services: services.filter((s) => ids.has(s.id)).map(withBuilds) });
          } finally {
            landed();
            watch();
          }
        }
        if (path === "/api/deploy/run") {
          const list = body?.jobs as DeployRequest[];
          if (
            !Array.isArray(list) ||
            !list.length ||
            !list.every(
              (q) =>
                q &&
                typeof q.service === "string" &&
                Number.isInteger(q.job) &&
                typeof q.status === "string" &&
                Number.isInteger(q.newest),
            ) ||
            new Set(list.map((q) => q.job)).size < list.length
          )
            return send(400, { error: "Неверный запрос." });
          // во время применения переменных деплой мог бы взять половину старых значений
          if (busy || deploying) return send(409, { error: "Сейчас применяются переменные. Повторите через несколько секунд." });
          launch();
          try {
            const results = await runDeploys(c, services, list, isDeploy);
            const ids = new Set(list.map((q) => q.service));
            return send(200, { results, services: services.filter((s) => ids.has(s.id)).map(withBuilds) });
          } finally {
            landed();
          }
        }
      }
      send(404, { error: "Не найдено." });
    } catch (e: any) {
      // тело запроса и ответа не логируем: там значения
      if (!e.status) console.error(e.name, e.message);
      if (!res.headersSent) send(e.status ?? 500, { error: e.status ? e.message : "Внутренняя ошибка сервера." });
    }
  });
  server.on("close", () => clearTimeout(timer));
  void refresh();
  return new Promise<typeof server>((ok, no) => server.once("error", no).listen(port, "127.0.0.1", () => ok(server)));
}

if (import.meta.main) {
  const { port } = await readConfig();
  const key = randomBytes(32).toString("hex");
  start(readConfig, port, undefined, undefined, key).then(
    () => console.log(`Откройте http://127.0.0.1:${port}/open/${key}`),
    (e) => {
      console.error(e.code === "EADDRINUSE" ? `Порт ${port} занят. Укажите другой PORT в файле .env.` : e.message);
      process.exit(1);
    },
  );
}
