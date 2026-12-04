/**
 * Cliente HTTP da API oficial de Gestão da Sólides.
 * Credencial: token gerado em app.solides.com › Configurações › "Ativar API de Integração".
 * Variáveis de ambiente (nunca no código nem no banco):
 *   SOLIDES_API_TOKEN      — token da API (obrigatório)
 *   SOLIDES_TARGET_SYSTEM  — identificador desta plataforma nos endpoints /externos (padrão: riale-rh)
 *   SOLIDES_API_URL        — base da API (padrão: https://app.solides.com/pt-BR/api/v1)
 */
export const DEFAULT_BASE = "https://app.solides.com/pt-BR/api/v1";

export type SolidesConfig = { configured: boolean; baseUrl: string; targetSystem: string; tokenHint: string | null };

export function solidesConfig(): SolidesConfig {
  const token = process.env.SOLIDES_API_TOKEN?.trim();
  return {
    configured: !!token,
    baseUrl: (process.env.SOLIDES_API_URL?.trim() || DEFAULT_BASE).replace(/\/$/, ""),
    targetSystem: process.env.SOLIDES_TARGET_SYSTEM?.trim() || "riale-rh",
    tokenHint: token ? `••••${token.slice(-4)}` : null,
  };
}

export class SolidesError extends Error {
  constructor(message: string, public status: number | null, public body: unknown) {
    super(message);
  }
}

export type SolidesResponse<T = unknown> = { status: number; data: T };

/** Uma chamada à API. Lança SolidesError em erro HTTP, de rede ou de configuração. */
export async function solidesRequest<T = unknown>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, opts: { body?: unknown; query?: Record<string, string | number | undefined>; external?: boolean; timeoutMs?: number } = {}): Promise<SolidesResponse<T>> {
  const cfg = solidesConfig();
  const token = process.env.SOLIDES_API_TOKEN?.trim();
  if (!token) throw new SolidesError("Integração Sólides não configurada: defina SOLIDES_API_TOKEN no ambiente", null, null);
  const url = new URL(cfg.baseUrl + path);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
  const headers: Record<string, string> = { Authorization: `Token token=${token}`, Accept: "application/json" };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.external) headers["Target-System"] = cfg.targetSystem;
  let res: Response;
  try {
    res = await fetch(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000), cache: "no-store" });
  } catch (e) {
    throw new SolidesError(`Falha de rede ao chamar a Sólides: ${(e as Error).message}`, null, null);
  }
  const text = await res.text();
  let data: unknown = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* resposta não-JSON */ }
  if (!res.ok) {
    const hint = res.status === 401 ? " — token inválido ou API não ativada na Sólides" : res.status === 422 ? " — dados recusados pela Sólides" : "";
    throw new SolidesError(`Sólides respondeu ${res.status}${hint}`, res.status, data);
  }
  return { status: res.status, data: data as T };
}

/** Lista; com paged=true usa page/page_size (só /colaboradores documenta paginação) até esgotar. */
export async function solidesList<T = Record<string, unknown>>(path: string, query: Record<string, string | number | undefined> = {}, paged = false, pageSize = 100, maxPages = 50): Promise<T[]> {
  const out: T[] = [];
  if (!paged) {
    const r = await solidesRequest<T[] | { data?: T[] }>("GET", path, { query });
    return Array.isArray(r.data) ? r.data : Array.isArray(r.data?.data) ? r.data.data : [];
  }
  for (let page = 1; page <= maxPages; page++) {
    const r = await solidesRequest<T[] | { data?: T[] }>("GET", path, { query: { ...query, page, page_size: pageSize } });
    const rows = Array.isArray(r.data) ? r.data : Array.isArray(r.data?.data) ? r.data.data : [];
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}
