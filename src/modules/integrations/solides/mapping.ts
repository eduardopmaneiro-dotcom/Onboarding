/**
 * Tradução entre o modelo da plataforma e a API oficial de Gestão da Sólides
 * (Swagger v1.0.19 — https://gestaoapidocs.solides.com.br). Funções puras, testadas em unidade.
 *
 * Regra: só enviamos campos que existem na plataforma. Campos da Sólides sem equivalente
 * (nível hierárquico Alto/Médio/Baixo, escolaridade do colaborador, dados bancários…) não são
 * inferidos nem preenchidos com valores padrão.
 */
import type { ContractType, TerminationType, WorkShift } from "@prisma/client";

export const SOLIDES = "SOLIDES";

/** dd/mm/aaaa — formato usado pela Sólides em datas de demissão. */
export function brDate(d: Date | string): string {
  const s = typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10);
  const [y, m, day] = s.split("-");
  return `${day}/${m}/${y}`;
}

/** aaaa-mm-dd — campos "format: date" do Swagger. */
export function isoDate(d: Date | string): string {
  return typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10);
}

/** Tipos de contrato aceitos pela Sólides (enum de colaborador_externos.typeContract). */
export const CONTRACT_MAP: Record<ContractType, string | null> = {
  CLT: "CLT",
  ESTAGIO: "Estagiário",
  APRENDIZ: "Jovem aprendiz",
  PJ: "Contrato", // prestador PJ: "Contrato" é o tipo genérico da Sólides — revisar na homologação
  TEMPORARIO: "Contrato",
};

export const SHIFT_MAP: Record<WorkShift, string> = {
  DIURNO: "Diurno",
  NOTURNO: "Noturno",
  MISTO: "Misto",
  ADMINISTRATIVO: "Administrativo",
};

/**
 * Forma do desligamento (enum form_dismissal) e decisão (decisionDismissal: pediu_saida | demitido).
 * OUTRO não tem equivalente seguro → o envio fica bloqueado até o RH classificar o desligamento.
 */
export const TERMINATION_MAP: Record<TerminationType, { form: string; decision: "pediu_saida" | "demitido" } | null> = {
  PEDIDO_DEMISSAO: { form: "pedido_demissao_funcionario", decision: "pediu_saida" },
  DISPENSA_SEM_JUSTA_CAUSA: { form: "sem_justa_causa", decision: "demitido" },
  DISPENSA_JUSTA_CAUSA: { form: "com_justa_causa", decision: "demitido" },
  TERMINO_EXPERIENCIA: { form: "termino_contrato_termo", decision: "demitido" },
  RESCISAO_ANTECIPADA_EMPRESA: { form: "antecipada_termo_empregador", decision: "demitido" },
  RESCISAO_ANTECIPADA_COLABORADOR: { form: "antecipada_termo_empregado", decision: "pediu_saida" },
  ACORDO: { form: "acordo_entre_partes", decision: "demitido" },
  FALECIMENTO: { form: "falecimento_empregado", decision: "demitido" },
  OUTRO: null,
};

const clean = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "")) as Partial<T>;

export function unitPayload(u: { id: string; name: string }) {
  return { externo_id: u.id, name: u.name };
}

/**
 * Departamento na Sólides não pertence a uma unidade; como cada hotel tem os seus
 * (Recepção do Brisa ≠ Recepção do Imperial), o nome enviado identifica a unidade.
 */
export function departmentName(d: { name: string; unitName: string }) {
  return `${d.name} — ${d.unitName}`;
}

export function departmentPayload(d: { id: string; name: string; unitName: string }, managerEmployeeExternalId?: string | null) {
  return clean({ externo_id: d.id, name: departmentName(d), employee_id: managerEmployeeExternalId ?? undefined });
}

export function positionPayload(p: { id: string; title: string; cbo: string | null; description: string | null; activities?: string | null; floorSalary?: number | null }) {
  return clean({ externo_id: p.id, nome: p.title, cbo: p.cbo ?? undefined, descricao: p.description ?? undefined, atividade: p.activities ?? undefined, piso_salarial: p.floorSalary ?? undefined });
}

export type EmployeeForSolides = {
  id: string; fullName: string; email: string | null; cpf: string | null; phone: string | null;
  internalId: string | null; contractType: ContractType; shift: WorkShift | null;
  admissionDate: Date; terminationDate: Date | null;
  departmentId: string; positionId: string; unitId: string;
  salary?: number | null;
};

/** Pendências que impedem o envio de um colaborador (campos obrigatórios da Sólides: nome, e-mail e CPF). */
export function employeeBlockers(e: EmployeeForSolides): string[] {
  const out: string[] = [];
  if (!e.cpf) out.push("CPF não cadastrado");
  if (!e.email) out.push("e-mail não cadastrado (obrigatório na Sólides)");
  return out;
}

export function employeePayload(e: EmployeeForSolides) {
  return clean({
    externo_id: e.id,
    name: e.fullName,
    email: e.email ?? undefined,
    cpf: e.cpf ?? undefined,
    cellPhone: e.phone ?? undefined,
    registration: e.internalId ?? undefined,
    typeContract: CONTRACT_MAP[e.contractType] ?? undefined,
    workShift: e.shift ? SHIFT_MAP[e.shift] : undefined,
    dateAdmission: isoDate(e.admissionDate),
    departamentId: e.departmentId,
    positionId: e.positionId,
    unityId: e.unitId,
    salary: e.salary ?? undefined,
  });
}

export function dismissalPayload(e: { id: string; terminationDate: Date | null; terminationType: TerminationType | null }) {
  if (!e.terminationDate) return { error: "Data de desligamento não registrada" } as const;
  const m = e.terminationType ? TERMINATION_MAP[e.terminationType] : null;
  if (!m) return { error: "Tipo de desligamento sem correspondência na Sólides (\"Outro\") — reclassifique o desligamento" } as const;
  return { body: { externo_id: e.id, dateDismissal: brDate(e.terminationDate), formDismissal: m.form, decisionDismissal: m.decision } } as const;
}

/** Normalização para conciliação por nome (sem acento, caixa, pontuação e espaços repetidos). */
export function norm(s: string | null | undefined) {
  return (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Hash estável do conteúdo enviado — evita reenviar o que não mudou. */
export function payloadKey(o: unknown): string {
  const sort = (v: unknown): unknown => (Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sort(x)])) : v);
  return JSON.stringify(sort(o));
}
