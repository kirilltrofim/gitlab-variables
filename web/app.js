import {
  chain,
  KEY,
  FIELDS as F,
  bare,
  parseEnvText as parse,
  quoteEnv,
  forEnv,
  isPattern,
  maskProblem,
  openValue,
  planPromote,
  rebase,
  secretTitle,
  slot,
  strayLines,
} from "./core.js";
import { affected, remember, settled } from "./affected.js";
import { makeContext } from "./context.js";
import { makeDeploy } from "./deploy.js";
import { envPick, envStrip, esc, propsView, slide, termView } from "./envs.js";
import { makeGenerate } from "./generate.js";
import { homeView } from "./home.js";
import { count, lang, locale, t } from "./i18n.js";
import { translated } from "./messages.js";
import { makeUsage } from "./usage.js";
const $ = (s) => document.querySelector(s);
let E = [],
  EM = new Map(),
  nid = 1,
  base = [],
  BM = new Map(),
  cur = [],
  LOG = [],
  HOST = "",
  FORM_URL = "",
  /** Полный адрес GitLab для ссылок */
  GL = "",
  UNREAD = [];
const setBase = (vs) => {
  base = vs;
  BM = new Map(vs.map((v) => [v.id, v]));
};
const I = {
  key: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/></svg>',
  folder:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
  box: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
  eq: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9h14"/><path d="M5 15h14"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  minus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>',
  chev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
  exp: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3"/><path d="m7 10 5 5 5-5"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/></svg>',
  home: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10a2 2 0 0 1 .7-1.5l7-6a2 2 0 0 1 2.6 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 21v-8h6v8"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>',
  hist: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  imp: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12"/><path d="m8 11 4 4 4-4"/><path d="M8 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-4"/></svg>',
  eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
  off: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/><path d="m3 3 18 18"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/></svg>',
  ship: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 3 14 9-14 9Z"/></svg>',
  alert: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.01"/></svg>',
  edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  dice: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r=".75"/><circle cx="15.5" cy="8.5" r=".75"/><circle cx="12" cy="12" r=".75"/><circle cx="8.5" cy="15.5" r=".75"/><circle cx="15.5" cy="15.5" r=".75"/></svg>',
};
const S = {
  g: "home",
  q: "",
  env: "",
  flt: "",
  scope: "",
  open: { key: new Set(), val: new Set(), ent: new Set() },
  sel: new Set(),
  edit: null,
  show: new Set(),
  sug: null,
  msg: "",
  /** Сервисы, которым нужен деплой после правки переменных: Map(сервис → правка) */
  aff: new Map(),
  /** Сообщение, рядом с которым деплой предлагается */
  offer: "",
  /** Форма, закрытая кликом мимо или Esc: содержимое окна и `state()` на момент закрытия */
  lost: null,
};
// раскрыть строку и прокрутить к ней
S.at = {};
for (const g of ["key", "val", "ent"])
  Object.defineProperty(S.at, g, {
    set: (k) => {
      S.open[g].add(k);
      S.goto = k;
    },
  });
let from = [0, 0],
  pressed = null,
  hist = [],
  last = JSON.stringify(cur);
const B = (id) => BM.get(id),
  C = (id) => cur.find((v) => v.id == id),
  live = () => cur.filter((v) => !v.del);
const st = (v) => (v.del ? "del" : !B(v.id) ? "new" : F.some((f) => B(v.id)[f] !== v[f]) ? "chg" : "");
const changes = () => cur.filter((v) => st(v));
const secret = (v) => /SECRET|TOKEN|PASSW|PASSPHRASE|CREDENTIAL|PRIVATE|API_?KEY|DSN|DATABASE/i.test(v.key);
// индексы живут только во время отрисовки: правки меняют `cur` на месте
let IX = null,
  KX = null;
/** Все окружения переменной в одном месте. Нужен только таблице по окружениям, поэтому строится по первой просьбе */
const byKey = () => {
  const make = () => Map.groupBy(live(), (v) => slot(v.e, v.key, ""));
  return IX ? (KX ??= make()) : make();
};
const indexed = (f) => {
  IX = index();
  try {
    return f();
  } finally {
    IX = KX = null;
  }
};
const index = () => {
  const m = new Map();
  for (const v of live()) {
    const k = slot(v.e, v.key, v.env);
    m.set(k, [...(m.get(k) || []), v]);
  }
  return m;
};
const at = (e, key, env) => (IX || index()).get(slot(e, key, env)) || [];
const MASK = {
  short: t("Для маскировки нужно от 8 символов в одну строку, без пробелов", "Masking needs at least 8 characters on one line, without spaces"),
  expand: t("В значении есть спецсимволы. GitLab маскирует такие, только если выключена подстановка переменных через $", "The value has special characters. GitLab masks such values only when variable expansion with $ is off"),
};
const badMask = (v) => (v.mask && (!v.hidden || v.value) && MASK[maskProblem(v.value, v.raw !== false)]) || "";
const err = (v) =>
  v.del
    ? ""
    : at(v.e, v.key, v.env).length > 1
      ? t("Такая переменная с этим окружением уже есть", "A variable with this environment already exists")
      : v.value.length > 1e4
        ? t("GitLab принимает до 10 000 символов", "GitLab accepts up to 10,000 characters")
        : badMask(v);
const places = (n) => count(n, ["место", "места", "мест"], ["place", "places"]),
  vars = (n) => count(n, ["переменная", "переменные", "переменных"], ["variable", "variables"]);
const letters = (vs) => {
  const m = new Map();
  [...vs.map((v) => B(v.id)).filter(Boolean), ...vs].forEach((v) => {
    const k = v.hidden ? "#" + v.id : v.value;
    if (!m.has(k)) m.set(k, m.size);
  });
  return (v) => m.get(v.hidden ? "#" + v.id : v.value);
};
const chip = (n) => `<span class="c" style="--c:var(--c${n % 6})">${n < 26 ? String.fromCharCode(65 + n) : "+"}</span>`,
  dots = "••••••••";
const FL = [
  ["", t("Все", "All")],
  ["many", t("Повторяются", "Repeated")],
  ["diff", t("Значения различаются", "Values differ")],
  ["open", t("Секреты без маскировки", "Unmasked secrets")],
  ["draft", t("Черновик", "Draft")],
];
// в виде «Значения» группируем по исходному значению, чтобы строки не прыгали во время правки
const gk = (v, g = S.g) => (g == "key" ? v.key : g == "ent" ? v.e : v.hidden ? null : (B(v.id) || v).value);
const isP = (e) => EM.get(e)?.t == "p",
  inE = (e) => !S.scope || e == S.scope || e.startsWith(S.scope + "/"),
  inS = (v) => inE(v.e) || (isP(S.scope) && chain(S.scope).includes(v.e));
function groups(flt = S.flt, env = S.env, g = S.g, find = S.q) {
  const m = new Map(),
    q = find.toLowerCase(),
    all = new Map();
  cur.filter(inS).forEach((v) => {
    const k = gk(v, g);
    if (k === null) return;
    if (!all.has(k)) all.set(k, []);
    all.get(k).push(v);
  });
  for (const [k, vs] of all) {
    const l = vs.filter((v) => !v.del);
    if (flt == "many" && new Set(l.map((v) => v.e)).size < 2) continue;
    if (
      flt == "diff" &&
      ![...new Set(l.map((v) => v.key + " " + v.env))].some(
        (x) => new Set(l.filter((v) => !v.hidden && v.key + " " + v.env == x).map((v) => v.value)).size > 1,
      )
    )
      continue;
    if (
      (!env || vs.some((v) => v.env == env)) &&
      (flt != "open" || l.some((v) => secret(v) && !v.mask)) &&
      (flt != "draft" || vs.some(st)) &&
      (!q || vs.some((v) => [v.key, v.e, v.hidden ? "" : v.value].some((x) => x.toLowerCase().includes(q))))
    )
      m.set(k, env ? vs.filter((v) => v.env == env) : vs);
  }
  return [...m].sort((a, b) =>
    g == "ent"
      ? a[0].localeCompare(b[0])
      : new Set(b[1].map((v) => v.e)).size - new Set(a[1].map((v) => v.e)).size || a[0].localeCompare(b[0]),
  );
}
// «Одинаковые значения»: значение группы видно, если его раскрыли или где-то оно не маскируется
const seen = (k, vs) => S.g != "val" || S.show.has("g" + k) || openValue(k, vs, B);
function row(v, L, known) {
  const s = st(v),
    e = err(v),
    vis = known || S.show.has(v.id) || !v.mask,
    label = v.hidden ? (v.value ? t("новое значение", "new value") : t("скрыто, можно только заменить", "hidden, can only be replaced")) : vis ? v.value || t("(пусто)", "(empty)") : dots,
    g = !isP(v.e);
  return `<div class="r ${s}" data-id="${v.id}"><input type="checkbox" data-s="${v.id}" ${S.sel.has(v.id) ? "checked" : ""} ${v.del ? "disabled" : ""} aria-label="${t(`Выбрать ${esc(v.key)} в ${esc(v.e)}`, `Select ${esc(v.key)} in ${esc(v.e)}`)}">
 <div class="w">${S.g == "ent" ? `<span class="key">${esc(v.key)}</span>` : `${esc(v.e.split("/").pop())}<small>${g ? t("группа, получают все её проекты", "group, all its projects get it") : esc(v.e.split("/").slice(0, -1).join("/"))}</small>${S.g == "val" ? `<span class="key">${esc(v.key)}</span>` : ""}`}${v.desc && S.g != "key" ? `<small>${esc(v.desc)}</small>` : ""}</div>
 <div class="vc"><div class="val">${S.g == "key" ? chip(L(v)) : ""}${S.edit == v.id ? `<input class="e" data-e="${v.id}" value="${esc(v.value)}" aria-label="${t(`Значение ${esc(v.key)} в ${esc(v.e)}`, `Value of ${esc(v.key)} in ${esc(v.e)}`)}" autocomplete="off" spellcheck="false">` : `<button class="v" data-v="${v.id}" ${v.del ? "disabled" : ""} title="${t("Изменить", "Edit")}">${esc(label)}</button>`}${v.mask && !known && !v.hidden && !v.del && S.edit != v.id ? `<button class="ib" data-a="eye" data-i="${v.id}" aria-label="${vis ? t("Скрыть значение", "Hide value") : t("Показать значение", "Show value")}">${vis ? I.off : I.eye}</button>` : ""}</div>${e || v.fail ? `<span class="warn">${esc(e || v.fail)}</span>` : ""}${e == MASK.expand ? `<button class="lnk" data-a="rawon" data-i="${v.id}">${t("Выключить подстановку $", "Turn off $ expansion")}</button>` : ""}</div>
 <div class="en dim">${v.env == "*" ? t("Все", "All") : esc(v.env)}</div>${v.mask || v.prot || v.hidden ? `<div class="fl" title="${[v.hidden ? t("Скрыта", "Hidden") : v.mask ? t("Маскируется в логах", "Masked in logs") : "", v.prot ? t("Только защищённые ветки", "Protected branches only") : ""].filter(Boolean).join(", ")}">${v.mask ? I.lock : ""}${v.prot ? I.shield : ""}<span>${v.hidden ? t("Скрыта", "Hidden") : v.mask ? t("В маске", "Masked") : t("Защищена", "Protected")}</span></div>` : secret(v) ? `<div class="fl warn" title="${t("Секрет виден в логах", "The secret is visible in logs")}">${I.eye}<span>${t("Видна в логах", "Visible in logs")}</span></div>` : "<div></div>"}
 ${s ? `<button class="lnk u" data-a="undo" data-i="${v.id}">${t("Вернуть", "Undo")}</button>` : '<div class="u"></div>'}<button class="ib m" data-a="menu" data-i="${v.id}" aria-haspopup="menu" aria-label="${t(`Действия: ${esc(v.key)} в ${esc(v.e)}`, `Actions: ${esc(v.key)} in ${esc(v.e)}`)}" ${v.del ? "disabled" : ""}>${I.more}</button></div>`;
}
const envs2 = () => [...new Set(["*", ...live().map((v) => v.env)])].sort(),
  envT = (e) => (e == "*" ? t("Все окружения", "All environments") : e);
// что реально получит проект: сначала сам проект, затем ближайшая группа; внутри уровня точное окружение важнее *
const resolve = (e, key, env) => {
  for (const l of chain(e)) {
    const y = at(l, key, env)[0] || forEnv(byKey().get(slot(l, key, "")) || [], env);
    if (y) return y;
  }
  return null;
};
function matrix(k, L) {
  const en = envs2(),
    ks = S.g == "key",
    has =
      ks &&
      new Set(
        live()
          .filter((v) => v.key == k)
          .map((v) => v.e),
      ),
    items = ks
      ? E.filter((e) => e.edit && inE(e.id))
          .sort((a, b) => !has.has(a.id) - !has.has(b.id) || a.id.localeCompare(b.id))
          .map((e) => [e.id, k])
      : [
          ...new Set(
            live()
              .filter((v) => chain(k).includes(v.e))
              .map((v) => v.key),
          ),
        ]
          .sort()
          .map((x) => [k, x]);
  return `<div class="mx" style="--n:${en.length}"><div class="h"><span>${ks ? t("Проект", "Project") : t("Переменная", "Variable")}</span>${en.map((e) => `<span>${esc(envT(e))}</span>`).join("")}</div>${items
    .map(
      ([e, key]) =>
        `<div><span class="w">${ks ? `${esc(e.split("/").pop())}<small>${!isP(e) ? t("группа", "group") : esc(e.split("/").slice(0, -1).join("/"))}</small>` : `<span class="key">${esc(key)}</span>`}</span>${en
          .map((n) => {
            const own = at(e, key, n)[0],
              h = own || resolve(e, key, n),
              label = `${esc(key)}, ${esc(e)}, ${esc(envT(n))}`;
            return own
              ? `<button class="own ${st(own)}" data-a="edit" data-i="${own.id}" aria-label="${t("Изменить:", "Edit:")} ${label}">${ks ? chip(L(own)) : ""}<span class="key">${own.hidden ? t("скрыта", "hidden") : own.mask ? dots : esc(own.value) || t("(пусто)", "(empty)")}</span></button>`
              : `<button class="miss" data-a="new" data-k="${esc(key)}" data-p="${esc(e)}" data-x="${esc(n)}" aria-label="${t("Добавить:", "Add:")} ${label}">${h ? `<span>${h.e == e ? t("общее значение", "shared value") : t("из ", "from ") + esc(h.e)}</span>` : `<span>${t("нет", "none")}</span>`}${I.plus}</button>`;
          })
          .join("")}</div>`,
    )
    .join("")}</div>`;
}
function cell(k, vs, n) {
  const own = vs.filter((v) => !v.del && v.env == n && (!isP(S.scope) || S.g == "ent" || v.e == S.scope)),
    d = S.g == "key" ? new Set(own.map((v) => (v.hidden ? "#" + v.id : v.value))).size : 0,
    one = isP(S.scope) && S.g == "key";
  if (own.length)
    return `<div class="sc"><span class="yes">${I.check}</span>${one ? "" : own.length}${d > 1 ? `<span class="badge" title="${t(`Разных значений: ${d}`, `Different values: ${d}`)}">${t(`${d} знач.`, `${d} values`)}</span>` : ""}</div>`;
  const h = one && resolve(S.scope, k, n);
  if (S.g == "val") return `<div class="sc dim">${I.minus}</div>`;
  return `<button class="miss0" data-a="new" ${S.g == "key" ? `data-k="${esc(k)}" data-p="${esc(S.scope)}"` : `data-p="${esc(k)}"`} data-x="${esc(n)}" aria-label="${t("Добавить:", "Add:")} ${esc(k)}, ${esc(envT(n))}">${h ? `<span class="sc"><span class="inh q">${I.imp}</span><span class="p">${I.plus}</span><small>${h.e == S.scope ? t("общее значение", "shared value") : t("из ", "from ") + esc(h.e)}</small></span>` : `<span class="q">${I.minus}</span><span class="p">${I.plus}</span>`}</button>`;
}
function panel(k, vs) {
  const lv = vs.filter((v) => !v.del),
    L = letters(vs),
    by = new Map();
  lv.forEach((v) => {
    const n = L(v);
    by.set(n, [...(by.get(n) || []), v]);
  });
  const pn = new Set(
      live()
        .filter((v) => v.key == k && isP(v.e))
        .map((v) => v.e),
    ).size,
    K = `data-k="${esc(k)}"`;
  return `<div class="panel"><div class="ptools">${S.g != "val" ? `<div class="seg" role="group" aria-label="${t("Показать", "Show")}"><button data-a="view" data-i="0" aria-pressed="${!S.grid}">${S.g == "key" ? t("Где задана", "Where it is set") : t("Переменные", "Variables")}</button><button data-a="view" data-i="1" aria-pressed="${!!S.grid}">${t("По окружениям", "By environment")}</button></div>` : ""}${
    S.g == "key" && !S.grid && by.size > 1 && by.size <= 8
      ? [...by]
          .sort((a, b) => b[1].length - a[1].length)
          .map(
            ([n, x]) =>
              `<button data-l="${n}" ${K} title="${t("Выбрать места с этим значением", "Select places with this value")}">${chip(n)}${places(x.length)}</button>`,
          )
          .join("")
      : ""
  }<span class="sp"></span>${S.g == "key" ? `<button data-a="new" ${K}>${I.plus}${t("В другие проекты", "Add to other projects")}</button>${pn > 1 ? `<button data-a="promote" ${K}>${t("Сделать общей", "Make shared")}</button>` : ""}` : S.g == "ent" ? `<button data-a="exp" ${K}>${I.exp}${t("Экспорт .env", "Export .env")}</button><button data-a="new" data-p="${esc(k)}">${I.plus}${t("Добавить", "Add")}</button>` : `${S.show.has("g" + k) || !seen(k, vs) ? `<button data-a="eyeg" ${K}>${S.show.has("g" + k) ? t("Скрыть", "Hide") : t("Показать", "Show")}</button>` : ""}${lv.length > 1 ? `<button data-a="selall" ${K}>${t("Изменить везде", "Edit everywhere")}</button>` : ""}`}</div><div class="pc">${S.grid && S.g != "val" ? matrix(k, L) : vs.map((v) => row(v, L, S.g == "val" && v.value === k && seen(k, vs))).join("")}</div></div>`;
}
const VW = [
  ["home", t("Главная", "Home"), "home"],
  ["key", t("Переменные", "Variables"), "key"],
  ["val", t("Одинаковые значения", "Same values"), "eq"],
  ["ent", t("По проектам", "By project"), "folder"],
  ["dep", t("Деплой", "Deploy"), "ship"],
  ["gen", t("Генератор", "Generator"), "dice"],
];
const HELP = [
  [
    t("Везде", "Everywhere"),
    [
      [`1 – ${VW.length}`, t("Разделы по порядку в меню", "Sections in menu order")],
      ["G", t("Генератор", "Generator")],
      ["/", t("Поиск", "Search")],
      ["R", t("Обновить из GitLab, а в генераторе создать другие варианты", "Refresh from GitLab, or create other options in the generator")],
      ["Ctrl S", t("Проверить и применить черновик", "Review and apply the draft")],
      ["?", t("Эта подсказка", "This help")],
    ],
  ],
  [
    t("Таблица переменных", "Variables table"),
    [
      ["N", t("Новая переменная", "New variable")],
      ["↑ ↓", t("По строкам", "Move between rows")],
      ["→ ←", t("Раскрыть и свернуть строку", "Expand and collapse a row")],
      ["Ctrl Z", t("Отменить последнюю правку черновика", "Undo the last change in the draft")],
      ["Enter", t("При правке значения: сохранить и перейти к следующему, с Shift к предыдущему", "When editing a value: save and go to the next one, with Shift to the previous one")],
      ["Ctrl Enter", t("При правке значения: заменить такое же везде", "When editing a value: replace the same value everywhere")],
    ],
  ],
  [
    t("Открытая форма", "Open form"),
    [
      ["Esc", t("Закрыть. Клик мимо формы делает то же", "Close. A click outside the form does the same")],
      ["Ctrl Enter", t("Нажать главную кнопку", "Press the main button")],
      ["Alt G", t("Сгенерировать значение", "Generate a value")],
    ],
  ],
  [t("Генератор", "Generator"), [["C", t("Скопировать первый вариант", "Copy the first option")]]],
  [
    t("Мышь", "Mouse"),
    [
      [t("Правая\u00a0кнопка", "Right\u00a0click"), t("Сведения и действия: переменная, место, проект, сервис или пустое место", "Details and actions: a variable, place, project, service, or empty space")],
      [t("Двойное\u00a0нажатие", "Double\u00a0click"), t("Строка переменной: изменить. Проект или сервис: показать его переменные", "Variable row: edit. Project or service: show its variables")],
      [t("Shift правая\u00a0кнопка", "Shift right\u00a0click"), t("Обычное меню браузера", "Standard browser menu")],
    ],
  ],
];
function render() {
  const now = JSON.stringify(cur);
  if (now !== last) {
    hist.push(last);
    // каждый шаг хранит весь черновик: с тысячами переменных полсотни шагов заняли бы сотни мегабайт
    let size = hist.reduce((n, x) => n + x.length, 0);
    while (hist.length > 50 || (size > 5e7 && hist.length > 1)) size -= hist.shift().length;
    last = now;
  }
  if (S.lost && S.lost.at !== state()) S.lost = null;
  IX = index();
  const f = document.activeElement,
    fs =
      f && f !== document.body && !f.matches("input.e") && Object.keys(f.dataset).length
        ? f.tagName +
          Object.entries(f.dataset)
            .map(([k, v]) => `[data-${k}="${CSS.escape(v)}"]`)
            .join("")
        : "";
  const dep = S.g == "dep",
    home = S.g == "home",
    gen = S.g == "gen",
    gs = dep || home || gen ? [] : groups(),
    sig = [S.g, S.q, S.env, S.flt, S.scope].join("\n");
  if (sig !== S.sig) {
    S.sig = sig;
    S.max = PAGE;
  }
  if (S.goto !== undefined) S.max = Math.max(S.max, gs.findIndex((g) => g[0] === S.goto) + 1);
  const cnt = new Map();
  for (const v of live()) for (const p of chain(v.e)) cnt.set(p, (cnt.get(p) || 0) + 1);
  const O = S.open[S.g],
    en = S.env ? [S.env] : envs2(),
    sc = S.scope ? chain(S.scope).reverse() : [];
  $("#views").innerHTML = VW.map(
    ([g, title, i]) =>
      `<button class="nav" data-g="${g}" aria-current="${S.g == g}">${I[i]}<span>${title}</span></button>`,
  ).join("");
  const par = (e) => (e.includes("/") ? e.slice(0, e.lastIndexOf("/")) : ""),
    kids = (p) => E.filter((e) => par(e.id) == p),
    nd = (e, d) => {
      const op = sc.includes(e.id);
      return `<button class="nav sub" style="--d:${d}" data-scope="${esc(e.id)}" aria-current="${S.scope == e.id}">${e.t == "g" ? I.folder : I.box}<span>${esc(e.id.split("/").pop())}</span><span class="n">${cnt.get(e.id) || 0}</span></button>${
        op || (!S.scope && d == 0)
          ? kids(e.id)
              .map((x) => nd(x, d + 1))
              .join("")
          : ""
      }`;
    };
  $("#tree").innerHTML =
    `<button class="nav" data-scope="" aria-current="${!S.scope}">${I.home}<span>${t("Все проекты", "All projects")}</span><span class="n">${live().length}</span></button>` +
    kids("")
      .map((e) => nd(e, 0))
      .join("");
  $("#crumbs").innerHTML = [["", t("Все проекты", "All projects")], ...sc.map((e) => [e, e.split("/").pop()])]
    .map(([e, title]) => `<button class="cr" data-scope="${esc(e)}" aria-current="${S.scope == e}">${esc(title)}</button>`)
    .join("<i>/</i>");
  document.querySelectorAll(".theme button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.k == (S.theme || "")));
  document.body.classList.toggle("dep", dep);
  document.body.classList.toggle("home", home);
  $("#home").hidden = !home;
  document.body.classList.toggle("gen", gen);
  $("#gen").hidden = !gen;
  $("#logn").hidden = !LOG.length;
  $("#logn").textContent = LOG.length;
  $("#host").textContent = HOST;
  $("#unread").hidden = !UNREAD.length;
  $("#unread").textContent = t("Не прочитано: ", "Not read: ") + places(UNREAD.length);
  $("#q").placeholder = dep ? t("Сервис или ветка", "Service or branch") : t("Ключ, значение или проект", "Key, value, or project");
  if (dep || home || gen) {
    if (dep) DEP.view();
    else if (gen) genPage();
    else homePage();
    IX = KX = null;
    bar();
    if (fs)
      try {
        document.querySelector(fs)?.focus({ preventScroll: true });
      } catch {}
    return;
  }
  const strip = envStrip(envs2());
  if ($("#env").dataset.sig != strip) {
    $("#env").innerHTML = strip;
    $("#env").dataset.sig = strip;
  }
  document.querySelectorAll("#env button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.env == S.env));
  slide($("#env"));
  $("#flt").innerHTML = opt(
    FL.map(([v, title]) => [v, `${v ? title : t("Без фильтра", "No filter")} (${groups(v, "").length})`]),
    S.flt,
  );
  $("#expb").hidden = !S.scope;
  const pn = new Set(cur.filter((v) => inS(v) && !v.del).map((v) => v.e));
  $("#head").innerHTML =
    `<h1>${S.scope ? esc(S.scope.split("/").pop()) : VW.find((x) => x[0] == S.g)[1]}</h1><p>${S.scope ? (isP(S.scope) ? t("Проект", "Project") : t("Группа", "Group")) + " " + esc(S.scope) + (isP(S.scope) ? t(", вместе с переменными его групп", ", including variables from its groups") : t(", вместе со всеми проектами внутри", ", including all projects inside")) : S.g == "val" ? t("Одно значение под одним или разными ключами", "The same value under one key or different keys") : `${t("Все переменные из", "All variables from")} ${count(pn.size, ["места", "мест", "мест"], ["place", "places"])}${t(": проектов и групп", ": projects and groups")}`}</p>`;
  const ids = gs
    .flatMap((g) => g[1])
    .filter((v) => !v.del)
    .map((v) => v.id);
  $("#rows").style.setProperty("--n", en.length);
  $("#rows").innerHTML = gs.length
    ? `<table><thead><tr><th class="c0"><input type="checkbox" data-all="1" ${ids.length && ids.every((i) => S.sel.has(i)) ? "checked" : ""} aria-label="${t("Выбрать всё", "Select all")}"></th><th class="cn">${{ key: t("Ключ", "Key"), val: t("Значение", "Value"), ent: t("Проект или группа", "Project or group") }[S.g]}</th>${en.map((e) => `<th class="ev0">${e == "*" ? t("Общее (*)", "Shared (*)") : esc(e)}</th>`).join("")}<th class="ca"><span hidden>${t("Действия", "Actions")}</span></th></tr></thead><tbody>${gs
        .slice(0, S.max)
        .map(([k, vs]) => {
          const lv = vs.filter((v) => !v.del),
            op = O.has(k),
            hid = seen(k, vs) ? null : secretTitle(vs),
            title = hid ? hid.keys : k || t("(пусто)", "(empty)"),
            x = [...new Set(vs.map(st).filter(Boolean))],
            on = lv.length && lv.every((v) => S.sel.has(v.id)),
            kk = esc(k);
          return `<tr class="g ${op ? "open" : ""} ${x.length ? "dirty" : ""}"><td class="c0"><span class="slot">${S.g == "ent" ? (isP(k) ? I.box : I.folder) : S.g == "val" ? I.eq : I.key}<input type="checkbox" data-sg="${kk}" ${on ? "checked" : ""} aria-label="${t("Выбрать все места:", "Select all places:")} ${esc(title)}"></span></td><td class="cn"><button class="gk" data-k="${kk}" aria-expanded="${op}"><i class="chev" style="display:flex">${I.chev}</i><span class="${S.g == "ent" ? "" : "key"}" title="${esc((S.g == "key" && vs[0].desc) || title)}">${esc(title)}</span>${hid ? `<span class="hid" title="${t(`Значение скрыто: ${esc(hid.where)}. Показать его можно, раскрыв строку`, `The value is hidden: ${esc(hid.where)}. Open the row to show it`)}">${I.lock}<span>${t("скрыто,", "hidden,")} ${esc(hid.where)}</span></span>` : ""}${x.length ? `<span class="badge ${lv.length ? "i" : "b"}">${!lv.length ? t("Удаляется", "Will be deleted") : lv.every((v) => st(v) == "new") && vs.length == lv.length ? t("Новая", "New") : t("Изменено", "Changed")}</span>` : ""}</button></td>${en.map((n) => `<td class="ev0">${cell(k, vs, n)}</td>`).join("")}<td class="ca">${S.g == "key" ? `<button class="ib" data-a="menu" data-k="${kk}" aria-haspopup="menu" aria-label="${t(`Действия с ${kk}`, `Actions for ${kk}`)}">${I.more}</button>` : ""}</td></tr>${op ? `<tr class="x0"><td colspan="${en.length + 3}">${panel(k, vs)}</td></tr>` : ""}`;
        })
        .join(
          "",
        )}</tbody></table>${gs.length > S.max ? `<div class="empty">${t(`Показано ${S.max} из ${gs.length}.`, `Showing ${S.max} of ${gs.length}.`)} <button class="lnk" data-a="more">${t("Показать ещё", "Show more")}</button></div>` : ""}`
    : !cur.length
      ? `<div class="empty">${t("Переменных пока нет. Нажмите «Добавить», чтобы создать первую.", "No variables yet. Click “Add” to create the first one.")}</div>`
      : `<div class="empty">${t("Ничего не найдено.", "Nothing found.")}<br><button class="lnk" data-a="clear">${t("Сбросить поиск и фильтры", "Reset search and filters")}</button></div>`;
  IX = KX = null;
  bar();
  if (fs)
    try {
      document.querySelector(fs)?.focus({ preventScroll: true });
    } catch {}
  if (S.goto !== undefined) {
    document.querySelector(`.gk[data-k="${CSS.escape(S.goto)}"]`)?.scrollIntoView({ block: "center" });
    delete S.goto;
  }
  const i = $("input.e");
  if (i) {
    i.focus();
    i.select();
    i.scrollIntoView({ block: "nearest" });
  }
}
let GP = null;
function genPage() {
  $("#head").innerHTML = `<h1>${t("Генератор", "Generator")}</h1><p>${t("Значения создаются на этом компьютере и никуда не отправляются, пока вы не сохраните их в переменную", "Values are created on this computer and are not sent anywhere until you save them to a variable")}</p>`;
  $("#rows").innerHTML = "";
  // один раз: перерисовка не должна менять уже созданные значения
  if (GP) return GP.sync();
  GP = GEN.mount($("#gen"), {
    use: (parts, kind) => {
      A.new(0, "");
      fill($("#dlg .ent"), parts, kind);
      $("#dlg .ek").focus();
    },
  });
}
function homePage() {
  const mine = live().filter((v) => inE(v.e)),
    { projects, ...deploy } = DEP.data();
  $("#head").innerHTML =
    `<h1>${t("Главная", "Home")}</h1><p>${S.scope ? `${isP(S.scope) ? t("Проект", "Project") : t("Группа", "Group")} ${esc(S.scope)}` : t("Сводка по всем проектам", "Overview of all projects")}</p>`;
  $("#rows").innerHTML = "";
  $("#home").innerHTML = homeView({
    esc,
    icons: I,
    scope: S.scope,
    deploy,
    projects,
    counts: {
      vars: mine.length,
      places: new Set(mine.map((v) => v.e)).size,
      many: groups("many", "", "val", "").length,
      open: groups("open", "", "key", "").length,
    },
    drafts: changes().map((v) => v.key),
    unread: UNREAD.map((u) => u.path),
    log: LOG,
    affected: [...S.aff.keys()],
  });
}
const redeployText = () => t(`Задеплоить затронутые: ${S.aff.size}`, `Deploy affected: ${S.aff.size}`);
const message = () =>
  `<span>${esc(S.msg)}</span>${S.aff.size && S.msg === S.offer ? `<button class="pri" data-a="redeploy">${redeployText()}</button>` : ""}<button data-a="nomsg">${t("Закрыть", "Close")}</button>`;
function bar() {
  const dep = S.g == "dep",
    n = dep || S.g == "gen" ? 0 : S.sel.size,
    c = changes().length,
    b = $("#bar"),
    h = dep
      ? DEP.bar()
      : S.lost
        ? `<span>${t("Форма закрыта, введённое не добавлено", "The form is closed, your input was not added")}</span><button class="pri" data-a="reopen">${t("Вернуться к форме", "Back to the form")}</button><button data-a="nolost">${t("Не нужно", "Discard")}</button>`
      : S.g == "home"
        ? S.msg && message()
      : S.sug
        ? `<span>${t("Прежнее значение есть ещё в", "The old value is also in")} ${count(S.sug.ids.length, ["месте", "местах", "местах"], ["place", "places"])}</span><button class="pri" data-a="same">${t("Заменить и там", "Replace there too")}</button><button data-a="samesel">${t("Выбрать", "Select")}</button><button data-a="nosug">${t("Оставить", "Keep")}</button>`
        : n
          ? `<span>${t("Выбрано:", "Selected:")} ${n}</span><button class="pri" data-a="bulk">${t("Изменить", "Edit")}</button><button data-a="copy">${t("Копировать", "Copy")}</button><button data-a="del">${t("Удалить", "Delete")}</button><button class="lnk" data-a="unsel">${t("Снять", "Deselect")}</button>`
          : c
            ? `<span>${t("В черновике:", "In draft:")} ${vars(c)}</span><button data-a="back1">${t("Отменить", "Undo")}</button><button data-a="reset">${t("Очистить", "Clear")}</button><button class="pri" data-a="review">${t("Проверить и применить", "Review and apply")}</button>`
            : S.msg
              ? message()
              : "";
  b.classList.toggle("off", !h);
  b.inert = !h;
  if (h) b.innerHTML = h;
}
const lines = (v) => /[\r\n]/.test(v.value);
function commit(move, all) {
  const i = $("input.e");
  if (!i) return;
  const v = C(S.edit),
    was = v.value,
    nv = i.value === was.replace(/[\r\n]/g, "") ? was : i.value;
  S.edit = null;
  if (nv !== was) S.sug = null;
  const rows = [...document.querySelectorAll(".r[data-id]")].map((r) => +r.dataset.id).filter((x) => !C(x).del),
    at = rows.indexOf(v.id);
  if (nv !== was) {
    v.value = nv;
    v.fail = "";
    S.msg = "";
    if (was) {
      const ids = live()
        .filter((o) => o !== v && !o.hidden && o.value === was)
        .map((o) => o.id);
      if (ids.length) {
        if (all) ids.forEach((x) => (C(x).value = nv));
        else S.sug = { ids, nv };
      }
    }
  }
  if (move && !all && rows[at + move] && !lines(C(rows[at + move]))) S.edit = rows[at + move];
  render();
}
let onOk = null,
  /** В открытой форме что-то ввели */
  dirty = false;
const state = () => JSON.stringify([last, [...S.sel]]);
function shut() {
  const D = $("#dlg");
  D.close();
  // пока окно исчезает, поле в нём держит фокус и перехватывало бы горячие клавиши
  if (D.contains(document.activeElement)) document.activeElement.blur();
  if (S.g == "gen") GP?.sync();
}
/** Закрытие кликом мимо или Esc: случайно закрытую форму можно вернуть, её содержимое остаётся в окне */
function dismiss() {
  if (!$("#dlg").open || S.busy || DEP.busy()) return;
  shut();
  const D = $("#dlg");
  if (dirty && $("#ok") && !$("#xt") && S.g != "dep") {
    S.lost = { at: state(), nodes: [...D.childNodes], cls: D.className, ok: onOk };
    bar();
  }
}
function dlg(title, body, ok, fn, cls = "") {
  $("#dlg").className = cls;
  $("#dlg").innerHTML =
    `<form method="dialog"><h2>${title}</h2><div class="body">${body}</div><div class="foot"><button type="button" data-a="close">${ok ? t("Отмена", "Cancel") : t("Закрыть", "Close")}</button>${ok ? `<button type="button" class="pri" id="ok">${ok}</button>` : ""}</div></form>`;
  onOk = fn;
  const D = $("#dlg");
  // открытое окно перерисовывает само себя: введённое в нём остаётся
  if (!D.open) {
    dirty = false;
    D.showModal();
    const r = D.getBoundingClientRect();
    D.style.transformOrigin = `${from[0] - r.left}px ${from[1] - r.top}px`;
  }
}
const opt = (a, s) => a.map(([v, text]) => `<option value="${esc(v)}" ${v == s ? "selected" : ""}>${esc(text)}</option>`).join("");
const tri = [
    ["", t("Не менять", "Don’t change")],
    ["1", t("Включить", "Turn on")],
    ["0", t("Выключить", "Turn off")],
  ],
  pol = [
    ["skip", t("Оставить существующие", "Keep existing")],
    ["over", t("Заменить существующие", "Replace existing")],
  ];
// если на этом месте есть удалённая в черновике запись, оживляем её: пара «удалить + создать» с одним ключом недопустима
const addv = (x) => {
  const z = cur.find((v) => v.del && v.e == x.e && v.key == x.key && v.env == x.env);
  if (z) {
    Object.assign(z, x, { id: z.id, hidden: z.hidden || x.hidden, mask: z.hidden || x.mask, fail: "" });
    delete z.del;
    delete z.need;
  } else {
    const n = { ...x, id: nid++ };
    delete n.del;
    cur.push(n);
  }
};
// x2.only: при замене меняется только значение, маскировка и защита остаются
const put = (e, key, value, env, mask, prot, over, { only, ...x2 } = {}) => {
  const x = live().find((v) => v.e == e && v.key == key && v.env == env);
  if (x) {
    // пустое значение у скрытой значило бы «не менять»
    if (!over || (x.hidden && !value)) return "skip";
    Object.assign(x, only ? { value } : { value, mask, prot, ...x2, hidden: x.hidden });
    if (x.hidden) x.mask = true;
    return "over";
  }
  if (!value && cur.some((v) => v.del && v.hidden && v.e == e && v.key == key && v.env == env)) return "skip";
  addv({ e, key, value, env, mask, prot, hidden: false, type: "env_var", raw: true, desc: "", ...x2 });
  return "new";
};
const done = (m) => {
  shut();
  S.sel.clear();
  S.sug = null;
  S.msg = m;
  render();
};
/** Разделы, где видны пайплайны */
const deploys = () => S.g == "dep" || S.g == "home";
const DEP = makeDeploy({
  $,
  esc,
  opt,
  api,
  stream,
  dlg,
  fail: (m) => fail(m),
  scope: () => S.scope,
  inScope: (e) => inE(e),
  projects: () => E.filter((e) => e.t == "p").map((e) => e.id),
  query: () => S.q,
  render,
  draftCount: () => changes().length,
  clearMsg: () => (S.msg = ""),
  active: () => S.g == "dep" && !document.body.classList.contains("boot"),
  visible: () => deploys() && !document.body.classList.contains("boot"),
  onRead: (services) => {
    for (const s of services) if (S.aff.has(s.id) && settled(s, S.aff.get(s.id))) S.aff.delete(s.id);
  },
});
const GEN = makeGenerate({ esc, opt, api });
const USE = makeUsage({ $, esc, dlg, stream });
const A = {
  logout: () => askLogout(),
  // черновик остаётся: чаще всего токен просто истёк
  token: () => {
    screen({ status: "setup", url: FORM_URL });
    $("#ltok").focus();
  },
  /** С главной в раздел с готовым фильтром, например «key:open» */
  go: (_i, k, d) => {
    const [g, flt] = k.split(":");
    DEP.unfocus();
    S.g = g;
    S.q = $("#q").value = d.q || "";
    S.env = "";
    if (g == "dep") DEP.only(flt);
    else S.flt = flt;
    render();
    $("main").scrollTop = 0;
    if (g == "dep") DEP.open();
  },
  redeploy: () => {
    if (!S.aff.size) return;
    $("#dlg").close();
    S.g = "dep";
    S.scope = S.q = $("#q").value = S.msg = "";
    DEP.only("");
    DEP.focus(S.aff);
    $("main").scrollTop = 0;
  },
  dall: () => {
    DEP.unfocus();
    render();
    DEP.open();
  },
  dforget: () => {
    S.aff.clear();
    A.dall();
  },
  /** Ищем там, куда переменная попадает: в самом проекте или во всех проектах группы */
  uses: (i, k) => {
    const v = k ? null : C(i),
      key = k || v.key,
      from = new Set(
        // удалённую в черновике тоже ищем: в GitLab она ещё есть
        cur
          .filter((x) => (v ? x === v : x.key === key))
          .map((x) => x.e),
      );
    USE.open(
      key,
      E.filter((e) => e.t == "p" && (v || inE(e.id)) && chain(e.id).some((x) => from.has(x))).map((e) => e.id),
      !base.some((x) => x.key === key),
    );
  },
  deploy: () => DEP.confirm(),
  dmore: () => DEP.more(),
  dbuild: () => DEP.build(),
  dcancel: (_i, _k, d) => DEP.cancel(d.service, d.ref),
  dunsel: () => DEP.unsel(),
  dmsg: () => DEP.noMsg(),
  eye: (i) => {
    S.show.has(i) ? S.show.delete(i) : S.show.add(i);
    render();
  },
  undo: (i) => {
    const b = B(i);
    cur = b ? cur.map((v) => (v.id == i ? structuredClone(b) : v)) : cur.filter((v) => v.id != i);
    S.sel.delete(i);
    S.sug = null;
    render();
  },
  // значение уйдёт в задания буквально, как написано
  rawon: (i) => {
    Object.assign(C(i), { raw: true, fail: "" });
    render();
  },
  same: () => {
    S.sug.ids.forEach((i) => (C(i).value = S.sug.nv));
    S.sug = null;
    render();
  },
  samesel: () => {
    S.sel = new Set(S.sug.ids);
    S.sug = null;
    render();
  },
  nosug: () => {
    S.sug = null;
    render();
  },
  unsel: () => {
    S.sel.clear();
    render();
  },
  close: () => S.busy || DEP.busy() || shut(),
  reset: () => {
    cur = structuredClone(base);
    S.sel.clear();
    S.sug = null;
    S.msg = t("Черновик очищен", "Draft cleared");
    render();
  },
  del: () => {
    [...S.sel].forEach((i) => drop(C(i)));
    S.sel.clear();
    render();
  },
  bulk: () =>
    dlg(
      t(`Изменить: ${vars(S.sel.size)}`, `Edit: ${vars(S.sel.size)}`),
      `<div class="f"><label for=m>${t("Значение", "Value")}</label><select id=m>${opt([
        ["", t("Не менять", "Don’t change")],
        ["set", t("Задать новое", "Set a new value")],
        ["rep", t("Найти и заменить часть", "Find and replace a part")],
      ])}</select><label for=a class=x hidden>${t("Найти", "Find")}</label><textarea id=a class="x key" rows=1 spellcheck=false hidden></textarea><label for=b class=y hidden>${t("Новое значение", "New value")}</label><textarea id=b class="y key" rows=2 spellcheck=false hidden></textarea><label for=n>${t("Окружение", "Environment")}</label><input id=n placeholder="${t("Не менять", "Don’t change")}"><label for=k>${t("Маскировка", "Masking")}</label><select id=k>${opt(tri)}</select><label for=p>${t("Защита", "Protection")}</label><select id=p>${opt(tri)}</select></div>`,
      t("Изменить в черновике", "Edit in draft"),
      () => {
        const m = $("#m").value,
          a = $("#a").value,
          b = $("#b").value,
          n = $("#n").value.trim(),
          k = $("#k").value,
          p = $("#p").value;
        S.sel.forEach((i) => {
          const v = C(i);
          if (m == "set" && (b || !v.hidden)) v.value = b;
          if (m == "rep" && a && !v.hidden) v.value = v.value.replaceAll(a, () => b);
          if (n) v.env = n;
          if (k && !v.hidden) v.mask = k == "1";
          if (p) v.prot = p == "1";
        });
        const h = m == "set" && !b ? [...S.sel].filter((i) => C(i).hidden).length : 0;
        done(h ? t(`Скрытые нельзя сделать пустыми, их значение не изменено: ${places(h)}`, `Hidden variables can’t be made empty, their value was not changed: ${places(h)}`) : "");
      },
    ),
  copy: () => {
    const src = [...S.sel].map(C),
      ok = src.filter((v) => !v.hidden);
    dlg(
      t(`Копировать: ${vars(ok.length)}`, `Copy: ${vars(ok.length)}`),
      `${ok.length < src.length ? `<div class="note w">${t("Скрытые переменные пропущены: GitLab не отдаёт их значения.", "Hidden variables are skipped: GitLab does not return their values.")}</div>` : ""}<div class="f"><label for=pol>${t("Если уже есть", "If it already exists")}</label><select id=pol>${opt(pol)}</select><label for=n>${t("Окружение", "Environment")}</label><input id=n placeholder="${t("Как в исходных", "Same as the source")}"></div><p>${t("Куда копировать", "Copy to")}</p><div class="list">${E.filter(
        (e) => e.edit,
      )
        .map(
          (e) =>
            `<label><input type="checkbox" name="to" value="${esc(e.id)}">${esc(e.path)}${e.t == "g" ? ` <span class="fl">(${t("группа", "group")})</span>` : ""}</label>`,
        )
        .join("")}</div><p class="dim" id="cprev" role="status">${t("Выберите проекты.", "Select projects.")}</p>`,
      t("Копировать в черновик", "Copy to draft"),
      () => {
        const to = [...document.querySelectorAll("[name=to]:checked")].map((x) => x.value);
        if (!to.length) return;
        const n = $("#n").value.trim(),
          o = $("#pol").value == "over";
        let s = 0;
        to.forEach((e) =>
          ok.forEach((v) => {
            if (
              put(e, v.key, v.value, n || v.env, v.mask, v.prot, o, {
                type: v.type,
                raw: v.raw,
                desc: v.desc,
                only: true,
              }) == "skip"
            )
              s++;
          }),
        );
        done(s ? t(`Пропущено существующих: ${s}`, `Existing variables skipped: ${s}`) : "");
      },
    );
  },
  import: () => {
    dlg(
      t("Импорт .env", "Import .env"),
      `<div class="f"><label for=to>${t("Куда", "To")}</label><select id=to>${opt(
        E.filter((e) => e.edit).map((e) => [e.id, e.path]),
        S.scope,
      )}</select><label for=n>${t("Окружение", "Environment")}</label><input id=n value="*"><label for=pol>${t("Если уже есть", "If it already exists")}</label><select id=pol>${opt(pol, "over")}</select><label for=file>${t("Файл", "File")}</label><input type=file id=file><label for=t>${t("Или текст", "Or text")}</label><textarea id=t placeholder="LOG_LEVEL=info"></textarea><label for=k>${t("Маскировать секреты", "Mask secrets")}</label><input type=checkbox id=k checked></div><div id=prev></div>`,
      t("Добавить в черновик", "Add to draft"),
      () => {
        const p = parse(textOf($("#t")));
        if (!p.length) return;
        const e = $("#to").value;
        let sk = 0;
        p.forEach(([k, v]) => {
          const x = { key: k, value: v };
          const got = put(
            e,
            k,
            v,
            $("#n").value.trim() || "*",
            $("#k").checked && secret(x) && !badMask({ ...x, mask: true }),
            false,
            $("#pol").value == "over",
            { only: true },
          );
          if (got == "skip") sk++;
        });
        S.grid = 0;
        S.g = "key";
        S.scope = e;
        S.q = "";
        S.env = "";
        S.flt = "";
        $("#q").value = "";
        done(sk ? t("Оставлено без изменений: ", "Left unchanged: ") + places(sk) : "");
      },
    );
    prev();
  },
  promote: (i, k) => {
    const pv = live().filter((v) => v.key == k && !v.hidden && isP(v.e)),
      gs = E.filter((e) => e.t == "g" && e.edit)
        .map((g) => [g.id, pv.filter((v) => v.e.startsWith(g.id + "/"))])
        .filter((g) => new Set(g[1].map((v) => v.e)).size > 1)
        .sort((a, b) => b[1].length - a[1].length || b[0].length - a[0].length);
    if (!gs.length)
      return dlg(
        t("Сделать общей", "Make shared"),
        `<p>${t("У этих проектов нет общей группы, где у вас роль Owner, поэтому общую переменную создать негде.", "These projects have no common group where you have the Owner role, so there is nowhere to create a shared variable.")}</p>`,
      );
    const projects = E.filter((e) => e.t == "p").map((e) => e.id),
      names = (l) =>
        l
          .slice(0, 12)
          .map((e) => esc(e.split("/").pop()))
          .join(", ") + (l.length > 12 ? t(` и ещё ${l.length - 12}`, ` and ${l.length - 12} more`) : "");
    const draw = (g) => {
      const vs = gs.find((x) => x[0] == g)[1],
        ex = live().filter((v) => v.key == k && v.e == g);
      const pick = [...new Set(vs.map((v) => v.env))].map((en) => {
        const c = new Map();
        vs.filter((v) => v.env == en).forEach((v) => {
          const id = JSON.stringify([v.value, v.prot, v.type, v.raw]);
          c.set(id, [v, (c.get(id)?.[1] || 0) + 1]);
        });
        return [en, [...c.values()].sort((a, b) => b[1] - a[1])];
      });
      // значение из одного проекта по умолчанию в группу не поднимаем
      const many = pick.some(([, c]) => c[0][1] > 1),
        start = (c) => (many && c[0][1] < 2 ? "" : "0");
      const traits = (v) =>
        [v.prot && t("только защищённые ветки", "protected branches only"), v.type == "file" && t("файл", "file"), v.raw === false && t("с подстановкой $", "with $ expansion")]
          .filter(Boolean)
          .map((x) => ", " + x)
          .join("");
      // шаблоны вроде review/* пересекаются непредсказуемо, поэтому такие случаи не переносим
      const wild = live().some((v) => v.key == k && isPattern(v.env) && (v.e.startsWith(g + "/") || chain(g).includes(v.e)));
      const read = () =>
          pick.flatMap(([env, c], n) => ($("#pv" + n).value === "" ? [] : [{ env, ...c[+$("#pv" + n).value][0] }])),
        plan = () => planPromote(cur, k, g, read(), projects, $("#keep").checked);
      dlg(
        t(`Сделать ${esc(k)} общей`, `Make ${esc(k)} shared`),
        `<div class="f"><label for="gr">${t("Группа", "Group")}</label><select id="gr">${opt(
          gs.map((x) => [x[0], `${x[0]} (${places(x[1].length)})`]),
          g,
        )}</select>${pick
          .map(
            ([en, c], n) =>
              `<label for="pv${n}">${t("Значение,", "Value,")} ${en == "*" ? t("все окружения", "all environments") : esc(en)}</label><select id="pv${n}">${opt([...c.map(([v, q], j) => [j, `${vs.some((x) => x.value === v.value && x.mask) ? t(`Маскируемое значение ${j + 1}`, `Masked value ${j + 1}`) : v.value || t("(пусто)", "(empty)")}${traits(v)} (${places(q)})`]), ["", t("Не переносить", "Don’t move")]], start(c))}</select>`,
          )
          .join(
            "",
          )}</div><label class="more"><input type="checkbox" id="keep" checked>${t("Не менять то, что проекты получают сейчас", "Keep what projects get now")}</label><div id="pinfo" role="status"></div>`,
        t("Сделать общей в черновике", "Make shared in draft"),
        () => {
          const picks = read(),
            { remove } = plan();
          picks.forEach(({ env, value, prot, type, raw, desc }) => {
            const w = vs.filter((v) => v.env == env),
              o = ex.find((v) => v.env == env);
            put(g, k, value, env, !!o?.mask || (w.some((v) => v.mask) && !badMask({ mask: true, value, raw })), prot, true, {
              type,
              raw,
              desc,
            });
          });
          const shared = live().filter((v) => v.key == k && !isP(v.e));
          remove.forEach((v) => {
            const need = shared.filter((x) => chain(v.e).includes(x.e)).map(bare);
            drop(v);
            if (v.del) Object.assign(v, { need, fail: "" });
          });
          S.at.key = k;
          done("");
        },
      );
      const info = () => {
        const picks = read(),
          r = plan(),
          hit = ex.filter((v) => picks.some((p) => p.env == v.env)),
          w = (text) => `<div class="note w">${text}</div>`;
        $("#pinfo").innerHTML =
          `<div class="note">${picks.length ? t(`Переменная появится в группе ${esc(g)}. Из проектов удалится копий: ${r.remove.length}.`, `The variable will appear in the group ${esc(g)}. Copies to be deleted from projects: ${r.remove.length}.`) : t("Выберите хотя бы одно значение.", "Select at least one value.")}</div>` +
          (picks.length
            ? (hit.length
                ? w(
                    t(`В группе такая переменная уже есть (${hit.map((v) => esc(envT(v.env))).join(", ")}). Её значение будет заменено.`, `The group already has this variable (${hit.map((v) => esc(envT(v.env))).join(", ")}). Its value will be replaced.`),
                  )
                : "") +
              (r.changed.length ? w(t(`Изменится значение, которое получают: ${names(r.changed)}.`, `The value will change for: ${names(r.changed)}.`)) : "") +
              (r.gained.length ? w(t(`Начнут получать переменную там, где её сейчас нет: ${names(r.gained)}.`, `These will start getting the variable where they don’t have it now: ${names(r.gained)}.`)) : "") +
              (picks.some((p) => p.env != "*")
                ? w(t("Окружения у групповых переменных работают только в GitLab Premium и Ultimate.", "Environments of group variables work only in GitLab Premium and Ultimate."))
                : "")
            : "");
        if (wild)
          $("#pinfo").innerHTML = w(
            t(`У ${esc(k)} есть окружения с шаблоном, например review/*. Такую переменную перенесите в группу вручную.`, `${esc(k)} has environments with a pattern, such as review/*. Move this variable to the group manually.`),
          );
        $("#ok").disabled = !picks.length || wild;
      };
      $("#dlg .body").onchange = (e) => (e.target.id == "gr" ? draw(e.target.value) : info());
      info();
    };
    draw(gs[0][0]);
  },
  review: () => indexed(() => {
    const c = changes(),
      bad = c.filter(err),
      odd = c.filter((v) => v.fail && !err(v)).length,
      sh = (v, x) => (v.mask || (x && x.mask) ? dots : v.value || t("(пусто)", "(empty)"));
    const line = (v) => {
      const b = B(v.id),
        s = st(v),
        d = [];
      if (s == "new") d.push(`<span class=nw>${esc(sh(v))}</span>`);
      if (s == "del") d.push(`<span class=old>${v.hidden ? dots : esc(sh(v))}</span>`);
      if (s == "chg") {
        if (b.value !== v.value) d.push(`<span class=old>${esc(sh(b, v))}</span> <span class=nw>${esc(sh(v, b))}</span>`);
        if (b.env != v.env) d.push(t(`окружение: ${esc(b.env)} на ${esc(v.env)}`, `environment: ${esc(b.env)} to ${esc(v.env)}`));
        if (b.hidden != v.hidden) d.push(t("станет скрытой навсегда", "will be hidden permanently"));
        if (b.mask != v.mask) d.push(t("маскировка ", "masking ") + (v.mask ? t("включена", "on") : t("выключена", "off")));
        if (b.prot != v.prot) d.push(t("защита ", "protection ") + (v.prot ? t("включена", "on") : t("выключена", "off")));
        if (b.desc != v.desc) d.push(t("описание изменено", "description changed"));
        if (b.type != v.type) d.push(v.type == "file" ? t("тип: файл", "type: file") : t("тип: переменная", "type: variable"));
        if (b.raw != v.raw) d.push(t("подстановка $ ", "$ expansion ") + (v.raw ? t("выключена", "off") : t("включена", "on")));
      }
      return `<div><span style="width:76px;flex:none">${{ new: t("Создать", "Create"), del: t("Удалить", "Delete"), chg: t("Изменить", "Edit") }[s]}</span><span><span class=key>${esc(v.key)}</span> <span class=fl>${esc(v.e)}, ${v.env == "*" ? t("все окружения", "all environments") : esc(v.env)}</span><br>${d.join("; ")}${err(v) || v.fail ? `<br><span class=warn>${esc(err(v) || v.fail)}</span>` : ""}</span></div>`;
    };
    dlg(
      t(`Применить: ${vars(c.length)}`, `Apply: ${vars(c.length)}`),
      `${bad.length ? `<div class="note w">${t(`Сначала исправьте ошибки: ${bad.length}`, `Fix the errors first: ${bad.length}`)}</div>` : ""}${odd ? `<div class="note w">${t(`Есть предупреждения: ${odd}. Они отмечены красным, прочитайте их до применения.`, `There are warnings: ${odd}. They are marked in red, read them before you apply.`)}</div>` : ""}${c.some((v) => v.env == "production") ? `<div class="note w">${t("Среди изменений есть production.", "The changes include production.")}</div>` : ""}<div class="list" style="max-height:50vh">${c
        .sort((a, b) => a.key.localeCompare(b.key))
        .map(line)
        .join(
          "",
        )}</div><div class="f" style="margin:1rem 0 0"><label for="note">${t("Комментарий", "Comment")}</label><input id="note" placeholder="${t("Что и зачем меняем", "What you change and why")}"></div><p class="warn" id="ferr" role="alert"></p>`,
      t("Применить в GitLab", "Apply to GitLab"),
      applyAll,
      "wide",
    );
    if (bad.length) $("#ok").disabled = true;
  }),
};
function prev() {
  const p = $("#prev");
  if (!p) return;
  const e = $("#to").value,
    n = $("#n").value.trim() || "*",
    text = textOf($("#t")),
    r = parse(text),
    odd = strayLines(text);
  p.innerHTML =
    (odd
      ? `<div class="note w">${t(`Не распознано строк: ${odd}. Многострочное значение возьмите в двойные кавычки, проверьте, что кавычки закрыты.`, `Lines not recognized: ${odd}. Put a multiline value in double quotes and check that the quotes are closed.`)}</div>`
      : "") +
    (r.length
      ? `<div class=list>${r
          .map(([k, v]) => {
            const x = live().find((y) => y.e == e && y.key == k && y.env == n);
            return `<div><span style="width:90px;flex:none">${!x ? t("Новая", "New") : x.hidden ? t("Скрыта", "Hidden") : x.value === v ? t("Совпадает", "Same") : t("Отличается", "Different")}</span><span class=key>${esc(k)}</span><span class="key dim">${esc(v.length > 80 ? v.slice(0, 80) + "…" : v) || t("(пусто)", "(empty)")}</span></div>`;
          })
          .join("")}</div>`
      : `<span class=dim>${t("Здесь появится сравнение с тем, что уже есть.", "A comparison with what already exists will appear here.")}</span>`);
}

const drop = (v) => {
  B(v.id) ? (v.del = true) : (cur = cur.filter((x) => x !== v));
};
const common = (v) =>
  `<h3>${t("Свойства", "Properties")}</h3>${propsView(v)}<div class="f desc"><label for="fd">${t("Описание", "Description")}</label><input id="fd" maxlength="255" value="${esc(v.desc || "")}" placeholder="${t("Для чего нужна", "What it is for")}"></div><p class="warn" id="ferr" role="alert"></p>`;
const getVis = () => $("[name=fvis]:checked").value,
  setVis = (k) => ($(`[name=fvis][value=${k}]`).checked = true);
const readCommon = () => ({
  mask: getVis() != "v",
  hidden: getVis() == "h",
  prot: $("#fp").checked,
  type: $("#ft").checked ? "file" : "env_var",
  raw: !$("#fr").checked,
  desc: $("#fd").value.trim(),
});
const pickedEnvs = () => [
  ...new Set([...[...document.querySelectorAll("[name=fen]:checked")].map((x) => x.value), $("#fen2").value.trim()].filter(Boolean)),
];
/** Пример лога под свойствами и бегунок видимости */
const look = () => {
  if (!$("#fterm")) return;
  const c = readCommon(),
    s = { key: $("#fk, .ek").value.trim(), envs: pickedEnvs(), vis: getVis(), prot: c.prot, file: c.type == "file", expand: !c.raw },
    html = termView({ ...s, value: s.vis == "v" ? $("#fv, .ev").value : "" });
  slide($(".vis"));
  // те же строки меняем на месте, иначе анимации начинались бы заново на каждую букву
  const tmp = document.createElement("div");
  tmp.innerHTML = html;
  const box = $("#fterm");
  if (box.children.length != tmp.children.length) box.replaceChildren(...tmp.children);
  else
    [...tmp.children].forEach((x, i) => {
      const y = box.children[i];
      if (y.className != x.className) y.className = x.className;
      if (y.innerHTML != x.innerHTML) y.innerHTML = x.innerHTML;
    });
  box.setAttribute("aria-label", t("Пример лога задачи: ", "Job log example: ") + [...box.children].filter((x) => !x.matches(".more-line:not(.on)")).map((x) => x.textContent).join("; "));
};
const fail = (text) => {
  $("#ferr").textContent = text;
  $("#ferr").scrollIntoView({ block: "nearest" });
};
// textarea заменяет CRLF на LF: если текст не трогали, берём исходное значение
const textOf = (el) => (el.value === el.dataset.v?.replace(/\r\n?/g, "\n") ? el.dataset.v : el.value);
const ent = (k = "", v = "", m = false) =>
  `<div class="ent"><input class="ek key" value="${esc(k)}" placeholder="KEY" aria-label="${t("Ключ", "Key")}" autocomplete="off" spellcheck="false"><textarea class="ev key ${m ? "hid" : ""}" rows="1" placeholder="${t("Значение", "Value")}" aria-label="${t("Значение", "Value")}" spellcheck="false" data-v="${esc(v)}">\n${esc(v)}</textarea><button type="button" data-a="gen">${t("Сгенерировать", "Generate")}</button><button type="button" class="ib" data-a="rment" aria-label="${t("Убрать строку", "Remove row")}">${I.x}</button></div>`;
const note = () => {
  look();
  if (!$("#fent")) return;
  const ks = [...document.querySelectorAll(".ek")].map((x) => x.value.trim()),
    to = [...document.querySelectorAll("[name=fto]:checked")].map((x) => x.value),
    en = pickedEnvs(),
    n = live().filter((v) => ks.includes(v.key) && to.includes(v.e) && en.includes(v.env)).length;
  $("#fdup").hidden = !n;
  $("#fdupt").textContent = t("Уже есть: ", "Already exists: ") + places(n);
  $("#fcnt").textContent = to.length ? t("Выбрано: ", "Selected: ") + to.length : "";
};
const cpy = (text, m) =>
  navigator.clipboard.writeText(text).then(
    () => {
      S.msg = m;
      render();
    },
    () => {
      S.msg = t("Браузер не дал доступ к буферу обмена", "The browser blocked access to the clipboard");
      render();
    },
  );
/** Кладёт созданное в строку формы: одно значение или две переменные */
const fill = (row, parts, kind) => {
  if (parts.length > 1) {
    const name = row.querySelector(".ek").value.trim() || kind.base;
    row.outerHTML = parts.map((p) => ent(name + "_" + p.suffix, p.store, true)).join("");
    if (getVis() == "v") setVis("m");
    if (parts.desc && !$("#fd").value) $("#fd").value = parts.desc;
    $("#ferr").textContent = "";
  } else row.querySelector(".ev").value = parts[0].store;
  dirty = true;
  note();
};
Object.assign(A, {
  view: (i) => {
    S.grid = i;
    render();
  },
  new: (i, k, d = {}, b, src) => {
    const own = k ? live().filter((v) => v.key == k && !v.hidden) : [],
      s = src || own[0] || {},
      p = d.p || (k ? "" : S.scope),
      ev = d.x || (src ? src.env : "*");
    dlg(
      k && !src ? t(`Добавить ${esc(k)}`, `Add ${esc(k)}`) : src ? t("Дублировать переменную", "Duplicate variable") : t("Новая переменная", "New variable"),
      `<div id="fent">${ent(k || (src && src.key) || "", s.hidden || (!src && new Set(own.map((v) => v.value)).size > 1) ? "" : s.value || "", s.mask)}</div><button type="button" class="lnk" data-a="addent">${I.plus}${t("Ещё одна переменная", "Another variable")}</button><p class="hint">${t("Можно вставить сразу несколько строк KEY=value.", "You can paste several KEY=value lines at once.")}</p>
  <h3>${t("Куда добавить", "Add to")} <span class="dim" id="fcnt"></span></h3><input type="search" id="ff" placeholder="${t("Найти проект или группу", "Find a project or group")}" aria-label="${t("Найти проект или группу", "Find a project or group")}"><div class="list pick">${E.filter(
    (e) => e.edit,
  )
    .sort((a, b) => (b.id == p) - (a.id == p) || a.id.localeCompare(b.id))
    .map(
      (e) =>
        `<label><input type="checkbox" name="fto" value="${esc(e.id)}" ${e.id == p ? "checked" : ""}>${esc(e.id)}${e.t == "g" ? ` <span class="fl">${t("группа", "group")}</span>` : ""}${k && own.some((v) => v.e == e.id) ? ` <span class="fl">${t("уже есть", "already exists")}</span>` : ""}</label>`,
    )
    .join("")}</div>
  <h3>${t("Окружения", "Environments")}</h3>${envPick(envs2(), ev, envT)}
  <div class="note w" id="fdup" hidden><span id="fdupt"></span><select id="fpol" aria-label="${t("Если уже есть", "If it already exists")}">${opt(pol)}</select></div>${common({ mask: true, ...s, hidden: false, exists: false })}<label class="more"><input type="checkbox" id="fmore">${t("Создать ещё после этой", "Create another one after this")}</label>`,
      t("Добавить в черновик", "Add to draft"),
      () => {
        const rows = [...document.querySelectorAll(".ent")]
            .map((x) => [x.querySelector(".ek").value.trim(), textOf(x.querySelector(".ev"))])
            .filter((x) => x[0] || x[1]),
          to = [...document.querySelectorAll("[name=fto]:checked")].map((x) => x.value),
          en = pickedEnvs(),
          c = readCommon();
        if (!rows.length) return fail(t("Введите ключ и значение.", "Enter a key and a value."));
        const bk = rows.find((x) => !KEY.test(x[0]));
        if (bk) return fail(t(`Ключ «${bk[0]}» не подходит: нужны латинские буквы, цифры и _.`, `The key “${bk[0]}” is not valid: use Latin letters, digits, and _.`));
        if (new Set(rows.map((x) => x[0])).size < rows.length) return fail(t("Ключи в списке повторяются.", "Some keys in the list are repeated. Keep each key once."));
        if (!to.length) return fail(t("Выберите хотя бы один проект или группу.", "Select at least one project or group."));
        if (!en.length) return fail(t("Выберите окружение.", "Select an environment."));
        const sm = c.mask && rows.find((x) => maskProblem(x[1], c.raw));
        if (sm)
          return fail(
            `${sm[0]}: ${MASK[maskProblem(sm[1], c.raw)]}. ${maskProblem(sm[1], c.raw) == "expand" ? t("Выключите «Подстановку».", "Turn off “Expansion”.") : t("Измените значение или видимость.", "Change the value or visibility.")}`,
          );
        if (
          c.hidden &&
          $("#fpol").value == "over" &&
          live().some((v) => !v.hidden && rows.some((x) => x[0] == v.key) && to.includes(v.e) && en.includes(v.env))
        )
          return fail(t("Скрыть навсегда можно только при создании. Уже существующую переменную сначала удалите.", "A variable can be hidden permanently only when it is created. Delete the existing variable first."));
        const over = $("#fpol").value == "over",
          more = $("#fmore").checked;
        let sk = 0;
        rows.forEach(([key, val]) =>
          to.forEach((e) =>
            en.forEach((n) => {
              if (put(e, key, val, n, c.mask, c.prot, over, c) == "skip") sk++;
            }),
          ),
        );
        S.q = S.env = S.flt = "";
        $("#q").value = "";
        if (S.g == "val" || S.g == "gen") S.g = "key";
        S.at.key = rows[0][0];
        if (S.g == "ent") S.at.ent = to[0];
        if (!to.every(inE)) S.scope = "";
        done(sk ? t("Оставлено без изменений: ", "Left unchanged: ") + places(sk) : "");
        if (more)
          setTimeout(() => {
            A.new(0, "", { p: to[0] });
            $("#fmore").checked = true;
            to.forEach((id) => {
              const c = document.querySelector(`[name=fto][value="${CSS.escape(id)}"]`);
              if (c) c.checked = true;
            });
            note();
          });
      },
      "wide",
    );
    note();
    $(k ? ".ev" : ".ek").focus();
  },
  addent: () => {
    $("#fent").insertAdjacentHTML("beforeend", ent());
    [...document.querySelectorAll(".ek")].pop().focus();
  },
  rment: (i, k, d, b) => {
    if (document.querySelectorAll(".ent").length > 1) {
      const row = b.closest(".ent");
      if (row.nextElementSibling?.matches(".genp")) row.nextElementSibling.remove();
      row.remove();
      dirty = true;
    }
    else
      b.closest(".ent")
        .querySelectorAll("input,textarea")
        .forEach((x) => (x.value = ""));
    note();
  },
  gen: (i, k, d, b) => {
    const row = b.closest(".ent"),
      at = row || b,
      open = at.nextElementSibling?.matches(".genp");
    $("#dlg .genp")?.remove();
    if (open) return;
    at.insertAdjacentHTML("afterend", '<div class="genp"></div>');
    const p = at.nextElementSibling;
    GEN.mount(p, {
      compact: true,
      single: !row,
      kind: k,
      base: () => row?.querySelector(".ek").value || "",
      use: (parts, kind) => {
        p.remove();
        fill(row || $("#dlg"), parts, kind);
        $(parts.length > 1 ? "#dlg .ek" : "#dlg .ev").focus();
        if (row?.isConnected) row.querySelector(".ev").focus();
      },
    });
  },
  cert: () => {
    A.new(0, "");
    A.gen(0, "cert", {}, $(".ent [data-a=gen]"));
    $("#dlg .genp [data-o=cn]").focus();
  },
  reopen: () => {
    const { nodes, cls, ok } = S.lost,
      D = $("#dlg");
    S.lost = null;
    D.className = cls;
    D.replaceChildren(...nodes);
    onOk = ok;
    dirty = true;
    D.showModal();
    bar();
  },
  nolost: () => {
    S.lost = null;
    bar();
  },
  help: () =>
    dlg(
      t("Горячие клавиши", "Keyboard shortcuts"),
      HELP.map(
        ([title, ks]) =>
          `<h3>${title}</h3><dl class="keys">${ks.map(([k, d]) => `<dt>${k.split(" ").map((x) => `<kbd>${x}</kbd>`).join(" ")}</dt><dd>${d}</dd>`).join("")}</dl>`,
      ).join(""),
    ),
  edit: (i) => {
    const v = C(i),
      ex = !!B(i),
      lock = !!B(i)?.hidden;
    dlg(
      t("Изменить переменную", "Edit variable"),
      `<p class="dim place">${esc(v.e)}</p><div class="f"><label for="fk">${t("Ключ", "Key")}</label><input id="fk" class="key" value="${esc(v.key)}" spellcheck="false"><label for="fv">${t("Значение", "Value")}</label><div><textarea id="fv" class="ev key ${v.mask ? "hid" : ""}" rows="4" spellcheck="false" placeholder="${lock ? t("Скрыто. Оставьте пустым, чтобы не менять", "Hidden. Leave empty to keep the value") : ""}" data-v="${esc(v.value)}">\n${esc(v.value)}</textarea><button type="button" class="lnk" data-a="gen">${t("Сгенерировать", "Generate")}</button>${v.value.includes("\r") ? `<p class="hint">${t("Здесь переводы строк Windows (CRLF). Если изменить значение, они станут обычными (LF).", "This value has Windows line breaks (CRLF). If you change the value, they become regular ones (LF).")}</p>` : ""}</div></div><h3>${t("Окружение", "Environment")}</h3>${envPick(envs2(), v.env, envT, true)}${common({ ...v, exists: ex && (lock || !v.hidden), lock })}<p class="hint">${t("Если изменить ключ, старая переменная удалится, а новая создастся: переименования в GitLab нет.", "If you change the key, the old variable is deleted and a new one is created: GitLab has no rename.")}</p>`,
      t("Сохранить в черновик", "Save to draft"),
      () => {
        const key = $("#fk").value.trim(),
          value = textOf($("#fv")),
          env = pickedEnvs()[0],
          c = readCommon();
        if (!KEY.test(key)) return fail(t("В ключе можно использовать латинские буквы, цифры и _.", "A key can contain Latin letters, digits, and _."));
        if (!env) return fail(t("Выберите окружение.", "Select an environment."));
        if (lock && key != v.key && !value)
          return fail(t("GitLab не отдаёт скрытое значение. Чтобы переименовать, введите его заново.", "GitLab does not return a hidden value. To rename the variable, enter the value again."));
        const mp = c.mask && !(lock && !value) && maskProblem(value, c.raw);
        if (mp) return fail(`${MASK[mp]}.${mp == "expand" ? t(" Выключите «Подстановку».", " Turn off “Expansion”.") : ""}`);
        if (live().some((o) => o !== v && o.e == v.e && o.key == key && o.env == env))
          return fail(t("Такая переменная с этим окружением уже есть.", "A variable with this environment already exists."));
        if (key != v.key) {
          drop(v);
          addv({ ...v, ...c, key, value, env });
          if (S.g == "key") S.at.key = key;
        } else Object.assign(v, c, { value, env, fail: "" });
        done("");
      },
      "drawer",
    );
    look();
  },
  dup: (i) => {
    const v = C(i);
    A.new(0, "", {}, null, v);
  },
  cpv: (i) => cpy(C(i).value, t("Значение скопировано", "Value copied")),
  cpk: (i, k) => cpy(k || C(i).key, t("Ключ скопирован", "Key copied")),
  rm: (i) => {
    drop(C(i));
    S.sel.delete(i);
    S.sug = null;
    render();
  },
  rmall: (i, k) => {
    live()
      .filter((v) => v.key == k)
      .forEach((v) => {
        drop(v);
        S.sel.delete(v.id);
      });
    S.sug = null;
    render();
  },
  ren: (i, k) => {
    const all = live().filter((v) => v.key == k),
      h = all.filter((v) => v.hidden).length;
    dlg(
      t("Переименовать везде", "Rename everywhere"),
      `<div class="f"><label for="fk">${t("Новый ключ", "New key")}</label><input id="fk" class="key" value="${esc(k)}" spellcheck="false"></div><div class="note">${t(`Старая переменная удалится, а новая создастся: ${places(all.length - h)}. Обновите ключ и в .gitlab-ci.yml.`, `The old variable will be deleted and a new one created: ${places(all.length - h)}. Update the key in .gitlab-ci.yml too.`)}</div>${h ? `<div class="note w">${t(`Скрытые останутся со старым ключом: ${h}. GitLab не отдаёт их значения.`, `Hidden variables that keep the old key: ${h}. GitLab does not return their values.`)}</div>` : ""}<p class="warn" id="ferr" role="alert"></p>`,
      t("Переименовать в черновике", "Rename in draft"),
      () => {
        const n = $("#fk").value.trim();
        if (!KEY.test(n) || n == k) return fail(t("Введите другой ключ: латинские буквы, цифры и _.", "Enter a different key: Latin letters, digits, and _."));
        if (h == all.length) return fail(t("Все копии скрыты, GitLab не отдаёт их значения. Создайте переменную заново.", "All copies are hidden, and GitLab does not return their values. Create the variable again."));
        if (all.some((v) => !v.hidden && live().some((o) => o.e == v.e && o.env == v.env && o.key == n)))
          return fail(t("Такой ключ уже есть в одном из этих проектов.", "One of these projects already has this key."));
        all
          .filter((v) => !v.hidden)
          .forEach((v) => {
            drop(v);
            addv({ ...v, key: n });
          });
        S.at.key = n;
        done("");
      },
    );
    $("#fk").select();
  },
  exp: (i, k) => {
    k = k || S.scope;
    const own = $("#dlg").open && $("#xe"),
      en = own ? own.value : "production",
      inh = own ? $("#xi").checked : true;
    const ks = [
        ...new Set(
          live()
            .filter((v) => (inh ? chain(k) : [k]).includes(v.e))
            .map((v) => v.key),
        ),
      ].sort(),
      got = ks
        .map((x) =>
          inh
            ? resolve(k, x, en)
            : live().find((v) => v.e == k && v.key == x && v.env == en) ||
              live().find((v) => v.e == k && v.key == x && v.env == "*"),
        )
        .filter(Boolean),
      ok = got.filter((v) => !v.hidden);
    dlg(
      t("Экспорт .env", "Export .env"),
      `<p class="dim place">${esc(k)}</p><div class="f"><label for="xe">${t("Окружение", "Environment")}</label><select id="xe">${opt(
        envs2().map((e) => [e, envT(e)]),
        en,
      )}</select><label for="xi">${t("Вместе с переменными групп", "Include group variables")}</label><input type="checkbox" id="xi" ${inh ? "checked" : ""}></div><textarea id="xt" class="key" readonly rows="9" aria-label="${t("Содержимое .env", ".env contents")}">${esc(ok.map((v) => v.key + "=" + quoteEnv(v.value)).join("\n"))}</textarea><div class="note w">${t("Значения показаны открытым текстом.", "Values are shown in plain text.")}${got.length > ok.length ? t(" Скрытые пропущены: ", " Hidden variables skipped: ") + (got.length - ok.length) + "." : ""}</div>`,
      t("Скопировать", "Copy"),
      () => {
        const text = $("#xt").value;
        $("#dlg").close();
        cpy(text, t("Файл .env скопирован", ".env file copied"));
      },
    );
    $("#xe").onchange = $("#xi").onchange = () => A.exp(0, k);
  },
  log: () =>
    dlg(
      t("История", "History"),
      LOG.length
        ? LOG.map(
            (l, n) =>
              `<section class="log"><div><b>${esc(l.note || t("Без комментария", "No comment"))}</b><small class="dim">${new Date(l.t).toLocaleString(locale)}, ${vars(l.items.length)}</small></div><button type="button" data-a="revert" data-i="${n}">${t("Вернуть как было", "Revert")}</button><ul>${l.items
                .slice(0, 6)
                .map(
                  (x) =>
                    `<li>${{ new: t("Создана", "Created"), del: t("Удалена", "Deleted"), chg: t("Изменена", "Changed") }[x.s]} <span class="key">${esc(x.a.key)}</span> <span class="dim">${esc(x.a.e)}</span></li>`,
                )
                .join("")}${l.items.length > 6 ? `<li class="dim">${t(`и ещё ${l.items.length - 6}`, `and ${l.items.length - 6} more`)}</li>` : ""}</ul></section>`,
          ).join("")
        : `<p class="dim">${t("Здесь появятся применённые изменения. Любое можно будет вернуть, пока программа запущена.", "Applied changes will appear here. You can revert any of them while the app is running.")}</p>`,
      "",
      null,
      "wide",
    ),
  revert: (i) => {
    let sk = 0;
    const its = LOG[i].items.map((x) => ({
        ...x,
        now: live().find((v) => v.e == x.a.e && v.key == x.a.key && v.env == x.a.env),
      })),
      same = (x) => x.now && F.every((f) => x.now[f] === x.a[f]);
    // сначала создания, потом правки, потом удаления; изменённое позже и скрытое не трогаем
    its
      .filter((x) => x.s == "new")
      .forEach((x) => {
        if (!x.now) return;
        if (!same(x) || its.some((y) => y.s == "del" && y.b.hidden && y.b.e == x.a.e && y.b.env == x.a.env)) return sk++;
        drop(x.now);
      });
    its
      .filter((x) => x.s == "chg")
      .forEach((x) => {
        if (!same(x)) return sk++;
        F.forEach((f) => {
          if (f != "value" || !x.b.hidden) x.now[f] = x.b[f];
        });
        if (x.hv) sk++;
      });
    its
      .filter((x) => x.s == "del")
      .forEach((x) => {
        if (x.b.hidden || live().some((v) => v.e == x.b.e && v.key == x.b.key && v.env == x.b.env)) return sk++;
        addv(x.b);
      });
    S.scope = "";
    S.flt = changes().length ? "draft" : "";
    done(sk ? t("Не возвращено, потому что изменено позже или скрыто: ", "Not reverted because changed later or hidden: ") + vars(sk) : "");
  },
  menu: (i, k, d, b, own) => {
    if (!own) return CTX.under(k !== undefined ? { type: "group", k } : { type: "place", id: i }, b);
    const m = $("#menu");
    m.innerHTML = own
      .map(
        ([a, title, c]) =>
          `<button role="menuitem" class="${c || ""}" data-a="${a}">${title}</button>`,
      )
      .join("");
    m.showPopover();
    const q = b.getBoundingClientRect(),
      h = m.offsetHeight,
      up = q.bottom + h + 8 > innerHeight;
    m.style.left = Math.max(8, q.right - m.offsetWidth) + "px";
    m.style.top = (up ? q.top - h - 4 : q.bottom + 4) + "px";
    m.style.transformOrigin = up ? "bottom right" : "top right";
    m.firstChild.focus();
  },
  ctx: (i) => CTX.run(i),
  side: () => document.body.classList.toggle("side"),
  more: () => {
    S.max += PAGE;
    render();
  },
  reload: () => reload(),
  unread: () =>
    dlg(
      t("Не прочитано", "Not read"),
      `<p>${t("Эти места не показаны в таблице.", "These places are not shown in the table.")}</p><div class="list">${UNREAD.map((u) => `<div><span>${esc(u.path)}<br><span class="dim">${esc(u.error)}</span></span></div>`).join("")}</div>`,
    ),
  lang: () => {
    // язык меняется перезагрузкой страницы, а черновик её не переживёт
    if (changes().length || S.lost || S.busy || DEP.busy())
      return dlg(
        t("Сменить язык пока нельзя", "The language cannot be changed yet"),
        `<p>${t("Страница откроется заново, и черновик вместе с незаконченной формой пропадёт. Сначала примените или очистите его и дождитесь конца начатой работы.", "The page will reload, and the draft and any unfinished form will be lost. First apply or clear it, and wait for the current work to finish.")}</p>`,
      );
    const next = lang === "en" ? "ru" : "en";
    tell(next);
    try {
      localStorage.lang = next;
      // напоминание о деплое должно пережить перезагрузку, иначе сервисы молча останутся со старыми значениями
      sessionStorage.affected = JSON.stringify([HOST, [...S.aff].map(([id, m]) => [id, m.at, [...m.keys].map(([k, envs]) => [k, [...envs]])])]);
    } catch {}
    location.reload();
  },
  theme: (i, k) => {
    S.theme = k;
    try {
      localStorage.theme = k;
    } catch {}
    document.documentElement.style.colorScheme = k || "light dark";
    render();
  },
  add: (i, k, d, b) =>
    A.menu(0, "", {}, b, [
      ["new", t("Новая переменная", "New variable")],
      ["cert", t("Сертификат и пароль", "Certificate and password")],
      ["import", t("Импорт .env", "Import .env")],
    ]),
  back1: () => {
    if (!hist.length) return;
    last = hist.pop();
    cur = JSON.parse(last);
    S.sel.clear();
    S.sug = null;
    S.edit = null;
    render();
  },
  nomsg: () => {
    S.msg = "";
    render();
  },
  clear: () => {
    S.q = S.env = S.flt = S.scope = "";
    $("#q").value = "";
    render();
  },
  eyeg: (i, k) => {
    S.show.has("g" + k) ? S.show.delete("g" + k) : S.show.add("g" + k);
    render();
  },
  selall: (i, k) => {
    const found = groups().find((g) => g[0] === k);
    if (!found) return;
    S.sel = new Set(
      found[1]
        .filter((v) => !v.del)
        .map((v) => v.id),
    );
    S.sug = null;
    render();
    A.bulk();
    $("#m").value = "set";
    $("#m").dispatchEvent(new Event("input", { bubbles: true }));
    $("#b").focus();
  },
});
document.addEventListener(
  "pointerdown",
  (e) => {
    from = [e.clientX, e.clientY];
    pressed = e.target;
  },
  true,
);
/** Открыть раздел из меню */
function section(g) {
  S.g = g;
  DEP.unfocus();
  document.body.classList.remove("side");
  render();
  if (deploys()) DEP.open();
}
/** Открыть раздел на выбранной группе или проекте */
const goTo = (g, e) => {
  S.scope = EM.has(e) ? e : "";
  S.q = $("#q").value = S.env = S.flt = "";
  if (g == "dep") DEP.only("");
  section(g);
  $("main").scrollTop = 0;
};
const CTX = makeContext({
  $,
  esc,
  S,
  A,
  C,
  st,
  live,
  changes,
  chain,
  resolve,
  isP,
  places,
  secret,
  all: () => groups().slice(0, S.max).map((g) => g[0]),
  valueSeen: seen,
  known: (v) => S.g == "val" && !v.hidden && gk(v) === v.value && seen(v.value, groups().find((g) => g[0] === v.value)?.[1] ?? []),
  visible: (k) => groups().find((g) => g[0] === k)?.[1] ?? [],
  entity: (e) => EM.get(e),
  projects: (e) => E.filter((x) => x.t == "p" && (!e || x.id.startsWith(e + "/"))).length,
  services: () => DEP.list(),
  copy: (text, m) => cpy(text, m),
  goVars: (e) => goTo("key", e),
  goDeploy: (e) => goTo("dep", e),
  select: (ids, on) => {
    ids.forEach((i) => (on ? S.sel.add(i) : S.sel.delete(i)));
    S.sug = null;
    render();
  },
  setOpen: (ks, on) => {
    ks.forEach((k) => (on ? S.open[S.g].add(k) : S.open[S.g].delete(k)));
    render();
  },
  url: () => GL,
  settle: () => S.edit && commit(0),
  pickJobs: (ids, on) => DEP.toggle(ids, on),
});
document.addEventListener("click", (ev) => {
  const el = ev.target,
    b = el.closest("button");
  if (!el.dataset) return;
  if (S.edit && !el.matches("input.e")) commit(0);
  // всё внутри окна занято формой, поэтому само окно под курсором значит клик мимо него;
  // нажать тоже должны были мимо: выделение текста мышью окно не закроет
  if (el.id == "dlg") return pressed === el && dismiss();
  if (el.id == "ok") return onOk?.();
  if (el.dataset.job) return DEP.toggle([el.dataset.job], el.checked);
  if (el.dataset.jobs !== undefined) return DEP.toggle(el.dataset.jobs.split(" ").filter(Boolean), el.checked);
  if (el.dataset.s) {
    const i = +el.dataset.s;
    el.checked ? S.sel.add(i) : S.sel.delete(i);
    S.sug = null;
    return render();
  }
  if (el.dataset.all) {
    groups()
      .flatMap((g) => g[1])
      .filter((v) => !v.del)
      .forEach((v) => (el.checked ? S.sel.add(v.id) : S.sel.delete(v.id)));
    S.sug = null;
    return render();
  }
  if (el.dataset.sg !== undefined) {
    groups()
      .find((x) => x[0] === el.dataset.sg)[1]
      .filter((v) => !v.del)
      .forEach((v) => (el.checked ? S.sel.add(v.id) : S.sel.delete(v.id)));
    S.sug = null;
    return render();
  }
  if (!b) return;
  const d = b.dataset;
  if (d.a) {
    if (b.closest("#menu")) $("#menu").hidePopover();
    return A[d.a](+d.i, d.k, d, b);
  }
  if (d.g) return section(d.g);
  if (d.scope !== undefined) {
    S.scope = d.scope;
    if (S.g == "gen") S.g = "key";
    DEP.unfocus();
    document.body.classList.remove("side");
    render();
    $("main").scrollTop = 0;
    if (deploys()) DEP.open();
    return;
  }
  if (d.v) {
    if (lines(C(+d.v))) return A.edit(+d.v);
    S.edit = +d.v;
    return render();
  }
  if (d.l !== undefined) {
    const vs = groups().find((g) => g[0] === d.k)[1],
      L = letters(vs);
    S.sel = new Set(vs.filter((v) => !v.del && L(v) == d.l).map((v) => v.id));
    S.sug = null;
    return render();
  }
  if (d.k !== undefined) {
    const o = S.open[S.g];
    o.has(d.k) ? o.delete(d.k) : o.add(d.k);
    render();
  }
});
document.addEventListener("keydown", (e) => {
  const el = e.target,
    ctrl = e.ctrlKey || e.metaKey,
    plain = !ctrl && !e.altKey && !e.shiftKey;
  if (!el.matches || document.body.classList.contains("boot")) return;
  // коды клавиш вместо букв: так сочетания работают и в русской раскладке
  if (ctrl && !e.altKey && !e.shiftKey && e.code == "KeyS") {
    e.preventDefault();
    if ($("#dlg").open || S.g == "dep") return;
    if (S.edit) commit(0);
    if (changes().length) A.review();
    return;
  }
  if (el.matches("input.e")) {
    if (e.key == "Enter") {
      e.preventDefault();
      commit(e.shiftKey ? -1 : 1, e.ctrlKey || e.metaKey);
    }
    if (e.key == "Escape") {
      S.edit = null;
      render();
    }
    return;
  }
  if (el.closest("#menu")) {
    if (e.key == "ArrowDown" || e.key == "ArrowUp") {
      e.preventDefault();
      const m = [...$("#menu").querySelectorAll("button")],
        i = m.indexOf(el);
      m[(i + (e.key == "ArrowDown" ? 1 : -1) + m.length) % m.length].focus();
    }
    return;
  }
  if ($("#dlg").open) {
    if (ctrl && e.key == "Enter" && !e.repeat) {
      e.preventDefault();
      $("#ok")?.click();
    }
    if (e.altKey && !ctrl && e.code == "KeyG") {
      const b = (el.closest(".ent") || $("#dlg")).querySelector("[data-a=gen]");
      if (!b) return;
      e.preventDefault();
      b.click();
      $("#dlg .genp [data-kind]")?.focus();
    }
    return;
  }
  const typing = el.matches("input:not([type=checkbox]),textarea,select");
  if (!typing && (e.key == "?" || (e.code == "Slash" && e.key == ","))) {
    e.preventDefault();
    return A.help();
  }
  if (!typing && plain && !e.repeat) {
    // без NumLock цифры справа работают как стрелки
    const n = /^(?:Digit|Numpad)([1-9])$/.exec(e.code.startsWith("Numpad") && !/\d/.test(e.key) ? "" : e.code)?.[1],
      g = e.code == "KeyG" ? "gen" : n && VW[n - 1]?.[0];
    if (g) {
      e.preventDefault();
      return section(g);
    }
    if (S.g == "gen" && e.code == "KeyC") return GP.copy();
    if (e.code == "KeyR") return S.g == "gen" ? GP.again() : reload();
  }
  // на главной и в деплое переменные не правят
  if (deploys() && (e.code == "KeyN" || e.code == "KeyZ") && !el.matches("#q")) return;
  if (e.code == "KeyN" && !e.ctrlKey && !e.metaKey && !e.altKey && !el.matches("input:not([type=checkbox]),textarea,select")) {
    e.preventDefault();
    return A.new(0, "");
  }
  if (el.matches("#q") && e.key != "ArrowDown" && e.key != "ArrowUp") return;
  if (!typing && ctrl && e.code == "KeyZ") {
    e.preventDefault();
    return A.back1();
  }
  if (!typing && (e.key == "/" || (e.code == "Slash" && e.key == "."))) {
    e.preventDefault();
    return $("#q").focus();
  }
  if (el.matches("select,input[type=checkbox]")) return;
  const L = [...document.querySelectorAll(".gk")],
    i = L.indexOf(el);
  if (e.key == "ArrowDown" || e.key == "ArrowUp") {
    const n = L[i < 0 ? 0 : i + (e.key == "ArrowDown" ? 1 : -1)];
    if (n && (i >= 0 || el.matches("#q,body"))) {
      e.preventDefault();
      n.focus();
    }
  }
  if (i >= 0 && el.ariaExpanded && (e.key == "ArrowRight" || e.key == "ArrowLeft") && (el.ariaExpanded == "true") == (e.key == "ArrowLeft")) {
    e.preventDefault();
    el.click();
  }
});
$("#env").onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  S.env = b.dataset.env;
  render();
  b.scrollIntoView({ block: "nearest", inline: "nearest" });
};
new ResizeObserver(() => slide($("#env"))).observe($("#env"));
$("#flt").onchange = (e) => {
  S.flt = e.target.value;
  render();
};
$("#dkinds").onchange = (e) => DEP.kind(e.target.value, e.target.checked);
$("#dstate").onchange = (e) => DEP.filter("state", e.target.value);
$("#djob").onchange = (e) => DEP.filter("job", e.target.value);
$("#q").oninput = (e) => {
  S.q = e.target.value;
  render();
};
$("#dlg").addEventListener("input", (e) => {
  if (e.target.id != "ff" && !e.target.closest(".genp")) dirty = true;
  if (e.target.id == "m") {
    document.querySelectorAll("#dlg .x").forEach((x) => (x.hidden = e.target.value != "rep"));
    document.querySelectorAll("#dlg .y").forEach((x) => (x.hidden = !e.target.value));
  }
  prev();
});
$("#dlg").addEventListener("input", () => {
  const c = $("#cprev");
  if (!c) return;
  const to = [...document.querySelectorAll("[name=to]:checked")].map((x) => x.value),
    n = $("#n").value.trim(),
    src = [...S.sel].map(C).filter((v) => !v.hidden),
    k = { n: 0, s: 0, d: 0 };
  to.forEach((e) =>
    src.forEach((v) => {
      const x = live().find((y) => y.e == e && y.key == v.key && y.env == (n || v.env));
      k[!x ? "n" : !x.hidden && x.value === v.value ? "s" : "d"]++;
    }),
  );
  c.textContent = to.length ? t(`Новых: ${k.n}, совпадает: ${k.s}, отличается: ${k.d}`, `New: ${k.n}, same: ${k.s}, different: ${k.d}`) : t("Выберите проекты.", "Select projects.");
});
$("#dlg").addEventListener("change", (e) => {
  const el = e.target;
  // «Все окружения» и отдельные окружения исключают друг друга, а при правке окружение только одно
  if (el.name == "fen" && el.checked) {
    if (el.type == "radio" || el.value == "*") $("#fen2").value = "";
    document.querySelectorAll("[name=fen]:checked").forEach((x) => {
      if (x != el && (el.value == "*" || x.value == "*")) x.checked = false;
    });
    note();
  }
});
$("#dlg").addEventListener("change", async (e) => {
  if (e.target.id == "file" && e.target.files[0]) {
    const text = await e.target.files[0].text();
    $("#t").value = $("#t").dataset.v = text;
    prev();
  }
});
$("#dlg").addEventListener("input", (e) => {
  if (e.target.id == "fen2" && e.target.value.trim())
    document.querySelectorAll("[name=fen]:checked").forEach((x) => {
      if (x.type == "radio" || x.value == "*") x.checked = false;
    });
  if (e.target.id == "ff") {
    const q = e.target.value.toLowerCase();
    document.querySelectorAll(".pick label").forEach((l) => (l.hidden = !l.textContent.toLowerCase().includes(q)));
  }
  note();
});
$("#dlg").addEventListener("paste", (e) => {
  if (!e.target.matches(".ek")) return;
  const text = e.clipboardData.getData("text"),
    p = parse(text),
    odd = strayLines(text);
  if (!p.length) return;
  e.preventDefault();
  dirty = true;
  const row = e.target.closest(".ent");
  if (row.nextElementSibling?.matches(".genp")) row.nextElementSibling.remove();
  row.outerHTML = p.map((x) => ent(x[0], x[1])).join("");
  if (odd) fail(t(`Не распознано строк: ${odd}. Многострочное значение возьмите в двойные кавычки.`, `Lines not recognized: ${odd}. Put a multiline value in double quotes.`));
  note();
});
$("#dlg").addEventListener("submit", (e) => e.preventDefault());

// ---- связь с сервером
const PAGE = 100;
/** Программа показывает уведомления сама, язык она узнаёт отсюда */
const tell = (x) => (document.cookie = `lang=${x}; SameSite=Strict; Path=/; Max-Age=31536000`);
/** Сервер отвечает по-русски */
const own = (answer) => (lang === "en" ? translated(answer) : answer);
async function api(path, body) {
  let r;
  try {
    r = await fetch(
      path,
      body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {},
    );
  } catch {
    throw Error(t("Программа не отвечает. Проверьте, что она запущена.", "The app is not responding. Check that it is running."));
  }
  const d = own(await r.json().catch(() => ({})));
  if (!r.ok) throw Error(d.error || t("Ошибка ", "Error ") + r.status);
  return d;
}
// ответ приходит построчно; последняя строка говорит, что прочитано всё
async function stream(path, body, onLine, signal) {
  let done = false,
    rest = "";
  const take = (line) => {
    const x = own(JSON.parse(line));
    if (x.error) throw Error(x.error);
    x.done ? (done = true) : onLine(x);
  };
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  }).catch(() => {
    throw Error(t("Программа не отвечает. Проверьте, что она запущена.", "The app is not responding. Check that it is running."));
  });
  if (!r.ok) throw Error(own(await r.json().catch(() => ({}))).error || t("Ошибка ", "Error ") + r.status);
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done: end } = await reader.read().catch(() => ({ done: true }));
    if (end) break;
    const parts = (rest + value).split("\n");
    rest = parts.pop();
    parts.forEach(take);
  }
  if (!done) throw Error(t("Чтение прервалось. Обновите список.", "Reading was interrupted. Refresh the list."));
}
const drafts = () =>
  changes().map((v) => ({
    before: bare(B(v.id)) || null,
    after: v.del ? null : bare(v),
    ...(v.del && v.need && { need: v.need }),
    error: v.fail,
  }));
const withIds = (vs) => vs.map((v) => ({ ...v, id: nid++ }));
// у прочитанных заново переменных другие номера: открытое меню указывало бы не туда
const hideMenu = () => $("#menu").matches(":popover-open") && $("#menu").hidePopover();
// новые исходные данные, поверх них черновик
function absorb(vars, items) {
  hideMenu();
  setBase(vars);
  cur = rebase(base, items, () => nid++);
  hist.length = 0;
  last = JSON.stringify(cur);
  S.sel.clear();
  S.show.clear();
  S.sug = null;
  S.edit = null;
}
async function applyAll() {
  const ok = $("#ok"),
    items = drafts(),
    D = $("#dlg");
  if (S.busy) return;
  S.busy = true;
  ok.disabled = true;
  ok.textContent = t("Применяем…", "Applying…");
  D.setAttribute("closedby", "none");
  $("main").inert = $("aside").inert = true;
  // GitLab может попросить долгую паузу, а прерванная замена переменной потеряла бы значение
  const long = setTimeout(() => (ok.textContent = t("Ждём GitLab, не закрывайте", "Waiting for GitLab, do not close")), 60_000);
  try {
    const r = await api("/api/apply", { note: $("#note").value.trim(), items }),
      bad = items.map((x, i) => ({ ...x, error: r.results[i].error })).filter((x, i) => !r.results[i].ok),
      was = base;
    absorb([...base.filter((v) => !r.fresh[v.e]), ...withIds(Object.values(r.fresh).flat())], bad);
    LOG = r.log;
    const ok = items.filter((_, i) => r.results[i].ok),
      projects = E.filter((e) => e.t == "p").map((e) => e.id),
      touched = affected(was, base, ok, projects);
    S.aff = remember(S.aff, touched, Date.now());
    if (bad.length) {
      S.flt = "draft";
      S.scope = S.q = S.env = "";
      $("#q").value = "";
    }
    S.busy = false;
    const applied = t(`Применено: ${vars(items.length - bad.length)}`, `Applied: ${vars(items.length - bad.length)}`);
    S.offer = touched.size ? applied : "";
    done(applied);
    if (bad.length)
      dlg(
        t("Применилось не всё", "Some changes were not applied"),
        `<p>${t(`Применено: ${items.length - bad.length}. Не прошло: ${bad.length}. Эти правки остались в черновике.`, `Applied: ${items.length - bad.length}. Failed: ${bad.length}. The failed changes are still in the draft.`)}</p>${touched.size ? `<p><button type="button" class="lnk" data-a="redeploy">${redeployText()}</button></p>` : ""}<div class="list" style="max-height:50vh">${bad.map((x) => `<div><span><span class="key">${esc((x.after || x.before).key)}</span> <span class="fl">${esc((x.after || x.before).e)}</span><br><span class="warn">${esc(x.error)}</span></span></div>`).join("")}</div>`,
      );
  } catch (e) {
    ok.disabled = false;
    ok.textContent = t("Применить в GitLab", "Apply to GitLab");
    fail(e.message + t(" Если изменения уже отправлялись, сначала обновите данные из GitLab.", " If the changes were already sent, refresh the data from GitLab first."));
  } finally {
    clearTimeout(long);
    S.busy = false;
    D.removeAttribute("closedby");
    $("main").inert = $("aside").inert = false;
  }
}
const SCREEN = {
  setup: (s) =>
    `<h1>${t("Подключите GitLab", "Connect GitLab")}</h1><form id="login"><label for="lurl">${t("Адрес GitLab", "GitLab address")}</label><input id="lurl" type="url" required placeholder="https://gitlab.example.com" value="${esc(s.url)}" autocomplete="off" spellcheck="false"><label for="ltok">${t("Токен", "Token")}</label><input id="ltok" type="password" required autocomplete="off" spellcheck="false"><p>${t("Токен создаётся в GitLab: Preferences, Access tokens, право", "Create a token in GitLab: Preferences, Access tokens, scope")} <span class="key">api</span>. ${t("Программа запомнит его на этом компьютере.", "The app will remember it on this computer.")}</p><p class="warn" id="lerr" role="alert"></p><button class="pri" id="lok">${t("Подключиться", "Connect")}</button></form>`,
  error: (s) =>
    `<h1>${t("Не удалось загрузить переменные", "Could not load variables")}</h1><p>${esc(s.error)}</p><p class="acts"><button class="pri" data-a="reload">${t("Повторить", "Try again")}</button><button data-a="token">${t("Ввести другой токен", "Enter another token")}</button></p>`,
  loading: (s) =>
    `<h1>${t("Загружаем переменные", "Loading variables")}</h1><p>${s.total ? `${t(`Прочитано ${s.done} из`, `Read ${s.done} of`)} ${count(s.total, ["места", "мест", "мест"], ["place", "places"])}` : t("Получаем список проектов и групп", "Getting the list of projects and groups")}</p><progress ${s.total ? `max="${s.total}" value="${s.done}"` : ""}></progress>`,
};
function screen(s) {
  if (s) hideMenu();
  const b = $("#boot"),
    h = s ? SCREEN[s.status](s) : "";
  document.body.classList.toggle("boot", !!s);
  b.hidden = !s;
  if (b.innerHTML !== h) b.innerHTML = h;
}
/** Возвращает напоминание о деплое после смены языка */
function recall() {
  try {
    const [host, list] = JSON.parse(sessionStorage.affected);
    delete sessionStorage.affected;
    if (host === HOST) S.aff = new Map(list.map(([id, at, keys]) => [id, { at, keys: new Map(keys.map(([k, envs]) => [k, new Set(envs)])) }]));
  } catch {}
}
async function load(pipelines = () => DEP.open()) {
  for (;;) {
    let s;
    try {
      s = await api("/api/state");
    } catch (e) {
      return screen({ status: "error", error: e.message });
    }
    if (s.status == "loading") {
      screen(s);
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    if (s.status != "ready") {
      FORM_URL = s.url;
      screen(s);
      if (s.status == "setup") $(s.url ? "#ltok" : "#lurl").focus();
      return;
    }
    const moved = HOST && HOST !== s.host && changes().length,
      d = moved ? [] : drafts();
    if (HOST !== s.host) {
      DEP.reset();
      S.aff.clear();
    }
    if (moved) S.msg = t("Адрес GitLab изменился, черновик очищен", "The GitLab address changed, the draft was cleared");
    E = s.entities;
    EM = new Map(E.map((e) => [e.id, e]));
    UNREAD = s.unread;
    HOST = s.host;
    recall();
    GL = (s.url || "").replace(/\/+$/, "");
    LOG = s.log;
    absorb(withIds(s.vars), d);
    if (S.scope && !EM.has(S.scope)) S.scope = "";
    DEP.keep(s.read);
    screen(null);
    render();
    if (deploys()) pipelines();
    return;
  }
}
/** Адрес с http://, про который человека уже предупредили */
let plain = "";
async function login() {
  const ok = $("#lok"),
    url = $("#lurl").value.trim();
  if (ok.disabled) return;
  // чаще всего это опечатка: токен и значения переменных ушли бы по сети открытым текстом
  if (/^http:/i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url) && plain !== url) {
    plain = url;
    $("#lerr").textContent = t(
      "Адрес начинается с http://: токен и значения переменных пойдут по сети без шифрования. Поменяйте на https:// или нажмите «Подключиться» ещё раз, если так и нужно.",
      "The address starts with http://: the token and variable values will travel unencrypted. Change it to https://, or press “Connect” again if this is what you want.",
    );
    return;
  }
  ok.disabled = true;
  ok.textContent = t("Проверяем токен", "Checking the token");
  $("#lerr").textContent = "";
  try {
    await api("/api/login", { url, token: $("#ltok").value });
  } catch (e) {
    ok.disabled = false;
    ok.textContent = t("Подключиться", "Connect");
    $("#lerr").textContent = e.message;
    return;
  }
  load();
}
function askLogout() {
  const n = changes().length;
  dlg(
    t("Выйти из GitLab?", "Sign out of GitLab?"),
    `<p>${t("Программа удалит сохранённый токен с этого компьютера. Чтобы войти снова, понадобится этот же или другой токен: GitLab показывает его только при создании.", "The app will delete the saved token from this computer. To sign in again, you will need the same token or another one: GitLab shows a token only when it is created.")}</p><p>${t("История применений очистится, автодеплой после сборки отменится.", "The history of applied changes will be cleared, and auto-deploy after a build will be canceled.")}</p>${n ? `<p class="warn">${t(`Неприменённые изменения пропадут: ${n}.`, `Changes that are not applied will be lost: ${n}.`)}</p>` : ""}<p class="warn" id="ferr" role="alert"></p>`,
    t("Выйти", "Sign out"),
    async () => {
      const ok = $("#ok");
      ok.disabled = true;
      try {
        await api("/api/logout", {});
      } catch (e) {
        ok.disabled = false;
        return fail(e.message);
      }
      absorb([], []);
      E = [];
      EM = new Map();
      LOG = [];
      UNREAD = [];
      HOST = S.msg = S.scope = "";
      DEP.reset();
      S.aff.clear();
      $("#dlg").close();
      document.body.classList.remove("side");
      load();
    },
  );
}
async function reload() {
  // в разделе деплоя обновляем пайплайны, переменные и черновик не трогаем
  if (S.g == "dep" && !document.body.classList.contains("boot")) return DEP.refresh();
  try {
    await api("/api/refresh", {});
  } catch (e) {
    return screen({ status: "error", error: e.message });
  }
  // на главной видны и переменные, и пайплайны: обновляем и те и другие
  load(() => DEP.again());
}
$("#boot").addEventListener("submit", (e) => {
  e.preventDefault();
  login();
});
addEventListener("beforeunload", (e) => {
  if (changes().length || S.busy || DEP.busy()) e.preventDefault();
});
// в строке таблицы многострочное значение не поместится: открываем полную форму
document.addEventListener("paste", (e) => {
  const i = e.target;
  if (!i.matches?.("input.e")) return;
  const text = e.clipboardData.getData("text").replace(/\r\n?/g, "\n");
  if (!text.replace(/\n$/, "").includes("\n")) return;
  e.preventDefault();
  const v = i.value.slice(0, i.selectionStart) + text + i.value.slice(i.selectionEnd),
    id = S.edit;
  S.edit = null;
  render();
  A.edit(id);
  $("#fv").value = v;
  look();
  dirty = true;
});
// закрытое окно поиска больше не нагружает GitLab
$("#dlg").addEventListener("close", () => USE.stop());
$("#dlg").addEventListener("cancel", (e) => {
  if (e.target.id != "dlg") return;
  e.preventDefault();
  dismiss();
});
$("main").addEventListener("scroll", (e) => {
  const m = e.target;
  if (!S.more && !S.edit && m.scrollTop + m.clientHeight > m.scrollHeight - 600 && $("[data-a=more]")) {
    S.more = true;
    requestAnimationFrame(() => {
      A.more();
      S.more = false;
    });
  }
});
try {
  S.theme = localStorage.theme || "";
} catch {}
document.documentElement.style.colorScheme = S.theme || "light dark";
document.documentElement.lang = lang;
tell(lang);
if (lang === "en") {
  document.title = "GitLab Variables";
  $("#lang").textContent = "RU";
  $("#lang").lang = "ru";
  document.querySelectorAll("*").forEach((el) => {
    for (const { name, value } of [...el.attributes])
      if (name === "data-en") [...el.childNodes].find((x) => x.nodeType === 3 && x.data.trim()).data = value;
      else if (name.startsWith("data-en-")) el.setAttribute(name.slice(8), value);
  });
}
load();
