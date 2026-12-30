import {
  ACTIVE,
  bridgesOf,
  brief,
  deployJobs,
  explainRun,
  loadBranch,
  newestOf,
  ownJobs,
  PLAY,
  type Branch,
  type IsDeploy,
  type Service,
} from "./deploy.ts";
import { GitLabError, pool, type Client } from "./gitlab.ts";

/** Сборка, которую запустила эта программа. Живёт в памяти. */
export type Build = {
  service: string;
  gid: number;
  kind: Branch["kind"];
  ref: string;
  id: number;
  url: string;
  sha: string;
  title: string;
  /** Задачи деплоя, которые ещё нужно запустить или дождаться */
  jobs: string[];
  done: string[];
  /** Уже отправленные запуски: второй раз не отправляем, даже если ответ потерялся */
  played: string[];
  /** Человек отменил автодеплой, пока запуск ждал ответа GitLab */
  canceled?: boolean;
  misses: number;
  /** Когда смотрели в последний раз, мс */
  seen: number;
  state: "run" | "done" | "stop";
  note: string;
};
export type Tip = { sha: string; title: string };
export type BuildRequest = { service: string; ref: string; newest: number; sha: string; jobs: string[] };
export type BuildResult = { service: string; ref: string; ok: boolean; error?: string };

export const buildKey = (x: { service: string; ref: string }) => `${x.service} ${x.ref}`;
/** Столько неудачных шагов подряд терпим, прежде чем бросить слежение */
const PATIENCE = 10;
/** После такого перерыва (компьютер спал) человек деплоя уже не ждёт, мс */
const GAP = 30 * 60_000;

/** Последний коммит ветки: именно он попадёт в сборку. */
export async function tipOf(c: Client, gid: number, ref: string): Promise<Tip> {
  try {
    const { data } = await c.call("GET", `/projects/${gid}/repository/branches/${encodeURIComponent(ref)}`);
    return { sha: data.commit.id, title: data.commit.title ?? "" };
  } catch (e: any) {
    throw e.status === 404 ? new GitLabError(404, "Ветки больше нет.") : e;
  }
}

async function buildOne(c: Client, s: Service, q: BuildRequest, builds: Map<string, Build>): Promise<string> {
  const branch = s.branches.find((b) => b.ref === q.ref);
  if (!branch) return "Ветка уже не та, что на экране. Обновите список.";
  const [newest, tip] = await Promise.all([newestOf(c, s.gid, q.ref), tipOf(c, s.gid, q.ref)]);
  if (newest?.id !== q.newest) return "В ветке появился более новый пайплайн. Обновите список.";
  if (tip.sha !== q.sha) return "В ветке появился новый коммит. Откройте окно сборки ещё раз.";
  let p;
  try {
    p = (await c.call("POST", `/projects/${s.gid}/pipeline`, { ref: q.ref })).data;
  } catch (e: any) {
    // точный отказ это только 3xx и 4xx, в остальных случаях пайплайн мог создаться
    if (!(e.status >= 300 && e.status < 500))
      return `${e.message} Сборка могла запуститься: проверьте в GitLab, прежде чем повторять.`;
    if (e.status === 403 || /insufficient permission/i.test(e.message))
      return "GitLab не разрешил создать пайплайн. Проверьте права токена и право запускать пайплайны на этой ветке, если она защищена.";
    if (/will not run|rules|trigger|no (stages|jobs)/i.test(e.message))
      return `${e.message} Проверьте, что .gitlab-ci.yml разрешает запуск не только при push.`;
    return e.message;
  }
  // коммит мог смениться между проверкой и запуском: непоказанный код сами не деплоим
  const same = p.sha === q.sha;
  builds.set(buildKey(q), {
    service: s.id,
    gid: s.gid,
    kind: branch.kind,
    ref: q.ref,
    id: p.id,
    url: p.web_url ?? "",
    sha: String(p.sha ?? "").slice(0, 8),
    title: same ? tip.title : "",
    jobs: same ? [...q.jobs] : [],
    done: [],
    played: [],
    misses: 0,
    seen: Date.now(),
    state: "run",
    note: same || !q.jobs.length ? "" : "Собирается более новый коммит, автодеплой отключён",
  });
  return "";
}

export async function runBuilds(
  c: Client,
  services: Service[],
  list: BuildRequest[],
  builds: Map<string, Build>,
): Promise<BuildResult[]> {
  const results: BuildResult[] = [];
  await pool(list, 6, async (q) => {
    const s = services.find((s) => s.id === q.service);
    const error = s
      ? await buildOne(c, s, q, builds).catch((e: any) => e.message as string)
      : "Сервис не найден. Обновите список.";
    results.push({ service: q.service, ref: q.ref, ok: !error, ...(error && { error }) });
  });
  return results;
}

/**
 * Один шаг слежения: читает пайплайн и запускает то, что дождалось своей очереди.
 * `may` спрашиваем прямо перед запуском: в это время могли начать применять переменные.
 * Возвращает новое состояние ветки для таблицы.
 */
export async function stepBuild(c: Client, b: Build, isDeploy: IsDeploy, may: () => boolean): Promise<Branch | null> {
  const end = (state: "done" | "stop", note: string) => {
    b.state = state;
    b.note = state === "stop" && b.done.length ? `${note}. Уже задеплоено: ${b.done.join(", ")}` : note;
    b.jobs = [];
  };
  const miss = (why: string) => {
    if (++b.misses >= PATIENCE) end("stop", why);
  };
  if (b.jobs.length && Date.now() - b.seen > GAP) {
    b.jobs = [];
    b.note = "Был долгий перерыв, автодеплой отменён";
  }
  const { seen } = b;
  b.seen = Date.now();
  try {
    const newest = await newestOf(c, b.gid, b.ref);
    if (!newest || newest.id < b.id) {
      miss("Пайплайн или ветка пропали из GitLab");
      return null;
    }
    if (newest.id > b.id) {
      end("stop", "В ветке появился более новый пайплайн" + (b.jobs.length ? ", автодеплой отменён" : ""));
      return await loadBranch(c, b.gid, b.kind, newest, isDeploy);
    }
    // пока пайплайн идёт, упавшую задачу GitLab ещё может повторить сам
    const over = ![...ACTIVE, "created", "scheduled"].includes(newest.status);
    const rows = await ownJobs(c, b.gid, b.id);
    // задачи других пайплайнов влияют только на решение о запуске, поэтому до него их не читаем
    if (b.jobs.length && (over || rows.some((r) => r.status === "manual" && b.jobs.includes(r.name))))
      rows.push(...(await bridgesOf(c, b.gid, b.id)));
    const jobs = deployJobs(rows, isDeploy);
    let missed = "";
    const lost = b.jobs.find((name) => !jobs.some((j) => j.name === name));
    if (lost && (rows.length || over)) end("stop", `В новом пайплайне нет задачи ${lost}`);
    // Обычная ручная задача в GitLab не держит следующие этапы, поэтому очередь соблюдаем сами:
    // дальше первого этапа с незаконченным деплоем не идём.
    let stage = "";
    for (const j of jobs.filter((j) => b.jobs.includes(j.name))) {
      const name = j.name;
      if (stage && j.stage !== stage) break;
      if (j.status !== "success") stage = j.stage;
      if (j.status === "success") {
        b.jobs = b.jobs.filter((x) => x !== name);
        b.done.push(name);
      } else if (ACTIVE.includes(j.status) || j.status === "scheduled") {
        continue;
      } else if (j.status === "manual" && j.ready) {
        if (b.played.includes(name)) missed = `Запуск ${name} не подтвердился, проверьте его в GitLab`;
        else if (Date.now() - b.seen > GAP) {
          // компьютер уснул посреди шага: следующий шаг прочитает всё заново и отменит автодеплой
          b.seen = 0;
          return null;
        } else if (may() && b.jobs.includes(name)) {
          b.played.push(name);
          try {
            await c.call("POST", `/projects/${b.gid}/jobs/${j.id}/play`);
          } catch (e: any) {
            // без ответа неизвестно, дошёл ли запуск: следующий шаг увидит это по состоянию задачи
            // 429 точно не дошёл: повторим, когда GitLab разрешит
            if (e.status === 429) {
              b.played = b.played.filter((x) => x !== name);
              if (b.canceled) {
                b.jobs = b.jobs.filter((x) => x !== name);
                b.note = "Автодеплой отменён";
              }
            }
            else if (e.status >= 300 && e.status < 500) end("stop", `${name}: ${explainRun(e)}`);
          }
        }
      } else if (!over) {
        continue;
      } else if (["failed", "canceled"].includes(j.status)) {
        end("stop", `${name}: ${j.status === "failed" ? "деплой упал" : "деплой отменён"}`);
      } else if (j.stuck && PLAY.includes(j.stuck.status)) {
        // чужую ручную задачу за человека не нажимаем
        end("stop", `Автодеплой отменён: ждёт ручного запуска ${j.stuck.name}`);
      } else if (j.stuck || j.status === "skipped") {
        end("stop", `Автодеплой отменён. ${j.why}`);
      } else missed = `${name} так и не запустилась`;
      if (b.state !== "run") break;
    }
    if (missed) miss(missed);
    else b.misses = 0;
    if (b.state === "run" && !b.jobs.length) {
      if (b.done.length) end("done", `Задеплоено: ${b.done.join(", ")}${b.note ? `. ${b.note}` : ""}`);
      else if (over && newest.status === "failed") end("stop", "Сборка упала");
      else if (over && newest.status === "canceled") end("stop", "Сборка отменена");
      else if (over) end("done", b.note ? `Сборка готова. ${b.note}` : "Сборка готова");
    }
    if (b.state !== "run") return await loadBranch(c, b.gid, b.kind, newest, isDeploy);
    return {
      kind: b.kind,
      ref: b.ref,
      newest: brief(newest),
      pipeline: {
        ...brief(newest),
        sha: b.sha,
        title: b.title || (rows[0]?.commit?.title ?? ""),
      },
      jobs,
    };
  } catch (e: any) {
    // GitLab попросил подождать: сами молчим, поэтому это не промах, и автодеплой дождётся, но не дольше GAP
    if (c.blocked()) b.seen = seen;
    else miss("Не удалось узнать состояние. " + e.message);
    return null;
  }
}
