import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";

@Injectable()
export class PreviewCleanupWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private readonly logger = new Logger(PreviewCleanupWorker.name);

  constructor(private readonly db: PrismaService) {}

  onModuleInit() {
    this.cleanup();
    this.timer = setInterval(() => this.cleanup(), 60_000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  private cleanup() {
    if (this.running) return;
    const cutoff = new Date();
    this.running = Promise.all([
      this.db.previewSnapshot.deleteMany({ where: { expiresAt: { lte: cutoff } } }),
      this.db.submissionQuota.deleteMany({ where: { expiresAt: { lte: cutoff } } }),
    ])
      .then(() => undefined, () => this.logger.warn("No se pudieron limpiar los registros temporales vencidos"))
      .finally(() => { this.running = undefined; });
  }
}
