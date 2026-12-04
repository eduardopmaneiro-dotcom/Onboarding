"use server";

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/session";
import { formToObject, runAction, type ActionState } from "@/modules/shared/action";
import { ValidationError } from "@/modules/shared/errors";
import { RECON_KEY, cancelJob, enqueueFullLoad, linkExisting, processQueueNow, reconcile, retryJob, testConnection } from "@/modules/integrations/solides/service";

const P = "/configuracoes/integracoes";

export async function testConnectionAction(): Promise<ActionState> {
  const user = await requireUser();
  return runAction(async () => {
    const r = await testConnection(user);
    if (!r.ok) throw new ValidationError(r.message);
    return r.message;
  }, P);
}

export async function reconcileAction(): Promise<ActionState> {
  const user = await requireUser();
  return runAction(async () => {
    const r = await reconcile(user);
    const value = JSON.parse(JSON.stringify({ at: new Date().toISOString(), by: user.name, ...r })) as Prisma.InputJsonValue;
    await prisma.setting.upsert({ where: { key: RECON_KEY }, update: { value, updatedById: user.id }, create: { key: RECON_KEY, value, description: "Resultado da última conciliação com a Sólides (interno)", updatedById: user.id } });
    return `Conciliação concluída: ${r.items.filter((i) => i.remoteId).length} registro(s) já existem na Sólides.`;
  }, P);
}

export async function linkAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const pairs = fd.getAll("pair").map(String).map((s) => { const [entityType, entityId, remoteId] = s.split("|"); return { entityType, entityId, remoteId }; });
  return runAction(async () => `${await linkExisting(user, pairs)} vínculo(s) gravado(s) na Sólides.`, P);
}

export async function fullLoadAction(): Promise<ActionState> {
  const user = await requireUser();
  return runAction(async () => `${await enqueueFullLoad(user)} envio(s) enfileirado(s). Use “Processar fila agora” ou aguarde a rotina automática.`, P);
}

export async function processAction(): Promise<ActionState> {
  const user = await requireUser();
  return runAction(async () => `${(await processQueueNow(user)).processed} envio(s) concluído(s).`, P);
}

export async function jobAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  const { id, op } = formToObject(fd);
  return runAction(async () => {
    if (op === "cancel") { await cancelJob(user, String(id)); return "Envio cancelado."; }
    await retryJob(user, String(id));
    return "Envio recolocado na fila.";
  }, P);
}
