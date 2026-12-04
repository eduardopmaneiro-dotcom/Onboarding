"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { formToObject, runAction, type ActionState } from "@/modules/shared/action";
import { createDirectEmployee, recordMilestone, terminateEmployee } from "@/modules/people/service";
import { markAlertRead } from "@/modules/people/alerts";
import { grantPortal, INVITE_HOURS, resendInvite, revokePortal } from "@/modules/portal/service";

const R = ["/colaboradores", "/dashboard", "/relatorios"];

export async function createEmployeeAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  let id = "";
  const r = await runAction(async () => { id = (await createDirectEmployee(user, formToObject(fd))).id; return "Colaborador cadastrado."; }, R);
  if (r?.ok) redirect(`/colaboradores/${id}`);
  return r;
}

export async function milestoneAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const { milestoneId, ...data } = formToObject(fd);
  return runAction(async () => { await recordMilestone(user, String(milestoneId), data); return "Avaliação registrada."; }, R);
}

export async function terminateAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const { employeeId, ...data } = formToObject(fd);
  return runAction(async () => { await terminateEmployee(user, String(employeeId), data); return "Desligamento registrado."; }, R);
}

export async function readAlertAction(fd: FormData) {
  const user = await requireUser();
  await markAlertRead(user, String(fd.get("id")));
  revalidatePath("/dashboard");
}

export async function grantPortalAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const { employeeId } = formToObject(fd);
  return runAction(async () => {
    const r = await grantPortal(user, String(employeeId));
    return r.link
      ? `Acesso concedido e convite enviado por e-mail. Se o colaborador não tiver acesso ao e-mail, entregue este link pessoalmente (uso único, válido por ${INVITE_HOURS} h): ${r.link}`
      : `Acesso concedido: o colaborador já tem login de ${r.existingRole} e passa a ver também o portal.`;
  }, R);
}

export async function resendPortalAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const { employeeId } = formToObject(fd);
  return runAction(async () => `Novo convite enviado (o anterior foi invalidado). Link de uso único, válido por ${INVITE_HOURS} h: ${await resendInvite(user, String(employeeId))}`, R);
}

export async function revokePortalAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const { employeeId } = formToObject(fd);
  return runAction(async () => { await revokePortal(user, String(employeeId), "Revogado pelo RH"); return "Acesso ao portal revogado."; }, R);
}
