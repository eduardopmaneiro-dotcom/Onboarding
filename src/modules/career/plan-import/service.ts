/**
 * Importação dos Planos de Carreira (bandas, faixas por unidade e trilhas) e relatório de aderência.
 *  1. Envio: o .zip com os exemplares (ou os .html) é lido e consolidado; fica em preparação.
 *  2. Correspondências: cada cargo do plano → cargo do catálogo; cada unidade do plano → unidade.
 *     Sugeridas pelo nome e confirmadas pelo RH. Cargo do catálogo que recebe duas bandas fica bloqueado.
 *  3. Aderência: salário vigente × faixa, por colaborador, com agregados e custo para levar ao piso.
 *  4. Aplicar (Admin, com data de vigência): nível e família dos cargos, faixas na tabela salarial por
 *     unidade e trilhas em RASCUNHO. Salário de colaborador nunca é alterado. Trilha VIGENTE não é tocada.
 */
import { createHash } from "node:crypto";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import type { CareerLevel, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { recordAudit } from "@/lib/audit";
import { dateKey, localToDate, todayKey } from "@/lib/datetime";
import { assertCan, type CurrentUser } from "@/lib/session";
import { NotFoundError, ValidationError } from "@/modules/shared/errors";
import { employeeScopeWhere } from "@/modules/people/scope";
import { resolveBase } from "@/modules/compensation/calc";
import { plain, suggestPosition } from "@/modules/integrations/solides/ats-rules";
import { consolidatePlans, parsePlanHtml, PLAN_BANDS, type ConsolidatedPlan, type ParsedPlanDoc, type PlanTitle } from "./parse";
import { ADHERENCE_LABEL, ANNUAL_FACTOR, classifyEmployee, summarize, type AdherenceRow } from "./adherence";

const MAX_UPLOAD = 15 * 1024 * 1024;
const MAX_ENTRY = 2 * 1024 * 1024;
const MAX_ENTRIES = 300;
const ACTIVE = ["EM_ONBOARDING", "ATIVO", "PERIODO_ESTENDIDO", "AFASTADO"] as const;

export type PlanDecisions = { positions: Record<string, string>; units: Record<string, string> };
const emptyDecisions = (): PlanDecisions => ({ positions: {}, units: {} });

// ───────────────────────── leitura ─────────────────────────

/** Lê .zip (só os .html de dentro) ou .html avulsos. Arquivos que não são exemplar de plano são ignorados com aviso. */
export async function readPlanFiles(files: Array<{ name: string; data: Buffer }>): Promise<{ docs: ParsedPlanDoc[]; ignored: string[] }> {
  const htmls: Array<{ name: string; html: string }> = [];
  const ignored: string[] = [];
  let docx = 0;
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      let zip: JSZip;
      try { zip = await JSZip.loadAsync(f.data); } catch { throw new ValidationError(`${f.name} não é um .zip válido`); }
      const entries = Object.values(zip.files).filter((e) => !e.dir);
      if (entries.length > MAX_ENTRIES) throw new ValidationError(`O .zip tem arquivos demais (${entries.length})`);
      for (const e of entries) {
        const base = e.name.split("/").pop() ?? e.name;
        if (e.name.includes("__MACOSX") || base.startsWith(".")) continue;
        if (/\.docx$/i.test(base)) { docx++; continue; } // mesmo texto do .html
        if (!/\.html?$/i.test(base)) { ignored.push(base); continue; }
        const buf = await e.async("nodebuffer");
        if (buf.length > MAX_ENTRY) { ignored.push(`${base} (maior que 2 MB)`); continue; }
        htmls.push({ name: base, html: buf.toString("utf8") });
      }
    } else if (/\.html?$/i.test(f.name)) {
      if (f.data.length > MAX_ENTRY) { ignored.push(`${f.name} (maior que 2 MB)`); continue; }
      htmls.push({ name: f.name, html: f.data.toString("utf8") });
    } else if (/\.docx$/i.test(f.name)) docx++;
    else ignored.push(f.name);
  }
  if (docx) ignored.unshift(`${docx} arquivo(s) .docx (o texto é o mesmo dos .html)`);
  const docs: ParsedPlanDoc[] = [];
  const seen = new Set<string>();
  for (const h of htmls) {
    if (!/class="deg"/.test(h.html)) { ignored.push(`${h.name} (não é um exemplar do plano de carreira)`); continue; }
    const d = parsePlanHtml(h.name, h.html);
    const k = `${d.unit}|${d.area}`;
    if (seen.has(k)) { ignored.push(`${h.name} (exemplar repetido de ${d.area} — ${d.unit})`); continue; }
    seen.add(k);
    docs.push(d);
  }
  if (!docs.length) throw new ValidationError("Nenhum exemplar do Plano de Carreira encontrado. Envie o .zip com os arquivos .html dos planos por área.");
  return { docs, ignored };
}

async function catalog() {
  const [units, positions] = await Promise.all([
    prisma.unit.findMany({ where: { active: true }, select: { id: true, name: true, code: true }, orderBy: { name: "asc" } }),
    prisma.position.findMany({ where: { active: true, mergedIntoId: null }, select: { id: true, title: true, aliases: true, level: true, levelConfirmed: true, careerTrack: { select: { name: true } } }, orderBy: { title: "asc" } }),
  ]);
  return { units, positions };
}
type Catalog = Awaited<ReturnType<typeof catalog>>;

/** "Garçom / Garçonete" também tenta "Garçom"; "Confeiteiro (especialista)" também tenta "Confeiteiro". */
function suggestFor(title: string, positions: Catalog["positions"]) {
  const tries = [title, title.split(/\s*\/\s*/)[0], title.replace(/\s*\((especialista)\)\s*/i, " ").trim()];
  for (const t of [...new Set(tries)]) { const hit = suggestPosition(t, positions); if (hit) return hit; }
  return "";
}

export async function suggestPlanDecisions(plan: ConsolidatedPlan, cat?: Catalog): Promise<PlanDecisions> {
  const c = cat ?? (await catalog());
  const d = emptyDecisions();
  const prev = await prisma.careerPlanImport.findFirst({ where: { status: "APLICADO" }, orderBy: { appliedAt: "desc" }, select: { decisions: true } });
  const pd = { ...emptyDecisions(), ...((prev?.decisions as PlanDecisions | null) ?? {}) };
  for (const u of plan.units) {
    const prevId = pd.units[u.name];
    d.units[u.name] = (prevId && c.units.some((x) => x.id === prevId) ? prevId : "") || c.units.find((x) => plain(x.name) === plain(u.name) || plain(x.code) === plain(u.name))?.id || "";
  }
  for (const t of plan.titles) {
    if (t.future) continue;
    const prevId = pd.positions[t.title];
    d.positions[t.title] = (prevId && c.positions.some((x) => x.id === prevId) ? prevId : "") || suggestFor(t.title, c.positions);
  }
  return d;
}

export async function uploadCareerPlan(user: CurrentUser, files: File[]) {
  assertCan(user, "carreira.planos");
  const list = files.filter((f) => f && f.size > 0);
  if (!list.length) throw new ValidationError("Selecione o .zip com os planos de carreira (ou os arquivos .html)");
  const total = list.reduce((s, f) => s + f.size, 0);
  if (total > MAX_UPLOAD) throw new ValidationError("Arquivos acima de 15 MB");
  const bufs = await Promise.all(list.map(async (f) => ({ name: f.name.slice(0, 200), data: Buffer.from(await f.arrayBuffer()) })));
  const { docs, ignored } = await readPlanFiles(bufs);
  const plan = consolidatePlans(docs);
  if (ignored.length) plan.warnings.push(`Arquivos ignorados: ${ignored.slice(0, 30).join(", ")}${ignored.length > 30 ? "…" : ""}`);
  const sha = createHash("sha256");
  for (const b of bufs) sha.update(b.data);
  const sha256 = sha.digest("hex");
  const fileName = bufs.length === 1 ? bufs[0].name : `${bufs.length} arquivos`;
  const row = await prisma.careerPlanImport.create({
    data: { fileName, sha256, plan: plan as unknown as Prisma.InputJsonValue, decisions: (await suggestPlanDecisions(plan)) as unknown as Prisma.InputJsonValue, createdById: user.id },
  });
  await recordAudit({ entityType: "CareerPlanImport", entityId: row.id, action: "CREATE", actorId: user.id, actorRole: user.role, newValue: { fileName, sha256, exemplares: docs.length, unidades: plan.units.length, areas: plan.areas.length, cargos: plan.titles.length, conflitos: plan.conflicts.length } });
  return row;
}

// ───────────────────────── correspondências ─────────────────────────

export type PositionMapping = {
  positionId: string;
  title: string;
  titles: PlanTitle[];
  /** bandas diferentes para o mesmo cargo do catálogo — bloqueia a aplicação deste cargo */
  conflict: string | null;
};

export function mappingOf(plan: ConsolidatedPlan, d: PlanDecisions, positions: Array<{ id: string; title: string }>) {
  const byPos = new Map<string, PlanTitle[]>();
  for (const t of plan.titles) {
    const id = d.positions[t.title];
    if (!id || t.future) continue;
    byPos.set(id, [...(byPos.get(id) ?? []), t]);
  }
  const mappings: PositionMapping[] = [...byPos.entries()].map(([positionId, titles]) => {
    const bands = [...new Set(titles.map((t) => t.band))];
    const nets = new Set(titles.map((t) => (t.network ? `${t.network.min}-${t.network.max}` : "unidade")));
    const conflict = bands.length > 1
      ? `Recebe bandas diferentes: ${titles.map((t) => `${t.title} (${t.band})`).join(", ")}`
      : nets.size > 1 ? `Mistura posição de rede e de unidade: ${titles.map((t) => t.title).join(", ")}` : null;
    return { positionId, title: positions.find((p) => p.id === positionId)?.title ?? "(cargo removido)", titles, conflict };
  });
  return { byPos, mappings: mappings.sort((a, b) => a.title.localeCompare(b.title)) };
}

async function load(id: string) {
  const b = await prisma.careerPlanImport.findUnique({ where: { id } });
  if (!b) throw new NotFoundError("Importação do plano não encontrada");
  return { batch: b, plan: b.plan as unknown as ConsolidatedPlan, decisions: { ...emptyDecisions(), ...((b.decisions as PlanDecisions | null) ?? {}) } };
}

export async function saveCareerPlanDecisions(user: CurrentUser, id: string, patch: Partial<PlanDecisions>) {
  assertCan(user, "carreira.planos");
  const { batch, decisions } = await load(id);
  if (batch.status !== "CARREGADO") throw new ValidationError("Esta importação já foi encerrada");
  const next: PlanDecisions = { positions: { ...decisions.positions, ...patch.positions }, units: { ...decisions.units, ...patch.units } };
  await prisma.careerPlanImport.update({ where: { id }, data: { decisions: next as unknown as Prisma.InputJsonValue } });
}

export async function discardCareerPlan(user: CurrentUser, id: string) {
  assertCan(user, "carreira.planos");
  const r = await prisma.careerPlanImport.updateMany({ where: { id, status: "CARREGADO" }, data: { status: "DESCARTADO" } });
  if (!r.count) throw new ValidationError("Importação já encerrada");
  await recordAudit({ entityType: "CareerPlanImport", entityId: id, action: "DELETE", actorId: user.id, actorRole: user.role });
}

export async function listCareerPlans(user: CurrentUser) {
  assertCan(user, "carreira.planos");
  return prisma.careerPlanImport.findMany({ orderBy: { createdAt: "desc" }, take: 20, select: { id: true, fileName: true, status: true, createdAt: true, appliedAt: true, effectiveFrom: true, summary: true } });
}

// ───────────────────────── aderência ─────────────────────────

async function chargeLookup() {
  const rates = await prisma.chargeRate.findMany({ where: { active: true }, include: { units: true } });
  return (unitId: string, contractType: string) => {
    const pcts = rates.map((r) => {
      const unit = r.units.find((u) => u.unitId === unitId);
      if (unit) return Number(unit.ratePct);
      if (contractType === "APRENDIZ" && r.apprenticeRatePct !== null) return Number(r.apprenticeRatePct);
      return r.ratePct === null ? null : Number(r.ratePct);
    }).filter((x): x is number => x !== null);
    return pcts.length ? Math.round(pcts.reduce((s, x) => s + x, 0) * 10000) / 10000 : null;
  };
}

/** Relatório de aderência no escopo de quem consulta (RH de unidade: só a unidade). Leitura apenas. */
export async function adherenceReport(user: CurrentUser, id: string, at = todayKey()) {
  assertCan(user, "carreira.planos");
  assertCan(user, "remuneracao.view");
  const { batch, plan, decisions } = await load(id);
  const cat = await catalog();
  const { byPos } = mappingOf(plan, decisions, cat.positions);
  const unitBands = new Map<string, { planUnit: string; category: string | null; bands: ConsolidatedPlan["units"][number]["bands"] }>();
  for (const u of plan.units) { const uid = decisions.units[u.name]; if (uid) unitBands.set(uid, { planUnit: u.name, category: u.category, bands: u.bands }); }
  const chargePct = await chargeLookup();

  const emps = await prisma.employee.findMany({
    where: { status: { in: [...ACTIVE] }, ...employeeScopeWhere(user) },
    select: { id: true, fullName: true, internalId: true, contractType: true, weeklyHours: true, baseSalary: true, positionId: true, position: { select: { title: true } }, department: { select: { name: true, unitId: true, unit: { select: { name: true } } } }, salaries: { select: { amount: true, effectiveFrom: true } } },
    orderBy: { fullName: "asc" },
  });
  const rows: AdherenceRow[] = emps.map((e) => classifyEmployee({
    id: e.id, name: e.fullName, internalId: e.internalId, unitId: e.department.unitId, unitName: e.department.unit.name, department: e.department.name,
    positionId: e.positionId, positionTitle: e.position.title, contractType: e.contractType, weeklyHours: e.weeklyHours,
    salary: resolveBase(e.baseSalary === null ? null : Number(e.baseSalary), e.salaries.map((s) => ({ amount: Number(s.amount), effectiveFrom: dateKey(s.effectiveFrom) })), at),
  }, { unitBands, titlesByPosition: byPos, chargePct }));

  // cargos do catálogo ocupados hoje que não têm faixa no plano (ex.: áreas que o plano não cobre)
  const uncovered = new Map<string, { title: string; employees: number }>();
  for (const r of rows.filter((x) => x.status === "SEM_FAIXA" && !byPos.has(x.positionId))) {
    const u = uncovered.get(r.positionId) ?? { title: r.positionTitle, employees: 0 };
    u.employees++;
    uncovered.set(r.positionId, u);
  }
  return {
    batch, plan, at, rows,
    total: summarize(rows, () => "Total")[0] ?? null,
    byUnit: summarize(rows, (r) => r.unitName),
    byArea: summarize(rows.filter((r) => r.area), (r) => r.area!),
    byBand: summarize(rows.filter((r) => r.band), (r) => r.band!),
    uncovered: [...uncovered.entries()].map(([positionId, v]) => ({ positionId, ...v })).sort((a, b) => b.employees - a.employees),
  };
}

export async function getCareerPlan(user: CurrentUser, id: string) {
  assertCan(user, "carreira.planos");
  const { batch, plan, decisions } = await load(id);
  const cat = await catalog();
  const { mappings } = mappingOf(plan, decisions, cat.positions);
  return { batch, plan, decisions, catalog: cat, mappings };
}

export async function adherenceWorkbook(user: CurrentUser, id: string) {
  const r = await adherenceReport(user, id);
  const wb = new ExcelJS.Workbook();
  wb.creator = "Riale RH";
  const info = wb.addWorksheet("Leia-me");
  info.addRows([
    ["Aderência do quadro ao Plano de Carreira"],
    [`Arquivo: ${r.batch.fileName} · posição em ${r.at} · gerado por ${user.name}`],
    ["Salário: salário-base vigente (última alteração registrada ou salário de admissão). Nada foi alterado na folha."],
    [`Custo anual = diferença mensal × ${ANNUAL_FACTOR.toFixed(2)} (12 salários + 13º + ⅓ de férias); estágio × 12. Encargos: alíquotas cadastradas da unidade; em branco quando não há alíquota.`],
    ["PJ não é comparado com faixa CLT. Jornada parcial não é ajustada — linhas sinalizadas para conferência."],
    ["Documento com dados salariais individuais — uso restrito (LGPD). Não encaminhar fora do RH/diretoria."],
  ]);
  info.getColumn(1).width = 140;
  const ws = wb.addWorksheet("Colaboradores");
  ws.columns = [
    { header: "Matrícula", key: "internalId", width: 12 }, { header: "Colaborador", key: "name", width: 34 }, { header: "Unidade", key: "unitName", width: 14 },
    { header: "Departamento", key: "department", width: 22 }, { header: "Cargo", key: "positionTitle", width: 30 }, { header: "Contrato", key: "contractType", width: 11 },
    { header: "Jornada (h)", key: "weeklyHours", width: 10 }, { header: "Cargo no plano", key: "planTitle", width: 30 }, { header: "Área do plano", key: "area", width: 26 },
    { header: "Banda", key: "band", width: 7 }, { header: "Piso", key: "min", width: 11 }, { header: "Teto", key: "max", width: 11 }, { header: "Salário-base", key: "salary", width: 12 },
    { header: "Situação", key: "statusLabel", width: 22 }, { header: "Penetração na faixa (%)", key: "penetration", width: 12 }, { header: "Falta p/ piso (mês)", key: "gapMonthly", width: 14 },
    { header: "Falta p/ piso (ano)", key: "gapAnnual", width: 14 }, { header: "Falta p/ piso (ano, c/ encargos)", key: "gapAnnualWithCharges", width: 18 }, { header: "Acima do teto (mês)", key: "excessMonthly", width: 14 },
    { header: "Motivo / observações", key: "notes", width: 70 },
  ];
  for (const x of r.rows) ws.addRow({ ...x, statusLabel: ADHERENCE_LABEL[x.status], notes: [x.reason, ...x.flags].filter(Boolean).join(" · ") });
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  const money = ["min", "max", "salary", "gapMonthly", "gapAnnual", "gapAnnualWithCharges", "excessMonthly"];
  for (const k of money) ws.getColumn(k).numFmt = '"R$" #,##0.00';
  for (const [name, groups] of [["Por unidade", r.byUnit], ["Por área", r.byArea], ["Por banda", r.byBand]] as const) {
    const g = wb.addWorksheet(name);
    g.addRow([name.replace("Por ", ""), "Pessoas", "Abaixo", "Dentro", "Acima", "Sem faixa", "Sem salário", "PJ", "Falta p/ piso (mês)", "Falta p/ piso (ano)", "Falta p/ piso (ano, c/ encargos)", "Acima do teto (mês)"]).font = { bold: true };
    for (const x of groups) g.addRow([x.key, x.total, x.counts.ABAIXO, x.counts.DENTRO, x.counts.ACIMA, x.counts.SEM_FAIXA, x.counts.SEM_SALARIO, x.counts.FORA_ESCOPO, x.gapMonthly, x.gapAnnual, x.gapAnnualWithCharges, x.excessMonthly]);
    g.columns.forEach((c, i) => { c.width = i === 0 ? 30 : 14; if (i >= 8) c.numFmt = '"R$" #,##0.00'; });
  }
  await recordAudit({ entityType: "CareerPlanImport", entityId: id, action: "UPDATE", actorId: user.id, actorRole: user.role, newValue: { kind: "exportacao_aderencia", linhas: r.rows.length } });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ───────────────────────── aplicar ─────────────────────────

export type ApplyOptions = { effectiveFrom: string; levels: boolean; salaries: boolean; paths: boolean };

export async function applyCareerPlan(user: CurrentUser, id: string, o: ApplyOptions) {
  assertCan(user, "carreira.planos.aplicar");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.effectiveFrom)) throw new ValidationError("Informe a data de vigência", { effectiveFrom: ["Data obrigatória"] });
  if (!o.levels && !o.salaries && !o.paths) throw new ValidationError("Escolha ao menos o que aplicar");
  const { batch, plan, decisions } = await load(id);
  if (batch.status !== "CARREGADO") throw new ValidationError("Esta importação já foi encerrada");
  if (plan.conflicts.length) throw new ValidationError("O plano tem divergências entre exemplares. Corrija os documentos e envie de novo.");
  const cat = await catalog();
  const { mappings } = mappingOf(plan, decisions, cat.positions);
  const ok = mappings.filter((m) => !m.conflict && cat.positions.some((p) => p.id === m.positionId));
  if (!ok.length) throw new ValidationError("Nenhum cargo com correspondência confirmada");
  const units = plan.units.map((u) => ({ ...u, unitId: decisions.units[u.name] })).filter((u) => u.unitId);
  if (o.salaries && !units.length) throw new ValidationError("Confirme a correspondência das unidades");
  const eff = localToDate(o.effectiveFrom);
  const now = new Date();
  const ref = `Plano de Carreira — ${batch.fileName} (${batch.sha256.slice(0, 12)})`;
  const summary = { levels: [] as Array<{ title: string; from: string; to: string }>, families: 0, salaryRows: 0, paths: [] as Array<{ name: string; steps: number; skipped: string[] }>, blocked: mappings.filter((m) => m.conflict).map((m) => `${m.title}: ${m.conflict}`), n0Kept: [] as string[] };

  await prisma.$transaction(async (tx) => {
    const trackId = new Map<string, string>();
    const track = async (name: string) => {
      if (!trackId.has(name)) trackId.set(name, (await tx.careerTrack.upsert({ where: { name }, update: {}, create: { name, description: "Família criada pela importação do Plano de Carreira" } })).id);
      return trackId.get(name)!;
    };
    for (const m of ok) {
      const t = m.titles[0];
      const pos = cat.positions.find((p) => p.id === m.positionId)!;
      if (o.levels) {
        if (t.band === "N0") summary.n0Kept.push(pos.title); // N0 (formação) não é nível de carreira: nível do cargo fica como está
        else {
          const data: Prisma.PositionUpdateInput = { level: t.band as CareerLevel, levelConfirmed: true, careerTrack: { connect: { id: await track(t.area) } } };
          if (pos.level !== t.band || !pos.levelConfirmed) summary.levels.push({ title: pos.title, from: pos.levelConfirmed ? pos.level : "a definir", to: t.band });
          if (pos.careerTrack?.name !== t.area) summary.families++;
          await tx.position.update({ where: { id: pos.id }, data });
        }
      }
      if (o.salaries) {
        for (const u of units) {
          const band = t.network ?? u.bands.find((b) => b.band === t.band);
          if (!band) continue;
          const note = `${ref} — ${t.band}${t.network ? " (posição de rede)" : ` categoria ${u.category ?? "?"}`} — referência = piso`;
          const exists = await tx.positionSalary.findFirst({ where: { positionId: pos.id, unitId: u.unitId, effectiveFrom: eff } });
          const data = { baseSalary: band.min, minSalary: band.min, maxSalary: band.max, note };
          if (exists) await tx.positionSalary.update({ where: { id: exists.id }, data });
          else await tx.positionSalary.create({ data: { ...data, positionId: pos.id, unitId: u.unitId, effectiveFrom: eff, createdById: user.id } });
          summary.salaryRows++;
        }
      }
    }
    if (o.paths) {
      const posOf = new Map<string, string>(ok.map((m) => m.titles.map((t) => [t.title, m.positionId] as const)).flat());
      for (const a of plan.areas) {
        const used = new Set<string>();
        const steps: Prisma.CareerPathStepCreateWithoutPathInput[] = [];
        const skipped: string[] = [];
        for (const s of a.steps.sort((x, y) => PLAN_BANDS.indexOf(x.band) - PLAN_BANDS.indexOf(y.band))) {
          if (s.band === "N0") continue; // formação: porta de entrada com regra própria, não degrau
          const future = Object.values(s.statusByUnit).every((x) => x === "FUTURO");
          const pid = s.titles.map((t) => posOf.get(t)).find((x) => x && !used.has(x));
          if (future || !pid) { skipped.push(`${s.band} ${s.label}${future ? " (ainda não existe)" : " (sem correspondência)"}`); continue; }
          used.add(pid);
          const requirements = [s.education && `Formação: ${s.education}`, s.minTime && `Tempo mínimo: ${s.minTime}`, s.language && `Idioma: ${s.language}`, s.mastery].filter(Boolean) as string[];
          steps.push({ order: steps.length + 1, position: { connect: { id: pid } }, minMonths: steps.length ? s.minMonths : null, requirements, developable: [] });
        }
        if (steps.length < 2) { summary.paths.push({ name: a.name, steps: 0, skipped: [...skipped, "trilha com menos de 2 degraus — não criada"] }); continue; }
        const name = `${a.name} — Plano de Carreira`;
        const draft = await tx.careerPath.findFirst({ where: { name, status: "RASCUNHO" } });
        const data = { familyId: o.levels ? await track(a.name) : null, description: `Trilha importada do Plano de Carreira (vigência ${o.effectiveFrom}). Degraus não criados: ${skipped.join("; ") || "nenhum"}.`, sourceRef: ref };
        if (draft) {
          await tx.careerPathStep.deleteMany({ where: { pathId: draft.id } });
          await tx.careerPath.update({ where: { id: draft.id }, data: { ...data, steps: { create: steps } } });
        } else await tx.careerPath.create({ data: { ...data, name, status: "RASCUNHO", createdById: user.id, steps: { create: steps } } });
        summary.paths.push({ name, steps: steps.length, skipped });
      }
    }
    await tx.careerPlanImport.update({ where: { id }, data: { status: "APLICADO", appliedAt: now, appliedById: user.id, effectiveFrom: eff, summary: summary as unknown as Prisma.InputJsonValue } });
  }, { timeout: 120_000, maxWait: 10_000 });

  await recordAudit({
    entityType: "CareerPlanImport", entityId: id, action: "APPROVE", actorId: user.id, actorRole: user.role,
    newValue: { kind: "aplicacao_plano_carreira", vigencia: o.effectiveFrom, aplicou: { niveis: o.levels, faixas: o.salaries, trilhas: o.paths }, niveisAlterados: summary.levels.length, linhasTabelaSalarial: summary.salaryRows, trilhas: summary.paths.map((p) => `${p.name}: ${p.steps}`), bloqueados: summary.blocked.length },
  });
  return summary;
}
