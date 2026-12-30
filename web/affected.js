// Какие сервисы затронула правка переменных. Без DOM.
import { chain, forEnv } from "./core.js";

// нарочно широко: лучше не отметить лишнее, чем заранее отметить прод
const PROD = /prod|прод|prd|live|release|stable|hotfix|master|(^|[^a-z])main([^a-z]|$)/i;

/** Что проект получит в окружении: ближайший уровень важнее */
function received(vars, project, env, touched) {
  for (const e of chain(project)) {
    const v = forEnv(
      vars.filter((v) => v.e === e),
      env,
    );
    if (v) return JSON.stringify([v.hidden ? [v.e, v.env, touched(v)] : v.value, v.prot, v.type, v.raw]);
  }
  return "";
}

/**
 * Проекты, у которых после применения `items` изменилось получаемое значение: `Map(проект → Map(ключ → окружения))`.
 * Незащищённая ветка не видит защищённых переменных, поэтому сравниваем и без них.
 */
export function affected(before, after, items, projects) {
  const keys = new Set(items.flatMap((x) => [x.before?.key, x.after?.key]).filter(Boolean)),
    // скрытое значение не прочитать, о его замене знаем только из самой правки
    rotated = new Set(
      items.filter((x) => x.after?.hidden && x.after.value).map(({ after: v }) => [v.e, v.key, v.env].join("\n")),
    ),
    fresh = (v) => rotated.has([v.e, v.key, v.env].join("\n")),
    out = new Map();
  for (const key of keys) {
    const was = before.filter((v) => v.key === key),
      now = after.filter((v) => v.key === key),
      open = (vs) => vs.filter((v) => !v.prot),
      envs = [...new Set(["*", ...[...was, ...now].map((v) => v.env)])];
    for (const p of projects) {
      const changed = envs.filter(
        (env) =>
          received(was, p, env, () => false) !== received(now, p, env, fresh) ||
          received(open(was), p, env, () => false) !== received(open(now), p, env, fresh),
      );
      if (!changed.length) continue;
      if (!out.has(p)) out.set(p, new Map());
      out.get(p).set(key, new Set(changed));
    }
  }
  return out;
}

/** Добавляет к напоминанию новую правку. `at`: когда она применена, мс */
export function remember(old, more, at) {
  const out = new Map(old);
  for (const [id, keys] of more) {
    const all = new Map(out.get(id)?.keys);
    for (const [key, envs] of keys) all.set(key, new Set([...(all.get(key) ?? []), ...envs]));
    out.set(id, { at, keys: all });
  }
  return out;
}

// значения задача получает при старте, поэтому время окончания не подходит
const began = (job) => Date.parse(job.start || job.at);
/** Задача началась до правки: опубликованный ею сервис работает со старыми значениями */
export const outdated = (job, mark) => !!mark && job?.status === "success" && began(job) < mark.at;

/** Напоминать больше не о чем: после правки был удачный деплой, и задач со старыми значениями не осталось */
export function settled(service, mark) {
  const jobs = service.branches.flatMap((b) => b.jobs);
  return jobs.some((j) => j.status === "success" && began(j) >= mark.at) && !jobs.some((j) => outdated(j, mark));
}

/** Задачи, которые можно отметить заранее: только develop и только если правка касается не одного прода */
export function suggested(service, mark) {
  if (!mark || ![...mark.keys.values()].some((envs) => [...envs].some((e) => !PROD.test(e)))) return [];
  return service.branches
    .filter((b) => b.kind === "dev")
    .flatMap((b) => b.jobs.filter((j) => j.ready && outdated(j, mark) && !PROD.test(`${j.name} ${j.stage}`)));
}

/** «LOG_LEVEL, DATABASE_URL (production)» */
export const describe = (mark) =>
  [...mark.keys].map(([key, envs]) => (envs.has("*") ? key : `${key} (${[...envs].join(", ")})`)).join(", ");
