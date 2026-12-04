"use server";

import { requireUser } from "@/lib/session";
import { formToObject, runAction, type ActionState } from "@/modules/shared/action";
import { discardImportFileNow, runRetentionNow } from "@/modules/lgpd/retention";

const P = "/configuracoes/lgpd";

export async function runRetentionAction(): Promise<ActionState> {
  const user = await requireUser();
  return runAction(async () => `${await runRetentionNow(user)} candidato(s) anonimizado(s).`, P);
}

export async function discardFileAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const { id } = formToObject(fd);
  return runAction(async () => { await discardImportFileNow(user, String(id)); return "Arquivo descartado."; }, P);
}
