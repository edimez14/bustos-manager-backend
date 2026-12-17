import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import { removeContact, retentionDays } from "./contact-retention";

@Injectable()
export class ContactRetentionWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private readonly logger = new Logger(ContactRetentionWorker.name);

  constructor(private readonly db: PrismaService) {}

  onModuleInit() {
    this.poll();
    this.timer = setInterval(() => this.poll(), 3600_000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  private poll() {
    if (this.running) return;
    this.running = this.run().then(() => undefined).catch(() => this.logger.warn("No se pudo ejecutar la retención de contactos"))
      .finally(() => { this.running = undefined; });
  }

  async run() {
    const days = retentionDays();
    if (days === null) return 0;
    const cutoff = new Date(Date.now() - days * 86_400_000);
    let removed = 0;
    for (let batch = 0; batch < 10; batch++) {
      const count = await this.db.$transaction(async (tx) => {
        const items = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "Submission" WHERE "retentionHold" = false AND "createdAt" < ${cutoff}
          ORDER BY "createdAt", id LIMIT 50 FOR UPDATE SKIP LOCKED`;
        for (const { id } of items) await removeContact(tx, id);
        return items.length;
      });
      removed += count;
      if (count < 50) break;
    }
    return removed;
  }
}
