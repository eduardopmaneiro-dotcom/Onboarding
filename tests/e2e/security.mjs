/**
 * Fase 8 — teste de segurança das rotas contra o servidor em execução (navegador real).
 *  1. Sem login: toda página protegida leva ao /login; toda API protegida responde 401.
 *  2. Gestor: sem acesso a configurações, remuneração, pesquisa salarial, relatório executivo,
 *     integrações, LGPD, usuários e exportações.
 *  3. Colaborador (portal): qualquer página interna leva ao /portal; nenhuma API interna responde.
 *  4. Cabeçalhos de segurança e cron protegido por segredo.
 * Pré-requisitos: banco com seed demo + `npm run build && npm start`.
 * Uso: BASE_URL=http://localhost:3000 npm run test:e2e:seguranca
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const PASS = "Riale@2026Seguro";
const USERS = { rh: "11144477735", gestor: "16899535009" };
const { chromium } = createRequire(import.meta.url)("playwright");

let failures = 0;
const results = [];
async function step(name, fn) {
  try { await fn(); results.push(`  ✓ ${name}`); } catch (e) { failures++; results.push(`  ✗ ${name}\n      ${String(e?.message ?? e).split("\n").slice(0, 6).join("\n      ")}`); }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

/** Todas as rotas do App Router, com segmentos dinâmicos preenchidos por um id inexistente. */
function routes(dir = "src/app", prefix = "") {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      const seg = name.startsWith("(") ? "" : name.startsWith("[...") ? "/x" : name.startsWith("[") ? "/inexistente" : `/${name}`;
      out.push(...routes(p, prefix + seg));
    } else if (name === "page.tsx") out.push({ kind: "page", path: prefix || "/" });
    else if (name === "route.ts") out.push({ kind: "api", path: prefix });
  }
  return out;
}
const ALL = routes();
const PUBLIC_PAGES = new Set(["/", "/login", "/primeiro-acesso", "/recuperar-senha", "/redefinir-senha", "/acesso-negado", "/trocar-senha"]);
const PUBLIC_API = new Set(["/api/v1/health", "/api/auth/x"]);
const PAGES = ALL.filter((r) => r.kind === "page" && !PUBLIC_PAGES.has(r.path)).map((r) => r.path);
const APIS = ALL.filter((r) => r.kind === "api" && !PUBLIC_API.has(r.path)).map((r) => r.path);

const GESTOR_BLOCKED_PAGES = [
  "/configuracoes", "/configuracoes/usuarios", "/configuracoes/permissoes", "/configuracoes/auditoria", "/configuracoes/integracoes",
  "/configuracoes/lgpd", "/configuracoes/qualidade-dados", "/configuracoes/importar-dados", "/configuracoes/sistema",
  "/remuneracao", "/remuneracao/cargos", "/remuneracao/beneficios", "/remuneracao/ppr", "/remuneracao/parametros",
  "/pesquisa-salarial", "/relatorios/executivo", "/recrutamento/importar", "/recrutamento/importar-vagas", "/admissoes/configuracoes", "/carreira/planos",
];
const GESTOR_BLOCKED_API = ["/api/v1/users", "/api/v1/reports/executivo", "/api/integracoes/solides/exportar"];

async function login(page, cpf) {
  await page.goto(`${BASE}/login`);
  await page.fill("#cpf", cpf);
  await page.fill("#password", PASS);
  await Promise.all([page.waitForLoadState("networkidle"), page.click("button[type=submit]")]);
}
const pathOf = (url) => new URL(url).pathname;
async function landing(page, path) {
  await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => {});
  return pathOf(page.url());
}
async function apiStatus(ctx, path) {
  const r = await ctx.get(`${BASE}${path}`, { maxRedirects: 0, failOnStatusCode: false });
  return { status: r.status(), location: r.headers()["location"] ?? "" };
}

const browser = await chromium.launch();
try {
  console.log(`Rotas encontradas: ${PAGES.length} páginas protegidas, ${APIS.length} APIs protegidas`);

  await step(`Sem login: ${PAGES.length} páginas protegidas levam ao /login`, async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const leaks = [];
    for (const p of PAGES) { const at = await landing(page, p); if (at !== "/login") leaks.push(`${p} → ${at}`); }
    await ctx.close();
    assert(!leaks.length, `páginas acessíveis sem login: ${leaks.join(", ")}`);
  });

  await step(`Sem login: ${APIS.length} APIs protegidas respondem 401 (cron exige segredo)`, async () => {
    const ctx = await browser.newContext();
    const leaks = [];
    for (const p of APIS) {
      const r = await apiStatus(ctx.request, p);
      const ok = r.status === 401 || r.status === 403 || (r.status >= 300 && r.status < 400 && r.location.includes("/login"));
      if (!ok) leaks.push(`${p} → ${r.status}`);
    }
    const post = await ctx.request.post(`${BASE}/api/v1/documents`, { failOnStatusCode: false, maxRedirects: 0, multipart: { ownerType: "Candidate", ownerId: "x" } });
    if (![401, 403].includes(post.status())) leaks.push(`POST /api/v1/documents → ${post.status()}`);
    await ctx.close();
    assert(!leaks.length, `APIs sem bloqueio: ${leaks.join(", ")}`);
  });

  await step("Cabeçalhos de segurança presentes", async () => {
    const r = await fetch(`${BASE}/login`);
    const h = Object.fromEntries(r.headers);
    for (const k of ["x-frame-options", "x-content-type-options", "referrer-policy"]) assert(h[k], `falta o cabeçalho ${k}`);
    assert(!h["x-powered-by"], "x-powered-by exposto");
  });

  await step(`Gestor: ${GESTOR_BLOCKED_PAGES.length} páginas sensíveis negadas e ${GESTOR_BLOCKED_API.length} APIs bloqueadas`, async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, USERS.gestor);
    assert(pathOf(page.url()) !== "/login", "login do gestor falhou");
    const leaks = [];
    for (const p of GESTOR_BLOCKED_PAGES) { const at = await landing(page, p); if (at !== "/acesso-negado") leaks.push(`${p} → ${at}`); }
    for (const p of GESTOR_BLOCKED_API) { const r = await apiStatus(ctx.request, p); if (r.status !== 403) leaks.push(`${p} → ${r.status}`); }
    // o próprio trabalho continua acessível
    for (const p of ["/aprovacoes", "/entrevistas"]) { const at = await landing(page, p); if (at !== p) leaks.push(`${p} deveria abrir → ${at}`); }
    await ctx.close();
    assert(!leaks.length, leaks.join(", "));
  });

  await step(`Colaborador: ${PAGES.length - 1} páginas internas levam ao /portal; APIs internas negadas`, async () => {
    const cpf = execFileSync("npx", ["tsx", "--env-file=.env", "tests/e2e/helpers/portal-user.ts", PASS], { encoding: "utf8" }).trim().split("\n").pop();
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, cpf);
    assert(pathOf(page.url()) === "/portal", `após login o colaborador deveria cair no /portal (caiu em ${pathOf(page.url())})`);
    assert((await page.locator("main").innerText()).trim().length > 50, "portal sem conteúdo");
    const leaks = [];
    for (const p of PAGES.filter((x) => x !== "/portal")) { const at = await landing(page, p); if (at !== "/portal") leaks.push(`${p} → ${at}`); }
    for (const p of APIS.filter((x) => !["/api/v1/me", "/api/cron/tick"].includes(x))) {
      const r = await apiStatus(ctx.request, p);
      if (![401, 403, 404, 405].includes(r.status)) leaks.push(`${p} → ${r.status}`);
    }
    const up = await ctx.request.post(`${BASE}/api/v1/documents`, { failOnStatusCode: false, maxRedirects: 0, multipart: { ownerType: "Candidate", ownerId: "x" } });
    if (![401, 403].includes(up.status())) leaks.push(`POST /api/v1/documents → ${up.status()}`);
    await ctx.close();
    assert(!leaks.length, leaks.join(", "));
  });

  await step("RH: relatório executivo e telas de consolidação abrem; LGPD e integrações (gestão) restritas ao Admin", async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, USERS.rh);
    const bad = [];
    for (const p of ["/relatorios/executivo", "/configuracoes/integracoes", "/configuracoes/qualidade-dados"]) { const at = await landing(page, p); if (at !== p) bad.push(`${p} → ${at}`); }
    if ((await landing(page, "/configuracoes/lgpd")) !== "/acesso-negado") bad.push("/configuracoes/lgpd aberta ao RH");
    const exp = await apiStatus(ctx.request, "/api/integracoes/solides/exportar?de=2026-01-01&ate=2026-12-31");
    if (exp.status !== 403) bad.push(`exportação Sólides pelo RH → ${exp.status}`);
    await ctx.close();
    assert(!bad.length, bad.join(", "));
  });
} finally {
  await browser.close();
}
console.log(`\nTeste de segurança — ${BASE}\n${results.join("\n")}\n`);
process.exit(failures ? 1 : 0);
