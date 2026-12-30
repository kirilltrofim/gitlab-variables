import { GitLabError, pool, type Client } from "./gitlab.ts";
import type { Entity } from "./types.ts";

type Row = Record<string, any>;
export type DeployJob = {
  id: number;
  name: string;
  stage: string;
  status: string;
  /** Когда задача закончилась или создана */
  at: string;
  /** Когда задача началась: в этот момент она получает переменные */
  start: string;
  ready: boolean;
  /** Почему запустить нельзя */
  why: string;
  /** Незапущенные задачи этого и следующих этапов: после деплоя GitLab может запустить их сам */
  after: string[];
  /** Задача прежнего этапа, которая не пройдена и сама уже не пройдёт */
  stuck?: { name: string; status: string };
};
export type Branch = {
  kind: "main" | "dev" | "feature";
  ref: string;
  /** Самый новый пайплайн ветки на момент чтения. Перед запуском сверяем, что он всё ещё последний. */
  newest: { id: number; status: string; url: string };
  pipeline: { id: number; status: string; url: string; sha: string; title: string };
  jobs: DeployJob[];
};
export type Service = { id: string; gid: number; branches: Branch[]; error?: string };
export type IsDeploy = ReturnType<typeof matcher>;
export type DeployRequest = { service: string; job: number; status: string; newest: number };
export type DeployResult = DeployRequest & { ok: boolean; error?: string };

const MAIN = ["master", "main"],
  DEV = ["develop", "dev", "development"];
const YES = /deploy|деплой|rollout/i,
  NO =
    /undeploy|(pre|post|before|after)[-_ ]?deploy|rollback|откат|destroy|teardown|shutdown|clean|delete|remove|(^|[^a-z])(stop|down)([^a-z]|$)/i;
const words = (s: string) => s.replace(/([a-zа-я])([A-ZА-Я])/g, "$1-$2");
/** Ручная ждёт запуска, остальные уже выполнялись: их GitLab повторяет отдельно от пайплайна. */
export const PLAY = ["manual", "scheduled"],
  RETRY = ["success", "failed", "canceled"];
export const ACTIVE = ["running", "pending", "preparing", "waiting_for_resource", "waiting_for_callback", "canceling"];

export function matcher(custom = ""): (job: { name: string; stage: string }) => boolean {
  if (!custom)
    return (j) => {
      const all = [words(j.name), words(j.stage)];
      return !all.some((x) => NO.test(x)) && all.some((x) => YES.test(x));
    };
  let re: RegExp;
  try {
    re = new RegExp(custom, "i");
  } catch {
    throw new GitLabError(400, "DEPLOY_JOBS в файле .env: неверное регулярное выражение.");
  }
  return (j) => re.test(j.name);
}

/** Задачи деплоя пайплайна по порядку этапов. `rows` вместе с повторёнными: по ним виден порядок этапов. */
export function deployJobs(rows: Row[], isDeploy: IsDeploy): DeployJob[] {
  // повтор получает новый номер, поэтому порядок этапа задаёт самая первая его задача
  const order = new Map<string, number>(),
    last = new Map<string, Row>();
  for (const r of rows) {
    order.set(r.stage, Math.min(order.get(r.stage) ?? Infinity, r.id));
    if (r.id > (last.get(r.name)?.id ?? 0)) last.set(r.name, r);
  }
  const now = [...last.values()].sort((a, b) => order.get(a.stage)! - order.get(b.stage)! || a.id - b.id);
  return now
    .filter((r) => !r.bridge && isDeploy(r as any))
    .map((r) => {
      const before = now.filter((x) => order.get(x.stage)! < order.get(r.stage)!);
      // skipped не мешает: так GitLab отмечает и задачи «только при падении», когда всё прошло
      const bad = before.find((x) => ["failed", "canceled", ...PLAY].includes(x.status) && !x.allow_failure);
      const wait = before.find((x) => x.status === "created" || ACTIVE.includes(x.status));
      const why = ACTIVE.includes(r.status)
        ? "Уже выполняется"
        : bad
          ? `Не пройдено: ${bad.name}`
          : wait
            ? `Ещё не пройдено: ${wait.name}`
            : PLAY.includes(r.status) || RETRY.includes(r.status)
              ? ""
              : "Предыдущие этапы не пройдены";
      return {
        id: r.id,
        name: r.name,
        stage: r.stage,
        status: r.status,
        at: r.finished_at ?? r.started_at ?? r.created_at ?? "",
        start: r.started_at ?? "",
        ready: !why,
        why,
        ...(bad && { stuck: { name: bad.name, status: bad.status } }),
        after: now
          .filter((x) => x !== r && order.get(x.stage)! >= order.get(r.stage)! && ["created", "skipped"].includes(x.status))
          .map((x) => x.name),
      };
    });
}

export const brief = (p: Row) => ({ id: p.id as number, status: p.status as string, url: (p.web_url ?? "") as string });
export const ownJobs = (c: Client, gid: number, pipeline: number): Promise<Row[]> =>
  c.all(`/projects/${gid}/pipelines/${pipeline}/jobs?include_retried=true`);
/** Задачи, запускающие другие пайплайны: сами они не деплой, но могут держать его или сработать следом. */
export async function bridgesOf(c: Client, gid: number, pipeline: number): Promise<Row[]> {
  const rows = await c.all(`/projects/${gid}/pipelines/${pipeline}/bridges`).catch((e): Row[] => {
    if (e.status === 403 || e.status === 404) return [];
    throw e;
  });
  return rows.map((b) => ({ ...b, bridge: true }));
}
/** Полная картина пайплайна: нужна перед запуском. */
const jobsOf = async (c: Client, gid: number, pipeline: number): Promise<Row[]> =>
  (await Promise.all([ownJobs(c, gid, pipeline), bridgesOf(c, gid, pipeline)])).flat();

/**
 * Законченный пайплайн не меняется, пока не изменится его updated_at, поэтому при обновлении списка его не перечитываем.
 * Перед самим запуском состояние всегда читается заново.
 */
const cache = new Map<string, { at: string; title: string; rows: Row[] }>();
async function read(c: Client, gid: number, p: Row, isDeploy: IsDeploy) {
  const key = [c.url, gid, p.id].join(" "),
    at = `${p.status} ${p.updated_at}`;
  let hit = cache.get(key);
  if (hit?.at !== at) {
    const rows = await ownJobs(c, gid, p.id);
    hit = {
      at,
      title: rows[0]?.commit?.title ?? "",
      rows: rows.map(({ id, name, stage, status, allow_failure, finished_at, started_at, created_at }) => ({
        id, name, stage, status, allow_failure, finished_at, started_at, created_at,
      })),
    };
    cache.delete(key);
    if (p.updated_at && !ACTIVE.includes(p.status) && p.status !== "created") cache.set(key, hit);
    if (cache.size > 2000) cache.delete(cache.keys().next().value!);
  }
  return {
    pipeline: { ...brief(p), sha: String(p.sha ?? "").slice(0, 8), title: hit.title },
    jobs: deployJobs(hit.rows, isDeploy),
  };
}

/** По имени ветки GitLab отдаёт и пайплайны её merge request, а там другой код: оставляем только саму ветку. */
const ofRef = async (c: Client, gid: number, ref: string, query: string): Promise<Row[]> =>
  ((await c.call("GET", `/projects/${gid}/pipelines?ref=${encodeURIComponent(ref)}&${query}`)).data as Row[]).filter(
    (p) => p.ref === ref,
  );
export const newestOf = async (c: Client, gid: number, ref: string): Promise<Row | undefined> =>
  (await ofRef(c, gid, ref, "scope=branches&per_page=20"))[0];

export async function loadBranch(c: Client, gid: number, kind: Branch["kind"], newest: Row, isDeploy: IsDeploy): Promise<Branch> {
  let got = await read(c, gid, newest, isDeploy);
  const usable = (x: typeof got) => x.jobs.some((j) => j.ready || ACTIVE.includes(j.status));
  // последний не дошёл до деплоя: берём ближайший прежний, у которого этапы пройдены
  if (!usable(got)) {
    // прошёл целиком и без деплоя: скорее всего, его нет и в прежних, далеко не ищем
    const near = newest.status === "success" && !got.jobs.length;
    // ночные запуски по расписанию часто без деплоя: они не должны заслонить обычный пайплайн
    const older = (await ofRef(c, gid, newest.ref, "per_page=50")).filter((p) => p.id < newest.id && !(near && p.source === "schedule"));
    for (const p of older.slice(0, near ? 2 : 5)) {
      const prior = await read(c, gid, p, isDeploy);
      // идущий деплой тоже останавливает поиск: иначе предложили бы код ещё старше
      if (!usable(prior)) continue;
      got = prior;
      break;
    }
  }
  return { kind, ref: newest.ref, newest: brief(newest), ...got };
}

async function loadService(c: Client, e: Entity, isDeploy: IsDeploy): Promise<Service> {
  // scope=branches отдаёт по одному последнему пайплайну на каждую существующую ветку
  const { data } = await c.call("GET", `/projects/${e.gid}/pipelines?scope=branches&per_page=100`);
  const list = (data as Row[]).sort((a, b) => b.id - a.id);
  // давно не запускавшиеся master и develop могли не попасть в первую сотню
  const find = async (names: string[]) => {
    const hit = list.find((p) => names.includes(p.ref));
    if (hit || list.length < 100) return hit;
    for (const n of names) {
      const p = await newestOf(c, e.gid, n);
      if (p) return p;
    }
  };
  const [main, dev] = await Promise.all([find(MAIN), find(DEV)]);
  const top: [Branch["kind"], Row | undefined][] = [
    ["main", main],
    ["dev", dev],
    ["feature", list.find((p) => ![...MAIN, ...DEV].includes(p.ref))],
  ];
  const branches = (await Promise.all(top.map(([kind, p]) => (p ? loadBranch(c, e.gid, kind, p, isDeploy) : null)))).filter(
    (b) => b !== null,
  );
  return { id: e.path, gid: e.gid, branches };
}

/**
 * `onService` получает сервисы по мере чтения, не дожидаясь остальных.
 * `reading`: что читается прямо сейчас. Две вкладки с общим `reading` делят одно чтение.
 * `stopped`: ответ больше никому не нужен. Начатое дочитываем: его может ждать другая вкладка.
 */
export async function loadDeploys(
  c: Client,
  entities: Entity[],
  isDeploy: IsDeploy,
  onService: (s: Service, total: number) => void = () => {},
  reading = new Map<string, Promise<Service>>(),
  stopped: () => boolean = () => false,
): Promise<Service[]> {
  const out: Service[] = [];
  const projects = entities.filter((e) => e.t === "p" && e.gid);
  const read = (e: Entity): Promise<Service> =>
    loadService(c, e, isDeploy).catch((err: any) => {
      if (err.status === 401) throw err;
      return {
        id: e.path,
        gid: e.gid,
        branches: [],
        error: err.status === 403 || err.status === 404 ? "Пайплайны недоступны" : err.message,
      };
    });
  await pool(projects, 8, async (e) => {
    if (stopped()) return;
    let p = reading.get(e.path);
    if (!p) {
      p = read(e);
      reading.set(e.path, p);
    }
    try {
      const s = await p;
      out.push(s);
      onService(s, projects.length);
    } finally {
      if (reading.get(e.path) === p) reading.delete(e.path);
    }
  });
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** Перечитывает состояние показанных пайплайнов, не переходя на более новые. `refs`: только эти ветки. */
export async function refreshService(c: Client, s: Service, isDeploy: IsDeploy, refs?: string[]) {
  await Promise.all(
    s.branches
      .filter((b) => !refs || refs.includes(b.ref))
      .map(async (b) => {
        b.jobs = deployJobs(await jobsOf(c, s.gid, b.pipeline.id), isDeploy);
      }),
  );
}

/**
 * Фоновое обновление: читает только ветки, где деплой идёт прямо сейчас, и без задач других пайплайнов.
 * Ветки из `skip` не трогает: за ними уже следит сборка.
 */
export async function refreshActive(c: Client, s: Service, isDeploy: IsDeploy, skip: (ref: string) => boolean) {
  await Promise.all(
    s.branches
      .filter((b) => !skip(b.ref) && b.jobs.some((j) => ACTIVE.includes(j.status)))
      .map(async (b) => {
        const was = b.jobs;
        const jobs = deployJobs(await ownJobs(c, s.gid, b.pipeline.id), isDeploy);
        // пока читали, запуск мог записать более новое состояние
        if (b.jobs === was) b.jobs = jobs;
      }),
  );
}

export const explainRun = (e: any): string =>
  e.message.startsWith("Нет прав:")
    ? "GitLab не разрешил запуск. Возможно, у вас нет прав на эту ветку или окружение, или в проекте запрещён повтор устаревшего деплоя." +
      (e.message.match(/ Ответ GitLab: .*/s)?.[0] ?? "")
    : e.message;

async function runOne(c: Client, s: Service, q: DeployRequest, isDeploy: IsDeploy): Promise<string> {
  const b = s.branches.find((b) => b.jobs.some((j) => j.id === q.job));
  if (!b) return "Задача уже не та, что на экране. Обновите список.";
  const newest = await newestOf(c, s.gid, b.ref);
  if (newest?.id !== b.newest.id || newest.id !== q.newest) return "В ветке появился более новый пайплайн. Обновите список.";
  const reread = async () => (b.jobs = deployJobs(await jobsOf(c, s.gid, b.pipeline.id), isDeploy));
  const job = (await reread()).find((j) => j.id === q.job);
  if (!job || job.status !== q.status) return "Задачу уже запустил кто-то другой, или её состояние изменилось.";
  if (!job.ready) return job.why + ".";
  let error = "";
  try {
    await c.call("POST", `/projects/${s.gid}/jobs/${job.id}/${PLAY.includes(job.status) ? "play" : "retry"}`);
  } catch (e: any) {
    error = explainRun(e);
    // ответа нет: задача могла запуститься, поэтому смотрим, что с ней стало
    if (!(e.status >= 300 && e.status < 500)) {
      const now = await reread().catch(() => null);
      const same = now?.find((j) => j.name === job.name);
      if (same && (same.id !== job.id || ACTIVE.includes(same.status))) return "";
      return `${error} Задача могла запуститься: проверьте её в GitLab, прежде чем повторять.`;
    }
  }
  await reread().catch(() => {});
  return error;
}

/** Запускает только выбранные задачи. Внутри сервиса строго по порядку, сервисы параллельно. */
export async function runDeploys(
  c: Client,
  services: Service[],
  list: DeployRequest[],
  isDeploy: IsDeploy,
): Promise<DeployResult[]> {
  const results: DeployResult[] = [];
  await pool([...new Set(list.map((q) => q.service))], 6, async (id) => {
    const s = services.find((s) => s.id === id);
    for (const q of list.filter((q) => q.service === id)) {
      const error = s
        ? await runOne(c, s, q, isDeploy).catch((e: any) => e.message as string)
        : "Сервис не найден. Обновите список.";
      results.push({ ...q, ok: !error, ...(error && { error }) });
    }
  });
  return results;
}
