/**
 * Retenção e descarte (LGPD art. 15/16). Regras:
 *  - Candidatos não contratados: anonimizados após `lgpd.candidate_retention_months` sem atividade
 *    (ou após o `retainUntil` individual). Mantêm-se os números do processo (datas, status, valores
 *    da negociação) para os indicadores — sem nada que identifique a pessoa.
 *  - Planilha original da carga de dados (folha, CPFs): descartada após `lgpd.carga_retencao_dias`
 *    (0 = só manualmente). Os dados já aplicados ficam nos cadastros, com o acesso de cada módulo.
 *  - Documentos de colaboradores desligados: a plataforma NÃO descarta automaticamente — os prazos
 *    legais variam por documento (trabalhista, previdenciário, saúde ocupacional) e precisam ser
 *    definidos pelo jurídico/DP. Aqui há apenas o inventário para a decisão.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { recordAudit } from "@/lib/audit";
import { assertCan, type CurrentUser } from "@/lib/session";
import { getSetting } from "@/modules/settings/service";
import { ValidationError } from "@/modules/shared/errors";

const OPEN_APP = ["TRIAGEM", "ENTREVISTA", "AVALIACAO", "AGUARDANDO_GESTOR", "PROPOSTA", "APROVADO"] as const;

const monthsAgo = (m: number, now = new Date()) => { const d = new Date(now); d.setMonth(d.getMonth() - m); return d; };

/** Candidatos com retenção vencida (nunca contratados, sem processo em aberto). */
export async function retentionCandidates(now = new Date()) {
  const months = await getSetting("lgpd.candidate_retention_months");
  const cutoff = monthsAgo(months, now);
  const rows = await prisma.candidate.findMany({
    where: {
      anonymizedAt: null,
      hiredEmployeeId: null,
      employments: { none: {} },
      admissions: { none: { status: "EM_ANDAMENTO" } },
      applications: { none: { status: { in: [...OPEN_APP] } } },
      OR: [{ retainUntil: { lt: now } }, { retainUntil: null, updatedAt: { lt: cutoff } }],
    },
    select: {
      id: true, createdAt: true, updatedAt: true, retainUntil: true,
      applications: { select: { updatedAt: true }, orderBy: { updatedAt: "desc" }, take: 1 },
      events: { select: { createdAt: true }, orderBy: { createdAt: "desc" }, take: 1 },
      talentEntries: { select: { updatedAt: true }, orderBy: { updatedAt: "desc" }, take: 1 },
    },
  });
  // última atividade = o mais recente entre cadastro, candidaturas, eventos e banco de talentos
  return rows
    .map((c) => ({ id: c.id, lastActivity: new Date(Math.max(+c.updatedAt, +(c.applications[0]?.updatedAt ?? 0), +(c.events[0]?.createdAt ?? 0), +(c.talentEntries[0]?.updatedAt ?? 0))), retainUntil: c.retainUntil }))
    .filter((c) => (c.retainUntil ? c.retainUntil < now : c.lastActivity < cutoff));
}

async function anonymizeOne(tx: Prisma.TransactionClient, id: string, now: Date) {
  const tag = id.slice(-6).toUpperCase();
  await tx.candidate.update({
    where: { id },
    data: { fullName: `Candidato anonimizado ${tag}`, nameNormalized: "", email: null, phone: null, phoneNormalized: null, notes: null, cpfHash: null, cpfEnc: null, competencies: [], anonymizedAt: now },
  });
  await tx.candidateExperience.deleteMany({ where: { candidateId: id } });
  await tx.talentPoolEntry.updateMany({ where: { candidateId: id }, data: { status: "ARQUIVADO", note: null } });
  const apps = await tx.application.findMany({ where: { candidateId: id }, select: { id: true } });
  const appIds = apps.map((a) => a.id);
  await tx.application.updateMany({ where: { candidateId: id }, data: { notes: null, externalCheckNote: null } });
  await tx.interview.updateMany({ where: { applicationId: { in: appIds } }, data: { notes: null, resultNote: null } });
  await tx.managerReview.updateMany({ where: { applicationId: { in: appIds } }, data: { justification: null } });
  // Histórico (somente-inserção): redação controlada do texto livre — pareceres, observações e nomes digitados
  await tx.$queryRaw`SELECT set_config('riale.lgpd_redaction', 'on', true)`;
  await tx.$executeRaw`UPDATE "CandidateEvent" SET details = NULL,
    summary = CASE WHEN type = 'ADMISSAO' AND summary LIKE 'Admissão cancelada:%' THEN regexp_replace(split_part(summary, ' · ', 1), ' — .*$', '') ELSE split_part(summary, ' · ', 1) END
    WHERE "candidateId" = ${id}`;
  await tx.$queryRaw`SELECT set_config('riale.lgpd_redaction', 'off', true)`;
  const docs = await tx.document.findMany({ where: { ownerType: "Candidate", ownerId: id, deletedAt: null }, select: { id: true } });
  if (docs.length) {
    await tx.documentBlob.deleteMany({ where: { documentId: { in: docs.map((d) => d.id) } } });
    await tx.document.updateMany({ where: { id: { in: docs.map((d) => d.id) } }, data: { deletedAt: now, originalName: "documento descartado" } });
  }
}

export async function anonymizeCandidates(actor: CurrentUser | null, ids: string[], reason: string) {
  const now = new Date();
  const eligible = new Set((await retentionCandidates(now)).map((c) => c.id));
  const todo = ids.filter((id) => eligible.has(id));
  for (const id of todo) {
    await prisma.$transaction((tx) => anonymizeOne(tx, id, now));
    await recordAudit({ entityType: "Candidate", entityId: id, action: "DELETE", actorId: actor?.id ?? null, actorRole: actor?.role ?? null, newValue: { anonymized: true }, justification: reason });
  }
  return todo.length;
}

/** Arquivos originais da carga de dados ainda guardados. */
export async function storedImportFiles() {
  return prisma.document.findMany({ where: { ownerType: "DataImport", deletedAt: null }, select: { id: true, ownerId: true, originalName: true, sizeBytes: true, createdAt: true }, orderBy: { createdAt: "asc" } });
}

export async function discardImportFiles(actor: CurrentUser | null, ids: string[], reason: string) {
  const now = new Date();
  const docs = await prisma.document.findMany({ where: { id: { in: ids }, ownerType: "DataImport", deletedAt: null }, select: { id: true, ownerId: true } });
  for (const d of docs) {
    await prisma.$transaction([
      prisma.documentBlob.deleteMany({ where: { documentId: d.id } }),
      prisma.document.update({ where: { id: d.id }, data: { deletedAt: now } }),
    ]);
    await recordAudit({ entityType: "Document", entityId: d.id, action: "DELETE", actorId: actor?.id ?? null, actorRole: actor?.role ?? null, newValue: { ownerType: "DataImport", importId: d.ownerId, blobDiscarded: true }, justification: reason });
  }
  return docs.length;
}

/** Painel de retenção para o Admin. */
export async function retentionOverview(user: CurrentUser) {
  assertCan(user, "lgpd.manage");
  const [months, auto, cargaDays, due, files, termDocs, anonymized] = await Promise.all([
    getSetting("lgpd.candidate_retention_months"),
    getSetting("lgpd.descarte_automatico"),
    getSetting("lgpd.carga_retencao_dias"),
    retentionCandidates(),
    storedImportFiles(),
    prisma.$queryRaw<Array<{ ownerType: string; n: bigint; oldest: Date | null }>>`
      SELECT d."ownerType", COUNT(*)::bigint AS n, MIN(e."terminationDate") AS oldest
      FROM "Document" d
      JOIN "AdmissionDocument" ad ON d."ownerType" = 'AdmissionDocument' AND ad.id = d."ownerId"
      JOIN "Admission" a ON a.id = ad."admissionId"
      JOIN "Employee" e ON e.id = a."employeeId"
      WHERE d."deletedAt" IS NULL AND e.status = 'DESLIGADO'
      GROUP BY d."ownerType"`,
    prisma.candidate.count({ where: { anonymizedAt: { not: null } } }),
  ]);
  return { months, auto, cargaDays, due, files, termDocs: termDocs.map((r) => ({ ownerType: r.ownerType, n: Number(r.n), oldest: r.oldest })), anonymized };
}

export async function runRetentionNow(user: CurrentUser) {
  assertCan(user, "lgpd.manage");
  const due = await retentionCandidates();
  if (!due.length) throw new ValidationError("Nenhum candidato com retenção vencida");
  return anonymizeCandidates(user, due.map((d) => d.id), "Descarte manual — retenção de candidatos vencida");
}

export async function discardImportFileNow(user: CurrentUser, id: string) {
  assertCan(user, "lgpd.manage");
  const n = await discardImportFiles(user, [id], "Descarte manual da planilha original da carga");
  if (!n) throw new ValidationError("Arquivo já descartado ou inexistente");
}

/** Rotina diária (tick): só age com o descarte automático ligado / prazo de carga configurado. */
export async function runScheduledRetention() {
  const out = { candidates: 0, files: 0 };
  const today = new Date().toISOString().slice(0, 10);
  const last = await prisma.setting.findUnique({ where: { key: "lgpd._ultima_execucao" } }).catch(() => null);
  if (last && last.value === today) return out;
  if (await getSetting("lgpd.descarte_automatico")) {
    const due = await retentionCandidates();
    out.candidates = await anonymizeCandidates(null, due.map((d) => d.id), "Descarte automático — retenção de candidatos vencida");
  }
  const days = await getSetting("lgpd.carga_retencao_dias");
  if (days > 0) {
    const cutoff = new Date(Date.now() - days * 86400_000);
    const files = (await storedImportFiles()).filter((f) => f.createdAt < cutoff);
    out.files = await discardImportFiles(null, files.map((f) => f.id), `Descarte automático — planilha da carga após ${days} dias`);
  }
  await prisma.setting.upsert({ where: { key: "lgpd._ultima_execucao" }, update: { value: today }, create: { key: "lgpd._ultima_execucao", value: today, description: "Controle interno da rotina de retenção" } });
  return out;
}
