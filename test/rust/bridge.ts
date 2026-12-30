// Те же функции, что в server/*.ts, но выполняет их сервер на Rust. Тесты разницы не видят.
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { pool } from "../../server/gitlab.ts";

export { pool };
const exe = fileURLToPath(
  new URL("../../src-tauri/target/debug/examples/bridge" + (process.platform === "win32" ? ".exe" : ""), import.meta.url),
);
const fail = (x: { error: string; status: number | null }) =>
  Object.assign(new Error(x.error), x.status === null ? {} : { status: x.status });

const child = spawn(exe, { stdio: ["pipe", "pipe", "inherit"] });
const waiting = new Map<number, { ok: (x: any) => void; no: (e: Error) => void }>();
/** Уведомления есть только у программы, в версии на Node их нет */
type Notify = (title: string, text: string) => void;
const servers = new Map<number, { config: () => Promise<any>; save: (v: any) => Promise<void>; notify?: Notify }>();
/** Процесс не должен держать тест, когда ответа никто не ждёт */
const hold = (on: boolean) => {
  for (const x of [child, child.stdout as any, child.stdin as any]) on ? x.ref() : x.unref();
};
hold(false);
child.on("exit", (code) => {
  for (const { no } of waiting.values()) no(new Error(`Сервер на Rust упал (${code})`));
  waiting.clear();
});
const say = (x: unknown) => child.stdin.write(JSON.stringify(x) + "\n");
createInterface(child.stdout).on("line", async (line) => {
  const x = JSON.parse(line);
  if (x.ask) {
    const s = servers.get(x.server)!;
    return say({ answer: x.ask, value: (await (x.what === "save" ? s.save(x.args) : s.config())) ?? null });
  }
  if (x.event) return servers.get(x.server)!.notify?.(x.event[0], x.event[1]);
  const w = waiting.get(x.id);
  waiting.delete(x.id);
  if (!waiting.size) hold(false);
  if ("error" in x) w?.no(fail(x));
  else w?.ok(x.value);
});
let last = 0;
const rust = (what: string, args: object): Promise<any> =>
  new Promise((ok, no) => {
    hold(true);
    waiting.set(++last, { ok, no });
    say({ id: last, do: what, args });
  });
/** Для функций, которые тесты вызывают без await */
const now = (what: string, args: object): any => {
  const r = spawnSync(exe, { input: JSON.stringify({ id: 1, do: what, args }) + "\n", encoding: "utf8" });
  if (!r.stdout) throw new Error(r.stderr);
  const x = JSON.parse(r.stdout);
  if ("error" in x) throw fail(x);
  return x.value;
};

// Запросы к GitLab идут через fetch этого процесса: тесты считают и задерживают их, подменяя fetch
const proxy = createServer(async (req, res) => {
  const parts: Buffer[] = [];
  for await (const p of req) parts.push(p);
  const { host, connection, "proxy-connection": _, "content-length": __, ...headers } = req.headers;
  try {
    const r = await fetch(req.url!, {
      method: req.method,
      headers: headers as Record<string, string>,
      body: parts.length ? Buffer.concat(parts) : undefined,
      redirect: "manual",
    });
    const body = Buffer.from(await r.arrayBuffer());
    const { "content-encoding": ___, "transfer-encoding": ____, connection: _____, "keep-alive": ______, ...out } = Object.fromEntries(r.headers);
    res.writeHead(r.status, out).end(body);
  } catch {
    req.socket.destroy();
  }
});
await new Promise<void>((ok) => proxy.listen(0, "127.0.0.1", ok));
proxy.unref();
proxy.on("connection", (s) => s.unref());
await rust("proxy", { url: `http://127.0.0.1:${(proxy.address() as any).port}` });

export function makeClient({ url, token }: { url: string; token: string }, limit = 6, timeout = 30_000, patience = 60_000) {
  const client = ++last;
  const made = rust("client", { client, url, token, limit, timeout, patience });
  return {
    client,
    url,
    call: async (method: string, path: string, body?: object) => {
      await made;
      return { data: await rust("call", { client, method, path, body }) };
    },
  };
}
type Client = ReturnType<typeof makeClient>;
export const loadAll = ({ client }: Client) => rust("loadAll", { client });
export const apply = ({ client }: Client, entities: unknown, items: unknown) => rust("apply", { client, entities, items });

type Is = { (job: { name: string; stage: string }): boolean; custom: string };
export function matcher(custom = ""): Is {
  now("matcher", { deploy: custom });
  return Object.assign((j: { name: string; stage: string }) => now("isDeploy", { deploy: custom, name: j.name, stage: j.stage }), {
    custom,
  });
}
export const deployJobs = (rows: unknown, is: Is) => now("deployJobs", { rows, deploy: is.custom });
export const loadDeploys = ({ client }: Client, entities: unknown, is: Is) => rust("loadDeploys", { client, entities, deploy: is.custom });
export const refreshService = async ({ client }: Client, service: object, is: Is, refs?: string[]) =>
  void Object.assign(service, await rust("refreshService", { client, service, deploy: is.custom, refs: refs ?? null }));
export const refreshActive = async ({ client }: Client, service: any, is: Is, skip: (ref: string) => boolean) =>
  void Object.assign(
    service,
    await rust("refreshActive", { client, service, deploy: is.custom, skip: service.branches.map((b: any) => b.ref).filter(skip) }),
  );
export async function runDeploys({ client }: Client, services: object[], list: unknown, is: Is) {
  const r = await rust("runDeploys", { client, services, list, deploy: is.custom });
  services.forEach((s, i) => Object.assign(s, r.services[i]));
  return r.results;
}

export const buildKey = (x: { service: string; ref: string }): string => now("buildKey", x);
export const tipOf = ({ client }: Client, gid: number, ref: string) => rust("tipOf", { client, gid, ref });
export async function runBuilds({ client }: Client, services: unknown, list: unknown, builds: Map<string, object>) {
  const r = await rust("runBuilds", { client, services, list, builds: Object.fromEntries(builds) });
  for (const [k, b] of Object.entries(r.builds)) builds.set(k, b as object);
  return r.results;
}
export async function stepBuild({ client }: Client, build: object, is: Is, may: () => boolean) {
  const r = await rust("stepBuild", { client, build, deploy: is.custom, may: may() });
  Object.assign(build, r.build);
  return r.branch;
}

export const hits = (rows: unknown, key: string, web: string) => now("hits", { rows, key, web });
export const sorted = (list: string[]): string[] => now("sort", { list });
export const parseRequest = (x: unknown) => now("parseRequest", { x });
export const createPfx = (x: unknown) => rust("createPfx", { x });
export const setEnv = (text: string, values: object) => now("setEnv", { text, values });
export const getEnv = (text: string, key: string): string => now("getEnv", { text, key });

/** `key`: ключ страницы, как у окна программы */
export async function start(config: () => Promise<any>, port: number, every = 10_000, save = async (_: any) => {}, key?: string, notify?: Notify) {
  const server = ++last;
  servers.set(server, { config, save, notify });
  const at = await rust("start", { server, port, every, key, notify: !!notify });
  return {
    address: () => ({ port: at }),
    working: (): Promise<boolean> => rust("working", { server }),
    closeAllConnections() {},
    close: () => void rust("close", { server }).catch(() => {}),
  };
}
