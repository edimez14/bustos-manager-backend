import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";

type Activity = {
  actorId?: string;
  action: string;
  entityType: string;
  entityId?: string;
  correlation?: string;
  result: "success" | "denied" | "failed";
};

export async function recordActivity(db: Prisma.TransactionClient, activity: Activity) {
  await db.auditEvent.create({ data: { ...activity, correlation: activity.correlation ?? randomUUID() } });
}

@Injectable()
export class AuditService {
  constructor(private readonly db: PrismaService) {}

  async list(before?: bigint) {
    const events = await this.db.auditEvent.findMany({
      where: before ? { id: { lt: before } } : {},
      orderBy: { id: "desc" },
      take: 26,
    });
    const results = events.slice(0, 25);
    const ids = [...new Set(results.flatMap((event) => event.actorId ? [event.actorId] : []))];
    const actors = ids.length ? await this.db.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, displayName: true },
    }) : [];
    const names = new Map(actors.map((actor) => [actor.id, actor.displayName]));

    return {
      items: results.map((event) => ({
        id: event.id.toString(),
        action: event.action,
        entityType: event.entityType,
        entityId: event.entityId,
        correlation: event.correlation,
        result: event.result,
        createdAt: event.createdAt,
        actor: event.actorId ? names.get(event.actorId) ?? "Cuenta no disponible" : "Sistema",
      })),
      before: events.length > 25 ? results.at(-1)?.id.toString() : null,
    };
  }
}
