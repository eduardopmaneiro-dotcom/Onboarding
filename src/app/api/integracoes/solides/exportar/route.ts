import { apiRoute } from "@/modules/shared/api";
import { solidesExport } from "@/modules/integrations/solides/export";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = apiRoute("integracoes.manage", async (u, req) => {
  const sp = new URL(req.url).searchParams;
  const year = new Date().getFullYear();
  const from = sp.get("de") || `${year}-01-01`, to = sp.get("ate") || new Date().toISOString().slice(0, 10);
  const buf = await solidesExport(u, { from, to, fullCpf: sp.get("cpf") === "1" });
  return new Response(new Uint8Array(buf), {
    headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="riale-solides-carga-${from}_${to}.xlsx"`, "Cache-Control": "no-store" },
  });
});
