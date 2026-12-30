// Логика без DOM: разбор .env и перенос черновика на свежие данные из GitLab.
import { t } from "./i18n.js";

export const KEY = /^[A-Za-z0-9_]{1,255}$/;
export const FIELDS = ["value", "env", "mask", "prot", "hidden", "type", "raw", "desc"];
export const slot = (e, key, env) => e + "\n" + key + "\n" + env;

const ENV_LINE = /^[ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=[ \t]*("(?:\\[\s\S]|[^"\\])*"|'[^']*'|[^\r\n]*)/gm;

const unclosed = (v) => /^["']/.test(v) && (v.length < 2 || !new RegExp(v[0] + "\\s*(#.*)?$").test(v));

/** Сколько строк не похожи ни на KEY=value, ни на комментарий, или с незакрытой кавычкой. */
export const strayLines = (text) =>
  [...text.matchAll(ENV_LINE)].filter((m) => unclosed(m[2])).length +
  text
    .replace(ENV_LINE, "")
    .split(/\r\n|\r|\n/)
    .filter((l) => l.trim() && !l.trim().startsWith("#")).length;

export function parseEnvText(text) {
  const out = new Map();
  for (const [line, key, src] of text.matchAll(ENV_LINE)) {
    // «A= #x» это комментарий, а «A=#x» значение
    let v = src[0] === "#" && /\s/.test(line.at(-src.length - 1)) ? "" : src;
    if (v[0] === '"' && v.length > 1 && v.endsWith('"'))
      v = v.slice(1, -1).replace(/\\([nr"\\])/g, (_, x) => ({ n: "\n", r: "\r" })[x] ?? x);
    else if (v[0] === "'" && v.length > 1 && v.endsWith("'")) v = v.slice(1, -1);
    else v = v.replace(/(^#(?=\s|$)|\s#).*$/, "").trim();
    out.set(key, v);
  }
  return [...out];
}

export const quoteEnv = (v) =>
  /^[\w.:/@,-]*$/.test(v) ? v : '"' + v.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\n").replace(/\r/g, "\\r") + '"';

/**
 * Почему GitLab не примет маскируемое значение: "" подходит, "short" коротко или с пробелами,
 * "expand" есть символы, которые при включённой подстановке $ маскировать нельзя.
 */
export const maskProblem = (value, raw) =>
  !/^\S{8,}$/.test(value) ? "short" : raw || /^[\w+=/@:.~-]{8,}$/.test(value) ? "" : "expand";

/** Поля переменной без служебных отметок интерфейса. */
export const bare = (v) =>
  v && {
    e: v.e,
    key: v.key,
    value: v.value,
    env: v.env,
    mask: v.mask,
    prot: v.prot,
    hidden: v.hidden,
    type: v.type,
    raw: v.raw,
    desc: v.desc,
  };

/**
 * Накладывает правки `{before, after, error, need}` на свежие переменные.
 * Если исходное значение за это время изменилось или место заняли, правка остаётся с предупреждением.
 */
export function rebase(base, items, newId) {
  const cur = structuredClone(base);
  const at = new Map(cur.map((v) => [slot(v.e, v.key, v.env), v]));
  const find = (x) => x && at.get(slot(x.e, x.key, x.env));
  const base0 = new Map(base.map((v) => [slot(v.e, v.key, v.env), v]));
  // место, которое освобождает другая правка из черновика, чужим не считается
  const used = new Set(items.map((x) => find(x.before)).filter(Boolean));
  for (const { before, after, error, need } of items) {
    const b = find(before);
    const now = before && base0.get(slot(before.e, before.key, before.env));
    let fail = error || "";
    // новый конфликт важен, даже если у правки уже есть старая ошибка
    const warn = (text) => (fail = !fail || fail.includes(text) ? fail || text : `${text} ${fail}`);
    if (before && !now && after) warn(t("Эту переменную удалили в GitLab. Правка создаст её заново.", "This variable was deleted in GitLab. Your change will create it again."));
    if (now && FIELDS.some((f) => now[f] !== before[f])) warn(t("Эту переменную изменили в GitLab, пока вы правили.", "This variable was changed in GitLab while you were editing."));
    if (!after) {
      if (b) Object.assign(b, { del: true, fail, need });
      continue;
    }
    const put = (v) => Object.assign(v, bare(after), { hidden: v.hidden || after.hidden, mask: v.hidden || after.mask, fail });
    const a = find(after);
    if (!a || a === b || used.has(a)) {
      if (b) put(b);
      else cur.push({ ...bare(after), id: newId(), fail });
      continue;
    }
    // Место заняла чужая переменная
    if (b?.hidden && !after.value) {
      // значение скрытой неизвестно: перенести его поверх нельзя, удалить значит потерять
      warn(t("Окружение уже занято в GitLab. Выберите другое.", "This environment is already taken in GitLab. Choose another one."));
      put(b);
      continue;
    }
    if (!a.hidden && FIELDS.every((f) => a[f] === after[f])) {
      // правка уже на месте, осталось убрать прежнюю
      if (b) Object.assign(b, { del: true, fail });
      continue;
    }
    warn(t("Такая переменная уже появилась в GitLab. Правка заменит её значение.", "This variable now exists in GitLab. Your change will replace its value."));
    put(a);
    if (b) Object.assign(b, { del: true, fail });
  }
  return cur;
}

/** Проект и все его группы, от ближайшей */
export const chain = (e) => {
  const out = [e];
  for (let p = e; p.includes("/");) out.push((p = p.slice(0, p.lastIndexOf("/"))));
  return out;
};

/** Из переменных одного уровня GitLab берёт точное окружение, затем самый длинный подходящий шаблон, затем `*`. */
export function forEnv(vars, env) {
  const fits = (p) =>
    p === env ||
    new RegExp(
      "^" +
        p
          .split("*")
          .map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*") +
        "$",
    ).test(env);
  const rank = (v) => (v.env === env ? Infinity : v.env.length);
  return vars.filter((v) => fits(v.env)).sort((a, b) => rank(b) - rank(a))[0];
}
/**
 * Видно ли значение группы и без «Показать»: хотя бы в одном месте оно лежит без маскировки.
 * `base` возвращает переменную до правок: группа собрана по прежнему значению.
 */
export const openValue = (value, vars, base = () => undefined) =>
  vars.some((v) => [v, base(v.id)].some((x) => x && !x.mask && !x.hidden && x.value === value));

/** Подпись группы со скрытым значением: ключи и места вместо точек */
export function secretTitle(vars) {
  const alive = vars.filter((v) => !v.del),
    list = alive.length ? alive : vars,
    some = (xs, n) => {
      const u = [...new Set(xs)];
      return u.slice(0, n).join(", ") + (u.length > n ? t(` и ещё ${u.length - n}`, ` and ${u.length - n} more`) : "");
    };
  return { keys: some(list.map((v) => v.key), 2), where: some(list.map((v) => v.e.split("/").pop()), 1) };
}
export const isPattern = (env) => env !== "*" && env.includes("*");

/** Что получит проект: ближайший уровень важнее, внутри уровня точное окружение важнее `*`. */
function effective(vars, project, env) {
  for (const e of chain(project)) {
    const v = forEnv(
      vars.filter((v) => v.e === e),
      env,
    );
    if (v) return v.hidden ? "hidden:" + v.e + ":" + v.env : JSON.stringify([v.value, v.prot, v.type, v.raw]);
  }
  return null;
}

/**
 * Перенос переменной в группу. `picks` это `{env, value, prot, type, raw}[]`, `keep` значит «не менять то, что проекты получают сейчас».
 * Копии проекта удаляются только все вместе: оставшаяся копия перекрыла бы группу и в других окружениях.
 */
export function planPromote(vars, key, group, picks, projects, keep) {
  const all = vars.filter((v) => v.key === key && !v.del);
  const inside = projects.filter((p) => p.startsWith(group + "/"));
  const envs = [...new Set(["*", ...all.map((v) => v.env), ...picks.map((p) => p.env)])];
  const shared = all.filter((v) => !(v.e === group && picks.some((p) => p.env === v.env)));
  picks.forEach((p) => shared.push({ ...p, e: group, key, hidden: false }));
  const seen = (list, p) => envs.map((env) => effective(list, p, env));

  const remove = [];
  for (const p of inside) {
    const copies = all.filter((v) => v.e === p && !v.hidden);
    if (!copies.length) continue;
    // остаётся своя копия: убрать остальные значило бы подменить или потерять их значения
    if (all.some((v) => v.e === p && v.hidden)) continue;
    if (!copies.every((v) => picks.some((x) => x.env === v.env)) && !keep) continue;
    const was = seen(all, p);
    const will = seen(
      shared.filter((v) => !copies.includes(v)),
      p,
    );
    if (was.every((x, i) => x === null || x === will[i]) || (!keep && will.some((x) => x !== null))) remove.push(...copies);
  }
  const final = shared.filter((v) => !remove.includes(v));
  const changed = [];
  const gained = [];
  for (const p of inside) {
    const was = seen(all, p);
    const will = seen(final, p);
    if (was.some((x, i) => x !== null && x !== will[i])) changed.push(p);
    else if (was.some((x, i) => x === null && will[i] !== null)) gained.push(p);
  }
  return { remove, changed, gained };
}
