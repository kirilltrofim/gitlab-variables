// Приложение на выдуманных данных, без настоящего GitLab: npm run demo [число переменных]
import { start } from "../server/index.ts";
import { fakeGitLab, row, type Place } from "./fake-gitlab.ts";

const extra = Number(process.argv[2]) || 0;
let id = 1;
const place = (path: string): Place => ({ id: id++, path, vars: [] });
const groups = ["acme", "acme/backend", "acme/frontend", "acme/data", "partners"].map(place);
const projects = [
  "backend/orders-api",
  "backend/billing-api",
  "backend/users-api",
  "backend/catalog-api",
  "frontend/shop-web",
  "frontend/admin-web",
  "data/etl",
  "data/reports",
].map((p) => place("acme/" + p));
projects.push(place("partners/gateway"));
groups[0].vars.push(row("DOCKER_BUILDKIT", "1"));
projects.forEach((p, i) => {
  p.files = {
    ".gitlab-ci.yml": "variables:\n  DOCKER_BUILDKIT: 1\ndeploy:\n  script:\n    - ./deploy.sh --log $LOG_LEVEL\n",
    ...(i % 2 && { "src/config.ts": 'export const level = process.env.LOG_LEVEL ?? "info";\nexport const db = process.env.DATABASE_URL;\n' }),
  };
});
projects.forEach((p, i) => {
  const n = p.path.split("/").pop()!;
  p.vars.push(
    row("LOG_LEVEL", i % 5 ? "info" : "debug"),
    row("SENTRY_DSN", `https://demo@sentry.acme.test/${i % 4 ? 7 : 2}`, { masked: i < 3, description: "Отправка ошибок" }),
  );
  for (const env of ["staging", "production"])
    p.vars.push(
      row("DATABASE_URL", `postgres://demo@db-${env}/${n}`, {
        environment_scope: env,
        masked: true,
        protected: env === "production",
      }),
    );
});
projects[8].vars.push(
  row("LDAP_PASSWORD", "demo-password", { masked: true, raw: false }),
  row("DEPLOY_TOKEN", "demo-hidden-token", { hidden: true, masked: true }),
);
for (let i = 0; i < extra / 20; i++) {
  const p = place(`load/service-${i}`);
  for (let k = 0; k < 20; k++)
    p.vars.push(
      row(k < 10 ? `SHARED_${k}` : `KEY_${i}_${k}`, `value-${(i * k) % 50}`, {
        environment_scope: k % 3 ? "*" : "production",
      }),
    );
  projects.push(p);
}
let job = 1000,
  pipe = 500;
const stages = (deploy: string, test = "success", names = ["deploy-staging", "deploy-production"]) => [
  { id: job++, name: "build", stage: "build", status: "success" },
  { id: job++, name: "test", stage: "test", status: test },
  ...names.map((name) => ({ id: job++, name, stage: "deploy", status: deploy })),
];
projects.slice(0, 30).forEach((p, i) => {
  p.pipelines = [
    {
      id: pipe++,
      ref: "master",
      status: "manual",
      title: "Релиз 2.4",
      jobs: stages("manual", "success", ["deploy-production"]),
    },
    {
      id: pipe++,
      ref: "develop",
      status: "success",
      title: "Логи запросов",
      jobs: stages("success", "success", ["deploy-staging"]),
    },
    {
      id: pipe++,
      ref: `feature/ACME-${100 + i}-payment-limits`,
      status: "manual",
      title: "Лимиты платежей",
      jobs: stages("manual"),
    },
  ];
  if (i === 1)
    p.pipelines.push({
      id: pipe++,
      ref: "master",
      status: "failed",
      title: "Новый отчёт",
      jobs: stages("skipped", "failed"),
    });
  if (i === 0) p.pipelines[0].jobs.push({ id: job++, name: "smoke", stage: "check", status: "created" });
  if (i === 2) p.pipelines = p.pipelines.slice(0, 1).map((x) => ({ ...x, jobs: x.jobs.slice(0, 2) }));
  if (i === 3) p.deny = "read";
  if (i === 0) p.tips = { develop: { sha: "c0ffee12".padEnd(40, "0"), title: "Повтор запросов" } };
});
const gitlab = await fakeGitLab({ groups, projects });
gitlab.jobTime = 8000;
const port = Number(process.env.PORT) || 4181;
// вход и выход меняют только память: настоящий .env демо не трогает
const login = { url: gitlab.url, token: "test-token" };
await start(async () => login, port, undefined, async (v) => {
  login.url = v.GITLAB_URL ?? login.url;
  login.token = v.GITLAB_TOKEN;
});
console.log(`Демо на тестовых данных: http://127.0.0.1:${port}`);
