"use server";

import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { runAction, type ActionState } from "@/modules/shared/action";
import { commitAtsBatch, discardAtsBatch, saveAtsDecisions, uploadAtsJobs, type AtsDecisions } from "@/modules/integrations/solides/ats-import";

const BASE = "/recrutamento/importar-vagas";

export async function uploadAtsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  let id = "";
  const r = await runAction(async () => {
    const file = fd.get("file");
    if (!(file instanceof File)) throw new Error("Arquivo ausente");
    id = (await uploadAtsJobs(user, file)).id;
    return "Planilha carregada.";
  }, [BASE]);
  if (r?.ok) redirect(`${BASE}/${id}`);
  return r;
}

/** Campos do formulário: unit::<texto>, dept::<unidadeId|texto>, pos::<título>, title::<título>, contract::<texto>, row::<código>. */
export async function saveAtsDecisionsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const id = String(fd.get("batchId"));
  const patch: AtsDecisions = { units: {}, departments: {}, positions: {}, newTitles: {}, contracts: {}, rows: {} };
  for (const [k, v] of fd.entries()) {
    const i = k.indexOf("::");
    if (i < 0) continue;
    const kind = k.slice(0, i), key = k.slice(i + 2), val = String(v);
    if (kind === "unit") patch.units[key] = val;
    else if (kind === "dept") patch.departments[key] = val;
    else if (kind === "pos") patch.positions[key] = val;
    else if (kind === "title") patch.newTitles[key] = val;
    else if (kind === "contract") patch.contracts[key] = val;
    else if (kind === "row") patch.rows[key] = val;
  }
  return runAction(async () => {
    await saveAtsDecisions(user, id, patch);
    return "Correspondências salvas — a prévia foi recalculada.";
  }, [`${BASE}/${id}`]);
}

export async function commitAtsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const id = String(fd.get("batchId"));
  return runAction(async () => {
    const c = await commitAtsBatch(user, id);
    return `Importação concluída: ${c.CRIAR} vaga(s) criada(s), ${c.VINCULAR} vinculada(s), ${c.ATUALIZAR} atualizada(s); ${c.PENDENTE} pendente(s), ${c.ERRO} com erro e ${c.IGNORAR} ignorada(s) ficaram de fora.`;
  }, [`${BASE}/${id}`, BASE, "/vagas", "/dashboard", "/relatorios"]);
}

export async function discardAtsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const r = await runAction(async () => {
    await discardAtsBatch(user, String(fd.get("batchId")));
    return "Importação descartada.";
  }, [BASE]);
  if (r?.ok) redirect(BASE);
  return r;
}
