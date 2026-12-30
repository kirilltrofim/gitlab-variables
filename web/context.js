/** Меню правой кнопки со сведениями о том, на что нажали, и двойное нажатие. */
import { secretTitle } from "./core.js";
import { ago } from "./deploy.js";
import { branchState } from "./home.js";
import { t } from "./i18n.js";

const RUN = {
  failed: t("упал", "failed"),
  wait: t("ждёт запуска", "waiting to run"),
  success: t("выполнен", "done"),
  run: t("выполняется", "running"),
  canceled: t("отменён", "canceled"),
  none: t("не дошёл до деплоя", "did not reach deploy"),
};

/** На что нажали. Разметка перерисовывается целиком, поэтому запоминаем не элемент, а описание. */
export function what(el) {
  const up = (s) => el.closest(s);
  if (up("dialog,#menu,#boot,#gen,#bar")) return null;
  let x;
  if ((x = up("[data-scope]"))) return { type: "scope", id: x.dataset.scope };
  if ((x = up(".r[data-id]"))) return { type: "place", id: +x.dataset.id };
  if ((x = up(".mx [data-a=edit]"))) return { type: "place", id: +x.dataset.i };
  if ((x = up(".mx [data-a=new]"))) return { type: "miss", key: x.dataset.k, e: x.dataset.p, env: x.dataset.x };
  if ((x = up("tr[data-service]"))) return { type: "service", id: x.dataset.service };
  const row = up("tr.g") ?? up("tr.x0")?.previousElementSibling,
    k = row?.querySelector(".gk")?.dataset;
  if (k?.a == "go") return { type: "service", id: k.q };
  if (k) return { type: "group", k: k.k, env: up("td.ev0")?.querySelector("[data-a=new]")?.dataset.x };
  return up("main") ? { type: "page" } : null;
}

/** `items`: [подпись, действие, класс] или null вместо разделителя. Лишние разделители убираются. */
export const clean = (items) =>
  items.filter((x) => x !== false && x !== undefined && x !== "").filter((x, i, a) => x || (i && a[i - 1] && a.slice(i).some(Boolean)));

/** @param {(s: any) => string} esc @param {{title?: string, code?: boolean, info?: any[], items: any[]}} menu */
export const menuHtml = (esc, { title, code, info = [], items }) =>
  `${title ? `<div class="mi" role="presentation"><b class="${code ? "key" : ""}">${esc(title)}</b>${
    info.some(Boolean)
      ? `<dl>${info
          .filter(Boolean)
          .map(([k, v, bad]) => `<dt>${esc(k)}</dt><dd class="${bad ? "warn" : ""}">${esc(v)}</dd>`)
          .join("")}</dl>`
      : ""
  }</div>` : ""}${items
    .map((x, i) => (x ? `<button role="menuitem" class="${x[2] || ""}" data-a="ctx" data-i="${i}">${esc(x[0])}</button>` : '<hr role="separator">'))
    .join("")}`;

/** Сведения об одной переменной. Само значение не показываем: меню легко открыть при чужих глазах. */
export const placeInfo = (v, { group, draft, same, over, gets, places, secret }) => [
  [group ? t("Группа", "Group") : t("Проект", "Project"), v.e],
  [t("Окружение", "Environment"), v.env == "*" ? t("Все", "All") : v.env],
  v.hidden
    ? [t("Видимость", "Visibility"), t("скрыта, прочитать нельзя", "hidden, cannot be read")]
    : v.mask
      ? [t("Видимость", "Visibility"), t("маскируется в логах", "masked in logs")]
      : [t("Видимость", "Visibility"), secret ? t("секрет виден в логах", "secret is visible in logs") : t("видна в логах", "visible in logs"), secret],
  v.prot && [t("Защита", "Protection"), t("только защищённые ветки", "protected branches only")],
  v.type == "file" && [t("Тип", "Type"), t("файл", "file")],
  !v.hidden && [t("Длина", "Length"), v.value ? String([...v.value].length) : t("пусто", "empty")],
  same > 0 && [t("То же значение", "Same value"), t("ещё ", "also in ") + places(same)],
  over && [t("Перекрывает", "Overrides"), t("значение из ", "value from ") + over],
  group && [t("Получают", "Received by"), gets],
  v.desc && [t("Описание", "Description"), v.desc],
  draft && [t("Черновик", "Draft"), { new: t("новая", "new"), chg: t("изменена", "edited"), del: t("удаляется", "will be deleted") }[draft]],
];

export function makeContext({ $, esc, S, A, C, st, live, all, visible, valueSeen, known, chain, resolve, isP, entity, projects, places, secret, services, copy, goVars, goDeploy, select, setOpen, url, changes, settle, pickJobs }) {
  let actions = [],
    first = null;
  const short = (e) => e.split("/").pop(),
    ext = (path) => open(url() + path, "_blank", "noopener,noreferrer"),
    web = (e) => (isP(e) ? "/" : "/groups/") + e,
    ciPath = (e) => web(e) + "/-/settings/ci_cd",
    hasEnt = (e) => !!entity(e)?.edit,
    line = (v) => copy(v.key + "=" + v.value, t("Строка KEY=value скопирована", "KEY=value line copied"));

  const gitlab = (e) =>
    url() ? [[t("Открыть в GitLab ↗", "Open in GitLab ↗"), () => ext(web(e))], hasEnt(e) && [t("Настройки CI/CD в GitLab ↗", "CI/CD settings in GitLab ↗"), () => ext(ciPath(e))]] : [];

  const MENU = {
    place({ id }) {
      const v = C(id);
      if (!v) return null;
      if (S.sel.size > 1 && S.sel.has(id))
        return {
          title: t("Выбрано: ", "Selected: ") + places(S.sel.size),
          items: [[t("Изменить…", "Edit…"), () => A.bulk()], [t("Копировать в другие проекты…", "Copy to other projects…"), () => A.copy()], [t("Снять выбор", "Deselect"), () => A.unsel()], null, [t("Удалить", "Delete"), () => A.del(), "bad"]],
        };
      const group = !isP(v.e),
        draft = st(v),
        parent = chain(v.e)
          .slice(1)
          .map((e) => live().find((o) => o.e == e && o.key == v.key && (o.env == v.env || o.env == "*")))
          .find(Boolean),
        info = placeInfo(v, {
          group,
          draft,
          same: v.hidden || !v.value ? 0 : live().filter((o) => o.id != v.id && !o.hidden && o.value === v.value).length,
          over: parent?.e,
          gets: t("проектов: ", "projects: ") + projects(v.e),
          places,
          secret: secret(v),
        });
      return {
        title: v.key,
        code: true,
        info,
        items: v.del
          ? [[t("Вернуть", "Undo"), () => A.undo(id)], [t("Копировать ключ", "Copy key"), () => A.cpk(id)]]
          : [
              [t("Изменить…", "Edit…"), () => A.edit(id)],
              [t("Дублировать…", "Duplicate…"), () => A.dup(id)],
              [S.sel.has(id) ? t("Снять выбор", "Deselect") : t("Выбрать", "Select"), () => select([id], !S.sel.has(id))],
              v.mask && !v.hidden && !known(v) && S.g != "home" && !S.grid && [S.show.has(id) ? t("Скрыть значение", "Hide value") : t("Показать значение", "Show value"), () => A.eye(id)],
              null,
              !v.hidden && [t("Копировать значение", "Copy value"), () => A.cpv(id)],
              [t("Копировать ключ", "Copy key"), () => A.cpk(id)],
              !v.hidden && !/[\r\n]/.test(v.value) && [t("Копировать KEY=value", "Copy KEY=value"), () => line(v)],
              null,
              [t("Найти в коде", "Find in code"), () => A.uses(id)],
              S.scope != v.e && [t(`Все переменные ${group ? "группы" : "проекта"}`, `All variables of the ${group ? "group" : "project"}`), () => goVars(v.e)],
              ...(url() ? [[t("Открыть в GitLab ↗", "Open in GitLab ↗"), () => ext(ciPath(v.e))]] : []),
              null,
              draft && [t("Вернуть как было", "Revert changes"), () => A.undo(id)],
              [t("Удалить", "Delete"), () => A.rm(id), "bad"],
            ],
      };
    },
    miss({ key, e, env }) {
      const h = resolve(e, key, env);
      return {
        title: key,
        code: true,
        info: [
          [isP(e) ? t("Проект", "Project") : t("Группа", "Group"), e],
          [t("Окружение", "Environment"), env == "*" ? t("Все", "All") : env],
          [t("Здесь", "Here"), h ? (h.e == e ? t("действует общее значение", "shared value applies") : t("приходит из ", "comes from ") + h.e) : t("не задана", "not set"), !h],
        ],
        items: [[t("Добавить сюда…", "Add here…"), () => A.new(0, key, { p: e, x: env })], [t("Копировать ключ", "Copy key"), () => A.cpk(0, key)], [t("Найти в коде", "Find in code"), () => A.uses(0, key)]],
      };
    },
    group({ k, env }) {
      if (S.g == "ent") return MENU.scope({ id: k });
      const shown = visible(k);
      if (!shown.length) return null;
      const
        lv = shown.filter((v) => !v.del),
        ids = lv.map((v) => v.id),
        opened = S.open[S.g].has(k),
        drafts = shown.filter(st),
        toggle = [opened ? t("Свернуть", "Collapse") : t("Раскрыть", "Expand"), () => setOpen([k], !opened)],
        pick = ids.length && (ids.every((i) => S.sel.has(i)) ? [t("Снять выбор", "Deselect"), () => select(ids, false)] : [t("Выбрать все места", "Select all places"), () => select(ids, true)]),
        every = lv.length > 1 && [t(`Изменить ${places(lv.length)}…`, `Edit ${places(lv.length)}…`), () => A.selall(0, k)],
        back = drafts.length > 0 && [t("Вернуть как было", "Revert changes"), () => drafts.forEach((v) => A.undo(v.id))],
        draft = drafts.length > 0 && [t("Черновик", "Draft"), t("правок: ", "changes: ") + drafts.length];
      if (S.g == "val") {
        const show = S.show.has("g" + k),
          open = valueSeen(k, shown);
        return {
          title: open ? k.slice(0, 80) || t("(пусто)", "(empty)") : secretTitle(shown).keys,
          code: true,
          info: [!open && [t("Значение", "Value"), t("скрыто", "hidden")], [t("Задано", "Set in"), places(lv.length)], [t("Ключи", "Keys"), [...new Set(lv.map((v) => v.key))].slice(0, 5).join(", ") || t("нет", "none")], draft],
          items: [
            toggle,
            (show || !open) && [show ? t("Скрыть значение", "Hide value") : t("Показать значение", "Show value"), () => A.eyeg(0, k)],
            [t("Копировать значение", "Copy value"), () => copy(k, t("Значение скопировано", "Value copied"))],
            null,
            every,
            pick,
            back,
          ],
        };
      }
      const own = live().filter((v) => v.key == k),
        seen = own.filter((v) => !v.hidden),
        bare = own.filter((v) => secret(v) && !v.mask).length,
        inProjects = new Set(own.filter((v) => isP(v.e)).map((v) => v.e)).size,
        note = own.find((v) => v.desc)?.desc;
      return {
        title: k,
        code: true,
        info: [
          [t("Задана", "Set in"), own.length ? places(own.length) : t("нигде, удаляется", "nowhere, will be deleted"), !own.length],
          own.length > 0 && [t("Окружения", "Environments"), [...new Set(own.map((v) => (v.env == "*" ? t("все", "all") : v.env)))].join(", ")],
          seen.length > 0 && [t("Разных значений", "Different values"), String(new Set(seen.map((v) => v.value)).size)],
          bare > 0 && [t("Видна в логах", "Visible in logs"), places(bare), true],
          note && [t("Описание", "Description"), note],
          draft,
        ],
        items: [
          toggle,
          lv.length == 1 && [t("Изменить…", "Edit…"), () => A.edit(ids[0])],
          every,
          pick,
          null,
          env && [t(`Добавить для «${env == "*" ? "Все окружения" : env}»…`, `Add for “${env == "*" ? "All environments" : env}”…`), () => A.new(0, k, { p: S.scope, x: env })],
          [t("Добавить в другие проекты…", "Add to other projects…"), () => A.new(0, k)],
          inProjects > 1 && [t("Сделать общей…", "Make shared…"), () => A.promote(0, k)],
          null,
          [t("Копировать ключ", "Copy key"), () => A.cpk(0, k)],
          [t("Найти в коде", "Find in code"), () => A.uses(0, k)],
          null,
          back,
          own.length > 0 && [t("Переименовать во всех проектах…", "Rename in all projects…"), () => A.ren(0, k)],
          own.length > 0 && [t("Удалить во всех проектах", "Delete in all projects"), () => A.rmall(0, k), "bad"],
        ],
      };
    },
    scope({ id }) {
      if (!id) return { title: t("Все проекты", "All projects"), info: [[t("Проектов", "Projects"), String(projects(""))], [t("Переменных", "Variables"), String(live().length)]], items: [[t("Показать переменные", "Show variables"), () => goVars("")], [t("Показать деплой", "Show deploy"), () => goDeploy("")]] };
      const own = live().filter((v) => v.e == id).length,
        up = chain(id).slice(1),
        from = new Set(live().filter((v) => up.includes(v.e)).map((v) => v.key)).size,
        drafts = changes().filter((v) => v.e == id).length,
        inTable = S.g == "ent" && visible(id).length > 0,
        opened = S.open.ent.has(id);
      return {
        title: short(id),
        info: [
          [isP(id) ? t("Проект", "Project") : t("Группа", "Group"), id],
          !isP(id) && [t("Проектов внутри", "Projects inside"), String(projects(id))],
          [t("Своих переменных", "Own variables"), String(own)],
          from > 0 && [t("Приходит из групп", "Comes from groups"), String(from)],
          drafts > 0 && [t("Черновик", "Draft"), t("правок: ", "changes: ") + drafts],
        ],
        items: [
          inTable && [opened ? t("Свернуть", "Collapse") : t("Раскрыть", "Expand"), () => setOpen([id], !opened)],
          [t("Показать переменные", "Show variables"), () => goVars(id)],
          [t("Показать деплой", "Show deploy"), () => goDeploy(id)],
          null,
          hasEnt(id) && [t("Новая переменная здесь…", "New variable here…"), () => A.new(0, "", { p: id })],
          [t("Экспорт .env…", "Export .env…"), () => A.exp(0, id)],
          null,
          [t("Копировать путь", "Copy path"), () => copy(id, t("Путь скопирован", "Path copied"))],
          ...gitlab(id),
        ],
      };
    },
    service({ id }) {
      const s = services().find((x) => x.id == id),
        box = $(`tr[data-service="${CSS.escape(id)}"] [data-jobs]:enabled`),
        on = !!box?.checked;
      return {
        title: short(id),
        info: [
          [t("Проект", "Project"), id],
          ...(s?.branches ?? []).map((b) => {
            const { state, job: j } = branchState(b);
            if (state == "broken") return [b.ref, t("сборка упала до деплоя", "build failed before deploy"), true];
            return [b.ref, j ? [RUN[state] ?? j.status, state != "wait" && ago(j.at)].filter(Boolean).join(", ") : t("нет задачи деплоя", "no deploy job"), state == "failed"];
          }),
          s?.error && [t("Не прочитан", "Not read"), s.error, true],
        ],
        items: [
          box && [on ? t("Снять выбор", "Deselect") : t("Выбрать задачи", "Select jobs"), () => pickJobs(box.dataset.jobs.split(" ").filter(Boolean), !on)],
          S.g != "dep" && [t("Показать деплой", "Show deploy"), () => goDeploy(id)],
          [t("Переменные проекта", "Project variables"), () => goVars(id)],
          null,
          ...(s?.branches ?? []).map((b) => [t(`Пайплайн ${b.ref} ↗`, `Pipeline ${b.ref} ↗`), () => open(b.pipeline.url, "_blank", "noopener,noreferrer")]),
          null,
          [t("Копировать путь", "Copy path"), () => copy(id, t("Путь скопирован", "Path copied"))],
          ...gitlab(id),
        ],
      };
    },
    page() {
      const n = changes().length,
        table = ["key", "val", "ent"].includes(S.g),
        o = S.open[S.g];
      return {
        title: S.scope ? short(S.scope) : t("Все проекты", "All projects"),
        info: [n > 0 && [t("Черновик", "Draft"), t("правок: ", "changes: ") + n]],
        items: [
          S.g != "dep" && [t("Новая переменная…", "New variable…"), () => A.new(0, "")],
          S.g != "dep" && [t("Импорт .env…", "Import .env…"), () => A.import()],
          null,
          table && [t("Раскрыть всё", "Expand all"), () => setOpen(all(), true)],
          table && o.size > 0 && [t("Свернуть всё", "Collapse all"), () => setOpen([...o], false)],
          null,
          n > 0 && S.g != "dep" && [t("Проверить и применить…", "Review and apply…"), () => A.review()],
          n > 0 && S.g != "dep" && [t("Отменить последнюю правку", "Undo last change"), () => A.back1()],
          null,
          [t("Обновить из GitLab", "Refresh from GitLab"), () => A.reload()],
          [t("История", "History"), () => A.log()],
          [t("Горячие клавиши и мышь", "Keyboard shortcuts and mouse"), () => A.help()],
        ],
      };
    },
  };

  /** Показывает меню; `place` ставит его после того, как известен размер */
  function show(target, place) {
    // незаконченная правка в строке меняет таблицу, поэтому сначала сохраняем её
    settle();
    const made = target && MENU[target.type](target);
    if (!made) return false;
    const items = clean(made.items),
      m = $("#menu");
    actions = items;
    if (m.matches(":popover-open")) m.hidePopover();
    m.innerHTML = menuHtml(esc, { ...made, items });
    m.showPopover();
    m.scrollTop = 0;
    place(m);
    m.querySelector("button")?.focus({ preventScroll: true });
    return true;
  }
  const atPoint = (x, y) => (m) => {
    const w = m.offsetWidth,
      h = m.offsetHeight,
      left = x + w + 8 > innerWidth,
      up = y + h + 8 > innerHeight;
    m.style.left = Math.max(8, left ? Math.min(x, innerWidth - 8) - w : x) + "px";
    m.style.top = Math.max(8, up ? innerHeight - h - 8 : y) + "px";
    m.style.transformOrigin = `${left ? "right" : "left"} ${up ? "bottom" : "top"}`;
  };

  // macOS сама выделяет слово под правой кнопкой: важно, было ли выделение до нажатия
  let had = false;
  document.addEventListener("pointerdown", () => (had = !getSelection().isCollapsed), true);
  document.addEventListener("contextmenu", (e) => {
    const el = e.target;
    if (!el.closest || document.body.classList.contains("boot")) return;
    if (el.closest("#menu")) return e.preventDefault();
    // в полях, на ссылках и на выделенном тексте нужнее меню браузера; с Shift оно открывается везде
    if (e.shiftKey || $("#dlg").open || el.closest("a,select,textarea,input:not([type=checkbox])")) return;
    const s = getSelection();
    if ((had || e.button != 2) && !s.isCollapsed && s.containsNode(el, true)) return;
    const target = what(el);
    if (!target) return;
    e.preventDefault();
    // с клавиатуры координат нет: ставим меню у самого элемента
    const r = el.getBoundingClientRect(),
      place = e.clientX || e.clientY ? atPoint(e.clientX, e.clientY) : atPoint(r.left + 8, r.bottom),
      go = () => show(target, place);
    // на macOS и Linux событие приходит до отпускания кнопки, и отпускание закрыло бы меню
    if (e.buttons & 2) addEventListener("pointerup", () => setTimeout(go), { once: true });
    else go();
  });

  // Пару щелчков считаем сами: после первого экран перерисовывается, и dblclick браузер уже не пришлёт.
  // Если первый щелчок сменил раздел, второй попал в другое место: это не двойное нажатие
  const listen = (e) => {
    const el = e.target,
      was = first;
    first = null;
    if (!e.detail || !el.closest || $("#dlg").open || document.body.classList.contains("boot")) return;
    if (el.closest("a,input,select,textarea,label,[data-a],[data-l]")) return;
    const x = what(el);
    if (!x || (x.type == "group" && el.closest("tr.x0"))) return;
    const now = { mark: JSON.stringify([S.g, x]), at: e.timeStamp, x: e.clientX, y: e.clientY };
    if (!was || was.mark !== now.mark || now.at - was.at > 450 || Math.hypot(now.x - was.x, now.y - was.y) > 6) {
      first = now;
      return;
    }
    const act = {
      place: () => C(x.id) && !C(x.id).del && A.edit(x.id),
      group: () => {
        if (S.g == "ent") return goVars(x.k);
        const lv = visible(x.k).filter((v) => !v.del);
        if (lv.length == 1) A.edit(lv[0].id);
        else if (lv.length) A.selall(0, x.k);
      },
      scope: () => goVars(x.id),
      service: () => el.closest(".dn") && goVars(x.id),
    }[x.type];
    if (!act) return;
    // сначала страница обработает сам щелчок
    setTimeout(() => {
      getSelection().removeAllRanges();
      act();
    });
  };
  document.addEventListener("click", listen, true);

  return {
    run: (i) => actions[i]?.[1](),
    /** То же меню по кнопке «⋯» */
    under: (target, b) =>
      show(target, (m) => {
        // сохранение правки перерисовало таблицу: берём ту же кнопку заново
        const same = [...document.querySelectorAll("[data-a=menu]")].find((y) => y.dataset.i === b.dataset.i && y.dataset.k === b.dataset.k),
          q = (b.isConnected ? b : (same ?? b)).getBoundingClientRect();
        atPoint(q.right - m.offsetWidth, q.bottom + 4)(m);
      }),
  };
}
