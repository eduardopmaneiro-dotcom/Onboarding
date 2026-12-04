/**
 * Leitura dos Planos de Carreira por área (HTML gerado pelo RH, um exemplar por unidade × área).
 * Funções puras — nada aqui toca o banco. O que não estiver no documento não é inventado:
 * campo ausente fica vazio e vira aviso.
 *
 * Estrutura esperada do exemplar:
 *  - <p class="sub">Área — Hotel Unidade</p>
 *  - seção 4: tabela das bandas (N0–N7) com a faixa da unidade ("1.880 a 2.298") e a categoria da unidade
 *  - seção 7: a trilha da área (blocos .fam › .deg com banda, cargos, selo, faixa e requisitos)
 *  - seção 8: degraus de outras áreas que aparecem no mapa do colaborador (mesmo formato)
 */

export const PLAN_BANDS = ["N0", "N1", "N2", "N3", "N4", "N5", "N6", "N7"] as const;
export type PlanBandCode = (typeof PLAN_BANDS)[number];

/** Selos do documento: se a posição existe na unidade do exemplar. */
export type StepStatus = "AQUI" | "VAGO" | "FORA" | "REDE" | "FUTURO";
const PILL: Record<string, StepStatus> = { "p-aqui": "AQUI", "p-vago": "VAGO", "p-fora": "FORA", "p-rede": "REDE", "p-fut": "FUTURO" };
export const STEP_STATUS_LABEL: Record<StepStatus, string> = {
  AQUI: "existe nesta unidade", VAGO: "vaga aberta", FORA: "em outra unidade", REDE: "posição de rede", FUTURO: "ainda não existe",
};

export type PlanBand = { band: PlanBandCode; name: string; min: number; max: number };
export type PlanStep = {
  area: string;
  /** true = trilha própria do exemplar (seção 7); false = degrau de outra área no mapa (seção 8) */
  own: boolean;
  band: PlanBandCode;
  label: string;
  titles: string[];
  status: StepStatus | null;
  statusText: string;
  min: number | null;
  max: number | null;
  changes: string;
  mastery: string;
  education: string;
  minTime: string;
  minMonths: number | null;
  language: string;
};
export type ParsedPlanDoc = {
  file: string;
  unit: string;
  area: string;
  category: string | null;
  bands: PlanBand[];
  steps: PlanStep[];
  warnings: string[];
};

// ───────────────────────── utilitários de texto ─────────────────────────

const ENT: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", ordm: "º", ordf: "ª", middot: "·", mdash: "—", ndash: "–" };
export function decode(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}
/** Texto visível de um trecho de HTML (sem tags, entidades resolvidas, espaços normalizados). */
export function text(html: string): string {
  return decode(html.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}
/** "1.880" → 1880; "2.298,50" → 2298.5 */
export function brNumber(s: string): number | null {
  const t = s.replace(/[^\d.,]/g, "");
  if (!t) return null;
  const n = Number(t.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}
/** "R$ 1.880 a R$ 2.298" ou "1.880 a 2.298" → [1880, 2298] */
export function parseRange(s: string): [number, number] | null {
  const m = s.match(/([\d.]+(?:,\d+)?)\s*a\s*(?:R\$\s*)?([\d.]+(?:,\d+)?)/);
  if (!m) return null;
  const a = brNumber(m[1]);
  const b = brNumber(m[2]);
  return a !== null && b !== null && b >= a ? [a, b] : null;
}
/** "12 meses em N1" → 12; "24 meses em gerência…, ou 36…" → 24 (o menor caminho é o primeiro); "—" → null */
export function parseMinMonths(s: string): number | null {
  const m = s.trim().match(/^(\d+)\s+(meses|mês|anos?)\b/i);
  if (!m) return null;
  return /^ano/i.test(m[2]) ? Number(m[1]) * 12 : Number(m[1]);
}

const LEVEL_SUFFIX = /^(jr\.?|júnior|junior|pleno|sênior|senior|sr\.?)$/i;
/**
 * "Auxiliar de Governança · Auxiliar de Serviços Gerais" → 2 cargos.
 * "Supervisor(a) de Andar Jr · Pleno · Sênior" → "… Andar Jr", "… Andar Pleno", "… Andar Sênior".
 * "Especialidade — Marceneiro · Pintor de Manutenção" → "Marceneiro", "Pintor de Manutenção".
 */
export function splitTitles(label: string): string[] {
  const parts = label.replace(/^Especialidade\s*[—–-]\s*/i, "").split(/\s*·\s*/).map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  let base = "";
  for (const p of parts) {
    if (LEVEL_SUFFIX.test(p) && base) { out.push(`${base} ${p}`); continue; }
    out.push(p);
    const words = p.split(" ");
    base = words.length > 1 && LEVEL_SUFFIX.test(words[words.length - 1]) ? words.slice(0, -1).join(" ") : "";
  }
  return [...new Set(out)];
}

/** Trecho entre o título <h2> de uma seção numerada e o da seção seguinte. */
function section(html: string, n: number): string {
  const re = (k: number) => new RegExp(`<h2[^>]*>\\s*<span class="n">\\s*${k}\\.\\s*</span>`, "i");
  const a = html.search(re(n));
  if (a < 0) return "";
  const rest = html.slice(a + 10);
  const b = rest.search(/<h2[^>]*>\s*<span class="n">/i);
  return b < 0 ? html.slice(a) : html.slice(a, a + 10 + b);
}

// ───────────────────────── leitura do exemplar ─────────────────────────

function parseBands(sec4: string, warnings: string[]): PlanBand[] {
  const bands: PlanBand[] = [];
  for (const tr of sec4.match(/<tr>[\s\S]*?<\/tr>/gi) ?? []) {
    const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => text(m[1]));
    if (tds.length < 4) continue;
    const code = tds[0].toUpperCase();
    if (!(PLAN_BANDS as readonly string[]).includes(code)) continue;
    const range = parseRange(tds[tds.length - 1]);
    if (!range) { warnings.push(`Faixa da banda ${code} ilegível: “${tds[tds.length - 1]}”`); continue; }
    bands.push({ band: code as PlanBandCode, name: tds[1], min: range[0], max: range[1] });
  }
  return bands;
}

function field(block: string, label: RegExp): string {
  for (const p of block.match(/<p[^>]*>[\s\S]*?<\/p>/gi) ?? []) {
    const t = text(p);
    const m = t.match(label);
    if (m) return t.slice(m.index! + m[0].length).trim();
  }
  return "";
}
function reqPart(req: string, name: string): string {
  const m = req.match(new RegExp(`${name}:\\s*([^·]*)`, "i"));
  return m ? m[1].trim() : "";
}

function parseSteps(sec: string, own: boolean, warnings: string[]): PlanStep[] {
  const steps: PlanStep[] = [];
  const fams = sec.split(/<div class="fam">/i).slice(1);
  for (const fam of fams) {
    const area = text(fam.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i)?.[1] ?? "");
    for (const deg of fam.split(/<div class="deg">/i).slice(1)) {
      const top = deg.match(/<div class="top">([\s\S]*?)<\/div>/i)?.[1] ?? "";
      const band = text(top.match(/<span class="bn">([\s\S]*?)<\/span>/i)?.[1] ?? "").toUpperCase();
      const label = text(top.match(/<span class="cg">([\s\S]*?)<\/span>/i)?.[1] ?? "");
      if (!(PLAN_BANDS as readonly string[]).includes(band) || !label) { warnings.push(`Degrau ilegível em ${area || "área sem nome"}`); continue; }
      const pill = top.match(/<span class="pill (p-[a-z]+)">([\s\S]*?)<\/span>/i);
      const fx = text(top.match(/<span class="fx">([\s\S]*?)<\/span>/i)?.[1] ?? "");
      const range = parseRange(fx);
      const req = text(deg.match(/<p class="req">([\s\S]*?)<\/p>/i)?.[1] ?? "");
      const minTime = reqPart(req, "Tempo mínimo");
      steps.push({
        area, own, band: band as PlanBandCode, label, titles: splitTitles(label),
        status: pill ? PILL[pill[1]] ?? null : null, statusText: pill ? text(pill[2]) : "",
        min: range?.[0] ?? null, max: range?.[1] ?? null,
        changes: field(deg, /^O que muda:/i), mastery: field(deg, /^O que você precisa dominar:/i),
        education: reqPart(req, "Formação"), minTime: minTime === "—" ? "" : minTime, minMonths: parseMinMonths(minTime), language: reqPart(req, "Idioma"),
      });
    }
  }
  return steps;
}

export function parsePlanHtml(file: string, html: string): ParsedPlanDoc {
  const warnings: string[] = [];
  const sub = text(html.match(/<p class="sub">([\s\S]*?)<\/p>/i)?.[1] ?? "");
  const m = sub.match(/^(.*)\s+[—–-]\s+Hotel\s+(.+)$/i);
  const area = m?.[1].trim() ?? "";
  const unit = m?.[2].trim() ?? "";
  if (!unit) warnings.push("Unidade não identificada no cabeçalho do documento");
  const sec4 = section(html, 4);
  const category = text(sec4).match(/\bcategoria\s+([A-Z])\b/)?.[1] ?? null;
  if (!category) warnings.push("Categoria da unidade não informada na seção 4");
  const bands = parseBands(sec4, warnings);
  if (!bands.length) warnings.push("Tabela de bandas (seção 4) não encontrada");
  const steps = [...parseSteps(section(html, 7), true, warnings), ...parseSteps(section(html, 8), false, warnings)];
  if (!steps.some((s) => s.own)) warnings.push("Trilha da área (seção 7) não encontrada");
  return { file, unit, area, category, bands, steps, warnings };
}

// ───────────────────────── consolidação dos exemplares ─────────────────────────

export type ConsolidatedUnit = { name: string; category: string | null; bands: PlanBand[]; files: string[] };
export type ConsolidatedStep = Omit<PlanStep, "own" | "status" | "statusText" | "min" | "max" | "area"> & {
  /** situação do degrau em cada unidade (unidade → selo) */
  statusByUnit: Record<string, StepStatus | null>;
};
export type ConsolidatedArea = { name: string; steps: ConsolidatedStep[] };
export type PlanTitle = {
  title: string; band: PlanBandCode; area: string; label: string;
  /** degrau previsto sem posição criada em nenhuma unidade */
  future: boolean;
  /** posição de rede: faixa única impressa nos exemplares (vale para todas as unidades) */
  network: { min: number; max: number } | null;
  /** unidades onde o cargo existe hoje (selo "nesta unidade", "vaga aberta" ou "posição de rede") */
  units: string[];
};
export type ConsolidatedPlan = {
  files: string[];
  units: ConsolidatedUnit[];
  areas: ConsolidatedArea[];
  titles: PlanTitle[];
  conflicts: string[];
  warnings: string[];
};

const bandOrder = (b: PlanBandCode) => PLAN_BANDS.indexOf(b);
const fmt = (n: number) => n.toLocaleString("pt-BR");

/**
 * Junta os exemplares: faixas por unidade (com a categoria), trilhas por área (da seção 7 de cada
 * exemplar) e o mapa de cargos → banda. Divergências entre exemplares viram conflito — nada é escolhido sozinho.
 */
export function consolidatePlans(docs: ParsedPlanDoc[]): ConsolidatedPlan {
  const conflicts: string[] = [];
  const warnings = docs.flatMap((d) => d.warnings.map((w) => `${d.file}: ${w}`));
  const files = docs.map((d) => d.file);

  // unidades e faixas
  const units = new Map<string, ConsolidatedUnit>();
  for (const d of docs) {
    if (!d.unit) continue;
    const u = units.get(d.unit) ?? { name: d.unit, category: d.category, bands: d.bands, files: [] };
    u.files.push(d.file);
    if (d.category && u.category && d.category !== u.category) conflicts.push(`${d.unit}: categoria ${u.category} em um exemplar e ${d.category} em ${d.file}`);
    for (const b of d.bands) {
      const cur = u.bands.find((x) => x.band === b.band);
      if (!cur) u.bands = [...u.bands, b];
      else if (cur.min !== b.min || cur.max !== b.max) conflicts.push(`${d.unit}, banda ${b.band}: ${fmt(cur.min)}–${fmt(cur.max)} em um exemplar e ${fmt(b.min)}–${fmt(b.max)} em ${d.file}`);
    }
    units.set(d.unit, u);
  }
  for (const u of units.values()) {
    u.bands = [...u.bands].sort((a, b) => bandOrder(a.band) - bandOrder(b.band));
    const missing = PLAN_BANDS.filter((b) => !u.bands.some((x) => x.band === b));
    if (missing.length) warnings.push(`${u.name}: faixa não informada para ${missing.join(", ")}`);
  }
  // mesma categoria deve ter as mesmas faixas
  const byCat = new Map<string, ConsolidatedUnit>();
  for (const u of units.values()) {
    if (!u.category) continue;
    const ref = byCat.get(u.category);
    if (!ref) { byCat.set(u.category, u); continue; }
    for (const b of u.bands) {
      const r = ref.bands.find((x) => x.band === b.band);
      if (r && (r.min !== b.min || r.max !== b.max)) conflicts.push(`Categoria ${u.category}: ${ref.name} e ${u.name} têm faixas diferentes na banda ${b.band}`);
    }
  }

  // Faixa impressa no degrau: nos cargos que existem na unidade (selo "nesta unidade"/"vaga aberta") deve bater
  // com a tabela da unidade. Degrau de outra unidade mostra a faixa de onde o cargo existe (não é conflito).
  // Posição de rede: a faixa impressa vale para a rede inteira e precisa ser a mesma em todos os exemplares.
  const network = new Map<string, { min: number; max: number; file: string }>();
  for (const d of docs) {
    const u = units.get(d.unit);
    for (const s of d.steps) {
      if (s.min === null || s.max === null) continue;
      if (s.status === "AQUI" || s.status === "VAGO") {
        const b = u?.bands.find((x) => x.band === s.band);
        if (b && (s.min !== b.min || s.max !== b.max)) conflicts.push(`${d.file}: ${s.label} (${s.band}) mostra ${fmt(s.min)}–${fmt(s.max)}, mas a tabela da unidade diz ${fmt(b.min)}–${fmt(b.max)}`);
      } else if (s.status === "REDE") {
        const cur = network.get(s.label);
        if (!cur) network.set(s.label, { min: s.min, max: s.max, file: d.file });
        else if (cur.min !== s.min || cur.max !== s.max) conflicts.push(`${s.label} (posição de rede): ${fmt(cur.min)}–${fmt(cur.max)} em ${cur.file} e ${fmt(s.min)}–${fmt(s.max)} em ${d.file}`);
      }
    }
  }

  // trilhas por área: só a seção 7 de cada exemplar define a trilha; seção 8 completa a situação por unidade
  const areas = new Map<string, Map<string, ConsolidatedStep>>();
  const stepKey = (s: PlanStep) => `${s.band}|${s.label}`;
  for (const own of [true, false]) {
    for (const d of docs) {
      for (const s of d.steps.filter((x) => x.own === own)) {
        let a = areas.get(s.area);
        if (!a) { if (!own) continue; a = new Map(); areas.set(s.area, a); }
        const k = stepKey(s);
        const cur = a.get(k);
        if (!cur) {
          if (!own) continue;
          a.set(k, { band: s.band, label: s.label, titles: s.titles, changes: s.changes, mastery: s.mastery, education: s.education, minTime: s.minTime, minMonths: s.minMonths, language: s.language, statusByUnit: { [d.unit]: s.status } });
          continue;
        }
        if (!(d.unit in cur.statusByUnit) || own) cur.statusByUnit[d.unit] = s.status;
        if (own && (cur.minTime !== s.minTime || cur.education !== s.education || cur.language !== s.language)) {
          conflicts.push(`${s.area}, ${s.label}: requisitos diferentes entre exemplares (${d.file})`);
        }
      }
    }
  }
  // tempo mínimo exigido numa banda da própria trilha que ainda não existe (ninguém consegue cumprir)
  for (const [name, m] of areas) {
    const steps = [...m.values()];
    for (const s of steps) {
      for (const ref of s.minTime.matchAll(/\bem (N\d)\b/g)) {
        const feeders = steps.filter((x) => x.band === ref[1]);
        if (feeders.length && feeders.every((x) => Object.values(x.statusByUnit).every((st) => st === "FUTURO"))) {
          warnings.push(`${name}, ${s.label}: exige “${s.minTime}”, mas a banda ${ref[1]} desta trilha ainda não existe em nenhuma unidade`);
        }
      }
    }
  }
  const areaList: ConsolidatedArea[] = [...areas.entries()].map(([name, m]) => ({ name, steps: [...m.values()].sort((a, b) => bandOrder(a.band) - bandOrder(b.band)) }));

  // mapa cargo → banda
  const titles = new Map<string, PlanTitle>();
  for (const a of areaList) {
    for (const s of a.steps) {
      const future = Object.values(s.statusByUnit).every((x) => x === "FUTURO");
      const present = Object.entries(s.statusByUnit).filter(([, st]) => st === "AQUI" || st === "VAGO" || st === "REDE").map(([u]) => u);
      const isNetwork = Object.values(s.statusByUnit).some((x) => x === "REDE");
      const net = isNetwork ? network.get(s.label) ?? null : null;
      for (const t of s.titles) {
        const cur = titles.get(t);
        if (!cur) titles.set(t, { title: t, band: s.band, area: a.name, label: s.label, future, network: net ? { min: net.min, max: net.max } : null, units: present });
        else if (cur.band !== s.band) conflicts.push(`${t}: banda ${cur.band} em ${cur.area} e ${s.band} em ${a.name}`);
        else cur.units = [...new Set([...cur.units, ...present])];
      }
    }
  }

  return {
    files,
    units: [...units.values()].sort((a, b) => a.name.localeCompare(b.name)),
    areas: areaList.sort((a, b) => a.name.localeCompare(b.name)),
    titles: [...titles.values()].sort((a, b) => bandOrder(a.band) - bandOrder(b.band) || a.title.localeCompare(b.title)),
    conflicts: [...new Set(conflicts)],
    warnings: [...new Set(warnings)],
  };
}
