import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { markPublicationWorker } from "../operations/worker-heartbeat";

type Candidate = { id: string; contentId: string };
const limit = 12;
const maxAttempts = 5;

@Injectable()
export class PublicationWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private readonly logger = new Logger(PublicationWorker.name);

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
    this.running = this.runBatch()
      .then(() => markPublicationWorker().catch(() => this.logger.warn("No se pudo registrar la actividad del worker")))
      .catch(() => this.logger.warn("No se pudo consultar la cola de publicaciones"))
      .finally(() => { this.running = undefined; });
  }

  async runBatch() {
    for (let index = 0; index < limit; index++) {
      let candidate: Candidate | undefined;
      try {
        const processed = await this.db.$transaction(async (tx) => {
          [candidate] = await tx.$queryRaw<Candidate[]>`
            SELECT job.id, c.id AS "contentId"
            FROM "PublicationJob" job JOIN "Content" c ON c.id = job."contentId"
            WHERE job.status = 'PENDING' AND job."dueAt" <= CURRENT_TIMESTAMP
              AND (job."retryAt" IS NULL OR job."retryAt" <= CURRENT_TIMESTAMP)
            ORDER BY job."dueAt", job.id
            LIMIT 1 FOR UPDATE OF c SKIP LOCKED`;
          if (!candidate) return false;
          const { id, contentId } = candidate;
          const timestamp = new Date();
          const job = await tx.publicationJob.findFirst({
            where: { id, status: "PENDING", dueAt: { lte: timestamp }, OR: [{ retryAt: null }, { retryAt: { lte: timestamp } }] },
            select: { dueAt: true, revisionId: true, revision: { select: { sequence: true } } },
          });
          if (!job) return true;

          const content = await tx.content.findUniqueOrThrow({
            where: { id: contentId },
            select: { archivedAt: true, draft: { select: { contentId: true } },
              routes: { where: { redirectSource: null }, take: 2, select: { path: true } } },
          });
          if (content.archivedAt) {
            await tx.publicationJob.update({ where: { id }, data: { status: "CANCELLED", finishedAt: timestamp } });
            return true;
          }
          if (content.routes.length !== 1 || !content.draft) throw new Error("Inconsistencia de ruta o borrador");

          await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${contentId}::uuid FOR NO KEY UPDATE`;
          await tx.content.update({ where: { id: contentId }, data: { publishedRevisionId: job.revisionId, publishedAt: timestamp } });
          await tx.draft.update({ where: { contentId }, data: { baseRevisionId: job.revisionId, lockVersion: { increment: 1 } } });
          await tx.outbox.create({ data: {
            eventKey: `scheduled-publication:${id}`, eventType: "content.published",
            payload: { id: contentId, revisionId: job.revisionId, revisions: job.revision.sequence,
              routes: content.routes.map(({ path }) => path) },
          } });
          await tx.publicationJob.update({ where: { id }, data: {
            status: "PUBLISHED", attempts: { increment: 1 }, retryAt: null, lastError: null, finishedAt: timestamp,
          } });
          const delay = timestamp.getTime() - job.dueAt.getTime();
          await recordActivity(tx, { action: delay > 60_000 ? "content.schedule.publish-late" : "content.schedule.publish",
            entityType: "Content", entityId: contentId, correlation: id, result: "success" });
          return true;
        });
        if (!processed) return;
      } catch (error) {
        if (!candidate) throw error;
        await this.retry(candidate);
      }
    }
  }

  private async retry({ id, contentId }: Candidate) {
    const failed = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Content" WHERE id = ${contentId}::uuid FOR UPDATE`;
      const job = await tx.publicationJob.findFirst({ where: { id, status: "PENDING" }, select: { attempts: true, retryAt: true } });
      if (!job || (job.retryAt && job.retryAt > new Date())) return false;
      const attempts = job.attempts + 1;
      const failed = attempts >= maxAttempts;
      const now = Date.now();
      await tx.publicationJob.update({ where: { id }, data: {
        attempts, lastError: "No se pudo promover la revisión",
        ...(failed ? { status: "FAILED", finishedAt: new Date(now), retryAt: null }
          : { retryAt: new Date(now + 30_000 * 2 ** (attempts - 1)) }),
      } });
      await recordActivity(tx, { action: failed ? "content.schedule.failed" : "content.schedule.retry",
        entityType: "Content", entityId: contentId, correlation: id, result: "failed" });
      return failed;
    });
    if (failed) this.logger.error(`Publicación programada agotó sus reintentos: ${id}`);
  }
}
