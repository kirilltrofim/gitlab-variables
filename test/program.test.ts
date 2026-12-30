// Программа целиком, как её запускает npm start. Работает копия без .env: настоящий файл тест не трогает.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { fakeGitLab } from "./fake-gitlab.ts";

test("запуск: в терминале ссылка с ключом, токен пишется в закрытый от других .env", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), "vault-"));
  const f = await fakeGitLab({ groups: [], projects: [] });
  const free = createServer().listen(0, "127.0.0.1");
  await new Promise((ok) => free.once("listening", ok));
  const { port } = free.address() as { port: number };
  await new Promise((ok) => free.close(ok));
  for (const x of ["server", "web", "package.json"]) await cp(join(root, x), join(dir, x), { recursive: true });
  await symlink(join(root, "node_modules"), join(dir, "node_modules"), "junction");
  await writeFile(join(dir, ".env"), `PORT=${port}\n`, { mode: 0o644 });
  const { GITLAB_URL, GITLAB_TOKEN, PORT, ...env } = process.env;
  const child = spawn(process.execPath, [join(dir, "server/index.ts")], { env, stdio: ["ignore", "pipe", "inherit"] });
  try {
    const line = await new Promise<string>((ok, no) => {
      createInterface(child.stdout).once("line", ok);
      child.once("exit", () => no(new Error("программа не запустилась")));
    });
    const base = `http://127.0.0.1:${port}`;
    const link = line.match(/http:\S+/)![0];
    assert.match(link, new RegExp(`^${base}/open/[0-9a-f]{64}$`));
    assert.equal((await fetch(base + "/api/state")).status, 403);
    const cookie = (await fetch(link, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0];
    assert.equal((await fetch(base + "/", { headers: { Cookie: cookie } })).status, 200);
    const r = await fetch(base + "/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base, Cookie: cookie },
      body: JSON.stringify({ url: f.url, token: "test-token" }),
    });
    assert.equal(r.status, 202);
    assert.equal(await readFile(join(dir, ".env"), "utf8"), `PORT=${port}\nGITLAB_URL=${f.url}\nGITLAB_TOKEN=test-token\n`);
    // в Windows таких прав нет
    if (process.platform !== "win32") assert.equal((await stat(join(dir, ".env"))).mode & 0o777, 0o600);
  } finally {
    child.removeAllListeners("exit");
    const gone = new Promise((ok) => child.once("exit", ok));
    child.kill();
    await gone;
    f.close();
    // ссылку на node_modules убираем первой, чтобы удаление не пошло внутрь
    await rm(join(dir, "node_modules"), { force: true, recursive: false }).catch(() => rm(join(dir, "node_modules")));
    await rm(dir, { recursive: true, force: true });
  }
});
