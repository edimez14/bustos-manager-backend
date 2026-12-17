import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { Injectable, Logger, type OnModuleInit, type OnModuleDestroy } from "@nestjs/common";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { lockMedia } from "./media-lock";
import { mediaStorage } from "./media-storage";

@Injectable()
export class MediaPurgeWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MediaPurgeWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;

  constructor(private readonly db: PrismaService) {}

  onModuleInit() {
    this.tick();
    this.timer = setInterval(() => this.tick(), 15_000);
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.active;
  }

  private tick() {
    if (this.active) return;
    this.active = this.drain().catch(() => {
      this.logger.warn("La cola de purga multimedia no está disponible");
    }).finally(() => { this.active = undefined; });
  }

  private async drain() {
    for (let index = 0; index < 8; index++) {
      if (!await this.processOne()) return;
    }
  }

  async processOne() {
    const token = randomUUID();
    const [claim] = await this.db.$queryRaw<{ mediaId: string; actorId: string; attempts: number }[]>`
      WITH candidate AS (
        SELECT "mediaId" FROM "MediaPurge"
        WHERE "nextAttemptAt" <= (clock_timestamp() AT TIME ZONE 'UTC')
          AND ("leaseUntil" IS NULL OR "leaseUntil" <= (clock_timestamp() AT TIME ZONE 'UTC'))
        ORDER BY "nextAttemptAt", "mediaId"
        FOR UPDATE SKIP LOCKED LIMIT 1
      )
      UPDATE "MediaPurge" AS job SET
        "leaseUntil" = (clock_timestamp() AT TIME ZONE 'UTC') + INTERVAL '2 minutes',
        "leaseToken" = ${token}::uuid, attempts = job.attempts + 1
      FROM candidate WHERE job."mediaId" = candidate."mediaId"
      RETURNING job."mediaId", job."actorId", job.attempts
    `;
    if (!claim) return false;

    try {
      const media = await this.db.media.findFirst({
        where: { id: claim.mediaId, status: "PURGING", uses: { none: {} } },
        select: { storageKey: true, variants: { select: { storageKey: true } } },
      });
      if (!media) throw new Error("El archivo no está libre para purga");

      const keys = [media.storageKey, ...media.variants.map(({ storageKey }) => storageKey)];
      if (keys.some((key) => !/^[a-f0-9-]{36}(-w[1-9]\d{0,3}\.webp)?$/.test(key))) {
        throw new Error("Clave de almacenamiento inválida");
      }

      const { originals } = mediaStorage();
      for (const key of keys) {
        try {
          await unlink(join(originals, key));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }

      await this.db.$transaction(async (tx) => {
        await lockMedia(tx, claim.mediaId);
        const job = await tx.mediaPurge.findUnique({ where: { mediaId: claim.mediaId }, select: { leaseToken: true } });
        if (job?.leaseToken !== token) return;
        await tx.media.delete({ where: { id: claim.mediaId, status: "PURGING", uses: { none: {} } } });
        await recordActivity(tx, { actorId: claim.actorId, action: "media.purge.complete", entityType: "Media", entityId: claim.mediaId, result: "success" });
      });
    } catch {
      const delay = Math.min(60 * 60_000, 30_000 * 2 ** Math.min(8, claim.attempts - 1));
      await this.db.mediaPurge.updateMany({
        where: { mediaId: claim.mediaId, leaseToken: token },
        data: { leaseUntil: null, leaseToken: null, nextAttemptAt: new Date(Date.now() + delay) },
      });
      this.logger.warn("Purga multimedia incompleta, se reintentará");
    }

    return true;
  }
}
