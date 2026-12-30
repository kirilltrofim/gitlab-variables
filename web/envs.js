/** Окружения с рисунками, свойства переменной и пример лога задачи: разметка без состояния. */
import { t } from "./i18n.js";
export const esc = (s) => String(s ?? "").replace(/[&<>"'\r]/g, (c) => "&#" + c.charCodeAt(0) + ";");
const svg = (d, c = "") => `<svg class="${c}" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`,
  CHECK = svg('<path d="M20 6 9 17l-5-5"/>', "ck");
const EYE = '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  MASK = '<path d="M3 7h18v10H3z"/><path d="M7 12h.01M12 12h.01M17 12h.01"/>',
  LOCK = '<rect x="4" y="11" width="16" height="10"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  SHIELD = '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/>',
  FILE = '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  DOLLAR =
    '<path d="M16 7.5C15 6 13.6 5.5 12 5.5c-2.3 0-4 1.2-4 3.1 0 4.3 8.2 2.3 8.2 6.7 0 2-1.8 3.2-4.2 3.2-1.9 0-3.5-.7-4.4-2.3M12 3v18"/>';

/** Вид рисунка по имени окружения; незнакомое имя получает простой кубик */
export const kind = (e) =>
  e == "*"
    ? "all"
    : /^prod(uction)?\b|^live\b/i.test(e)
      ? "prod"
      : /^stag(e|ing)?\b|^pre-?prod/i.test(e)
        ? "stag"
        : /^(dev|test|qa)/i.test(e)
          ? "dev"
          : /[*/]/.test(e)
            ? "rev"
            : "oth";

const poly = (c, ...p) => `<polygon class="${c}" points="${p.join(" ")}"/>`,
  box = (x, y, a, h, c = "") =>
    `<g class="${c}">${poly("l", x - a, y, x, y + a / 2, x, y + a / 2 + h, x - a, y + h)}${poly("r", x + a, y, x, y + a / 2, x, y + a / 2 + h, x + a, y + h)}${poly("t", x, y - a / 2, x + a, y, x, y + a / 2, x - a, y)}</g>`,
  ART = {
    all: box(60, 50, 30, 6, "p3") + box(60, 36, 30, 6, "p2") + box(60, 22, 30, 6, "p1"),
    prod: box(42, 18, 18, 36) + box(80, 26, 18, 36),
    stag: `<path class="ln" d="M80 14l18 9v32l-18 9-18-9V23Zm0 18v32M62 23l18 9 18-9"/>${box(42, 22, 18, 34)}`,
    dev: box(60, 48, 30, 8) + box(60, 22, 14, 14, "up"),
    rev: `<path class="ln" d="M28 54H92M44 54C62 54 54 26 76 26"/>${box(26, 50, 15, 8)}${box(96, 50, 15, 8)}${box(78, 20, 15, 8, "up")}`,
    oth: box(60, 24, 24, 26),
  };
export const art = (e) => `<svg class="art k-${kind(e)}" viewBox="0 0 120 76" aria-hidden="true">${ART[kind(e)]}</svg>`;

/** Кнопки окружений: в форме создания можно отметить несколько, при правке одно */
export const envPick = (envs, on, label, one = false) =>
  `<div class="pills" role="group" aria-label="${t("Окружения", "Environments")}">${envs
    .map(
      (e) =>
        `<label class="pill"><input type="${one ? "radio" : "checkbox"}" name="fen" value="${esc(e)}" ${e == on ? "checked" : ""}>${art(e)}<span>${esc(label(e))}</span>${CHECK}</label>`,
    )
    .join("")}<input id="fen2" placeholder="${t("Другое: review/*", "Other: review/*")}" aria-label="${t("Другое окружение", "Other environment")}" autocomplete="off" spellcheck="false"></div>`;

/** Полоска над таблицей: "" значит без отбора */
export const envStrip = (envs) =>
  `<span class="thumb"></span>${["", ...envs]
    .map((e) => `<button data-env="${esc(e)}">${e ? art(e) : ""}${e == "" ? t("Все окружения", "All environments") : e == "*" ? t("Без окружения (*)", "No environment (*)") : esc(e)}</button>`)
    .join("")}`;

const VIS = [
    ["v", t("Видна", "Visible"), EYE, t("Значение видно в логах", "The value is visible in logs")],
    ["m", t("В маске", "Masked"), MASK, t("Скрыта в логах, видна в настройках GitLab", "Hidden in logs, visible in GitLab settings")],
    ["h", t("Скрыта", "Hidden"), LOCK, t("Скрыта навсегда: в логах и в настройках GitLab", "Hidden for good: in logs and in GitLab settings")],
  ],
  flag = (id, on, name, d, title) =>
    `<label class="pill" title="${title}"><input type="checkbox" id="${id}" ${on ? "checked" : ""}>${svg(d)}<span>${name}</span></label>`;

/** Свойства: v.lock запрещает менять видимость, v.exists убирает «Скрыта навсегда» */
export const propsView = (v) => {
  const now = v.hidden ? "h" : v.mask ? "m" : "v";
  return `<div class="pills"><div class="vis" role="radiogroup" aria-label="${t("Видимость", "Visibility")}"><span class="thumb"></span>${VIS.filter(
    ([k]) => k != "h" || v.lock || !v.exists,
  )
    .map(
      ([k, name, d, title]) =>
        `<label title="${title}"><input type="radio" name="fvis" value="${k}" ${k == now ? "checked" : ""} ${v.lock ? "disabled" : ""}>${svg(d)}<span>${name}</span></label>`,
    )
    .join(
      "",
    )}</div>${flag("fp", v.prot, t("Защита", "Protection"), SHIELD, t("Только защищённые ветки и теги", "Protected branches and tags only"))}${flag("ft", v.type == "file", t("Файл", "File"), FILE, t("Задача получит путь к файлу со значением", "The job gets a path to a file with the value"))}${flag("fr", v.raw === false, t("Подстановка", "Expansion"), DOLLAR, t("Подставлять другие переменные через $", "Expand other variables with $"))}</div><div class="term" id="fterm" role="img"></div>`;
};

/** Что увидит задача. Замаскированное значение в разметку не попадает. */
export function termView({ key, value = "", envs = /** @type {string[]} */ ([]), vis, prot, file, expand }) {
  const name = envs[0] == "*" ? t("любое окружение", "any environment") : envs[0] || t("окружение не выбрано", "no environment selected"),
    line = value.split(/\r?\n/)[0],
    text = line.length > 60 || line != value ? line.slice(0, 60) + "…" : line,
    row = (on, html) => `<div class="more-line${on ? " on" : ""}"><div>${html}</div></div>`;
  return `<div class="q">${esc(name)}${envs.length > 1 ? t(` и ещё ${envs.length - 1}`, ` and ${envs.length - 1} more`) : ""}</div><div>$ ${file ? "cat" : "echo"} $${esc(key || "KEY")}</div><div>${
    vis == "v" ? (text ? esc(text) : `<span class="q">${t("пусто", "empty")}</span>`) : '<span class="masked">[MASKED]</span>'
  }</div>${row(expand, `<span class="q">${t("$HOST внутри значения:", "$HOST inside the value:")}</span> acme.ru`)}${row(prot, `<span class="q">${t("незащищённая ветка: переменной нет", "unprotected branch: no variable")}</span>`)}${row(vis == "h", `<span class="q">${t("в GitLab значение больше не показать", "GitLab can no longer show the value")}</span>`)}`;
}

/** Подвинуть бегунок под выбранную кнопку */
export function slide(box) {
  const on = box?.querySelector(':has(> :checked), [aria-pressed="true"]'),
    thumb = box?.querySelector(".thumb");
  if (!on || !on.offsetWidth) return;
  thumb.style.width = on.offsetWidth + "px";
  thumb.style.transform = `translateX(${on.offsetLeft}px)`;
}
