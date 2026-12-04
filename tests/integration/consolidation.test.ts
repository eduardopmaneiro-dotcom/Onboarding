/**
 * Fase 8 — integrações e consolidação contra o PostgreSQL real (SEED_DEMO=true).
 * A Sólides é substituída por um servidor HTTP local que valida o contrato da documentação oficial
 * (cabeçalhos, caminhos e corpos). Isso testa o NOSSO cliente — não substitui a homologação com a Sólides.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { prisma } from "../../src/lib/prisma";
import { asUser } from "../../prisma/demo-recruitment";
import { fakeCpf } from "../../prisma/demo-admission";
import { createDirectEmployee, terminateEmployee } from "../../src/modules/people/service";
import { updateSetting } from "../../src/modules/settings/service";
import { enqueue, integrationStatus, linkExisting, processQueue, reconcile, testConnection } from "../../src/modules/integrations/solides/service";
import { solidesExport } from "../../src/modules/integrations/solides/export";
import { duplicates, entityHistory, mergePositions, validation } from "../../src/modules/quality/service";
import { grantPortal, myEmployee, revokePortal } from "../../src/modules/portal/service";
import { setPermission } from "../../src/modules/permissions/service";
import { anonymizeCandidates, retentionCandidates } from "../../src/modules/lgpd/retention";
import { accessReview } from "../../src/modules/lgpd/access";
import { buildExecutive, executiveToPdf, executiveToXlsx } from "../../src/modules/analytics/executive";
import { toPublicError } from "../../src/modules/shared/errors";

const TAG = Date.now().toString(36).toUpperCase().slice(-6);
const SEED = Number(Date.now().toString().slice(-7)) + 500;
const status = (e: unknown) => toPublicError(e).status;
type U = Awaited<ReturnType<typeof asUser>>;
let admin: U, rh: U, gestor: U;
let unitId = "", deptId = "", P1 = "", P2 = "", P3 = "";
const E: Record<string, string> = {};
const calls: Array<{ method: string; path: string; headers: http.IncomingHttpHeaders; body: unknown }> = [];
let server: http.Server;
const saved: Record<string, unknown> = {};
let nextId = 9000;

before(async () => {
  // Sólides simulada: valida o token no formato oficial "Token token=…"
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : null;
      const path = (req.url ?? "").split("?")[0];
      calls.push({ method: req.method!, path, headers: req.headers, body });
      const send = (code: number, data?: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(data === undefined ? "" : JSON.stringify(data)); };
      if (req.headers.authorization !== "Token token=tok-teste") return send(401, { error: "Unauthorized" });
      if (path.startsWith("/externos/") && req.headers["target-system"] !== "riale-rh") return send(422, { error: "Target-System ausente" });
      if (req.method === "GET" && path === "/cargos") return send(200, [{ id: 501, name: `Recepcionista Sol ${TAG}` }]);
      if (req.method === "GET" && path === "/departamentos") return send(200, []);
      if (req.method === "GET" && path === "/colaboradores") return send(200, []);
      if (req.method === "GET" && path.startsWith("/colaboradores/existe/")) return send(404, { error: "Not found" });
      if (req.method === "POST" && path === "/externos/vinculo_externo") return send(204);
      if (req.method === "POST" && path === "/externos/colaboradores/demitir") return send(204);
      if (req.method === "POST" && path.startsWith("/externos/")) return send(201, { id: ++nextId });
      send(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  process.env.SOLIDES_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  delete process.env.SOLIDES_API_TOKEN;

  [admin, rh, gestor] = await Promise.all(["admin@rialehoteis.com.br", "rh@rialehoteis.com.br", "marina.souza@rialehoteis.com.br"].map((e) => asUser(prisma, e)));
  for (const k of ["integracao.solides.envio_automatico", "lgpd.candidate_retention_months"]) saved[k] = (await prisma.setting.findUnique({ where: { key: k } }))?.value;
  unitId = (await prisma.unit.create({ data: { name: `Consolidação ${TAG}`, code: `CON_${TAG}` } })).id;
  deptId = (await prisma.department.create({ data: { name: "Restaurante", unitId } })).id;
  P1 = (await prisma.position.create({ data: { title: `Garçom ${TAG}`, level: "N1", cbo: "513405" } })).id;
  P2 = (await prisma.position.create({ data: { title: `Garçonete ${TAG}`, level: "N1" } })).id;
  P3 = (await prisma.position.create({ data: { title: `Recepcionista Sol ${TAG}`, level: "N2" } })).id;
  E.A = (await createDirectEmployee(rh, { fullName: `Consol A ${TAG}`, cpf: fakeCpf(SEED + 1), email: `consol.a.${TAG.toLowerCase()}@exemplo.com`, internalId: `C${TAG}`, admissionDate: "2025-02-03", positionId: P1, departmentId: deptId, shift: "NOTURNO" })).id;
  E.B = (await createDirectEmployee(rh, { fullName: `Consol B ${TAG}`, cpf: fakeCpf(SEED + 2), admissionDate: "2025-05-05", positionId: P2, departmentId: deptId })).id;
  E.C = (await createDirectEmployee(rh, { fullName: `Consol C ${TAG}`, cpf: fakeCpf(SEED + 3), email: `consol.c.${TAG.toLowerCase()}@exemplo.com`, admissionDate: "2025-06-02", positionId: P3, departmentId: deptId })).id;
});

after(async () => {
  server.close();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) await prisma.setting.deleteMany({ where: { key: k } });
    else await prisma.setting.update({ where: { key: k }, data: { value: v as never } });
  }
  await prisma.integrationJob.updateMany({ where: { status: { in: ["PENDENTE", "FALHOU"] } }, data: { status: "CANCELADO" } });
  delete process.env.SOLIDES_API_TOKEN;
  await prisma.$disconnect();
});

test("Sólides sem credencial: nada é enviado e o status diz o que falta", async () => {
  const s = await integrationStatus(admin);
  assert.equal(s.state, "NAO_CONFIGURADA");
  assert.equal(s.config.tokenHint, null);
  assert.deepEqual(await processQueue(), { processed: 0, skipped: "não configurada" });
  const t = await testConnection(admin);
  assert.equal(t.ok, false);
  assert.match(t.message, /SOLIDES_API_TOKEN/);
  await assert.rejects(integrationStatus(gestor), (e) => status(e) === 403);
  await assert.rejects(testConnection(rh), (e) => status(e) === 403); // só Admin opera a integração
});

test("Sólides: token inválido é detectado no teste de conexão", async () => {
  process.env.SOLIDES_API_TOKEN = "errado";
  const t = await testConnection(admin);
  assert.equal(t.ok, false);
  assert.match(t.message, /401/);
  assert.equal((await integrationStatus(admin)).state, "FALHA");
});

test("Sólides: conexão, envio na ordem (unidade → cargo → departamento → colaborador) e sem reenvio do que não mudou", async () => {
  process.env.SOLIDES_API_TOKEN = "tok-teste";
  assert.equal((await testConnection(admin)).ok, true);
  assert.equal((await integrationStatus(admin)).state, "CONECTADA");
  calls.length = 0;
  await enqueue("COLABORADOR", E.A, admin.id);
  await processQueue(); // descobre e enfileira as dependências
  await processQueue();
  await processQueue();
  const posts = calls.filter((c) => c.method === "POST").map((c) => c.path);
  assert.ok(posts.includes("/externos/unidades") && posts.includes("/externos/cargos") && posts.includes("/externos/departamentos") && posts.includes("/externos/colaboradores"), posts.join(","));
  assert.ok(posts.lastIndexOf("/externos/colaboradores") > posts.indexOf("/externos/departamentos"), "colaborador depois da estrutura");
  const colab = calls.find((c) => c.path === "/externos/colaboradores")!;
  assert.equal(colab.headers["target-system"], "riale-rh");
  const b = colab.body as Record<string, unknown>;
  assert.equal(b.externo_id, E.A);
  assert.equal(b.cpf, fakeCpf(SEED + 1).replace(/\D/g, ""));
  assert.equal(b.workShift, "Noturno");
  assert.equal(b.registration, `C${TAG}`);
  assert.equal(b.salary, undefined, "salário não vai sem autorização");
  const dept = calls.find((c) => c.path === "/externos/departamentos")!;
  assert.equal((dept.body as { name: string }).name, `Restaurante — Consolidação ${TAG}`);
  const link = await prisma.externalLink.findUnique({ where: { system_entityType_entityId: { system: "SOLIDES", entityType: "Employee", entityId: E.A } } });
  assert.ok(link?.externalId);
  // reenvio sem alteração não chama a API
  calls.length = 0;
  await enqueue("COLABORADOR", E.A, admin.id);
  await processQueue();
  assert.equal(calls.filter((c) => c.path === "/externos/colaboradores").length, 0);
});

test("Sólides: pendência de cadastro não é enviada; desligamento \"Outro\" fica bloqueado; pedido de demissão segue o enum oficial", async () => {
  await enqueue("COLABORADOR", E.B, admin.id); // sem e-mail
  await processQueue(); await processQueue(); await processQueue();
  const jb = await prisma.integrationJob.findFirst({ where: { entityId: E.B, operation: "COLABORADOR" }, orderBy: { createdAt: "desc" } });
  assert.equal(jb?.status, "FALHOU");
  assert.match(jb!.lastError!, /e-mail/);

  await updateSetting(admin, "integracao.solides.envio_automatico", "sim");
  await terminateEmployee(rh, E.C, { date: "2026-11-30", type: "OUTRO", reason: "Teste de integração" });
  await processQueue();
  const jc = await prisma.integrationJob.findFirst({ where: { entityId: E.C, operation: "DESLIGAMENTO" } });
  assert.equal(jc?.status, "FALHOU");
  assert.match(jc!.lastError!, /reclassifique/);

  await terminateEmployee(rh, E.A, { date: "2026-11-30", type: "PEDIDO_DEMISSAO", reason: "Mudança de cidade" });
  calls.length = 0;
  await processQueue();
  const dm = calls.find((c) => c.path === "/externos/colaboradores/demitir");
  assert.deepEqual(dm?.body, { externo_id: E.A, dateDismissal: "30/11/2026", formDismissal: "pedido_demissao_funcionario", decisionDismissal: "pediu_saida" });
  await updateSetting(admin, "integracao.solides.envio_automatico", "não");
});

test("Sólides: conciliação somente leitura encontra o cargo existente e o vínculo usa o endpoint oficial", async () => {
  calls.length = 0;
  const r = await reconcile(admin);
  assert.ok(calls.every((c) => c.method === "GET"), "conciliação não grava nada");
  const hit = r.items.find((i) => i.entityType === "Position" && i.entityId === P3);
  assert.equal(hit?.remoteId, "501");
  assert.equal(hit?.how, "nome do cargo");
  await linkExisting(admin, [{ entityType: "Position", entityId: P3, remoteId: "501" }]);
  const v = calls.find((c) => c.path === "/externos/vinculo_externo");
  assert.deepEqual(v?.body, { vinculo_externos: [{ id: 501, tipo: "Cargo", sistema: "riale-rh", externo_id: P3 }] });
  const link = await prisma.externalLink.findUnique({ where: { system_entityType_entityId: { system: "SOLIDES", entityType: "Position", entityId: P3 } } });
  assert.equal(link?.origin, "VINCULADO");
});

test("Exportação estruturada: sete abas, CPF mascarado por padrão, auditada", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await solidesExport(admin, { from: "2025-01-01", to: "2026-12-31", fullCpf: false })) as never);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ["Leia-me", "Unidades", "Departamentos", "Cargos", "Gestores", "Colaboradores", "Admissões", "Desligamentos"]);
  const deslig = wb.getWorksheet("Desligamentos")!;
  const rows = deslig.getSheetValues().filter(Boolean) as unknown[][];
  const rowA = rows.find((r) => r[1] === E.A)!;
  assert.match(String(rowA[3]), /\*/); // CPF mascarado
  assert.equal(rowA[5], "pedido_demissao_funcionario");
  await assert.rejects(solidesExport(rh, { from: "2025-01-01", to: "2026-12-31", fullCpf: true }), (e) => status(e) === 403);
  assert.ok(await prisma.auditLog.findFirst({ where: { entityType: "Integration", action: "EXPORT", actorId: admin.id } }));
});

test("Qualidade: duplicidade Garçom/Garçonete, validação e unificação preservando o histórico", async () => {
  const d = await duplicates(rh);
  const g = d.positions.find((x) => x.items.some((i) => i.id === P1));
  assert.ok(g && g.items.some((i) => i.id === P2));
  const v = await validation(rh);
  assert.ok(v.issues.some((i) => i.id === E.B && /Sem e-mail/.test(i.problem)));
  await assert.rejects(mergePositions(rh, P2, P1, "Mesmo cargo"), (e) => status(e) === 403);
  await assert.rejects(mergePositions(admin, P2, P1, ""), /Justifique/);
  const c = await mergePositions(admin, P2, P1, "Mesmo cargo, grafia no feminino");
  assert.equal(c.employees, 1);
  const [from, to, b] = await Promise.all([prisma.position.findUnique({ where: { id: P2 } }), prisma.position.findUnique({ where: { id: P1 } }), prisma.employee.findUnique({ where: { id: E.B } })]);
  assert.equal(from?.active, false);
  assert.equal(from?.mergedIntoId, P1);
  assert.ok(to?.aliases.includes(`Garçonete ${TAG}`));
  assert.equal(b?.positionId, P1);
  // movimentação de admissão continua apontando para o cargo antigo (histórico imutável)
  assert.equal((await prisma.movementHistory.findFirst({ where: { employeeId: E.B, type: "ADMISSAO" } }))?.toPositionId, P2);
  const h = await entityHistory(admin, "Position", P2);
  assert.ok(h?.some((x) => x.justification === "Mesmo cargo, grafia no feminino"));
  assert.ok(!(await entityHistory(rh, "Position", P2))?.some((x) => x.justification === "Mesmo cargo, grafia no feminino"), "RH não audita ações do Admin");
  assert.equal(await entityHistory(gestor, "Position", P2), null); // gestor não audita
});

test("Portal: concessão com convite, isolamento do perfil e revogação no desligamento", async () => {
  await assert.rejects(grantPortal(gestor, E.B), (e) => status(e) === 403);
  await assert.rejects(grantPortal(rh, E.B), /e-mail/);
  await prisma.employee.update({ where: { id: E.B }, data: { email: `consol.b.${TAG.toLowerCase()}@exemplo.com` } });
  const r = await grantPortal(rh, E.B);
  assert.match(r.link ?? "", /\/redefinir-senha\?token=/);
  const e = await prisma.employee.findUniqueOrThrow({ where: { id: E.B } });
  const u = await prisma.user.findUniqueOrThrow({ where: { id: e.portalUserId! } });
  assert.equal(u.role, "COLABORADOR");
  assert.ok(await prisma.notification.findFirst({ where: { recipientUserId: u.id, template: "portal.convite" } }));
  await assert.rejects(grantPortal(rh, E.B), /já tem acesso/);
  // o colaborador só enxerga o próprio cadastro
  const colab = await asUser(prisma, u.email);
  assert.deepEqual([...colab.permissions], ["portal.view"]);
  const me = await myEmployee(colab);
  assert.equal(me?.id, E.B);
  assert.match(me!.cpf, /\*/);
  // o perfil Colaborador não pode receber permissões da plataforma
  await assert.rejects(setPermission(admin, "COLABORADOR", "users.view", true), /portal do colaborador/);
  await assert.rejects(setPermission(admin, "RH", "portal.view", true), /exclusivo/);
  // desligamento encerra o acesso
  await terminateEmployee(rh, E.B, { date: "2026-12-01", type: "DISPENSA_SEM_JUSTA_CAUSA", reason: "Teste" });
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).active, false);
  assert.equal((await prisma.employee.findUniqueOrThrow({ where: { id: E.B } })).portalUserId, null);
  assert.equal(await revokePortal(null, E.B, "repetição"), false);
});

test("LGPD: anonimização de candidato com retenção vencida, redação do histórico e trava do banco mantida", async () => {
  await updateSetting(admin, "lgpd.candidate_retention_months", "12");
  const cand = await prisma.candidate.create({ data: { fullName: `Retido ${TAG}`, nameNormalized: `retido ${TAG.toLowerCase()}`, email: `retido.${TAG.toLowerCase()}@x.com`, phone: "21988887777", phoneNormalized: "21988887777", notes: "observação pessoal" } });
  const job = await prisma.jobOpening.findFirstOrThrow({ where: { isHistorical: false } });
  const app = await prisma.application.create({ data: { candidateId: cand.id, jobOpeningId: job.id, status: "REPROVADO", externalCheckStatus: "REPROVADO", externalCheckNote: "consta pendência", notes: "parecer" } });
  await prisma.candidateEvent.create({ data: { candidateId: cand.id, applicationId: app.id, type: "RESULTADO_RH", summary: "Resultado do RH (1ª entrevista): Reprovado · comentário sobre a pessoa", details: { x: 1 } } });
  await prisma.$executeRaw`UPDATE "Candidate" SET "updatedAt" = now() - interval '2 years' WHERE id = ${cand.id}`;
  await prisma.$executeRaw`UPDATE "Application" SET "updatedAt" = now() - interval '2 years' WHERE id = ${app.id}`;
  // o evento acabou de ser criado → atividade recente: ainda não vence
  assert.ok(!(await retentionCandidates()).some((c) => c.id === cand.id));
  const later = new Date(Date.now() + 400 * 86400_000);
  assert.ok((await retentionCandidates(later)).some((c) => c.id === cand.id));
  await prisma.$executeRaw`UPDATE "Candidate" SET "retainUntil" = now() - interval '1 day' WHERE id = ${cand.id}`;
  assert.equal(await anonymizeCandidates(admin, [cand.id], "teste"), 1);
  const [c, a, ev] = await Promise.all([prisma.candidate.findUniqueOrThrow({ where: { id: cand.id } }), prisma.application.findUniqueOrThrow({ where: { id: app.id } }), prisma.candidateEvent.findFirstOrThrow({ where: { candidateId: cand.id } })]);
  assert.ok(c.anonymizedAt);
  assert.equal(c.email, null); assert.equal(c.phone, null); assert.equal(c.notes, null);
  assert.match(c.fullName, /^Candidato anonimizado/);
  assert.equal(a.externalCheckNote, null); assert.equal(a.notes, null);
  assert.equal(a.externalCheckStatus, "REPROVADO"); // o número do processo permanece
  assert.equal(ev.summary, "Resultado do RH (1ª entrevista): Reprovado");
  assert.equal(ev.details, null);
  // fora da rotina de redação o histórico continua imutável
  await assert.rejects(prisma.candidateEvent.update({ where: { id: ev.id }, data: { summary: "x" } }), /somente inserção/);
  await assert.rejects(prisma.candidateEvent.delete({ where: { id: ev.id } }), /somente inserção/);
});

test("LGPD: revisão de acessos só para o Admin", async () => {
  await assert.rejects(accessReview(rh), (e) => status(e) === 403);
  const r = await accessReview(admin);
  assert.ok(r.admins >= 1);
  assert.ok(r.matrix.find((m) => m.role === "COLABORADOR")!.perms.length === 0);
});

test("Relatório executivo: oito seções com os cálculos dos módulos; Excel e PDF; gestor sem acesso", async () => {
  const r = await buildExecutive(rh, { gran: "ano", ref: "2026-06-30" });
  assert.deepEqual(r.sections.map((s) => s.key), ["recrutamento", "sla", "produtividade", "turnover", "remuneracao", "beneficios", "pesquisa", "carreira"]);
  assert.ok(r.sections.every((s) => !("omitted" in s)));
  const rem = r.sections.find((s) => s.key === "remuneracao")!;
  assert.ok("blocks" in rem && rem.blocks[0].rows.length === 12, "jan–dez (ano de 2026 até o mês corrente)");
  const x = await executiveToXlsx(r);
  assert.equal(x.subarray(0, 2).toString(), "PK");
  const p = await executiveToPdf(r);
  assert.equal(p.subarray(0, 4).toString(), "%PDF");
  await assert.rejects(buildExecutive(gestor, {}), (e) => status(e) === 403);
  // seção sem permissão fica de fora, com o motivo
  const limited = { ...rh, permissions: new Set([...rh.permissions].filter((c) => c !== "remuneracao.view")) };
  const r2 = await buildExecutive(limited, { secoes: ["remuneracao", "turnover"] });
  assert.ok("omitted" in r2.sections[0]);
  assert.ok(!("omitted" in r2.sections[1]));
});
