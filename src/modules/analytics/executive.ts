/**
 * Relatório executivo consolidado. Não recalcula nada à parte: cada seção chama o mesmo
 * cálculo da tela do módulo (recrutamento/SLA/produtividade, permanência/turnover, remuneração,
 * benefícios, pesquisa salarial e carreira). Seções sem permissão do usuário ficam de fora,
 * com o motivo registrado no próprio relatório.
 */
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { can, assertCan, type CurrentUser } from "@/lib/session";
import { fmtDateTime, todayKey } from "@/lib/datetime";
import { buildReport } from "@/modules/analytics/report";
import { makePeriod, type Granularity } from "@/modules/analytics/periods";
import { buildPermanence } from "@/modules/people/report";
import { competenceReport } from "@/modules/compensation/service";
import { buildSurvey } from "@/modules/compensation/market";
import { careerIndicators } from "@/modules/career/indicators";
import type { Rate } from "@/modules/analytics/metrics";
import type { PermissionCode } from "@/lib/permissions";

export const SECTIONS = {
  recrutamento: { label: "Recrutamento", perm: "relatorios.view" },
  sla: { label: "SLA", perm: "relatorios.view" },
  produtividade: { label: "Produtividade", perm: "relatorios.view" },
  turnover: { label: "Turnover e permanência", perm: "relatorios.view" },
  remuneracao: { label: "Remuneração", perm: "remuneracao.view" },
  beneficios: { label: "Benefícios", perm: "remuneracao.view" },
  pesquisa: { label: "Pesquisa salarial", perm: "pesquisa_salarial.view" },
  carreira: { label: "Desenvolvimento de carreira", perm: "carreira.view" },
} as const satisfies Record<string, { label: string; perm: PermissionCode }>;
export type SectionKey = keyof typeof SECTIONS;

export type ExecQuery = { gran?: string; ref?: string; unidade?: string; secoes?: string[] };

/** Uma linha de tabela: rótulo + valores já formatados ou numéricos. */
type Row = Array<string | number | null>;
export type Block = { title: string; columns: string[]; rows: Row[]; note?: string };
export type Section = { key: SectionKey; label: string; blocks: Block[] } | { key: SectionKey; label: string; omitted: string };

const pct = (r: Rate | null | undefined) => (!r || r.value === null ? "—" : `${(r.value * 100).toFixed(1).replace(".", ",")}%`);
const num = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? null : Math.round(v * 10 ** d) / 10 ** d);
const brl = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));

/** Competências (AAAA-MM) do período, até o mês corrente. */
export function competencesOf(from: string, toExclusive: string, today = todayKey()): string[] {
  const out: string[] = [];
  let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7));
  for (;;) {
    const c = `${y}-${String(m).padStart(2, "0")}`;
    if (`${c}-01` >= toExclusive || `${c}-01` > today) break;
    out.push(c);
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

export async function buildExecutive(user: CurrentUser, q: ExecQuery) {
  assertCan(user, "relatorios.executivo");
  const gran: Granularity = (["mes", "trimestre", "ano"] as const).includes(q.gran as "mes") ? (q.gran as Granularity) : "ano";
  const ref = q.ref && /^\d{4}-\d{2}-\d{2}$/.test(q.ref) ? q.ref : todayKey();
  const period = makePeriod(gran, ref);
  const wanted = (q.secoes?.length ? q.secoes : Object.keys(SECTIONS)).filter((k): k is SectionKey => k in SECTIONS);
  const base = { gran, ref, unidade: q.unidade || undefined };
  const sections: Section[] = [];
  const allowed = (k: SectionKey) => can(user, SECTIONS[k].perm);

  const needRec = wanted.some((k) => ["recrutamento", "sla", "produtividade"].includes(k) && allowed(k));
  const rec = needRec ? await buildReport(user, base) : null;
  let compCache: Array<Awaited<ReturnType<typeof competenceReport>>> | null = null;

  for (const key of wanted) {
    const label = SECTIONS[key].label;
    if (!allowed(key)) { sections.push({ key, label, omitted: "Sem permissão para esta seção" }); continue; }
    if (key === "recrutamento" && rec) {
      const c = rec.counts, cv = rec.conversion;
      sections.push({ key, label, blocks: [
        { title: "Volume", columns: ["Indicador", "Valor"], rows: [["Vagas abertas (agora)", c.vagasAbertasAgora], ["Vagas abertas no período", c.vagasAbertasNoPeriodo], ["Vagas encerradas", c.vagasEncerradas], ["Candidatos cadastrados", c.candidatosCadastrados], ["Entrevistas agendadas", c.entrevistasAgendadas], ["Entrevistas realizadas", c.entrevistasRealizadas], ["Faltas", c.faltas], ["Aprovações do RH", c.aprovacoesRH], ["Aprovações dos gestores", c.aprovacoesGestor], ["Contratações", c.contratacoes]] },
        { title: "Conversão", columns: ["Taxa", "Valor", "Base"], rows: [["Comparecimento", pct(cv.comparecimento), `${cv.comparecimento.num}/${cv.comparecimento.den}`], ["Aprovação do RH", pct(cv.aprovacaoRH), `${cv.aprovacaoRH.num}/${cv.aprovacaoRH.den}`], ["Aprovação do gestor", pct(cv.aprovacaoGestor), `${cv.aprovacaoGestor.num}/${cv.aprovacaoGestor.den}`], ["Contratação", pct(cv.contratacao), `${cv.contratacao.num}/${cv.contratacao.den}`], ["Desistência", pct(cv.desistencia), `${cv.desistencia.num}/${cv.desistencia.den}`]] },
        { title: "Motivos de reprovação (RH)", columns: ["Motivo", "Qtde"], rows: rec.reasons.slice(0, 10).map((r) => [r.label, r.value]) },
      ] });
    } else if (key === "sla" && rec) {
      sections.push({ key, label, blocks: [
        { title: "Prazos por etapa (dias corridos)", columns: ["Etapa", "Responsável", "Medições", "Média", "Mediana", "Máximo", "Dentro da meta", "Em aberto agora", "Em atraso agora"], rows: rec.sla.map((s) => [s.label, s.owner, s.n, num(s.mean), num(s.median), s.max, pct(s.withinTarget), s.openNow.length, s.openLate]) },
        { title: "Tempo de avaliação dos gestores", columns: ["Gestor", "Decisões", "Média (dias)", "Pendentes", "Mais antiga pendente (dias)"], rows: rec.managerTime.map((m) => [m.label, m.n, num(m.mean), m.pending, m.oldestPendingDays]) },
      ] });
    } else if (key === "produtividade" && rec) {
      sections.push({ key, label, blocks: [
        { title: "Entrevistas por recrutadora", columns: ["Recrutadora", "Agendadas", "Realizadas", "Faltas", "Aprovadas pelo RH"], rows: rec.byRecruiter.map((g) => [g.label, g.agendadas, g.realizadas, g.faltas, g.aprovadasRH]) },
        { title: "Contratações por recrutadora", columns: ["Recrutadora", "Contratações"], rows: rec.hiresByRecruiter.map((h) => [h.label, h.value]) },
        { title: "Entrevistas por unidade", columns: ["Unidade", "Agendadas", "Realizadas", "Faltas", "Aprovadas pelo RH"], rows: rec.byUnit.map((g) => [g.label, g.agendadas, g.realizadas, g.faltas, g.aprovadasRH]) },
      ] });
    } else if (key === "turnover") {
      const p = await buildPermanence(user, base);
      const t = p.total;
      sections.push({ key, label, blocks: [
        { title: "Efetivo e movimentação", columns: ["Indicador", "Valor"], rows: [["Efetivo no início", p.headcount.start], ["Efetivo no fim", p.headcount.end], ["Efetivo médio", num(p.headcount.avg)], ["Admissões", p.admissions], ["Desligamentos", p.terminations], ["Turnover (desligamentos ÷ efetivo médio)", t?.turnover === null || !t ? "—" : `${(t.turnover * 100).toFixed(1).replace(".", ",")}%`], ["Rotatividade ((adm.+desl.)/2 ÷ efetivo médio)", t?.rotatividade === null || !t ? "—" : `${(t.rotatividade * 100).toFixed(1).replace(".", ",")}%`], ["Desligamentos na experiência", p.probation.count], ["Tempo de casa dos ativos — mediana (dias)", num(p.active.median, 0)], ["Tempo de casa de quem saiu — mediana (dias)", num(p.leavers.median, 0)]] },
        { title: "Retenção na experiência", columns: ["Marco", "Retenção", "Base"], rows: p.retention.map((r) => [`${r.days} dias`, pct(r.r), `${r.r.num}/${r.r.den}`]) },
        { title: "Turnover por unidade", columns: ["Unidade", "Efetivo médio", "Admissões", "Desligamentos", "Voluntários", "Turnover"], rows: p.byUnit.map((u) => [u.label, num(u.avg), u.admissions, u.terminations, u.voluntary, u.turnover === null ? "—" : `${(u.turnover * 100).toFixed(1).replace(".", ",")}%`]) },
        { title: "Cargos com mais desligamentos", columns: ["Cargo", "Efetivo médio", "Desligamentos", "Turnover"], rows: p.byPosition.slice(0, 10).map((u) => [u.label, num(u.avg), u.terminations, u.turnover === null ? "—" : `${(u.turnover * 100).toFixed(1).replace(".", ",")}%`]) },
      ] });
    } else if (key === "remuneracao" || key === "beneficios") {
      // as duas seções saem do mesmo cálculo mensal (feito uma vez)
      const comps = competencesOf(period.from, period.to);
      if (!compCache) { compCache = []; for (const c of comps) compCache.push(await competenceReport(user, c, { unidade: base.unidade })); }
      const reports = compCache;
      if (key === "remuneracao") {
        sections.push({ key, label, blocks: [
          { title: "Folha por competência", columns: ["Competência", "Colaboradores", "Salário-base", "Adicionais", "Variáveis", "Premiações", "PPR (provisão)", "Benefícios (custo líquido)", "Encargos", "Remuneração total", "Custo total"], rows: reports.map((r) => [r.competence, r.totals.n, r.totals.base, r.totals.adicionais, r.totals.variaveis, r.totals.premiacoes, r.totals.ppr, r.totals.beneficios, r.totals.encargos, r.totals.total, r.totals.custo]), note: reports.some((r) => r.totals.partial) ? "Há colaboradores com cálculo parcial (dados faltantes) — ver a tela de Remuneração." : undefined },
          { title: "Total do período", columns: ["Indicador", "Valor"], rows: [["Remuneração total", brl(reports.reduce((s, r) => s + r.totals.total, 0))], ["Custo total (com encargos e benefícios)", brl(reports.reduce((s, r) => s + r.totals.custo, 0))], ["Competências", comps.length]] },
        ] });
      } else {
        const byBenefit = new Map<string, { enrolled: Set<string>; gross: number; discount: number; net: number }>();
        for (const r of reports) for (const row of r.rows) for (const b of row.benefits) {
          const g = byBenefit.get(b.name) ?? { enrolled: new Set(), gross: 0, discount: 0, net: 0 };
          g.enrolled.add(row.id); g.gross += b.gross ?? 0; g.discount += b.discount ?? 0; g.net += b.net ?? 0;
          byBenefit.set(b.name, g);
        }
        sections.push({ key, label, blocks: [
          { title: "Custo de benefícios no período", columns: ["Benefício", "Beneficiários", "Custo bruto", "Desconto do colaborador", "Custo líquido da empresa"], rows: [...byBenefit.entries()].sort((a, b) => b[1].net - a[1].net).map(([n, g]) => [n, g.enrolled.size, Math.round(g.gross * 100) / 100, Math.round(g.discount * 100) / 100, Math.round(g.net * 100) / 100]) },
        ] });
      }
    } else if (key === "pesquisa") {
      const s = await buildSurvey(user, base);
      sections.push({ key, label, blocks: [
        { title: "Pretensão × oferta (geral)", columns: ["Indicador", "N", "Mediana", "Média"], rows: [["Pretensão salarial", s.overall.expected.n, s.overall.expected.median, s.overall.expected.mean], ["Oferta", s.overall.offered.n, s.overall.offered.median, s.overall.offered.mean], ["Último salário", s.overall.last.n, s.overall.last.median, s.overall.last.mean]] },
        { title: "Por cargo", columns: ["Cargo", "Pretensão (mediana)", "Oferta (mediana)", "Praticado (mediana)", "Tabela", "Mercado — base (mediana)", "Vagas abertas", "Entrevistados por contratação"], rows: s.rows.filter((r) => r.expected.n || r.offered.n || r.practiced.n || r.marketBase.n).map((r) => [r.title, r.expected.median, r.offered.median, r.practiced.median, r.table, r.marketBase.median, r.difficulty.openNow, r.difficulty.interviewedPerHire]) },
        { title: "Motivos de recusa de proposta", columns: ["Motivo", "Qtde"], rows: s.declines.slice(0, 10).map((d) => [d.label, d.value]) },
      ] });
    } else if (key === "carreira") {
      const c = await careerIndicators(user, { gran, ref, unidade: base.unidade });
      sections.push({ key, label, blocks: [
        { title: "Movimentações internas", columns: ["Indicador", "Valor"], rows: [["Promoções", c.promotions.count], ["Taxa de promoção (÷ efetivo médio)", pct(c.promotions.rate)], ["Vagas preenchidas internamente", pct(c.internalFill.rate)], ["Elegíveis à promoção (critérios objetivos)", c.eligibility.counts.ELEGIVEL], ["Falta avaliação", c.eligibility.counts.FALTA_AVALIACAO], ["Nota abaixo do mínimo", c.eligibility.counts.NOTA_ABAIXO], ["Falta tempo no cargo", c.eligibility.counts.FALTA_TEMPO], ["Sem trilha publicada", c.eligibility.counts.SEM_TRILHA], ...c.movements.byType.map((m) => [m.label, m.value] as Row)] },
        { title: "Sucessão (cargos de trilha)", columns: ["Trilha", "Cargo", "Ocupantes", "Prontos", "Em desenvolvimento"], rows: c.successors.map((s) => [s.path, s.title, s.incumbents, s.ready.length, s.developing.length]) },
      ] });
    }
  }
  return { generatedAt: new Date(), period, gran, unitFilter: base.unidade ?? null, sections, user: user.name };
}

export type Executive = Awaited<ReturnType<typeof buildExecutive>>;

// ───────────────────────── Excel ─────────────────────────

const BROWN = "FF5C3D1E", GOLD = "FF8B6340", BEIGE = "FFF5EFE6";

export async function executiveToXlsx(r: Executive): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Plataforma de RH Riale";
  wb.created = r.generatedAt;
  const sub = `${r.period.label} · gerado em ${fmtDateTime(r.generatedAt)} por ${r.user}`;
  const idx = wb.addWorksheet("Sumário", { views: [{ showGridLines: false }] });
  idx.columns = [{ width: 36 }, { width: 70 }];
  idx.addRow(["Relatório executivo de RH — Riale Hotéis"]).font = { bold: true, size: 14, color: { argb: BROWN } };
  idx.addRow([sub]).font = { italic: true, color: { argb: GOLD } };
  idx.addRow([]);
  for (const s of r.sections) idx.addRow([s.label, "omitted" in s ? `não incluída — ${s.omitted}` : `${s.blocks.length} quadro(s)`]);
  for (const s of r.sections) {
    if ("omitted" in s) continue;
    const ws = wb.addWorksheet(s.label.slice(0, 31), { views: [{ showGridLines: false }] });
    ws.addRow([s.label]).font = { bold: true, size: 14, color: { argb: BROWN } };
    ws.addRow([sub]).font = { italic: true, size: 10, color: { argb: GOLD } };
    let width = 2;
    for (const b of s.blocks) {
      ws.addRow([]);
      ws.addRow([b.title]).font = { bold: true, color: { argb: BROWN } };
      const h = ws.addRow(b.columns);
      h.eachCell((c) => { c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BROWN } }; c.alignment = { wrapText: true, vertical: "middle" }; });
      if (!b.rows.length) ws.addRow(["(sem dados no período)"]).font = { italic: true, color: { argb: "FF999999" } };
      for (const row of b.rows) { const x = ws.addRow(row.map((v) => v ?? "—")); x.eachCell((c, i) => { if (i === 1) c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BEIGE } }; }); }
      if (b.note) ws.addRow([b.note]).font = { italic: true, size: 9, color: { argb: GOLD } };
      width = Math.max(width, b.columns.length);
    }
    ws.columns = Array.from({ length: width }, (_, i) => ({ width: i === 0 ? 42 : 16 }));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ───────────────────────── PDF ─────────────────────────

export async function executiveToPdf(r: Executive): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 36 });
  const chunks: Buffer[] = [];
  doc.on("data", (c) => chunks.push(c));
  const done = new Promise<Buffer>((res) => doc.on("end", () => res(Buffer.concat(chunks))));
  const W = doc.page.width - 72;
  const fmt = (v: string | number | null) => (v === null ? "—" : typeof v === "number" ? v.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) : v);
  doc.rect(0, 0, doc.page.width, 70).fill("#5C3D1E");
  doc.fill("#FFFFFF").fontSize(20).text("Relatório executivo de RH", 36, 20);
  doc.fontSize(10).fill("#F5EFE6").text(`Riale Hotéis · ${r.period.label} · gerado em ${fmtDateTime(r.generatedAt)} por ${r.user}`, 36, 46);
  doc.moveDown(2).fill("#2b2118");
  doc.y = 90;
  for (const s of r.sections) {
    if (doc.y > doc.page.height - 120) doc.addPage();
    doc.fontSize(15).fill("#5C3D1E").text(s.label, 36, doc.y + 6);
    if ("omitted" in s) { doc.fontSize(9).fill("#8B6340").text(`Não incluída — ${s.omitted}`); continue; }
    for (const b of s.blocks) {
      if (doc.y > doc.page.height - 100) doc.addPage();
      doc.moveDown(0.4).fontSize(10).fill("#8B6340").text(b.title, 36);
      const n = b.columns.length;
      const first = Math.min(220, W * 0.32), other = (W - first) / Math.max(1, n - 1);
      const colX = (i: number) => 36 + (i === 0 ? 0 : first + (i - 1) * other);
      const colW = (i: number) => (i === 0 ? first : other) - 4;
      const drawRow = (cells: Array<string | number | null>, head = false) => {
        if (doc.y > doc.page.height - 50) doc.addPage();
        const y = doc.y + 2;
        const h = Math.max(...cells.map((c, i) => doc.fontSize(8).heightOfString(String(fmt(c)), { width: colW(i) }))) + 4;
        if (head) doc.rect(36, y - 1, W, h).fill("#5C3D1E");
        cells.forEach((c, i) => doc.fontSize(8).fill(head ? "#FFFFFF" : "#2b2118").text(String(fmt(c)), colX(i) + 2, y + 1, { width: colW(i), align: i === 0 ? "left" : "right" }));
        doc.y = y + h;
        if (!head) doc.moveTo(36, doc.y).lineTo(36 + W, doc.y).strokeColor("#F5EFE6").stroke();
      };
      drawRow(b.columns, true);
      if (!b.rows.length) doc.fontSize(8).fill("#999999").text("(sem dados no período)", 38);
      for (const row of b.rows.slice(0, 40)) drawRow(row);
      if (b.rows.length > 40) doc.fontSize(7).fill("#8B6340").text(`… ${b.rows.length - 40} linha(s) a mais na versão Excel`, 38);
      if (b.note) doc.fontSize(7).fill("#8B6340").text(b.note, 38);
      doc.x = 36;
    }
  }
  doc.end();
  return done;
}
