import { apiRoute } from "@/modules/shared/api";
import { recordAudit } from "@/lib/audit";
import { buildExecutive, executiveToPdf, executiveToXlsx } from "@/modules/analytics/executive";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export const GET = apiRoute("relatorios.exportar", async (u, req) => {
  const sp = new URL(req.url).searchParams;
  const formato = sp.get("formato") === "pdf" ? "pdf" : "xlsx";
  const q = { gran: sp.get("gran") ?? undefined, ref: sp.get("ref") ?? undefined, unidade: sp.get("unidade") ?? undefined, secoes: sp.getAll("secao") };
  const r = await buildExecutive(u, q);
  const buf = formato === "pdf" ? await executiveToPdf(r) : await executiveToXlsx(r);
  await recordAudit({ entityType: "Relatorio", entityId: `executivo.${formato}`, action: "EXPORT", actorId: u.id, actorRole: u.role, newValue: { ...q, incluidas: r.sections.filter((s) => !("omitted" in s)).map((s) => s.key) } });
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": formato === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="riale-relatorio-executivo-${r.period.gran}-${r.period.from}.${formato}"`, "Cache-Control": "no-store",
    },
  });
});
