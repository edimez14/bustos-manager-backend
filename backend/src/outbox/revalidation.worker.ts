import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { createHmac, randomUUID } from "node:crypto";
import { PrismaService } from "../database/prisma.service";

type Delivery = { endpoint: URL; secret: string };
const limit = 10;
const maxAttempts = 7;

function destination(): Delivery | null {
  const raw = process.env.BUSTOS_REVALIDATION_URL;
  const secret = process.env.BUSTOS_REVALIDATION_SECRET;
  if (!raw || !secret || secret.length < 32) return null;
  try {
    const endpoint = new URL(raw);
    if (endpoint.username || endpoint.password || endpoint.hash || endpoint.search) return null;
    const local = (process.env.BUSTOS_SITE_ENV ?? "local") === "local" && endpoint.hostname === "127.0.0.1";
    return endpoint.protocol === "https:" || (local && endpoint.protocol === "http:") ? { endpoint, secret } : null;
  } catch {
    return null;
  }
}

@Injectable()
export class RevalidationWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private readonly logger = new Logger(RevalidationWorker.name);

  constructor(private readonly db: PrismaService) {}

  onModuleInit() {
    this.poll();
    this.timer = setInterval(() => this.poll(), 5000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  private poll() {
    if (this.running) return;
    this.running = this.runBatch().catch(() => this.logger.warn("No se pudo procesar la cola de revalidación"))
      .finally(() => { this.running = undefined; });
  }

  async runBatch() {
    const config = destination();
    if (!config) return;
    for (let index = 0; index < limit; index++) {
      const token = randomUUID();
      const leaseUntil = new Date(Date.now() + 45_000);
      const job = await this.db.$transaction(async (tx) => {
        const [claim] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "Outbox"
          WHERE "eventType" IN ('content.published', 'content.archived', 'settings.published', 'redirect.updated')
            AND "deliveredAt" IS NULL AND "failedAt" IS NULL AND "availableAt" <= clock_timestamp()
            AND ("leaseUntil" IS NULL OR "leaseUntil" < clock_timestamp())
          ORDER BY "createdAt", id LIMIT 1 FOR UPDATE SKIP LOCKED`;
        return claim ? tx.outbox.update({
          where: { id: claim.id }, data: { leaseToken: token, leaseUntil, attempts: { increment: 1 } },
          select: { id: true, payload: true, eventType: true, attempts: true, createdAt: true },
        }) : null;
      });
      if (!job) return;
      const { id, eventType, attempts } = job;
      const payload = job.payload as { id?: string; revisionId?: string; revisions?: number; routes?: string[] };
      const body = JSON.stringify({
        id, kind: eventType, contentId: payload.id, revisionId: payload.revisionId,
        revisions: payload.revisions ?? 1, routes: payload.routes ?? [], createdAt: job.createdAt.toISOString(),
      });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = createHmac("sha256", config.secret).update(`${timestamp}.${body}`).digest("hex");
      let accepted = false;
      try {
        const response = await fetch(config.endpoint, {
          method: "POST", headers: {
            "Content-Type": "application/json", "X-Bustos-Signature": `t=${timestamp},v1=${signature}`,
          },
          redirect: "error", signal: AbortSignal.timeout(5000), body,
        });
        accepted = response.status === 204;
        await response.body?.cancel();
      } catch {
        accepted = false;
      }
      const terminal = !accepted && attempts >= maxAttempts;
      const failure = "El destino no confirmó la revalidación";
      await this.db.outbox.updateMany({
        where: { id, leaseToken: token },
        data: {
          leaseToken: null, leaseUntil: null,
          ...(accepted ? { deliveredAt: new Date(), lastError: null } : terminal ?
            { failedAt: new Date(), lastError: failure } :
            { availableAt: new Date(Date.now() + Math.min(3600_000, 15_000 * 2 ** (attempts - 1))), lastError: failure }),
        },
      });
      if (terminal) this.logger.error(`Revalidación agotó sus intentos: ${id}`);
    }
  }
}
