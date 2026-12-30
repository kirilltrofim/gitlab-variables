// Обе версии сервера получают одинаковые случайные данные и должны сделать одно и то же.
// Другие случаи: SEED=5 RUNS=1000
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { parseEnv } from "node:util";
import * as node from "../../server/deploy.ts";
import { apply } from "../../server/apply.ts";
import { loadAll, makeClient } from "../../server/gitlab.ts";
import { start } from "../../server/index.ts";
import type { Item, Variable } from "../../server/types.ts";
import { hits } from "../../server/usage.ts";
import { fakeGitLab, row, type Pipeline } from "../fake-gitlab.ts";
import * as rust from "./bridge.ts";

// Node сортирует по языку системы, а программа всегда по-русски: сравниваем при русском
const { localeCompare } = String.prototype;
String.prototype.localeCompare = function (this: string, x: string, lang?: any, options?: any) {
  return localeCompare.call(this, x, lang ?? "ru", options);
};

const SEED = Number(process.env.SEED) || 1,
  RUNS = Number(process.env.RUNS) || 150;
const open: { close: () => void }[] = [];
after(() => open.forEach((x) => x.close()));

function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)];
  return { next, pick, chance: (p: number) => next() < p, many: <T,>(n: number, f: () => T) => Array.from({ length: Math.floor(next() * (n + 1)) }, f) };
}

const PLACES = ["g", "g/s", "g/s/p", "g/s/q", "g/r"];
const VALUES = ["true", "", "value-one", "value-two", "value-three", "с пробелом и кириллицей"];
const ENVS = ["*", "dev", "production"];
const KEYS = ["K", "K_OLD", "H"];

test("применение: одинаковые итоги, запросы и состояние GitLab", async () => {
  let writes = 0,
    failed = 0;
  for (let n = 0; n < RUNS; n++) {
    const seed = SEED * 100_000 + n;
    const world = async () => {
      const r = random(seed);
      const vars = () => {
        const seen = new Map<string, ReturnType<typeof row>>();
        r.many(5, () => {
          const hidden = r.chance(0.2);
          const v = row(r.pick(KEYS), hidden ? r.pick(VALUES.slice(2, 5)) : r.pick(VALUES), {
            environment_scope: r.pick(ENVS),
            hidden,
            masked: hidden,
            protected: r.chance(0.1),
          });
          seen.set(v.key + v.environment_scope, v);
        });
        return [...seen.values()];
      };
      const f = await fakeGitLab({
        groups: [0, 1].map((i) => ({ id: i + 1, path: PLACES[i], vars: vars() })),
        projects: [2, 3, 4].map((i) => ({ id: i + 1, path: PLACES[i], vars: vars() })),
      });
      f.free = r.chance(0.2);
      return { f, r };
    };
    const side = async (impl: { makeClient: any; loadAll: any; apply: any }) => {
      const { f, r } = await world();
      const c = impl.makeClient({ url: f.url, token: "test-token" });
      const s = await impl.loadAll(c);
      const vars: Variable[] = s.vars;
      const items: Item[] = [];
      const taken = new Set<string>();
      r.many(6, () => {
        const before = r.chance(0.7) && vars.length ? r.pick(vars) : null;
        const id = before && before.e + before.key + before.env;
        if (id && taken.has(id)) return;
        if (id) taken.add(id);
        const base: Variable = before ?? {
          ...{ e: r.pick(PLACES), key: r.pick(KEYS), value: r.pick(VALUES), env: r.pick(ENVS) },
          ...{ mask: false, prot: false, hidden: false, type: "env_var", raw: true, desc: "" },
        };
        const hide = !base.hidden && base.value.length > 8 && r.chance(0.15);
        const after: Variable | null =
          before && r.chance(0.3)
            ? null
            : {
                ...base,
                value: r.chance(0.6) ? r.pick(VALUES) : base.value,
                env: r.chance(0.3) ? r.pick(ENVS) : base.env,
                key: r.chance(0.15) ? r.pick(KEYS) : base.key,
                desc: r.pick(["", "описание"]),
                ...(hide && { hidden: true, mask: true }),
              };
        const need =
          before && !after && r.chance(0.6)
            ? vars
                .filter((v) => v.key === before.key && before.e.startsWith(v.e + "/"))
                .map(({ e, key, env, value, prot, hidden, type, raw }) => ({ e, key, env, value, prot, hidden, type, raw }))
            : undefined;
        items.push({ before, after, ...(need && { need }) });
      });
      // пока человек правил, в GitLab что-то поменялось
      if (r.chance(0.2)) for (const p of f.projects) if (p.vars[0] && r.chance(0.5)) p.vars[0].value = "someone-else";
      if (r.chance(0.2)) f.find(r.pick(PLACES)).deny = "write";
      const bad = r.chance(0.25) ? r.pick(VALUES) : null;
      f.failPost = (v) => v.value === bad;
      const lost = r.chance(0.2) ? r.pick(["POST", "PUT", "DELETE"]) : null;
      f.drop = (method) => method === lost;
      const out = await impl.apply(c, s.entities, items);
      const state = [...f.groups, ...f.projects].map((p) => [p.path, p.vars]);
      // места обрабатываются параллельно, поэтому порядок запросов сравниваем внутри каждого места
      const calls: Record<string, unknown[]> = {};
      for (const { method, path, body } of f.calls) (calls[path.match(/(groups|projects)\/\d+/)![0]] ??= []).push([method, path, body]);
      f.close();
      const clean = (x: unknown) => JSON.parse(JSON.stringify(x).replaceAll(f.url, "http://gitlab").replace(/ \((ECONN\w+|UND_\w+|TypeError|[^()]*connection[^()]*)\)/g, " (обрыв)"));
      writes += f.calls.length;
      failed += out.results.filter((x: any) => !x.ok).length;
      return clean({ start: s, items, results: out.results, fresh: out.fresh, state, calls });
    };
    const [a, b] = await Promise.all([side({ makeClient, loadAll, apply }), side(rust as any)]);
    assert.deepEqual(b, a, `SEED=${SEED}, случай ${n}`);
  }
  assert.ok(writes > RUNS && failed > RUNS / 4, `случаи слишком простые: ${writes}, ${failed}`);
});

test("задачи деплоя: одинаковый порядок, готовность и причины", () => {
  const r = random(SEED);
  const names = ["build", "test", "deploy", "deploy-prod", "stopReview", "Деплой", "pre-deploy", "smoke"];
  const states = ["success", "failed", "canceled", "manual", "scheduled", "created", "skipped", "running", "pending"];
  const is = node.matcher();
  for (let n = 0; n < 40; n++) {
    let id = 1;
    const rows = r.many(12, () => ({
      id: id++,
      name: r.pick(names),
      stage: r.pick(["a", "b", "deploy", "prod"]),
      status: r.pick(states),
      allow_failure: r.chance(0.2),
      bridge: r.chance(0.1),
      ...(r.chance(0.5) && { started_at: "2026-01-01T00:00:00Z" }),
      created_at: "2025-01-01T00:00:00Z",
    }));
    assert.deepEqual(rust.deployJobs(rows, Object.assign(() => true, { custom: "" }) as any), node.deployJobs(rows, is));
  }
});

test("правила деплоя, поиск, сортировка и .env совпадают", () => {
  for (const custom of ["^(release|rollout-prod)$", "^(?!.*test).*prod", "\\bвыкат", "(?<=to-)prod$", "[\\w-]+-LIVE"])
    for (const name of ["release", "Rollout-Prod", "test-prod", "to-prod", "Выкат", "eu-live"])
      assert.equal(rust.matcher(custom)({ name, stage: "" }), node.matcher(custom)({ name, stage: "" }), `${custom} ${name}`);
  const data = "KEY\nMY_KEY KEY\n" + "я".repeat(300) + " $KEY " + "x".repeat(300) + "\nKEYS\n\tKEY=1\r\n";
  const rows = [{ path: "б/a b.yml", ref: "m", startline: 3, data }, { filename: "a/я.cs", data }, { path: "A/x", ref: "v/1", data }];
  assert.deepEqual(rust.hits(rows, "KEY", "http://g/p"), hits(rows, "KEY", "http://g/p"));
  const r = random(SEED);
  const words = Array.from({ length: 400 }, () => r.many(8, () => r.pick([..."abABzZ019-_/.яЯаёе "])).join(""));
  assert.deepEqual(rust.sorted(words), [...words].sort((a, b) => a.localeCompare(b, "ru")));
  const env = "# T=0\nT=1\n export U = 'a # b' # c\nV=\"x\"\nW=a b # c\nX=\nT=2\nY=^(a|b)$\r\nZ=`q`\n";
  for (const k of [..."TUVWXYZ"]) assert.equal(rust.getEnv(env, k), parseEnv(env)[k] ?? "", k);
});

test("сервер: одинаковые ответы на одну последовательность запросов", async () => {
  const side = async (run: any) => {
    const jobs = (id: number, deploy: string) =>
      ["build", "test", "deploy"].map((name, i) => ({ id: id * 10 + i, name, stage: name, status: i === 2 ? deploy : "success" }));
    const pipe = (id: number, ref: string, deploy: string): Pipeline => ({ id, ref, status: "success", updated_at: "u" + id, jobs: jobs(id, deploy) });
    const f = await fakeGitLab({
      groups: [{ id: 1, path: "g", vars: [row("K", "group")] }],
      projects: [
        {
          ...{ id: 2, path: "g/p", vars: [row("K", "v"), row("H", "hidden-value", { hidden: true, masked: true })] },
          pipelines: [pipe(1, "master", "manual"), pipe(2, "develop", "success"), pipe(3, "feature/x", "failed")],
          files: { "a.yml": "x: $K\nK_2" },
        },
        { id: 3, path: "g/closed", vars: [], deny: "read" },
      ],
    });
    open.push(f);
    let login = { url: f.url, token: "test-token" };
    const s = await run(async () => login, 0, 50, async (v: any) => void (login = { url: v.GITLAB_URL ?? login.url, token: v.GITLAB_TOKEN }));
    open.push(s);
    const at = `http://127.0.0.1:${s.address().port}`;
    const seen: unknown[] = [];
    const ask = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const r = await fetch(at + path, {
        ...(body !== undefined && { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }),
        headers: { "Content-Type": "application/json", Origin: at, ...headers },
      });
      const text = await r.text();
      const kind = r.headers.get("content-type");
      const parts = kind?.includes("ndjson") ? text.trim().split("\n").map((x) => JSON.parse(x)) : kind?.includes("json") ? JSON.parse(text) : text;
      const names = ["cache-control", "content-security-policy", "x-content-type-options", "referrer-policy", "content-type"];
      seen.push([path, r.status, parts, names.map((n) => r.headers.get(n))]);
      return parts;
    };
    const ready = async () => {
      while ((await (await fetch(at + "/api/state")).json()).status === "loading") await new Promise((ok) => setTimeout(ok, 5));
      return ask("/api/state");
    };
    const { vars } = await ready();
    const v = vars.find((x: any) => x.e === "g/p" && x.key === "K");
    for (const file of ["/", "/app.js", "/app.css", "/context.js", "/generate.js", "/нет", "/api/нет"]) await ask(file);
    for (const [path, body] of [
      ["/api/нет", {}],
      ["/api/state", {}],
      ["/api/apply", {}],
      ["/api/apply", "{"],
      ["/api/apply", { items: [{ before: v }] }],
      ["/api/apply", { items: [{ before: v, after: { ...v, e: "g" } }] }],
      ["/api/apply", { items: [{ before: v, after: { ...v, type: "x" } }] }],
      ["/api/apply", { items: [{ before: v, after: null, need: null }] }],
      ["/api/apply", { items: [] }],
      ["/api/apply", { note: "замена", items: [{ before: v, after: { ...v, value: "new" } }] }],
      ["/api/usage", { key: "K", projects: ["g/p", "g/closed"] }],
      ["/api/usage", { key: "K-", projects: [] }],
      ["/api/deploy/load", {}],
      ["/api/deploy/load", { services: null }],
      ["/api/deploy/status", { services: ["g/p"] }],
      ["/api/deploy/tips", { branches: [{ service: "g/p", ref: "master" }, { service: "g/p", ref: "нет" }] }],
      ["/api/deploy/tips", {}],
      ["/api/deploy/run", { jobs: [{ service: "g/p", job: 12, status: "manual", newest: 1.5 }] }],
      ["/api/deploy/run", { jobs: [{ service: "g/p", job: 12, status: "manual", newest: 1 }, { service: "нет", job: 1, status: "x", newest: 1 }] }],
      ["/api/deploy/build", { builds: [] }],
      ["/api/deploy/build", { builds: [{ service: "g/p", ref: "develop", newest: 2, sha: "aaaaaaa2".padEnd(40, "0"), jobs: ["deploy"] }] }],
      ["/api/deploy/cancel", { service: "g/p", ref: "develop" }],
      ["/api/deploy/cancel", {}],
      ["/api/deploy/нет", {}],
      ["/api/cert", { cn: "", days: 1 }],
      ["/api/cert", { cn: "a", dns: ["b c"], days: 1, key: "ec" }],
      ["/api/cert", { cn: "a", dns: [], days: "0", key: "ec" }],
      ["/api/cert", { cn: "a", dns: [], days: 5, key: "dsa" }],
      ["/api/login", { url: "x", token: "y" }],
      ["/api/login", { url: f.url, token: "a b" }],
      ["/api/login", { url: f.url, token: "wrong" }],
      ["/api/refresh", {}],
    ] as const)
      await ask(path, body);
    await ready();
    await ask("/api/refresh", {}, { Origin: "http://evil.test" });
    await ask("/api/refresh", {}, { "Content-Type": "text/plain" });
    await ask("/api/logout", {});
    await ask("/api/state");
    await ask("/api/login", { url: f.url, token: "test-token" });
    await ready();
    const text = JSON.stringify(seen).replaceAll(f.url, "http://gitlab").replaceAll(f.url.slice(7), "gitlab");
    return JSON.parse(text.replace(/"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '"время"').replace(/"seen":\d+/g, '"seen":0'));
  };
  const [a, b] = await Promise.all([side(start), side(rust.start)]);
  assert.equal(a.length, b.length);
  a.forEach((x: any, i: number) => assert.deepEqual(b[i], x, x[0]));
});
