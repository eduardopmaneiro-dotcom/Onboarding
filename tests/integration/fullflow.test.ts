/**
 * Fase 8 — teste final do fluxo completo, ponta a ponta, só com os serviços da aplicação:
 * Abertura da vaga → Cadastro do candidato → Agendamento → E-mail ao gestor (SMTP real até um
 * servidor local de teste) → Entrevista → Aprovação do RH → Avaliação do gestor → Pesquisa social →
 * Documentação → Exame → Admissão → Acompanhamento (marco de experiência + portal) → Indicadores.
 * Requer o banco com `npm run db:seed:demo`.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { SMTPServer } from "smtp-server";
import { simpleParser } from "mailparser";
import { prisma } from "../../src/lib/prisma";
import { asUser } from "../../prisma/demo-recruitment";
import { approveAllDocs, fakeCpf } from "../../prisma/demo-admission";
import { addDays, todayKey } from "../../src/lib/datetime";
import { createJob } from "../../src/modules/recruitment/jobs";
import { createCandidate, getCandidate } from "../../src/modules/recruitment/candidates";
import { decideReview, registerResult, scheduleInterviews, setExternalCheck } from "../../src/modules/recruitment/workflow";
import { dateBR, dispatchDueAgendas } from "../../src/modules/email/digests";
import { processOutbox } from "../../src/modules/email/outbox";
import { confirmAdmission, forwardToAdmission, scheduleExam, updateAdmission, updateExam } from "../../src/modules/admission/service";
import { saveClinic } from "../../src/modules/admission/config";
import { recordMilestone } from "../../src/modules/people/service";
import { buildPermanence } from "../../src/modules/people/report";
import { buildReport } from "../../src/modules/analytics/report";
import { buildExecutive } from "../../src/modules/analytics/executive";
import { grantPortal, myEmployee } from "../../src/modules/portal/service";
import { toPublicError } from "../../src/modules/shared/errors";

type Mail = { to: string; subject: string; text: string };
const inbox: Mail[] = [];
let server: SMTPServer;
const TAG = Date.now().toString(36).toUpperCase().slice(-6);
const SEED = Number(Date.now().toString().slice(-7)) + 7;
const today = todayKey();
const status = (e: unknown) => toPublicError(e).status;
const MARINA = "marina.souza@rialehoteis.com.br";
type U = Awaited<ReturnType<typeof asUser>>;
let rh: U, marina: U;

before(async () => {
  server = new SMTPServer({
    authOptional: true, allowInsecureAuth: true, disabledCommands: ["STARTTLS"],
    onAuth: (_a, _s, cb) => cb(null, { user: "riale" }),
    onData(stream, _session, cb) {
      const chunks: Buffer[] = [];
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("end", async () => {
        const m = await simpleParser(Buffer.concat(chunks));
        const addr = (a: unknown) => (Array.isArray(a) ? a : a ? [a] : []).map((x: { text: string }) => x.text).join(", ");
        inbox.push({ to: addr(m.to), subject: m.subject ?? "", text: m.text ?? "" });
        cb();
      });
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.server.address() as { port: number }).port;
  Object.assign(process.env, {
    EMAIL_PROVIDER: "smtp", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(port), SMTP_SECURE: "false",
    SMTP_USER: "rh@rialehoteis.com.br", SMTP_PASSWORD: "teste", EMAIL_FROM: "Recursos Humanos — Riale Hotéis <rh@rialehoteis.com.br>",
  });
  await prisma.setting.upsert({ where: { key: "email.agenda_espera_min" }, update: { value: 3 }, create: { key: "email.agenda_espera_min", value: 3 } });
  await prisma.setting.upsert({ where: { key: "email.ativo_desde" }, update: { value: addDays(today, -1) }, create: { key: "email.ativo_desde", value: addDays(today, -1) } });
  [rh, marina] = await Promise.all([asUser(prisma, "rh@rialehoteis.com.br"), asUser(prisma, MARINA)]);
});
after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await prisma.$disconnect();
});

test("Fluxo completo: vaga → candidato → agenda ao gestor → entrevista → aprovações → pesquisa social → documentos → exame → admissão → acompanhamento → indicadores", async () => {
  const mgr = await prisma.manager.findUniqueOrThrow({ where: { email: MARINA }, include: { department: true } });
  const unitId = mgr.department.unitId;
  const pos = await prisma.position.findUniqueOrThrow({ where: { title: "Recepcionista" } });
  const repBefore = (await buildReport(rh, { gran: "mes", ref: today, unidade: unitId })).counts;
  const permBefore = await buildPermanence(rh, { gran: "mes", ref: today, unidade: unitId });

  // 1. Abertura da vaga
  const job = await createJob(rh, { positionId: pos.id, departmentId: mgr.departmentId, requestingManagerId: mgr.id, headcount: 1, expectedSalary: "2300", schedule: "DOZE_POR_TRINTA_E_SEIS", shift: "NOTURNO", weeklyHours: 36 });
  assert.match(job.code, /^VAG-\d{4}-\d{4}$/);
  assert.equal(job.status, "ABERTA");

  // 2. Cadastro do candidato (com o vínculo à vaga)
  const email = `fluxo.${TAG.toLowerCase()}@exemplo.com.br`;
  const { candidate } = await createCandidate(rh, { fullName: `Fluxo Completo ${TAG}`, phone: `2198${SEED.toString().slice(-7)}`, email, jobOpeningId: job.id, confirmNew: true });

  // 3. Agendamento + 4. e-mail ao gestor (agenda consolidada, entregue por SMTP)
  const D = addDays(today, 1);
  const [iv] = await scheduleInterviews(rh, { jobOpeningId: job.id, candidateIds: [candidate.id], date: D, time: "10:00" });
  await prisma.managerDigest.updateMany({ where: { status: "PENDENTE" }, data: { scheduledFor: new Date(Date.now() - 1000) } });
  await dispatchDueAgendas();
  await processOutbox();
  const agenda = inbox.filter((m) => m.to.includes(MARINA) && m.subject.includes(dateBR(D)));
  assert.ok(agenda.length >= 1, "gestora recebe a agenda da entrevista");
  assert.ok(agenda.some((m) => m.text.includes(`Fluxo Completo ${TAG}`) || m.text.toLowerCase().includes(`fluxo completo ${TAG.toLowerCase()}`)), "agenda cita o candidato");

  // 5. Entrevista + 6. aprovação do RH, com pesquisa social exigida (cargo com acesso a hóspedes/caixa)
  await registerResult(rh, iv.id, { result: "APROVADO", offeredSalary: "2300", expectedSalary: "2400", externalCheck: true });
  const app = await prisma.application.findFirstOrThrow({ where: { candidateId: candidate.id, jobOpeningId: job.id } });
  assert.equal(app.externalCheckStatus, "AGUARDANDO");
  await assert.rejects(forwardToAdmission(rh, app.id), /aprovação em todas as etapas/, "sem gestor e pesquisa social não segue");

  // 7. Avaliação do gestor (pela própria gestora)
  const review = await prisma.managerReview.findFirstOrThrow({ where: { applicationId: app.id } });
  assert.equal(review.managerId, mgr.id);
  await decideReview(marina, review.id, { decision: "APROVADO" });
  await assert.rejects(forwardToAdmission(rh, app.id), /aprovação em todas as etapas/, "pesquisa social ainda pendente");

  // 8. Pesquisa social — a observação não vaza para a linha do tempo que a gestora vê
  await setExternalCheck(rh, app.id, "APROVADO", `Nada consta ${TAG}`);
  const asManager = await getCandidate(marina, candidate.id);
  assert.ok(!JSON.stringify(asManager.events).includes(`Nada consta ${TAG}`), "parecer da pesquisa social não aparece no histórico");
  assert.equal((await prisma.application.findUniqueOrThrow({ where: { id: app.id } })).status, "APROVADO");

  // 9. Documentação
  const adm = await forwardToAdmission(rh, app.id);
  await assert.rejects(confirmAdmission(rh, adm.id), /Faltam/);
  await approveAllDocs(prisma, "rh@rialehoteis.com.br", adm.id);

  // 10. Exame admissional
  const clinic = await saveClinic(rh, { name: `Clínica Fluxo ${TAG}` });
  const ex = await scheduleExam(rh, adm.id, { clinicId: clinic.id, date: addDays(today, -1), time: "08:00" });
  await updateExam(rh, ex.id, { action: "realizado", date: addDays(today, -1) });
  await updateExam(rh, ex.id, { action: "aso", date: today, result: "APTO" });

  // 11. Admissão
  await updateAdmission(rh, adm.id, { admissionDate: today, cpf: fakeCpf(SEED) });
  const emp = await confirmAdmission(rh, adm.id);
  assert.equal(emp.origin, "RECRUTAMENTO");
  assert.equal(emp.applicationId, app.id);
  assert.equal((await prisma.application.findUniqueOrThrow({ where: { id: app.id } })).status, "CONTRATADO");
  assert.equal((await prisma.jobOpening.findUniqueOrThrow({ where: { id: job.id } })).status, "PREENCHIDA");

  // 12. Acompanhamento: marcos da experiência + portal do colaborador
  const ms = await prisma.probationMilestone.findMany({ where: { employeeId: emp.id }, orderBy: { days: "asc" } });
  assert.ok(ms.length >= 2, "marcos de experiência criados");
  await assert.rejects(recordMilestone(marina, ms[0].id, { outcome: "SEGUE" }), (e) => status(e) === 403);
  await recordMilestone(rh, ms[0].id, { outcome: "SEGUE", notes: "Boa adaptação" });
  const empEmail = (await prisma.employee.findUniqueOrThrow({ where: { id: emp.id } })).email;
  if (!empEmail) await prisma.employee.update({ where: { id: emp.id }, data: { email } });
  await grantPortal(rh, emp.id);
  await processOutbox();
  assert.ok(inbox.some((m) => m.to.includes(empEmail ?? email)), "convite do portal entregue por e-mail");
  const { portalUserId } = await prisma.employee.findUniqueOrThrow({ where: { id: emp.id } });
  const portalUser = await prisma.user.findUniqueOrThrow({ where: { id: portalUserId! } });
  assert.equal(portalUser.role, "COLABORADOR");
  const me = await myEmployee(await asUser(prisma, portalUser.email));
  assert.equal(me?.id, emp.id);

  // 13. Indicadores
  const rep = await buildReport(rh, { gran: "mes", ref: today, unidade: unitId });
  assert.equal(rep.counts.contratacoes, repBefore.contratacoes + 1);
  assert.equal(rep.counts.candidatosCadastrados, repBefore.candidatosCadastrados + 1);
  const perm = await buildPermanence(rh, { gran: "mes", ref: today, unidade: unitId });
  assert.equal(perm.admissions, permBefore.admissions + 1);
  const exec = await buildExecutive(rh, { gran: "mes", ref: today, unidade: unitId });
  assert.equal(exec.sections.length, 8);
  assert.ok(exec.sections.every((s) => !("omitted" in s)), "RH vê as 8 seções");

  // trilha de auditoria do processo
  const audited = await prisma.auditLog.count({ where: { OR: [{ entityId: job.id }, { entityId: adm.id }, { entityId: emp.id }] } });
  assert.ok(audited >= 3, "abertura, admissão e colaborador auditados");
});
