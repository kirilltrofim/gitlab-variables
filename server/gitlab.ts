import type { Entity, Snapshot, Variable } from "./types.ts";

export type Config = { url: string; token: string };
type Row = Record<string, any>;

export class GitLabError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Выполняет задачи не больше чем по `n` одновременно. */
export async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  const queue = items.values();
  let failed = false;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      for (const item of queue) {
        // после ошибки результат уже никому не нужен: новых задач не начинаем
        if (failed) return;
        try {
          await fn(item);
        } catch (e) {
          failed = true;
          throw e;
        }
      }
    }),
  );
}

/** Ошибки GitLab приходят строкой, списком или объектом «поле: [причины]». */
function reason(body: any): string {
  const m = body?.message ?? body?.error_description ?? body?.error;
  if (!m) return "";
  if (typeof m === "string") return m;
  if (Array.isArray(m)) return m.join("; ");
  return Object.entries(m)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`)
    .join("; ");
}

function explain(status: number, body: any): string {
  const why = reason(body);
  if (status === 401) return "GitLab не принял токен: возможно, он истёк, отозван или скопирован не полностью.";
  if (body?.error === "insufficient_granular_scope")
    return `Токену не хватает точечных прав. ${reason({ message: body.error_description })}`;
  if (body?.error === "insufficient_scope") return "Токену не хватает прав: для изменений нужен токен с правом api.";
  if (status === 403)
    return "Нет прав: для проекта нужна роль Maintainer, для группы Owner." + (why ? ` Ответ GitLab: ${why}` : "");
  return `GitLab ответил ${status}${why ? ": " + why : ""}`;
}

/** Столько запросов к GitLab идёт одновременно, сколько бы частей программы их ни просили */
const LIMIT = 6;
/** Дольше этого не ждём молча: говорим человеку, когда повторить */
const MAX_PAUSE = 60_000;
/** Начатую замену переменной не бросаем и при долгой паузе: удалённое значение пропало бы */
const HOLD = 60 * 60_000;
/** После стольких отказов подряд считаем, что GitLab лежит. Больше одной волны запросов: короткий сбой прокси ловят все шесть сразу */
const TIRED = 12;
/** GitLab или прокси перед ним перегружены. Обычный 500 сюда не входит: это ошибка одного запроса. */
const OVERLOAD = [502, 503, 504];

/** Общая очередь запросов: пауза, о которой попросил GitLab, действует сразу на все. */
function makeQueue(limit: number, patience: number) {
  let active = 0,
    held = 0,
    resume = 0,
    until = 0;
  const waiting: (() => void)[] = [];
  const pause = (ms: number) => void (resume = Math.max(resume, Date.now() + Math.min(MAX_PAUSE, ms)));
  return {
    pause,
    /** `Retry-After` в секундах. Слишком долгую паузу не выжидаем, но и раньше срока не спрашиваем. */
    later(wait: number, otherwise: number) {
      if (wait * 1000 > patience) until = Math.max(until, Date.now() + wait * 1000);
      else pause(wait > 0 ? wait * 1000 : otherwise);
    },
    /** Сколько ещё нельзя обращаться к GitLab, мс */
    closed() {
      const ms = Math.max(0, until - Date.now());
      return held && ms <= HOLD ? 0 : ms;
    },
    hold: (n: number) => void (held += n),
    async enter() {
      // место передаёт тот, кто его освободил, поэтому счётчик здесь не меняется
      if (active < limit) active++;
      else await new Promise<void>((ok) => waiting.push(ok));
      // за время ожидания паузу могли продлить
      for (let ms; (ms = Math.max(resume, held && until - Date.now() <= HOLD ? until : 0) - Date.now()) > 0;) await sleep(ms);
    },
    leave() {
      const next = waiting.shift();
      if (next) next();
      else active--;
    },
    /** Запас лимита кончается: растягиваем остаток до его обновления, не дожидаясь отказа. */
    pace(h: Headers) {
      const num = (name: string) => Number(h.get(name) ?? NaN);
      const left = num("ratelimit-remaining");
      if (!(left < num("ratelimit-limit") / 10)) return;
      // время берём из ответа: часы компьютера и GitLab могут расходиться
      const ms = num("ratelimit-reset") * 1000 - (Date.parse(h.get("date") ?? "") || Date.now());
      // после паузы проснутся сразу все занятые места, поэтому она во столько же раз длиннее
      if (ms > 0) pause(Math.min(ms, (ms * active) / (Math.max(0, left) + 1)));
    },
  };
}

export function makeClient({ url, token }: Config, limit = LIMIT, timeout = 30_000, patience = MAX_PAUSE) {
  const root = url.replace(/\/+$/, "").replace(/\/api\/v4$/, "") + "/api/v4";
  const queue = makeQueue(limit, patience);
  let stopped = false;
  /** Сколько раз подряд GitLab был перегружен или не успел ответить */
  let failures = 0;

  /** GitLab попросил долгую паузу */
  const blocked = (status = 429) =>
    queue.closed() ? new GitLabError(status, `GitLab просит подождать. Повторите через ${Math.ceil(queue.closed() / 60_000)} мин.`) : null;
  /** Причина бросить долгое чтение: дальше будет то же самое */
  const trouble = () =>
    blocked() ?? (failures >= TIRED ? new GitLabError(0, "GitLab перегружен или не отвечает. Повторите через несколько минут.") : null);

  /** Один запрос вместе с чтением ответа: место в очереди занято, пока ответ не дошёл целиком. */
  async function send(method: string, path: string, body: Row | undefined, attempt: number, giveUp: boolean) {
    await queue.enter();
    try {
      // пока ждали очереди, могли выйти из GitLab: прежний токен больше не используем
      if (stopped) throw new GitLabError(409, "Данные изменились во время чтения. Обновите список.");
      const no = giveUp ? trouble() : blocked();
      if (no) throw no;
      const res = await fetch(root + path, {
        method,
        headers: { "PRIVATE-TOKEN": token, ...(body && { "Content-Type": "application/json" }) },
        body: body && JSON.stringify(body),
        // при редиректе fetch отправил бы токен на другой адрес
        redirect: "manual",
        signal: AbortSignal.timeout(timeout),
      });
      // паузу ставим до освобождения места, иначе следующий запрос успел бы проскочить
      const over = OVERLOAD.includes(res.status);
      failures = over ? failures + 1 : 0;
      if (over || res.status === 429)
        queue.later(Number(res.headers.get("retry-after")), over ? 500 * 2 ** attempt + Math.random() * 250 : 1000 * 2 ** attempt);
      else queue.pace(res.headers);
      const text = await res.text().catch((e: any) => {
        throw new GitLabError(0, `Ответ GitLab оборвался (${e?.cause?.code ?? e?.name ?? ""}).`);
      });
      return { res, text };
    } finally {
      queue.leave();
    }
  }

  /** `giveUp`: не повторять и не ждать, когда GitLab лежит */
  async function call(method: string, path: string, body?: Row, giveUp = false): Promise<{ data: any; headers: Headers }> {
    for (let attempt = 0; ; attempt++) {
      let res: Response, text: string;
      try {
        ({ res, text } = await send(method, path, body, attempt, giveUp));
      } catch (e: any) {
        if (e instanceof GitLabError) throw e;
        const late = e?.name === "TimeoutError";
        if (late) failures++;
        if (giveUp && trouble()) throw trouble();
        // запись не повторяем: неизвестно, дошла ли она. Не успевшему за полминуты GitLab хватит одного повтора
        if (method === "GET" && attempt < (late ? 1 : 2)) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        const code = e?.cause?.code ?? e?.name ?? "";
        const tls = /CERT|SELF_SIGNED|ISSUER/.test(code);
        throw new GitLabError(
          0,
          tls ? `Сертификат GitLab не прошёл проверку (${code}).` : `GitLab не отвечает по адресу ${url} (${code}).`,
        );
      }
      const over = OVERLOAD.includes(res.status),
        no = over || res.status === 429 ? (giveUp ? trouble() : blocked(res.status)) : null;
      if (no) throw no;
      if (res.status === 429 && attempt < 6) continue;
      if (res.status >= 500 && method === "GET" && attempt < 2) {
        // при перегрузке ждёт вся очередь
        if (!over) await sleep(500 * 2 ** attempt);
        continue;
      }
      if (res.status >= 300 && res.status < 400) {
        throw new GitLabError(
          res.status,
          `GitLab перенаправляет на другой адрес (${res.headers.get("location") ?? "?"}). Укажите в GITLAB_URL точный адрес.`,
        );
      }
      let data: any = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        if (res.ok) throw new GitLabError(res.status, `По адресу ${url} отвечает не GitLab API.`);
      }
      if (!res.ok) throw new GitLabError(res.status, explain(res.status, data));
      return { data, headers: res.headers };
    }
  }

  async function all(path: string, giveUp = false): Promise<Row[]> {
    const rows: Row[] = [];
    for (let page = "1"; page;) {
      const { data, headers } = await call("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`, undefined, giveUp);
      if (!Array.isArray(data)) throw new GitLabError(200, `По адресу ${url} отвечает не GitLab API.`);
      rows.push(...data);
      page = headers.get("x-next-page") ?? "";
    }
    return rows;
  }
  return {
    url,
    call,
    all,
    blocked,
    trouble,
    /** Пока идёт `run`, долгую паузу выжидаем, а не отказываем */
    async hold<T>(run: () => Promise<T>) {
      queue.hold(1);
      try {
        return await run();
      } finally {
        queue.hold(-1);
      }
    },
    /** Прежние отказы забыты: человек просит попробовать ещё раз */
    again: () => void (failures = 0),
    /** Новых запросов с этим токеном больше не будет */
    stop: () => void (stopped = true),
  };
}
export type Client = ReturnType<typeof makeClient>;

export const varsPath = (e: Entity) => `/${e.t === "g" ? "groups" : "projects"}/${e.gid}/variables`;

const fromGitLab = (e: string, r: Row): Variable => ({
  e,
  key: r.key,
  value: r.hidden ? "" : (r.value ?? ""),
  env: r.environment_scope ?? "*",
  mask: !!r.masked,
  prot: !!r.protected,
  hidden: !!r.hidden,
  type: r.variable_type === "file" ? "file" : "env_var",
  raw: !!r.raw,
  desc: r.description ?? "",
});

export const listVars = async (c: Client, e: Entity, giveUp = false) => (await c.all(varsPath(e), giveUp)).map((r) => fromGitLab(e.path, r));

/** Все проекты с ролью Maintainer и группы с ролью Owner вместе с их переменными. */
export async function loadAll(c: Client, progress: (done: number, total: number) => void = () => {}): Promise<Snapshot> {
  c.again();
  const [groups, projects] = await Promise.all([
    c.all("/groups?min_access_level=50&order_by=id&sort=asc", true),
    c.all("/projects?min_access_level=40&archived=false&simple=true&order_by=id&sort=asc", true),
  ]);
  const map = new Map<string, Entity>();
  for (const g of groups) map.set(g.full_path, { id: g.full_path, path: g.full_path, t: "g", gid: g.id, edit: true });
  for (const p of projects)
    map.set(p.path_with_namespace, { id: p.path_with_namespace, path: p.path_with_namespace, t: "p", gid: p.id, edit: true });
  const readable = [...map.values()];
  // родительские группы без роли Owner нужны, чтобы собрать дерево
  for (const { path } of readable)
    for (let p = path; p.includes("/");) {
      p = p.slice(0, p.lastIndexOf("/"));
      if (!map.has(p)) map.set(p, { id: p, path: p, t: "g", gid: 0, edit: false });
    }

  const vars: Variable[] = [];
  const unread: Snapshot["unread"] = [];
  let done = 0;
  progress(0, readable.length);
  await pool(readable, 12, async (e) => {
    try {
      vars.push(...(await listVars(c, e, true)));
    } catch (err: any) {
      const stop = err.status === 401 ? err : c.trouble();
      if (stop) throw stop;
      e.edit = false;
      unread.push({ path: e.path, error: err.message });
    }
    progress(++done, readable.length);
  });
  const entities = [...map.values()].sort((a, b) => a.path.localeCompare(b.path));
  vars.sort((a, b) => a.e.localeCompare(b.e) || a.key.localeCompare(b.key) || a.env.localeCompare(b.env));
  return { entities, vars, unread };
}
