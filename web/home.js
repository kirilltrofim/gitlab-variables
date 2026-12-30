/** Раздел «Главная»: сводка по деплоям, переменным и истории. Только показывает, ничего не меняет. */
import { ago, badge, going, stateOf } from "./deploy.js";
import { count, locale, t } from "./i18n.js";

const LIMIT = 10,
  COLS = [
    ["main", "master"],
    ["dev", "develop"],
    ["feature", "feature"],
  ];
// от самого важного: по этому порядку выбирается задача ветки и сортируются сервисы
const RANK = ["failed", "broken", "run", "wait", "unread", "canceled", "success", "none"];
const short = (id) => id.slice(id.lastIndexOf("/") + 1);

/** Главное о ветке: самая важная задача деплоя или упавшая до неё сборка */
export function branchState(b) {
  const job = b.jobs.toSorted((x, y) => RANK.indexOf(stateOf(x)) - RANK.indexOf(stateOf(y)))[0],
    state = stateOf(job),
    old = b.newest.id !== b.pipeline.id;
  // если деплой был, а упало что-то после него, сборка ни при чём
  if (b.newest.status === "failed" && state !== "failed" && (old || state === "none")) return { state: "broken" };
  return { state, job, building: !old && going(b.newest.status) };
}

/** Сервисы от проблемных к спокойным и названия веток, требующих внимания */
export function summary(services) {
  const found = { failed: [], broken: [], wait: [], missed: [] },
    rows = services.map((s) => {
      const cells = new Map(s.branches.map((b) => [b.kind, branchState(b)]));
      const states = s.error ? ["unread"] : [...cells.values()].map((c) => c.state);
      return { s, cells, rank: Math.min(RANK.length, ...states.map((x) => RANK.indexOf(x))) };
    });
  rows.sort((a, b) => a.rank - b.rank || a.s.id.localeCompare(b.s.id));
  for (const { s, cells } of rows) {
    if (s.error) found.missed.push(short(s.id));
    for (const b of s.branches) {
      const name = `${short(s.id)} ${b.ref}`;
      // ждущая задача видна, даже если рядом в той же ветке другая упала
      for (const k of ["failed", "wait"]) if (b.jobs.some((j) => stateOf(j) === k)) found[k].push(name);
      if (cells.get(b.kind).state === "broken") found.broken.push(name);
    }
  }
  return { rows, ...found };
}

export function homeView({ esc, icons: I, scope, deploy, projects, counts, drafts, unread, log, affected = [] }) {
  const // `n` отличает кнопки с одной целью: по атрибутам возвращается фокус после перерисовки
    go = (to, n = "") => ({ attr: `data-a="go" data-k="${to}"${n && ` data-n="${n}"`}`, act: t("Открыть", "Open") }),
    row = (icon, title, sub, { attr, act }, cls = "") =>
      `<button class="hrow ${cls}" ${attr}>${icon}<span class="t">${title}${sub ? `<small>${esc(sub)}</small>` : ""}</span><span class="go">${act}</span></button>`,
    section = (title, body, note = "", more = "") =>
      `<section class="hs"><div class="hh"><h2>${title}</h2>${note ? `<span class="dim">${note}</span>` : ""}${more}</div>${body}</section>`,
    names = (list, n = 6) => list.slice(0, n).join(", ") + (list.length > n ? t(` и ещё ${list.length - n}`, ` and ${list.length - n} more`) : "");
  const { rows, failed, broken, wait, missed } = summary(deploy.list),
    all = count(projects, ["проект", "проекта", "проектов"], ["project", "projects"]);

  const attention = [
    failed.length &&
      row(
        I.alert,
        count(failed.length, ["деплой упал", "деплоя упали", "деплоев упали"], ["deploy failed", "deploys failed"]),
        names(failed),
        go("dep:failed"),
        "bad",
      ),
    broken.length &&
      row(
        I.alert,
        count(
          broken.length,
          ["сборка упала до деплоя", "сборки упали до деплоя", "сборок упали до деплоя"],
          ["build failed before deploy", "builds failed before deploy"],
        ),
        names(broken),
        go("dep:", "broken"),
        "bad",
      ),
    wait.length &&
      row(
        I.ship,
        count(
          wait.length,
          ["ветка ждёт деплоя", "ветки ждут деплоя", "веток ждут деплоя"],
          ["branch is waiting for deploy", "branches are waiting for deploy"],
        ),
        names(wait),
        go("dep:wait"),
      ),
    missed.length &&
      row(
        I.off,
        t("Пайплайны не прочитаны: ", "Pipelines not read: ") + count(missed.length, ["сервис", "сервиса", "сервисов"], ["service", "services"]),
        names(missed),
        go("dep:", "missed"),
      ),
    drafts.length &&
      row(I.edit, count(drafts.length, ["правка", "правки", "правок"], ["change", "changes"]) + t(" в черновике", " in the draft"), names([...new Set(drafts)]), {
        attr: 'data-a="review"',
        act: t("Проверить", "Review"),
      }),
    affected.length &&
      row(
        I.ship,
        count(affected.length, ["сервис ждёт", "сервиса ждут", "сервисов ждут"], ["service needs", "services need"]) + t(" деплоя с новыми переменными", " a deploy with the new variables"),
        names(affected.map(short)),
        { attr: 'data-a="redeploy"', act: t("Выбрать", "Select") },
      ),
    unread.length &&
      row(I.off, count(unread.length, ["место", "места", "мест"], ["place", "places"]) + t(" не прочитано", " not read"), names(unread, 3), {
        attr: 'data-a="unread"',
        act: t("Подробнее", "Details"),
      }),
  ].filter(Boolean);
  const quiet = deploy.loading
    ? t("Читаем пайплайны…", "Reading pipelines…")
    : deploy.error
      ? t("Пайплайны прочитать не удалось, о деплоях судить нельзя.", "Could not read pipelines, so the state of deploys is unknown.")
      : !rows.length
        ? t("Деплои появятся здесь после загрузки пайплайнов.", "Deploys will appear here after pipelines load.")
        : rows.length < projects
          ? t(`В загруженных сервисах всё спокойно: ${rows.length} из ${projects}.`, `All quiet in the loaded services: ${rows.length} of ${projects}.`)
          : t("Всё спокойно.", "All quiet.");

  const cell = (c) =>
    `<td class="ev0">${
      !c
        ? `<span class="dim">${t("Нет пайплайна", "No pipeline")}</span>`
        : c.state === "broken"
          ? `<span class="badge b">${t("Сборка упала", "Build failed")}</span>`
          : c.job
            ? badge(c.job.status, c.building) + (c.state === "wait" ? "" : `<small>${ago(c.job.at)}</small>`)
            : `<span class="dim">${t("Нет задачи деплоя", "No deploy job")}</span>`
    }</td>`;
  const stale =
    deploy.error && !deploy.loading
      ? `<p class="warn">${t("Показано прежнее состояние.", "Showing the previous state.")} ${esc(deploy.error)} <button class="lnk" data-a="reload" data-n="stale">${t("Повторить", "Try again")}</button></p>`
      : "";
  const table = rows.length
    ? `${stale}<div class="frame"><table class="ht"><thead><tr><th class="sv">${t("Сервис", "Service")}</th>${COLS.map(([, name]) => `<th class="ev0">${name}</th>`).join("")}</tr></thead><tbody>${rows
        .slice(0, LIMIT)
        .map(
          ({ s, cells }) =>
            `<tr class="g"><td><button class="gk" data-a="go" data-k="dep:" data-q="${esc(s.id)}" title="${esc(s.id)}"><span>${esc(short(s.id))}</span></button></td>${
              s.error
                ? `<td class="ev0" colspan="${COLS.length}"><span class="dim">${esc(s.error)}</span></td>`
                : COLS.map(([k]) => cell(cells.get(k))).join("")
            }</tr>`,
        )
        .join("")}</tbody></table></div>`
    : `<div class="hb empty">${
        deploy.error
          ? `<span class="warn">${esc(deploy.error)}</span><br><button class="lnk" data-a="dmore">${t("Повторить", "Try again")}</button>`
          : deploy.loading
            ? t("Читаем пайплайны…", "Reading pipelines…")
            : !projects
              ? t("Здесь нет проектов.", "There are no projects here.")
              : `${scope ? t("Пайплайны ещё не загружены.", "Pipelines are not loaded yet.") : t("Выберите группу или проект слева: загрузятся только их пайплайны.", "Select a group or a project on the left: only its pipelines will load.")}<br><button class="lnk" data-a="dmore">${scope ? t("Загрузить", "Load") : t("Загрузить все", "Load all")}: ${all}</button>`
      }</div>`;
  const note = deploy.loading
    ? deploy.total
      ? t(`прочитано ${deploy.got} из ${deploy.total}`, `read ${deploy.got} of ${deploy.total}`)
      : ""
    : rows.length > LIMIT
      ? t(`${LIMIT} из ${rows.length}, сначала проблемные`, `${LIMIT} of ${rows.length}, problems first`)
      : rows.length && rows.length < projects
        ? t(`загружено ${rows.length} из ${projects}`, `loaded ${rows.length} of ${projects}`)
        : "";

  const variables = [
    row(
      I.key,
      `${count(counts.vars, ["переменная", "переменные", "переменных"], ["variable", "variables"])} ${t("в", "in")} ${count(counts.places, ["месте", "местах", "местах"], ["place", "places"])}`,
      "",
      go("key:"),
    ),
    counts.many &&
      row(
        I.eq,
        count(
          counts.many,
          ["значение повторяется", "значения повторяются", "значений повторяются"],
          ["value is repeated", "values are repeated"],
        ),
        t("Можно заменить общей переменной группы", "Can be replaced with a shared group variable"),
        go("val:many"),
      ),
    counts.open &&
      row(
        I.eye,
        count(counts.open, ["секрет", "секрета", "секретов"], ["secret", "secrets"]) + t(" без маскировки", " without masking"),
        t("Могут попасть в логи задач", "May appear in job logs"),
        go("key:open"),
      ),
  ].filter(Boolean);
  const applied = log.slice(0, 3).map((l, n) =>
    row(I.hist, esc(l.note || t("Без комментария", "No comment")), count(l.items.length, ["переменная", "переменные", "переменных"], ["variable", "variables"]), {
      attr: `data-a="log" data-n="${n}"`,
      act: new Date(l.t).toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
    }),
  );

  return `${section(t("Требует внимания", "Needs attention"), `<div class="hb">${attention.join("") || `<div class="hrow dim">${quiet}</div>`}</div>`)}${section(
    t("Сервисы", "Services"),
    table,
    note,
    rows.length
      ? `<span class="hm">${
          rows.length < projects && !deploy.loading && !deploy.error
            ? `<button class="lnk" data-a="dmore">${t("Загрузить остальные", "Load the rest")}</button>`
            : ""
        }<button class="lnk" data-a="go" data-k="dep:" data-n="all">${t("Весь деплой", "All deploys")}</button></span>`
      : "",
  )}<div class="two">${section(t("Переменные", "Variables"), `<div class="hb">${variables.join("")}</div>`)}${section(
    t("Последние применения", "Recently applied"),
    `<div class="hb">${applied.join("") || `<div class="hrow dim">${t("С запуска программы ничего не применяли.", "Nothing has been applied since the app started.")}</div>`}</div>`,
  )}</div>`;
}
