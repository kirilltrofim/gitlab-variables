/** Раздел «Деплой»: последние пайплайны веток, запуск выбранных задач деплоя и новые сборки. */
import { describe, outdated, suggested } from "./affected.js";
import { count, t } from "./i18n.js";

const KIND = [
  ["main", "master"],
  ["dev", "develop"],
  ["feature", t("Последняя feature", "Latest feature")],
];
const ACTIVE = ["running", "pending", "preparing", "waiting_for_resource", "waiting_for_callback", "canceling"];
const TEXT = {
  manual: [t("Ждёт запуска", "Waiting to run"), "i"],
  scheduled: [t("Отложен", "Scheduled"), "i"],
  success: [t("Выполнен", "Done"), "o"],
  failed: [t("Упал", "Failed"), "b"],
  canceled: [t("Отменён", "Canceled"), ""],
  skipped: [t("Пропущен", "Skipped"), ""],
  created: [t("Не дошёл", "Not reached"), ""],
};
const STATE = [
  ["failed", t("Упал", "Failed")],
  ["wait", t("Ждёт запуска", "Waiting to run")],
  ["success", t("Выполнен", "Done")],
  ["run", t("Выполняется", "Running")],
  ["canceled", t("Отменён", "Canceled")],
  ["none", t("Не дошёл до деплоя", "Did not reach deploy")],
];
export const stateOf = (j) =>
  !j || ["created", "skipped"].includes(j.status)
    ? "none"
    : ["manual", "scheduled"].includes(j.status)
      ? "wait"
      : ACTIVE.includes(j.status)
        ? "run"
        : j.status;
export const going = (status) => ACTIVE.includes(status) || status === "created";
export const badge = (s, building) => {
  const [text, c] = building && s === "created" ? [t("Ждёт сборку", "Waiting for build"), "i"] : (TEXT[s] ?? [t("Выполняется", "Running"), "i"]);
  return `<span class="badge ${c}">${text}</span>`;
};
export function ago(at, now = Date.now()) {
  const m = Math.round((now - Date.parse(at)) / 6e4);
  if (!(m >= 0)) return "";
  if (m < 1) return t("только что", "just now");
  if (m < 60) return t(`${m} мин назад`, `${m} min ago`);
  return m < 48 * 60 ? t(`${Math.round(m / 60)} ч назад`, `${Math.round(m / 60)} h ago`) : t(`${Math.round(m / 1440)} дн назад`, `${Math.round(m / 1440)} days ago`);
}

export function makeDeploy({
  $,
  esc,
  opt,
  api,
  stream,
  dlg,
  fail,
  scope,
  inScope,
  projects,
  query,
  render,
  draftCount,
  clearMsg,
  active,
  visible: onScreen,
  onRead,
}) {
  const D = {
    list: null,
    error: "",
    /** Почему не удалось последнее чтение */
    failed: "",
    loading: false,
    sel: new Set(),
    kinds: new Set(KIND.map(([k]) => k)),
    state: "",
    job: "",
    msg: "",
    running: false,
    checking: false,
    /** Показаны только сервисы, затронутые правкой переменных: Map(сервис → правка) */
    focus: null,
    /** После чтения отметить их задачи */
    pre: false,
    /** Сколько задач отмечено заранее */
    auto: 0,
    /** Растёт при входе в отбор и выходе из него: начатая раньше проверка уже не к месту */
    turn: 0,
    got: 0,
    total: 0,
    errors: new Map(),
  };
  let timer = 0,
    turn = 0,
    epoch = 0;
  // фоновое обновление не должно стирать то, что человек вводит в другом разделе
  const draw = () => onScreen() && render();
  const options = (id, html) => {
    if (D[id] === html) return;
    $(id).innerHTML = D[id] = html;
  };

  const each = (fn) => {
    for (const s of D.list ?? []) for (const b of s.branches) for (const j of items(b)) fn(s, b, j);
  };
  // в ветке без задач деплоя отмечают саму ветку: собрать заново можно и её
  const items = (b) => (b.jobs.length ? b.jobs : [null]);
  const idOf = (s, b, j) => (j ? String(j.id) : `b:${s.id}:${b.ref}`);
  const can = (j) => !j || !ACTIVE.includes(j.status);
  const shownJob = (b, j) => D.kinds.has(b.kind) && (!D.job || j?.name === D.job) && (!D.state || stateOf(j) === D.state);
  const shown = () => {
    const q = query().toLowerCase();
    return (D.list ?? []).filter(
      (s) =>
        inView(s.id) &&
        (!q || s.id.toLowerCase().includes(q) || s.branches.some((b) => b.ref.toLowerCase().includes(q))) &&
        (!(D.kinds.size < KIND.length || D.job || D.state) || s.branches.some((b) => items(b).some((j) => shownJob(b, j)))),
    );
  };
  const visible = () => shown().flatMap(own);
  /** Что можно отметить в строке с учётом фильтров */
  const own = (s) =>
    s.branches.flatMap((b) =>
      items(b)
        .filter((j) => can(j) && shownJob(b, j))
        .map((j) => idOf(s, b, j)),
    );
  const picked = () => {
    const out = [];
    each((s, b, j) => D.sel.has(idOf(s, b, j)) && can(j) && out.push({ s, b, j }));
    return out;
  };
  const ready = () => picked().filter((x) => x.j?.ready);
  const branchesOf = (list) =>
    [...Map.groupBy(list, (x) => x.b)].map(([b, xs]) => ({ s: xs[0].s, b, jobs: xs.flatMap((x) => x.j ?? []) }));
  const merge = (services) => {
    const by = new Map(services.map((s) => [s.id, s]));
    D.list = (D.list ?? []).map((s) => by.get(s.id) ?? s);
    const ok = new Set();
    each((s, b, j) => can(j) && ok.add(idOf(s, b, j)));
    D.sel = new Set([...D.sel].filter((i) => ok.has(i)));
    onRead(D.list);
  };

  const inView = (id) => (D.focus ? D.focus.has(id) : inScope(id));
  const here = () => projects().filter(inView);
  const missing = () => {
    const have = new Set((D.list ?? []).map((s) => s.id));
    return here().filter((id) => !have.has(id));
  };
  /** Дочитывает проекты выбранной группы. Без группы ждёт: читать сразу все проекты дорого для GitLab. */
  const open = () => {
    if (scope() || D.focus) return load(missing());
    if (D.loading || !D.error) return;
    D.error = "";
    draw();
  };
  /** Перечитывает выбранную группу, а без неё то, что уже загружено */
  const refresh = () => {
    D.pre = !!D.focus;
    const have = new Set((D.list ?? []).map((s) => s.id)),
      again = projects().filter((id) => have.has(id));
    return load(scope() || D.focus ? here() : again, true);
  };
  async function load(ids, again) {
    if (!ids.length || D.loading || D.running || D.checking) return;
    const before = D.list,
      from = scope(),
      mine = epoch;
    D.loading = true;
    turn++;
    D.error = D.msg = D.failed = "";
    D.errors.clear();
    if (again) D.sel.clear();
    D.got = D.total = 0;
    render();
    try {
      const fresh = new Map();
      let shownAt = 0;
      await stream("/api/deploy/load", { services: ids }, ({ service, total }) => {
        if (mine !== epoch) return;
        fresh.set(service.id, service);
        D.got = fresh.size;
        D.total = total;
        // пока читаем, прочитанное показываем поверх прежнего списка
        const old = (D.list ?? []).filter((s) => !fresh.has(s.id));
        D.list = [...old, ...fresh.values()].sort((a, b) => a.id.localeCompare(b.id));
        if (Date.now() - shownAt > 250) {
          shownAt = Date.now();
          draw();
        }
      });
      if (mine === epoch) {
        const asked = new Set(ids);
        D.list = [...(D.list ?? []).filter((s) => !asked.has(s.id)), ...fresh.values()].sort((a, b) => a.id.localeCompare(b.id));
        merge([]);
      }
    } catch (e) {
      if (mine === epoch) {
        // прочитанные раньше группы остаются на экране
        D.list = before;
        D[before?.length ? "msg" : "error"] = D.failed = e.message;
        merge([]);
      }
    }
    D.loading = false;
    draw();
    watch();
    // пока читали, могли выбрать другую группу
    if (D.pre && onScreen()) {
      // после сбоя отметим задачи, когда чтение повторят
      if (D.failed) return;
      if (!here().every((id) => ids.includes(id))) return load(here(), true);
      D.pre = false;
      const jobs = (D.list ?? []).flatMap((s) => suggested(s, D.focus.get(s.id)));
      D.auto = jobs.length;
      jobs.forEach((j) => D.sel.add(String(j.id)));
      draw();
    } else if (onScreen() && (from !== scope() || mine !== epoch)) open();
  }
  // ответ без изменений не перерисовываем: таблица сбросила бы выделенный текст. Раз в минуту обновляем «N мин назад»
  let same = { turn: 0, text: "", at: 0 };
  function watch() {
    clearTimeout(timer);
    const ids = new Set();
    each((s, b, j) => j && ACTIVE.includes(j.status) && ids.add(s.id));
    for (const s of D.list ?? []) if (s.builds?.some((x) => x.state === "run")) ids.add(s.id);
    if (!ids.size) return;
    const mine = turn;
    timer = setTimeout(async () => {
      if (!document.hidden && !D.running && !D.loading && !D.checking)
        try {
          const { services } = await api("/api/deploy/status", { services: [...ids], live: true });
          if (!D.running && !D.loading && !D.checking && mine === turn) {
            const text = JSON.stringify(services);
            if (same.turn !== mine || same.text !== text || Date.now() - same.at > 60_000) {
              same = { turn: mine, text, at: Date.now() };
              merge(services);
              draw();
            }
          }
        } catch {}
      if (mine === turn) watch();
    }, 5000);
  }

  const building = (s, x) => {
    const go = x.state === "run",
      text = [go ? t("Собирается", "Building") : "", x.note, go && x.jobs.length ? t("затем деплой: ", "then deploy: ") + x.jobs.join(", ") : ""]
        .filter(Boolean)
        .join(", ");
    return `<div class="db ${x.state === "stop" ? "warn" : ""}"><a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.ref)}, ${esc(x.sha)}</a>: ${esc(text)}${go && x.jobs.length ? ` <button class="lnk" data-a="dcancel" data-service="${esc(s.id)}" data-ref="${esc(x.ref)}">${t("Не деплоить", "Do not deploy")}</button>` : ""}</div>`;
  };
  const cell = (s, kind) => {
    const b = s.branches.find((b) => b.kind === kind),
      builds = (s.builds ?? []).filter((x) => x.kind === kind),
      top = builds.map((x) => building(s, x)).join("");
    if (!b) return `<td class="dc">${top}<span class="dim">${t("Нет пайплайна", "No pipeline")}</span></td>`;
    const list = items(b).filter((j) => shownJob(b, j));
    if (!list.length) return `<td class="dc">${top}<span class="dim">${t("Не подходит под фильтр", "Does not match the filter")}</span></td>`;
    const p = b.pipeline,
      old = b.newest.id !== p.id;
    return `<td class="dc"><div class="dp"><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer" title="${t(`Открыть пайплайн ${p.id} в GitLab`, `Open pipeline ${p.id} in GitLab`)}">${esc(b.ref)}</a><small title="${esc(p.title)}">${esc(p.sha)} ${esc(p.title)}</small></div>${
      old
        ? `<div class="warn">${t("Это прежний пайплайн:", "This is an earlier pipeline:")} <a href="${esc(b.newest.url)}" target="_blank" rel="noopener noreferrer">${t("последний", "the latest one")}</a> ${b.newest.status === "failed" ? t("упал", "failed") : going(b.newest.status) ? t("ещё выполняется", "is still running") : t("не дошёл до деплоя", "did not reach deploy")}</div>`
        : ""
    }${top}${D.errors.has(`b:${s.id}:${b.ref}`) ? `<div class="warn">${esc(D.errors.get(`b:${s.id}:${b.ref}`))}</div>` : ""}${list
      .map((j) =>
        !j
          ? `<label class="dj"><input type="checkbox" data-job="${esc(idOf(s, b, j))}" ${D.sel.has(idOf(s, b, j)) ? "checked" : ""}><span class="dim">${t("Задача деплоя не найдена, можно только собрать", "Deploy job not found, you can only build")}</span></label>`
          : `<label class="dj" title="${esc(j.why)}"><input type="checkbox" data-job="${j.id}" ${D.sel.has(String(j.id)) ? "checked" : ""} ${can(j) ? "" : "disabled"}><span class="key">${esc(j.name)}</span>${/deploy/i.test(j.name) ? "" : `<small>${t("этап", "stage")} ${esc(j.stage)}</small>`}${badge(j.status, going(b.newest.status) && b.newest.id === p.id)}${outdated(j, D.focus?.get(s.id)) ? `<span class="badge i" title="${t("Задача началась до правки переменных", "The job started before the variables were changed")}">${t("до правки", "before the change")}</span>` : ""}<small>${j.status === "manual" ? "" : ago(j.at)}</small></label>${j.why && !ACTIVE.includes(j.status) ? `<div class="dim">${esc(j.why)}</div>` : ""}${D.errors.has(j.id) ? `<div class="warn">${esc(D.errors.get(j.id))}</div>` : ""}`,
      )
      .join("")}</td>`;
  };

  function view() {
    const all = here().length,
      lack = D.loading ? 0 : missing().length;
    $("#head").innerHTML =
      `<h1>${t("Деплой", "Deploy")}</h1><p>${t("«Деплой» публикует уже собранное, без сборки и тестов. «Собрать заново» запускает новый пайплайн из последнего коммита ветки", "“Deploy” publishes what is already built, without a build or tests. “Rebuild” starts a new pipeline from the latest commit of the branch")}</p>` +
      (D.focus
        ? `<p>${t("Показаны сервисы, у которых изменились переменные:", "Showing services whose variables changed:")} ${D.focus.size}. <button class="lnk" data-a="dall">${t("Показать все", "Show all")}</button> <button class="lnk" data-a="dforget">${t("Убрать напоминание", "Dismiss reminder")}</button></p><p>${D.pre ? "" : D.auto ? t("Заранее отмечены только задачи develop, начатые до правки. ", "Only develop jobs that started before the change are preselected. ") : t("Отметьте нужные задачи сами. ", "Select the jobs you need yourself. ")}${t("Если значение нужно при сборке или после деплоя осталось прежним, нажмите «Собрать заново».", "If the value is needed at build time or is still the old one after the deploy, click “Rebuild”.")}</p>`
        : "") +
      (lack && lack < all
        ? `<p>${t("Загружено", "Loaded")} ${all - lack} ${t("из", "of")} ${count(all, ["проекта", "проектов", "проектов"], ["project", "projects"])}. <button class="lnk" data-a="dmore">${t("Загрузить остальные", "Load the rest")}</button></p>`
        : "");
    const names = new Set();
    each((s, b, j) => j && names.add(j.name));
    if (D.job && !names.has(D.job)) D.job = "";
    options("#dstate", opt([["", t("Любое состояние", "Any state")], ...STATE], D.state));
    options("#djob", opt([["", t("Все задачи", "All jobs")], ...[...names].sort().map((n) => [n, n])], D.job));
    const rows = shown(),
      ids = visible(),
      cols = KIND.filter(([k]) => D.kinds.has(k));
    $("#rows").style.setProperty("--n", cols.length);
    $("#rows").innerHTML =
      D.loading && !rows.length
        ? `<div class="empty">${t("Читаем последние пайплайны…", "Reading the latest pipelines…")}</div>`
        : D.error
          ? `<div class="empty"><span class="warn">${esc(D.error)}</span><br><button class="lnk" data-a="dmore">${t("Повторить", "Try again")}</button></div>`
          : lack && lack === all
            ? `<div class="empty">${scope() ? t("Пайплайны этой группы ещё не загружены.", "Pipelines of this group are not loaded yet.") : t("Выберите группу или проект слева: загрузятся только их пайплайны.", "Select a group or a project on the left: only its pipelines will load.")}<br><button class="lnk" data-a="dmore">${scope() ? t("Загрузить", "Load") : t("Загрузить все", "Load all")}: ${count(all, ["проект", "проекта", "проектов"], ["project", "projects"])}</button></div>`
            : !rows.length
              ? `<div class="empty">${t("Ничего не найдено. Измените поиск, проект слева или фильтры.", "Nothing found. Change the search, the project on the left or the filters.")}</div>`
              : `<table class="dt"><thead><tr><th class="c0"><input type="checkbox" data-jobs="${esc(ids.join(" "))}" ${ids.length && ids.every((i) => D.sel.has(i)) ? "checked" : ""} ${ids.length ? "" : "disabled"} aria-label="${t("Выбрать все показанные задачи", "Select all shown jobs")}"></th><th class="dn">${t("Сервис", "Service")}</th>${cols.map(([, name]) => `<th class="ev0">${name}</th>`).join("")}</tr></thead><tbody>${rows
                  .map((s) => {
                    const mine = own(s),
                      i = s.id.lastIndexOf("/");
                    return `<tr data-service="${esc(s.id)}"><td class="c0"><input type="checkbox" data-jobs="${esc(mine.join(" "))}" ${mine.length && mine.every((x) => D.sel.has(x)) ? "checked" : ""} ${mine.length ? "" : "disabled"} aria-label="${t("Выбрать все задачи:", "Select all jobs:")} ${esc(s.id)}"></td><td class="dn"><b>${esc(s.id.slice(i + 1))}</b><small>${esc(s.id.slice(0, Math.max(i, 0)))}</small>${D.focus?.has(s.id) ? `<small title="${t("Изменённые переменные", "Changed variables")}">${esc(describe(D.focus.get(s.id)))}</small>` : ""}</td>${
                      s.error
                        ? `<td class="dc" colspan="${cols.length}"><span class="dim">${esc(s.error)}</span></td>`
                        : cols.map(([k]) => cell(s, k)).join("")
                    }</tr>`;
                  })
                  .join("")}</tbody></table>`;
  }

  function bar() {
    const list = picked(),
      n = list.length,
      go = ready().length,
      seen = new Set(visible()),
      hidden = list.filter((x) => !seen.has(idOf(x.s, x.b, x.j))).length;
    if (D.loading)
      return D.total ? `<span>${t("Прочитано", "Read")} ${D.got} ${t("из", "of")} ${count(D.total, ["проекта", "проектов", "проектов"], ["project", "projects"])}</span>` : "";
    if (D.checking) return `<span>${t("Проверяем выбранное…", "Checking the selection…")}</span>`;
    if (n)
      return `${D.msg ? `<span class="warn">${esc(D.msg)}</span>` : ""}<span>${t("Выбрано", "Selected")}: ${n}${hidden ? t(`, скрыто фильтром: ${hidden}`, `, hidden by the filter: ${hidden}`) : ""}</span><button class="lnk" data-a="dunsel">${t("Снять", "Deselect")}</button><button data-a="dbuild">${t("Собрать заново", "Rebuild")}: ${branchesOf(list).length}</button><button class="pri" data-a="deploy" ${go ? "" : "disabled"}>${t("Деплой", "Deploy")}: ${go}</button>`;
    return D.msg ? `<span>${esc(D.msg)}</span><button data-a="dmsg">${t("Закрыть", "Close")}</button>` : "";
  }

  /** Пока проверяли выбранное, список сменился: окно для прежнего выбора не показываем */
  function moved() {
    D.msg = "";
    draw();
    watch();
    if (onScreen()) D.pre ? load(here(), true) : open();
  }
  async function confirm() {
    const before = ready();
    if (!before.length || D.checking || D.loading) return;
    // перечитываем только выбранное: окно должно показать свежее состояние и что запустится следом
    const mine = D.turn;
    D.checking = true;
    D.msg = "";
    render();
    let lost = "";
    try {
      const { services, failed } = await api("/api/deploy/status", {
        services: [...new Set(before.map((x) => x.s.id))],
        refs: Object.fromEntries([...Map.groupBy(before, (x) => x.s.id)].map(([id, xs]) => [id, [...new Set(xs.map((x) => x.b.ref))]])),
      });
      turn++;
      merge(services);
      if (failed.length) lost = t(`Не удалось проверить: ${failed.join(", ")}. Повторите.`, `Could not check: ${failed.join(", ")}. Try again.`);
    } catch (e) {
      lost = e.message;
    }
    D.checking = false;
    if (mine !== D.turn) return moved();
    const list = ready(),
      many = new Map();
    if (lost || !list.length) D.msg = lost || t("Выбранные задачи уже нельзя запустить: их состояние изменилось", "The selected jobs can no longer be run: their state has changed");
    draw();
    watch();
    if (D.msg || !active() || $("#dlg").open) return;
    list.forEach(({ s }) => many.set(s.id, (many.get(s.id) ?? 0) + 1));
    const twice = [...many].filter(([, n]) => n > 1).length,
      drafts = draftCount(),
      steps = list.some((x) => list.some((y) => y.b === x.b && y.j.stage !== x.j.stage)),
      auto = (x) => x.j.after.filter((n) => !list.some((y) => y.b === x.b && y.j.name === n));
    dlg(
      `${t("Запустить деплой", "Run deploy")}: ${count(list.length, ["задача", "задачи", "задач"], ["job", "jobs"])}`,
      `${list.length < before.length ? `<p class="warn">${t("Состояние изменилось, больше нельзя запустить:", "The state has changed, can no longer be run:")} ${before.length - list.length}.</p>` : ""}${twice ? `<p class="warn">${t("У", "Several jobs are selected in")} ${count(twice, ["сервиса", "сервисов", "сервисов"], ["service", "services"])}${t(" выбрано несколько задач. Проверьте, что ветки не перезапишут друг друга в одном окружении.", ". Check that branches do not overwrite each other in the same environment.")}</p>` : ""}${drafts ? `<p class="warn">${t(`В черновике есть непримененные переменные: ${drafts}. Деплой пойдёт без них.`, `The draft has variables that are not applied: ${drafts}. The deploy will run without them.`)}</p>` : ""}${steps ? `<p class="warn">${t("Выбраны задачи разных этапов одного пайплайна. Следующая запустится, только когда закончится предыдущая: её придётся запустить отдельно.", "Jobs from different stages of one pipeline are selected. The next one can start only after the previous one finishes: you will have to run it separately.")}</p>` : ""}<div class="list" style="max-height:50vh">${list
        .map(
          ({ s, b, j }) =>
            `<div><span><b>${esc(s.id)}</b><br><span class="key">${esc(j.name)}</span> (${t("этап", "stage")} ${esc(j.stage)}) ${t("из", "from")} ${esc(b.ref)}, ${esc(b.pipeline.sha)} ${esc(b.pipeline.title)}${b.newest.id !== b.pipeline.id ? `<br><span class="warn">${t("Не последний пайплайн ветки", "Not the latest pipeline of the branch")}</span>` : ""}${auto({ b, j }).length ? `<br><span class="warn">${t("Следом GitLab может сам запустить:", "GitLab may then start on its own:")} ${esc(auto({ b, j }).join(", "))}</span>` : ""}</span><span class="badge">${j.status === "manual" || j.status === "scheduled" ? t("Запуск", "Run") : t("Повтор", "Retry")}</span></div>`,
        )
        .join("")}</div><p class="warn" id="ferr" role="alert"></p>`,
      t("Запустить", "Run"),
      () => run(list),
    );
  }
  async function build() {
    const list = branchesOf(picked());
    if (!list.length || D.checking || D.loading || D.running) return;
    const mine = D.turn;
    D.checking = true;
    D.msg = "";
    render();
    const tips = new Map();
    try {
      const r = await api("/api/deploy/tips", { branches: list.map(({ s, b }) => ({ service: s.id, ref: b.ref })) });
      r.tips.forEach((tip) => tips.set(`${tip.service} ${tip.ref}`, tip));
    } catch (e) {
      D.msg = e.message;
    }
    D.checking = false;
    if (mine !== D.turn) return moved();
    draw();
    watch();
    if (D.msg || !active() || $("#dlg").open) return;
    const all = list.map((x) => ({ ...x, tip: tips.get(`${x.s.id} ${x.b.ref}`) ?? { error: t("Ветка не прочитана.", "The branch was not read.") } })),
      good = all.filter((x) => !x.tip.error),
      // всё похожее на прод само не деплоится, пока это не отметят
      prod = (x) =>
        x.b.kind === "main" ||
        /(^|[^a-z])(prod|production|releases?|hotfix(?:es)?|stable|main|master)([^a-z]|$)/i.test(x.b.ref) ||
        x.jobs.some((j) => /prod|прод|live/i.test(`${j.name} ${j.stage}`)),
      main = good.filter(prod),
      rest = good.filter((x) => !prod(x)),
      many = Map.groupBy(good, (x) => x.s.id),
      twice = [...many.values()].filter((xs) => xs.flatMap((x) => x.jobs).length > 1).length,
      drafts = draftCount(),
      auto = (id, xs, on) => {
        const n = xs.filter((x) => x.jobs.length).length;
        return xs.length
          ? `<label class="auto"><input type="checkbox" id="${id}" ${n && on ? "checked" : ""} ${n ? "" : "disabled"}>${t("Задеплоить после сборки", "Deploy after the build")}, ${id === "amain" ? t("master и прод", "master and prod") : t("остальные ветки", "other branches")}: ${n}</label>`
          : "";
      };
    dlg(
      `${t("Собрать заново", "Rebuild")}: ${count(good.length, ["ветка", "ветки", "веток"], ["branch", "branches"])}`,
      `${auto("arest", rest, true)}${auto("amain", main, false)}<p>${t("Программа запустит только отмеченные задачи деплоя. Не закрывайте программу до конца сборки, иначе деплой придётся запустить самому.", "The app will run only the selected deploy jobs. Keep the app open until the build finishes, otherwise you will have to run the deploy yourself.")}</p><p class="warn">${t("Автоматические задачи GitLab запустит сам, и без галочки, и следом за деплоем.", "GitLab starts automatic jobs on its own, even without the checkbox, and also after the deploy.")}</p>${twice ? `<p class="warn">${t("У", "Several deploy jobs are selected in")} ${count(twice, ["сервиса", "сервисов", "сервисов"], ["service", "services"])}${t(" выбрано несколько задач деплоя. Проверьте, что ветки не перезапишут друг друга в одном окружении.", ". Check that branches do not overwrite each other in the same environment.")}</p>` : ""}${drafts ? `<p class="warn">${t(`В черновике есть непримененные переменные: ${drafts}. Сборка пойдёт без них.`, `The draft has variables that are not applied: ${drafts}. The build will run without them.`)}</p>` : ""}<div class="list" style="max-height:50vh">${all
        .map(({ s, b, jobs, tip }) => {
          const same = !tip.error && tip.sha.startsWith(b.pipeline.sha);
          return `<div><span><b>${esc(s.id)}</b> ${esc(b.ref)}${prod({ b, jobs }) ? ` <span class="badge b">${t("прод", "prod")}</span>` : ""}<br>${
            tip.error
              ? `<span class="warn">${t("Не соберётся:", "Will not build:")} ${esc(tip.error)}</span>`
              : `${same ? t("Тот же коммит", "Same commit") : `${t("Сейчас в таблице", "Now in the table:")} ${esc(b.pipeline.sha)} ${esc(b.pipeline.title)}<br>${t("Соберётся", "Will build")}`} <b>${esc(tip.sha.slice(0, 8))}</b> ${esc(tip.title)}<br>${jobs.length ? `${t("Задачи деплоя:", "Deploy jobs:")} <span class="key">${esc(jobs.map((j) => j.name).join(", "))}</span>` : t("Задача деплоя неизвестна, автодеплоя не будет", "The deploy job is unknown, there will be no auto-deploy")}${going(b.newest.status) ? `<br><span class="warn">${t("В ветке уже идёт пайплайн, появится второй", "A pipeline is already running in the branch, this will add a second one")}</span>` : ""}`
          }</span></div>`;
        })
        .join("")}</div><p class="warn" id="ferr" role="alert"></p>`,
      good.length ? t("Собрать", "Build") : "",
      () => {
        const on = { main: $("#amain")?.checked, rest: $("#arest")?.checked };
        send(
          "/api/deploy/build",
          {
            builds: good.map(({ s, b, jobs, tip }) => ({
              service: s.id,
              ref: b.ref,
              newest: b.newest.id,
              sha: tip.sha,
              jobs: on[prod({ b, jobs }) ? "main" : "rest"] ? jobs.map((j) => j.name) : [],
            })),
          },
          t("Собрать", "Build"),
          (x) => [`b:${x.service}:${x.ref}`, x.ref],
        );
      },
    );
  }
  async function cancel(service, ref) {
    try {
      const r = await api("/api/deploy/cancel", { service, ref });
      turn++;
      merge(r.services);
    } catch (e) {
      D.msg = e.message;
    }
    draw();
    watch();
  }
  const run = (list) =>
    send(
      "/api/deploy/run",
      { jobs: list.map(({ s, b, j }) => ({ service: s.id, job: j.id, status: j.status, newest: b.newest.id })) },
      t("Запустить", "Run"),
      (x) => [x.job, list.find((y) => y.j.id === x.job).j.name],
    );
  /** `label` по результату отдаёт, к чему привязать ошибку и как это назвать */
  async function send(path, body, title, label) {
    if (D.running) return;
    const ok = $("#ok");
    D.running = true;
    ok.disabled = true;
    ok.textContent = t("Запускаем…", "Starting…");
    $("#ferr").textContent = "";
    $("#dlg").setAttribute("closedby", "none");
    $("main").inert = $("aside").inert = true;
    D.errors.clear();
    try {
      const r = await api(path, body);
      turn++;
      const bad = r.results.filter((x) => !x.ok);
      D.sel.clear();
      merge(r.services);
      bad.forEach((x) => D.errors.set(label(x)[0], x.error));
      D.msg = `${t("Запущено", "Started")}: ${r.results.length - bad.length}${bad.length ? t(`, не запущено: ${bad.length}`, `, not started: ${bad.length}`) : ""}`;
      clearMsg();
      D.running = false;
      $("#dlg").close();
      render();
      if (bad.length)
        dlg(
          t("Запустилось не всё", "Not everything started"),
          `<div class="list" style="max-height:50vh">${bad
            .map(
              (x) =>
                `<div><span><b>${esc(x.service)}</b> <span class="key">${esc(label(x)[1])}</span><br><span class="warn">${esc(x.error)}</span></span></div>`,
            )
            .join("")}</div>`,
        );
    } catch (e) {
      ok.disabled = false;
      ok.textContent = title;
      fail(e.message + t(" Если запуск уже отправлялся, сначала обновите список.", " If the run was already sent, refresh the list first."));
    } finally {
      D.running = false;
      $("#dlg").removeAttribute("closedby");
      $("main").inert = $("aside").inert = false;
      watch();
    }
  }
  return {
    view,
    bar,
    refresh,
    open,
    more: () => load(missing()),
    /** Для главной: перечитывает загруженное, но сама все проекты не запрашивает */
    again: () => (scope() || D.list?.length) && refresh(),
    /** Всё прочитанное, без учёта выбранной группы */
    list: () => D.list ?? [],
    /** Для главной: прочитанное в выбранной группе */
    data: () => ({
      list: (D.list ?? []).filter((s) => inScope(s.id)),
      projects: projects().filter(inScope).length,
      loading: D.loading,
      error: D.failed,
      got: D.got,
      total: D.total,
    }),
    /** Сбрасывает фильтры и оставляет одно состояние */
    only: (state) => {
      D.state = state;
      D.job = "";
      D.kinds = new Set(KIND.map(([k]) => k));
      $("#dkinds")
        .querySelectorAll("input")
        .forEach((x) => (x.checked = true));
    },
    /** Показывает только затронутые сервисы, читает их заново и отмечает то, что пора передеплоить */
    focus: (marks) => {
      D.focus = new Map(marks);
      D.pre = true;
      D.auto = 0;
      D.turn++;
      D.sel.clear();
      D.msg = "";
      render();
      load(here(), true);
    },
    unfocus: () => {
      if (D.focus) {
        D.sel.clear();
        D.turn++;
      }
      D.focus = null;
      D.pre = false;
    },
    confirm,
    build,
    cancel,
    busy: () => D.running,
    /** После обновления переменных оставляет сервисы, которые помнит сервер */
    keep: (ids) => {
      const known = new Set(ids);
      turn++;
      D.list = D.list && D.list.filter((s) => known.has(s.id));
      merge([]);
      watch();
    },
    reset: () => {
      turn++;
      epoch++;
      D.error = D.failed = "";
      D.list = null;
      D.focus = null;
      D.pre = false;
      D.sel.clear();
      D.errors.clear();
      D.msg = "";
      clearTimeout(timer);
    },
    toggle: (ids, on) => {
      D.msg = "";
      ids.forEach((i) => (on ? D.sel.add(i) : D.sel.delete(i)));
      render();
    },
    unsel: () => {
      D.sel.clear();
      render();
    },
    noMsg: () => {
      D.msg = "";
      render();
    },
    kind: (k, on) => {
      on ? D.kinds.add(k) : D.kinds.delete(k);
      render();
    },
    filter: (k, v) => {
      D[k] = v;
      render();
    },
  };
}
