/**
 * Vagas exportadas do ATS da Sólides (hr.solides.com) — regras puras de leitura e correspondência.
 * O ATS não tem API pública: a fonte é a planilha exportada pelo RH. Nada aqui inventa valores:
 * o que não tem correspondência segura fica pendente para o RH decidir na tela de importação.
 */
import type { ContractType, JobOpeningStatus, WorkShift } from "@prisma/client";
import { positionKey } from "@/modules/quality/service";

export const ATS_SYSTEM = "SOLIDES_ATS";

export const plain = (s: string | null | undefined) =>
  (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Colunas da exportação (nome normalizado → campo). */
export const ATS_COLUMNS = {
  code: "codigo solides",
  title: "titulo cargo",
  unit: "unidade",
  department: "departamento",
  managers: "gestor responsavel",
  headcount: "quantidade de posicoes",
  status: "status",
  openedAt: "data de abertura",
  salary: "salario previsto",
  shift: "escala turno",
  contract: "tipo de contrato",
  url: "url da vaga",
} as const;
export type AtsField = keyof typeof ATS_COLUMNS;

export type AtsRow = {
  line: number;
  code: string;
  title: string;
  unit: string;
  department: string;
  managers: string[];
  headcount: number | null;
  statusText: string;
  openedAt: string | null; // AAAA-MM-DD
  salaryText: string;
  salary: number | null; // só quando a Sólides traz um valor único
  salaryRange: [number, number] | null;
  shiftText: string;
  contractText: string;
  url: string;
  errors: string[];
};

/** Status do ATS → status da plataforma. Concluída/Cancelada viram histórico (sem candidatos aqui). */
export const ATS_STATUS: Record<string, { status: JobOpeningStatus; historical: boolean; label: string }> = {
  "concluida": { status: "ENCERRADA", historical: true, label: "Encerrada (histórico)" },
  "cancelada": { status: "CANCELADA", historical: true, label: "Cancelada (histórico)" },
  "em andamento": { status: "ABERTA", historical: false, label: "Aberta" },
  "atrasado": { status: "ABERTA", historical: false, label: "Aberta (atrasada na Sólides)" },
  "atrasada": { status: "ABERTA", historical: false, label: "Aberta (atrasada na Sólides)" },
  "congelada": { status: "PAUSADA", historical: false, label: "Pausada" },
  "pausada": { status: "PAUSADA", historical: false, label: "Pausada" },
};

/** Tipo de contrato. Em branco não tem sugestão: o RH escolhe. */
export const ATS_CONTRACT: Record<string, ContractType> = {
  "clt": "CLT", "pj": "PJ", "estagio": "ESTAGIO", "estagiario": "ESTAGIO", "jovem aprendiz": "APRENDIZ", "aprendiz": "APRENDIZ", "temporario": "TEMPORARIO",
};

/** Turno. "Integral" é jornada, não turno — fica sem turno (o texto vai para a descrição). */
export const ATS_SHIFT: Record<string, WorkShift | null> = {
  "manha": "DIURNO", "tarde": "DIURNO", "diurno": "DIURNO", "noite": "NOTURNO", "noturno": "NOTURNO", "madrugada": "NOTURNO", "integral": null,
};

/**
 * Departamento do ATS → nome do departamento na estrutura da plataforma. Só equivalências diretas;
 * Eventos, Marketing, Gerência, Novos Projetos e "Alimentos e bebidas" não têm departamento
 * equivalente e ficam para o RH decidir.
 */
export const ATS_DEPARTMENT: Record<string, string> = {
  "governanca": "Governança",
  "recepcao": "Recepção",
  "hospedagem": "Recepção",
  "restaurante": "A&B — Salão",
  "cozinha": "A&B — Cozinha",
  "manutencao": "Manutenção",
  "rh": "Recursos Humanos",
  "recursos humanos": "Recursos Humanos",
  "reservas": "Reservas e Comercial",
  "comercial": "Reservas e Comercial",
  "controladoria": "Controladoria",
  "ti": "Tecnologia da Informação",
  "tecnologia da informacao": "Tecnologia da Informação",
  "diretoria": "Diretoria",
};

export function parseBrMoney(s: string): number | null {
  const m = s.replace(/\s/g, "").match(/^R?\$?([\d.]+(?:,\d{1,2})?)$/);
  if (!m) return null;
  const n = Number(m[1].replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

export function parseSalary(text: string): { salary: number | null; range: [number, number] | null; error?: string } {
  const t = text.trim();
  if (!t) return { salary: null, range: null };
  const parts = t.split(/\s+at[eé]\s+/i);
  if (parts.length === 2) {
    const a = parseBrMoney(parts[0]), b = parseBrMoney(parts[1]);
    if (a === null || b === null || a > b) return { salary: null, range: null, error: `Salário não reconhecido: "${t}"` };
    return { salary: null, range: [a, b] };
  }
  const v = parseBrMoney(t);
  if (v === null) return { salary: null, range: null, error: `Salário não reconhecido: "${t}"` };
  return { salary: v > 0 ? v : null, range: null };
}

export function parseBrDateCell(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(+v)) return v.toISOString().slice(0, 10);
  const m = String(v ?? "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const cellText = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (typeof v === "object" && v && "text" in v) return String((v as { text: unknown }).text ?? "").trim();
  if (typeof v === "object" && v && "result" in v) return String((v as { result: unknown }).result ?? "").trim();
  if (typeof v === "object" && v && "richText" in v) return ((v as { richText: Array<{ text: string }> }).richText.map((r) => r.text).join("")).trim();
  return String(v).trim();
};

/** Localiza as colunas pelo cabeçalho; devolve as que faltam. */
export function mapHeaders(headers: unknown[]): { index: Partial<Record<AtsField, number>>; missing: AtsField[] } {
  const index: Partial<Record<AtsField, number>> = {};
  headers.forEach((h, i) => {
    const k = plain(cellText(h));
    for (const [f, name] of Object.entries(ATS_COLUMNS) as Array<[AtsField, string]>) if (k === name && index[f] === undefined) index[f] = i;
  });
  const missing = (Object.keys(ATS_COLUMNS) as AtsField[]).filter((f) => index[f] === undefined);
  return { index, missing };
}

/** Uma linha da planilha (valores das células na ordem do cabeçalho). */
export function parseRow(line: number, cells: unknown[], index: Partial<Record<AtsField, number>>): AtsRow {
  const get = (f: AtsField) => (index[f] === undefined ? undefined : cells[index[f]!]);
  const txt = (f: AtsField) => cellText(get(f));
  const errors: string[] = [];
  const code = txt("code").replace(/\.0$/, "");
  if (!/^\d+$/.test(code)) errors.push("Código Sólides ausente ou inválido");
  const title = txt("title").replace(/\s+/g, " ");
  if (!title) errors.push("Título/cargo em branco");
  const hcRaw = txt("headcount");
  const headcount = /^\d+$/.test(hcRaw) && Number(hcRaw) >= 1 && Number(hcRaw) <= 100 ? Number(hcRaw) : null;
  if (headcount === null) errors.push(`Quantidade de posições inválida: "${hcRaw}"`);
  const statusText = txt("status");
  if (!ATS_STATUS[plain(statusText)]) errors.push(`Status não reconhecido: "${statusText}"`);
  const openedAt = parseBrDateCell(get("openedAt") instanceof Date ? get("openedAt") : txt("openedAt"));
  if (!openedAt) errors.push(`Data de abertura inválida: "${txt("openedAt")}"`);
  const salaryText = txt("salary");
  const sal = parseSalary(salaryText);
  if (sal.error) errors.push(sal.error);
  const shiftText = txt("shift");
  if (shiftText && !(plain(shiftText) in ATS_SHIFT)) errors.push(`Turno não reconhecido: "${shiftText}"`);
  const url = txt("url");
  return {
    line, code, title, unit: txt("unit"), department: txt("department"),
    managers: txt("managers").split(";").map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean),
    headcount, statusText, openedAt, salaryText, salary: sal.salary, salaryRange: sal.range,
    shiftText, contractText: txt("contract"), url: /^https:\/\//.test(url) ? url : "", errors,
  };
}

/**
 * Variações do título para encontrar o cargo do catálogo, da mais fiel à mais genérica:
 * título inteiro → sem o que vem depois de " - " → sem parênteses de detalhe → sem unidade/escala/PCD.
 * "Garçom - Restaurante Peregrino" → "Garçom"; "Assistente de Hospedagem (Auditoria)" → "Assistente de Hospedagem".
 */
export function titleVariants(title: string): string[] {
  const out: string[] = [];
  const push = (s: string) => { const t = s.replace(/\s+/g, " ").replace(/[\s.\-–]+$/, "").trim(); if (t && !out.includes(t)) out.push(t); };
  push(title);
  const noTail = title.split(/\s+[-–]\s+/)[0];
  push(noTail);
  const noParen = (s: string) => s.replace(/\((?!a\)|o\)|as\)|os\))[^)]*\)/gi, " ");
  push(noParen(title));
  push(noParen(noTail));
  const noNoise = (s: string) => s.replace(/\b(riale|brisa|barra|imperial|flamengo|vilamar|copacabana|pcd|5x2|6x1|12x36|geral\.)\b/gi, " ");
  push(noNoise(noParen(noTail)));
  return out;
}

/** Chaves comparáveis de um cargo do catálogo (título, apelidos e versões sem unidade/PJ). */
export function catalogKeys(p: { title: string; aliases: string[] }): string[] {
  const strip = (s: string) => s.replace(/\b(Brisa|Imperial|Vilamar|BRISA|IMPERIAL|VILAMAR|PJ|SN)\b/g, " ");
  return [...new Set([p.title, ...p.aliases].flatMap((t) => [positionKey(t), positionKey(strip(t))]).filter(Boolean))];
}

/** Sugere o cargo: a primeira variação do título que casa com exatamente um cargo. */
export function suggestPosition(title: string, catalog: Array<{ id: string; title: string; aliases: string[] }>): string | null {
  const byKey = new Map<string, Set<string>>();
  for (const p of catalog) for (const k of catalogKeys(p)) byKey.set(k, (byKey.get(k) ?? new Set()).add(p.id));
  for (const v of titleVariants(title)) {
    const hit = byKey.get(positionKey(v));
    if (hit?.size === 1) return [...hit][0];
    if (hit && hit.size > 1) return null; // ambíguo: o RH escolhe
  }
  return null;
}

/** Descrição da vaga importada: o que a Sólides informa e não tem campo próprio fica registrado aqui. */
export function importedDescription(r: AtsRow): string {
  const parts = [
    `Importada do ATS da Sólides — vaga ${r.code}${r.url ? ` (${r.url})` : ""}.`,
    `Título na Sólides: ${r.title}.`,
    `Status na Sólides: ${r.statusText}.`,
    r.managers.length ? `Gestor(es) responsável(is) na Sólides: ${r.managers.join("; ")}.` : "",
    r.shiftText ? `Escala/turno na Sólides: ${r.shiftText}.` : "",
    r.salaryRange ? `Salário previsto na Sólides: ${r.salaryText} (faixa — não convertida em valor único).` : "",
    !r.salaryText ? "Salário previsto não informado na Sólides." : "",
    "Motivo da vaga não informado na Sólides.",
  ];
  return parts.filter(Boolean).join("\n");
}
