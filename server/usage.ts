import { pool, type Client } from "./gitlab.ts";
import type { Entity } from "./types.ts";

export type Hit = { path: string; url: string; lines: { n: number; text: string }[] };
/** `more`: совпадений больше, чем GitLab отдал за один запрос */
export type Usage = { project: string; files: Hit[]; more?: boolean; error?: string };

const PER_PAGE = 100,
  MAX_LINE = 200;
/** До стольких проектов ищем без пауз: GitLab обычно разрешает 30 поисков в минуту */
const FREE = 30;

/** Из кусков файлов, найденных GitLab, оставляет строки, где имя стоит целиком: он ищет и по части слова. */
export function hits(rows: Record<string, any>[], key: string, web: string): Hit[] {
  const whole = new RegExp(`(?<![A-Za-z0-9_])${key}(?![A-Za-z0-9_])`);
  const files = new Map<string, { ref: string; lines: Map<number, string> }>();
  for (const r of rows) {
    const path = String(r.path ?? r.filename ?? "");
    String(r.data ?? "")
      .split("\n")
      .forEach((line, i) => {
        const at = line.search(whole);
        if (at < 0) return;
        const file = files.get(path) ?? { ref: String(r.ref ?? "HEAD"), lines: new Map() };
        files.set(path, file);
        // в длинной строке показываем место вокруг имени
        const from = at + key.length > MAX_LINE ? at - 40 : 0;
        const text = line.slice(from, from + MAX_LINE).trim();
        file.lines.set((r.startline ?? 1) + i, (from ? "…" : "") + text + (line.length > from + MAX_LINE ? "…" : ""));
      });
  }
  const part = (s: string) => s.split("/").map(encodeURIComponent).join("/");
  return [...files]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, f]) => ({
      path,
      url: `${web}/-/blob/${part(f.ref)}/${part(path)}`,
      lines: [...f.lines].sort(([a], [b]) => a - b).map(([n, text]) => ({ n, text })),
    }));
}

const why = (e: any): string =>
  e.status === 404 || (e.status === 403 && e.message.startsWith("Нет прав:")) ? "Код недоступен" : e.message;

/**
 * Ищет имя переменной в основной ветке каждого проекта.
 * `c` должен быть отдельным клиентом: лимит поиска в GitLab маленький, и ожидание не должно задерживать остальное.
 */
export async function findUsage(
  c: Client,
  entities: Entity[],
  key: string,
  on: (u: Usage, total: number) => void,
  stopped: () => boolean = () => false,
  /** Промежуток между запросами, когда проектов много, мс */
  pace = 2000,
) {
  const projects = entities.filter((e) => e.t === "p" && e.gid);
  const root = c.url.replace(/\/+$/, "").replace(/\/api\/v4$/, "");
  let next = 0;
  await pool(projects, 2, async (e) => {
    if (stopped()) return;
    if (projects.length > FREE) {
      const now = Date.now(),
        at = Math.max(next, now);
      next = at + pace;
      await new Promise((ok) => setTimeout(ok, at - now));
      if (stopped()) return;
    }
    let u: Usage;
    try {
      const { data } = await c.call(
        "GET",
        `/projects/${e.gid}/search?scope=blobs&search=${encodeURIComponent(key)}&per_page=${PER_PAGE}`,
      );
      const rows = Array.isArray(data) ? data : [];
      u = { project: e.path, files: hits(rows, key, `${root}/${e.path}`), ...(rows.length >= PER_PAGE && { more: true }) };
    } catch (err: any) {
      const stop = err.status === 401 ? err : c.blocked();
      if (stop) throw stop;
      u = { project: e.path, files: [], error: why(err) };
    }
    if (!stopped()) on(u, projects.length);
  });
}
