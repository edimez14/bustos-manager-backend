import { Controller, Get, Header, Headers, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile, statfs } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { PrismaService } from "../database/prisma.service";
import { mediaStorage } from "../media/media-storage";
import { recentServerErrors } from "./http-metrics";
import { publicationWorkerAge } from "./worker-heartbeat";

const digest = (value: string) => createHash("sha256").update(value).digest();
const deliveryEvents = ["content.published", "content.archived", "settings.published", "redirect.updated"];
const age = (date: Date | null | undefined, now: Date) => date ? Math.max(0, Math.floor((now.getTime() - date.getTime()) / 1000)) : null;

async function backupAge(now: Date) {
  const file = process.env.BUSTOS_BACKUP_STATUS_FILE;
  if (!file || !isAbsolute(file)) return null;
  try {
    const date = new Date((await readFile(file, "utf8")).trim());
    return Number.isFinite(date.getTime()) && date <= now ? age(date, now) : null;
  } catch {
    return null;
  }
}

@Controller("health/operations")
export class OperationsController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  async metrics(@Headers("authorization") authorization?: string) {
    const token = process.env.BUSTOS_OPS_TOKEN;
    if (!token || token.length < 32) throw new NotFoundException();
    if (!authorization || !timingSafeEqual(digest(authorization), digest(`Bearer ${token}`))) throw new UnauthorizedException();
    const now = new Date();
    const due = { status: "PENDING" as const, dueAt: { lte: now } };
    const delivery = { eventType: { in: deliveryEvents }, deliveredAt: null, failedAt: null };
    const disk = statfs(dirname(mediaStorage().originals)).then(({ blocks, bavail }) =>
      blocks > 0 ? Math.round((bavail / blocks) * 10000) / 100 : null, () => null);
    const database = Promise.all([
      this.db.publicationJob.count({ where: due }),
      this.db.publicationJob.findFirst({ where: due, orderBy: { dueAt: "asc" }, select: { dueAt: true } }),
      this.db.publicationJob.count({ where: { status: "FAILED" } }),
      this.db.outbox.count({ where: delivery }),
      this.db.outbox.findFirst({ where: delivery, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
      this.db.outbox.count({ where: { eventType: { in: deliveryEvents }, failedAt: { not: null } } }),
    ]).then(([overdue, oldest, failed, pending, queued, deliveryFailed]) => ({
      available: true, publications: { overdue, oldestSeconds: age(oldest?.dueAt, now), failed },
      delivery: { configured: !!process.env.BUSTOS_REVALIDATION_URL, pending, oldestSeconds: age(queued?.createdAt, now), failed: deliveryFailed },
    }), () => ({ available: false, publications: null, delivery: null }));
    const [databaseStatus, diskFreePercent, backupAgeSeconds, workerAgeSeconds] =
      await Promise.all([database, disk, backupAge(now), publicationWorkerAge(now)]);
    return { ...databaseStatus, serverErrors5m: recentServerErrors(), diskFreePercent, backupAgeSeconds, workerAgeSeconds };
  }
}
