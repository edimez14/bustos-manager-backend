import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { publicationLocale } from "../publication/publication-path";
import { publicOrigin } from "../seo/public-origin";
import { checkExternal, type LinkResult } from "./external-link";
import { checkEvent, type CheckPayload } from "./link-check.controller";

@Injectable()
export class LinkCheckWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private readonly logger = new Logger(LinkCheckWorker.name);

  constructor(private readonly db: PrismaService) {}

  onModuleInit() {
    this.poll();
    this.timer = setInterval(() => this.poll(), 6000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  private poll() {
    if (this.running) return;
    this.running = this.runOnce().catch(() => this.logger.warn("No se pudo procesar una revisión de enlaces"))
      .finally(() => { this.running = undefined; });
  }

  async runOnce() {
    const lease = randomUUID();
    const now = new Date();
    const job = await this.db.$transaction(async (tx) => {
      const [claim] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Outbox"
        WHERE "eventType" = ${checkEvent} AND "deliveredAt" IS NULL AND "failedAt" IS NULL
          AND "availableAt" <= clock_timestamp() AND ("leaseUntil" IS NULL OR "leaseUntil" < clock_timestamp())
        ORDER BY "createdAt", id LIMIT 1 FOR UPDATE SKIP LOCKED`;
      return claim ? tx.outbox.update({
        where: { id: claim.id }, data: { leaseToken: lease, leaseUntil: new Date(now.getTime() + 90_000), attempts: { increment: 1 } },
        select: { id: true, payload: true, attempts: true },
      }) : null;
    });
    if (!job) return;
    const payload = job.payload as CheckPayload;
    try {
      const results: (LinkResult & { targetUrl: string })[] = [];
      for (let offset = 0; offset < payload.targets.length; offset += 4) {
        const group = await Promise.all(payload.targets.slice(offset, offset + 4).map(async (targetUrl) => ({
          targetUrl, ...await this.inspect(targetUrl, payload),
        })));
        results.push(...group);
      }
      const checkedAt = new Date();
      await this.db.$transaction(async (tx) => {
        const updated = await tx.outbox.updateMany({
          where: { id: job.id, leaseToken: lease },
          data: { deliveredAt: checkedAt, leaseToken: null, leaseUntil: null },
        });
        if (updated.count && results.length) await tx.linkCheck.createMany({
          data: results.map((result) => ({ ...result, checkedAt, sourcePath: payload.sourcePath })),
        });
      });
    } catch {
      await this.db.outbox.updateMany({ where: { id: job.id, leaseToken: lease },
        data: { leaseUntil: null, leaseToken: null, lastError: "La revisión de enlaces no pudo finalizar",
          ...(job.attempts >= 3 ? { failedAt: new Date() } : { availableAt: new Date(Date.now() + 30000) }),
        } });
    }
  }

  private async inspect(target: string, payload: CheckPayload): Promise<LinkResult> {
    const origin = publicOrigin() ?? "https://bustos.invalid";
    let url: URL;
    let anchor: string;
    try {
      url = new URL(target, origin);
      anchor = decodeURIComponent(url.hash.slice(1));
    } catch {
      return { status: "BROKEN" };
    }
    if (target.startsWith("#")) return { status: payload.anchors.includes(anchor) ? "OK" : "BROKEN" };
    if (target.startsWith("//")) return { status: "INDETERMINATE" };
    if (url.origin !== origin) return checkExternal(url);
    if (url.pathname === payload.sourcePath && anchor) return { status: payload.anchors.includes(anchor) ? "OK" : "BROKEN" };
    const route = await this.db.route.findUnique({
      where: { locale_path: { locale: publicationLocale(url.pathname), path: url.pathname } },
      select: { content: { select: { archivedAt: true, publishedRevision: { select: { blocks: true } } } },
        redirectSource: { select: { target: { select: { content: { select: {
          archivedAt: true, publishedRevision: { select: { blocks: true } },
        } } } } } },
      },
    });
    const content = route?.redirectSource?.target.content ?? route?.content;
    const revision = content?.archivedAt === null ? content.publishedRevision : null;
    if (!revision) return { status: "BROKEN", httpStatus: 404 };
    if (!anchor) return { status: "OK", httpStatus: 200 };
    const visible = revision.blocks as { anchor?: string; visible?: boolean }[];
    return { status: visible.some((block) => block.visible !== false && block.anchor === anchor) ? "OK" : "BROKEN", httpStatus: 200 };
  }
}
