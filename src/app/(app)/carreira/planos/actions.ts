"use server";

import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { runAction, type ActionState } from "@/modules/shared/action";
import { ValidationError } from "@/modules/shared/errors";
import { applyCareerPlan, discardCareerPlan, saveCareerPlanDecisions, uploadCareerPlan, type PlanDecisions } from "@/modules/career/plan-import/service";

const BASE = "/carreira/planos";

export async function uploadCareerPlanAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  let id = "";
  const r = await runAction(async () => {
    const files = fd.getAll("files").filter((f): f is File => f instanceof File);
    id = (await uploadCareerPlan(user, files)).id;
    return "Plano carregado.";
  }, [BASE]);
  if (r?.ok) redirect(`${BASE}/${id}`);
  return r;
}

/** Campos: pos::<cargo do plano> = positionId; unit::<unidade do plano> = unitId. */
export async function saveCareerPlanDecisionsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const id = String(fd.get("planId"));
  const patch: PlanDecisions = { positions: {}, units: {} };
  for (const [k, v] of fd.entries()) {
    const i = k.indexOf("::");
    if (i < 0) continue;
    const kind = k.slice(0, i), key = k.slice(i + 2);
    if (kind === "pos") patch.positions[key] = String(v);
    else if (kind === "unit") patch.units[key] = String(v);
  }
  return runAction(async () => {
    await saveCareerPlanDecisions(user, id, patch);
    return "Correspondências salvas — a aderência foi recalculada.";
  }, [`${BASE}/${id}`]);
}

export async function applyCareerPlanAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const id = String(fd.get("planId"));
  return runAction(async () => {
    if (fd.get("confirm") !== "on") throw new ValidationError("Marque a confirmação antes de aplicar");
    const s = await applyCareerPlan(user, id, { effectiveFrom: String(fd.get("effectiveFrom") ?? ""), levels: fd.get("levels") === "on", salaries: fd.get("salaries") === "on", paths: fd.get("paths") === "on" });
    return `Plano aplicado: ${s.levels.length} nível(is) de cargo alterado(s), ${s.salaryRows} faixa(s) na tabela salarial e ${s.paths.filter((p) => p.steps).length} trilha(s) em rascunho. Nenhum salário de colaborador foi alterado.`;
  }, [`${BASE}/${id}`, BASE, "/carreira", "/cargos", "/remuneracao/cargos"]);
}

export async function discardCareerPlanAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const r = await runAction(async () => {
    await discardCareerPlan(user, String(fd.get("planId")));
    return "Importação descartada.";
  }, [BASE]);
  if (r?.ok) redirect(BASE);
  return r;
}
