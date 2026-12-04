"use server";

import { requireUser } from "@/lib/session";
import { formToObject, runAction, type ActionState } from "@/modules/shared/action";
import { mergePositions } from "@/modules/quality/service";

export async function mergePositionsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const { fromId, toId, justification } = formToObject(fd);
  return runAction(async () => {
    const c = await mergePositions(user, String(fromId ?? ""), String(toId ?? ""), String(justification ?? ""));
    return `Cargos unificados: ${c.employees} colaborador(es), ${c.managers} gestor(es), ${c.candidates} candidato(s) e ${c.jobs} vaga(s) em aberto transferidos. O histórico permanece no cargo antigo.`;
  }, ["/configuracoes/qualidade-dados", "/cargos"]);
}
