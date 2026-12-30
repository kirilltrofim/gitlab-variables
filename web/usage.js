/** Окно «Найти в коде»: где имя переменной встречается в репозиториях. */
import { count, t } from "./i18n.js";

/** Больше стольких проектов ищем только после подтверждения: GitLab ограничивает число поисков */
const ASK = 10,
  LINES = 5;

export function usageView({ esc, list, total, done, error, draft = false }) {
  const found = list.filter((u) => u.files.length).sort((a, b) => a.project.localeCompare(b.project)),
    bad = list.filter((u) => u.error),
    // первая сотня совпадений могла целиком состоять из похожих имён
    vague = list.filter((u) => u.more && !u.files.length),
    none = list.filter((u) => !u.error && !u.more && !u.files.length),
    names = (us) =>
      us
        .map((u) => u.project)
        .sort()
        .join(", "),
    places = found.reduce((n, u) => n + u.files.reduce((m, f) => m + f.lines.length, 0), 0);
  const all = count(total, ["проекта", "проектов", "проектов"], ["project", "projects"]),
    lines = count(places, ["строка", "строки", "строк"], ["line", "lines"]),
    where = count(found.length, ["проекте", "проектах", "проектах"], ["project", "projects"]);
  const head = error
    ? `<p class="warn">${esc(error)}</p>`
    : !done
      ? `<p>${t(`Проверено ${list.length} из ${all}. Закройте окно, чтобы остановить.`, `Checked ${list.length} of ${all}. Close the window to stop.`)}</p>`
      : found.length
        ? `<p>${t(`Найдено: ${lines} в ${where}.`, `Found: ${lines} in ${where}.`)}</p>`
        : `<p>${bad.length || vague.length ? t("В проверенных проектах имя не найдено.", "The name was not found in the checked projects.") : t("Имя не найдено.", "The name was not found.")}</p>`;
  return `${draft ? `<div class="note w">${t("Такой переменной ещё нет в GitLab, она только в черновике. Если вы её переименовали, код пока использует прежнее имя: ищите по нему.", "This variable is not in GitLab yet, only in the draft. If you renamed it, the code still uses the old name: search for that one.")}</div>` : ""}${head}${found
    .map(
      (u) =>
        `<section class="use"><b>${esc(u.project)}</b>${u.files
          .map(
            (f) =>
              `<p><a href="${esc(f.url)}" target="_blank" rel="noopener noreferrer">${esc(f.path)}</a></p><ul>${f.lines
                .slice(0, LINES)
                .map(
                  (l) =>
                    `<li><a href="${esc(f.url)}#L${l.n}" target="_blank" rel="noopener noreferrer">${l.n}</a> <span class="key">${esc(l.text)}</span></li>`,
                )
                .join("")}${f.lines.length > LINES ? `<li class="dim">${t(`и ещё ${f.lines.length - LINES}`, `and ${f.lines.length - LINES} more`)}</li>` : ""}</ul>`,
          )
          .join("")}${u.more ? `<p class="dim">${t("Показаны не все совпадения.", "Not all matches are shown.")}</p>` : ""}</section>`,
    )
    .join("")}${none.length && found.length ? `<p class="dim">${t("Не найдено:", "Not found:")} ${esc(names(none))}</p>` : ""}${
    vague.length ? `<p class="warn">${t("Слишком много похожих имён, проверьте в GitLab:", "Too many similar names, check in GitLab:")} ${esc(names(vague))}</p>` : ""
  }${bad.length ? `<div class="list">${bad.map((u) => `<div><span>${esc(u.project)}<br><span class="warn">${esc(u.error)}</span></span></div>`).join("")}</div>` : ""}<div class="note">${t("Поиск идёт по основной ветке. Он не видит файлы CI из других репозиториев и имена, собранные из частей, например", "The search covers the default branch. It does not see CI files from other repositories or names built from parts, such as")} <span class="key">Section__Key</span> ${t("в .NET. Поэтому «не найдено» ещё не значит, что переменную можно удалить.", "in .NET. So “not found” does not mean the variable is safe to delete.")}</div>`;
}

export function makeUsage({ $, esc, dlg, stream }) {
  let current = null;
  const stop = () => {
    current?.abort();
    current = null;
  };

  async function run(key, projects, draft) {
    stop();
    const mine = (current = new AbortController()),
      list = [];
    let shownAt = 0;
    const draw = (x = {}) => {
      const box = $("#usage");
      if (current === mine && box) box.innerHTML = usageView({ esc, list, total: projects.length, draft, ...x });
    };
    dlg(`${t("Где используется", "Where it is used:")} <span class="key">${esc(key)}</span>`, '<div id="usage"></div>', "", null, "wide");
    draw();
    try {
      await stream(
        "/api/usage",
        { key, projects },
        ({ usage }) => {
          list.push(usage);
          if (Date.now() - shownAt < 250) return;
          shownAt = Date.now();
          draw();
        },
        mine.signal,
      );
      draw({ done: true });
    } catch (e) {
      draw({ error: e.message });
    }
    if (current === mine) current = null;
  }

  return {
    stop,
    /** `draft`: переменная с таким именем есть только в черновике */
    open(key, projects, draft) {
      if (!projects.length)
        return dlg(t("Найти в коде", "Find in code"), `<p>${t("Эту переменную не получает ни один из видимых проектов.", "None of the visible projects gets this variable.")}</p>`);
      if (projects.length <= ASK) return run(key, projects, draft);
      const many = count(projects.length, ["проект", "проекта", "проектов"], ["project", "projects"]);
      dlg(
        `${t("Найти", "Find")} <span class="key">${esc(key)}</span> ${t("в коде", "in code")}`,
        `<p>${t(`Переменную получают ${many}, на каждый нужен один запрос. Обычно GitLab разрешает 30 поисков в минуту, поэтому это займёт время. Чтобы сузить поиск, выберите группу слева.`, `${many} get this variable, and each needs one request. GitLab usually allows 30 searches per minute, so this will take a while. To narrow the search, select a group on the left.`)}</p>`,
        t(`Искать: ${many}`, `Search ${many}`),
        () => run(key, projects, draft),
      );
    },
  };
}
