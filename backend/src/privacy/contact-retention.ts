import { ConflictException, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { recordActivity } from "../audit/audit.service";

export function retentionDays(value = process.env.BUSTOS_CONTACT_RETENTION_DAYS) {
  if (!value || !/^[1-9]\d{0,3}$/.test(value)) return null;
  return Number(value);
}

export async function removeContact(tx: Prisma.TransactionClient, id: string, actorId?: string) {
  const item = await tx.submission.findUnique({ where: { id }, select: { retentionHold: true } });
  if (!item) throw new NotFoundException("No se encontró la consulta");
  if (item.retentionHold) throw new ConflictException("Esta consulta tiene una retención vigente y no puede eliminarse");
  await tx.submission.delete({ where: { id } });
  await recordActivity(tx, { actorId, action: actorId ? "contacts.delete" : "contacts.retention.expire",
    entityType: "Submission", result: "success" });
}
