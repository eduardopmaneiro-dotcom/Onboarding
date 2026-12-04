import { apiRoute } from "@/modules/shared/api";
import { adherenceWorkbook } from "@/modules/career/plan-import/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Excel da aderência ao Plano de Carreira (dados salariais individuais — RH/Admin, auditado). */
export const GET = apiRoute<{ params: Promise<{ id: string }> }>("carreira.planos", async (u, _req, ctx) => {
  const { id } = await ctx.params;
  const buf = await adherenceWorkbook(u, id);
  return new Response(new Uint8Array(buf), {
    headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="aderencia-plano-carreira-${new Date().toISOString().slice(0, 10)}.xlsx"`, "Cache-Control": "no-store" },
  });
});
