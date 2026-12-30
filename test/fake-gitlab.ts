import { createServer } from "node:http";

type Row = {
  key: string;
  value: string | null;
  environment_scope: string;
  masked: boolean;
  protected: boolean;
  hidden: boolean;
  raw: boolean;
  variable_type: string;
  description: string | null;
};
export type Job = {
  id: number;
  name: string;
  stage: string;
  status: string;
  allow_failure?: boolean;
  /** Задача, запускающая другой пайплайн: GitLab отдаёт её отдельным списком */
  bridge?: boolean;
  /** Когда запущенная задача закончится успехом */
  until?: number;
  started_at?: string;
};
/** `mr`: ветка, из которой открыт merge request, сам `ref` тогда refs/merge-requests/N/head */
export type Pipeline = {
  updated_at?: string;
  mr?: string;
  id: number;
  ref: string;
  status: string;
  jobs: Job[];
  title?: string;
  source?: string;
  /** Создан через API: этапы идут сами, деплой ждёт ручного запуска */
  auto?: boolean;
  sha?: string;
};
export type Place = {
  id: number;
  path: string;
  vars: Row[];
  deny?: "read" | "write";
  pipelines?: Pipeline[];
  tips?: Record<string, { sha: string; title: string }>;
  /** Файлы основной ветки для поиска по коду */
  files?: Record<string, string>;
};

export const row = (key: string, value: string, x: Partial<Row> = {}): Row => ({
  key,
  value,
  environment_scope: "*",
  masked: false,
  protected: false,
  hidden: false,
  raw: true,
  variable_type: "env_var",
  description: null,
  ...x,
});

/** Повторяет правила GitLab для переменных: уникальность, фильтр окружения, маскировку, скрытые значения. */
export async function fakeGitLab(opts: { groups: Place[]; projects: Place[]; ownerless?: string[]; limitFirst?: number }) {
  const calls: { method: string; path: string; body: any }[] = [];
  let limit = opts.limitFirst ?? 0;
  const born = new Date(Date.now() - 36e5).toISOString();
  const fake = {
    calls,
    readOnly: false,
    free: false,
    failPost: (_v: any) => false,
    /** Сколько секунд GitLab просит подождать вместо ответа */
    later: (_method: string, _body: any) => 0,
    /** Сколько миллисекунд выполняется запущенная задача */
    jobTime: Infinity,
    denyJobs: false,
    /** Правила .gitlab-ci.yml не пускают запуск через API */
    denyPipeline: false,
    /** Запись выполнена, но ответ не дошёл */
    drop: (_method: string, _body: any) => false,
    ...opts,
    url: "",
    close: () => {},
    find: (path: string) => [...opts.groups, ...opts.projects].find((p) => p.path === path)!,
  };
  const server = createServer(async (req, res) => {
    const send = (code: number, body?: unknown, headers = {}) =>
      res.writeHead(code, { "Content-Type": "application/json", ...headers }).end(body === undefined ? "" : JSON.stringify(body));
    const u = new URL(req.url!, "http://x");
    let raw = "";
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    if (req.method !== "GET") calls.push({ method: req.method!, path: decodeURIComponent(u.pathname + u.search), body });
    if (req.headers["private-token"] !== "test-token") return send(401, { message: "401 Unauthorized" });
    if (limit-- > 0) return send(429, { message: "Retry later" }, { "Retry-After": "1" });
    const later = fake.later(req.method!, body);
    if (later) return send(429, { message: "Retry later" }, { "Retry-After": String(later) });
    const page = (all: unknown[]) => {
      const n = Number(u.searchParams.get("page") ?? 1),
        per = Number(u.searchParams.get("per_page") ?? 20);
      send(200, all.slice((n - 1) * per, n * per), { "X-Next-Page": n * per < all.length ? String(n + 1) : "" });
    };
    const p = u.pathname.replace("/api/v4", "");
    const reply = (code: number, answer?: unknown) =>
      fake.drop(req.method!, body) ? void req.socket.destroy() : send(code, answer);
    if (p === "/groups")
      return page(fake.groups.filter((g) => !fake.ownerless?.includes(g.path)).map((g) => ({ id: g.id, full_path: g.path })));
    if (p === "/projects") return page(fake.projects.map((g) => ({ id: g.id, path_with_namespace: g.path })));
    const found0 = p.match(/^\/projects\/(\d+)\/search$/);
    if (found0) {
      const project = fake.projects.find((x) => x.id === Number(found0[1]));
      if (!project || project.deny === "read") return send(403, { message: "403 Forbidden" });
      const q = u.searchParams.get("search")!.toLowerCase();
      // как настоящий GitLab: ищет часть слова без учёта регистра и отдаёт кусок файла вокруг неё
      return page(
        Object.entries(project.files ?? {}).flatMap(([path, text]) => {
          const lines = text.split("\n");
          return lines.flatMap((l, i) => {
            const from = Math.max(0, i - 1);
            return l.toLowerCase().includes(q)
              ? [{ path, filename: path, ref: "master", startline: from + 1, data: lines.slice(from, i + 2).join("\n") }]
              : [];
          });
        }),
      );
    }
    const shaOf = (x: Pipeline) => x.sha ?? x.id.toString(16).padStart(8, "a").padEnd(40, "0");
    const b = p.match(/^\/projects\/(\d+)\/(?:repository\/branches\/(.+)|pipeline)$/);
    if (b) {
      const project = fake.projects.find((x) => x.id === Number(b[1]))!;
      const ref = b[2] ? decodeURIComponent(b[2]) : body.ref;
      const last = (project.pipelines ?? []).filter((x) => x.ref === ref).sort((x, y) => y.id - x.id)[0];
      const tip = project.tips?.[ref] ?? (last && { sha: shaOf(last), title: last.title ?? "Правка" });
      if (!tip) return send(404, { message: "404 Branch Not Found" });
      if (b[2]) return send(200, { name: ref, commit: { id: tip.sha, title: tip.title } });
      if (fake.denyPipeline) return send(400, { message: { base: ["Pipeline will not run for the selected trigger."] } });
      const pipes = fake.projects.flatMap((x) => x.pipelines ?? []);
      let job = Math.max(...pipes.flatMap((x) => x.jobs.map((j) => j.id)));
      const names = new Map(last.jobs.map((j) => [j.name, j]));
      const made: Pipeline = {
        id: Math.max(...pipes.map((x) => x.id)) + 1,
        ref,
        status: "created",
        auto: true,
        ...tip,
        jobs: [...names.values()].map(({ until, ...j }) => ({ ...j, id: ++job, status: "created" })),
      };
      project.pipelines!.push(made);
      return reply(201, {
        id: made.id,
        ref,
        sha: tip.sha,
        status: "created",
        web_url: `${fake.url}/${project.path}/-/pipelines/${made.id}`,
      });
    }
    const d = p.match(/^\/projects\/(\d+)\/(pipelines|jobs)(?:\/(\d+)\/(jobs|bridges|play|retry))?$/);
    if (d) {
      const project = fake.projects.find((x) => x.id === Number(d[1]));
      if (!project || project.deny === "read") return send(403, { message: "403 Forbidden" });
      const pipes = (project.pipelines ??= []);
      const web = `${fake.url}/${project.path}/-`;
      for (const j of pipes.flatMap((x) => x.jobs))
        if (j.until && j.until < Date.now()) Object.assign(j, { status: "success", until: undefined });
      for (const x of pipes.filter((x) => x.auto)) {
        const next = x.jobs.find((j) => j.status !== "success");
        if (next?.status === "created")
          for (const j of x.jobs.filter((j) => j.stage === next.stage))
            Object.assign(
              j,
              /deploy/.test(j.stage) ? { status: "manual" } : { status: "running", until: Date.now() + fake.jobTime },
            );
        x.status = x.jobs.some((j) => j.status === "running")
          ? "running"
          : (["failed", "manual"].find((s) => x.jobs.some((j) => j.status === s)) ?? "success");
      }
      if (d[2] === "pipelines" && !d[3]) {
        const ref = u.searchParams.get("ref");
        const seen = new Set();
        return page(
          [...pipes]
            .sort((a, b) => b.id - a.id)
            .filter((x) => !ref || x.ref === ref || x.mr === ref)
            .filter((x) => u.searchParams.get("scope") !== "branches" || !x.mr)
            .filter((x) => u.searchParams.get("scope") !== "branches" || (!seen.has(x.ref) && seen.add(x.ref)))
            .map(({ jobs, title, mr, auto, ...x }) => ({
              ...x,
              sha: shaOf(x as Pipeline),
              updated_at: x.updated_at ?? JSON.stringify(jobs.map((j) => [j.id, j.status])),
              created_at: born,
              source: x.source ?? "push",
              web_url: `${web}/pipelines/${x.id}`,
            })),
        );
      }
      if (d[4] === "jobs" || d[4] === "bridges") {
        const pipe = pipes.find((x) => x.id === Number(d[3]));
        if (!pipe) return send(404, { message: "404 Not found" });
        return page(
          pipe.jobs
            .filter((j) => !!j.bridge === (d[4] === "bridges"))
            .map(({ bridge, ...j }) => ({
              ...j,
              allow_failure: !!j.allow_failure,
              commit: { title: pipe.title ?? "Правка" },
              created_at: born,
              web_url: `${web}/jobs/${j.id}`,
            })),
        );
      }
      const pipe = pipes.find((x) => x.jobs.some((j) => j.id === Number(d[3])));
      const job = pipe?.jobs.find((j) => j.id === Number(d[3]));
      if (!pipe || !job || req.method !== "POST") return send(404, { message: "404 Not found" });
      if (fake.denyJobs) return send(403, { message: "403 Forbidden" });
      const go = { status: "running", until: Date.now() + fake.jobTime, started_at: new Date().toISOString() };
      if (d[4] === "play") {
        if (job.status !== "manual") return send(400, { message: "Unplayable Job" });
        Object.assign(job, go);
        return reply(200, job);
      }
      if (!["success", "failed", "canceled"].includes(job.status))
        return send(403, { message: "403 Forbidden - Job is not retryable" });
      const id = Math.max(...fake.projects.flatMap((x) => x.pipelines ?? []).flatMap((x) => x.jobs.map((j) => j.id))) + 1;
      pipe.jobs.push({ ...job, id, ...go });
      return reply(201, { id });
    }
    const m = p.match(/^\/(groups|projects)\/(\d+)\/variables(?:\/(.+))?$/);
    const place = m && fake[m[1] as "groups" | "projects"].find((x) => x.id === Number(m[2]));
    if (!m || !place) return send(404, { message: "404 Not Found" });
    if (place.deny === "read" || (place.deny === "write" && req.method !== "GET")) return send(403, { message: "403 Forbidden" });
    if (fake.readOnly && req.method !== "GET")
      return send(403, {
        error: "insufficient_scope",
        error_description: "The request requires higher privileges than provided by the access token.",
      });
    if (req.method === "GET" && !m[3]) return page(place.vars);
    const out = (v: Row) => ({ ...v, value: v.hidden ? null : v.value });
    if (fake.free && m[1] === "groups") delete body.environment_scope;
    const invalid = (v: Row, self?: Row) =>
      place.vars.some((o) => o !== self && o.key === v.key && o.environment_scope === v.environment_scope)
        ? { key: [`(${v.key}) has already been taken`] }
        : v.masked && !(v.raw ? /^\S{8,}$/ : /^[\w+=/@:.~-]{8,}$/).test(v.value!)
          ? { value: ["is invalid"] }
          : null;
    if (req.method === "POST") {
      const { masked_and_hidden, ...rest } = body;
      const v = row(body.key, body.value, { ...rest, ...(masked_and_hidden && { masked: true, hidden: true }) });
      const bad = fake.failPost(v) ? { base: ["отказ"] } : invalid(v);
      if (bad) return send(400, { message: bad });
      place.vars.push(v);
      return reply(201, out(v));
    }
    const scope = u.searchParams.get("filter[environment_scope]");
    const found = place.vars.filter(
      (v) => v.key === decodeURIComponent(m[3]) && (scope === null || v.environment_scope === scope),
    );
    // так делает настоящий GitLab: PUT группы без точного совпадения меняет первую с тем же ключом
    if (!found.length && req.method === "PUT" && m[1] === "groups")
      found.push(...place.vars.filter((v) => v.key === decodeURIComponent(m[3])).slice(0, 1));
    if (!found.length) return send(404, { message: "404 Variable Not Found" });
    if (found.length > 1) return send(409, { message: "There are multiple variables with provided parameters." });
    if (req.method === "DELETE") {
      place.vars.splice(place.vars.indexOf(found[0]), 1);
      return reply(204);
    }
    const next = { ...found[0], ...body };
    const bad = invalid(next, found[0]);
    if (bad) return send(400, { message: bad });
    Object.assign(found[0], next);
    reply(200, out(found[0]));
  });
  // fetch отказывается ходить на некоторые порты до 10080
  do {
    if (server.listening) await new Promise((ok) => server.close(ok));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  } while ((server.address() as any).port <= 10080);
  fake.url = `http://127.0.0.1:${(server.address() as any).port}`;
  fake.close = () => {
    server.closeAllConnections();
    server.close();
  };
  return fake;
}
