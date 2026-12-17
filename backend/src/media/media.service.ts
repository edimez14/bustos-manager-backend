import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { Injectable, Logger, ServiceUnavailableException, type OnModuleInit, type OnModuleDestroy } from "@nestjs/common";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { createImageVariants } from "./image-variants";
import { prepareMediaStorage } from "./media-storage";
import { validateUpload } from "./upload-policy";

@Injectable()
export class MediaService implements OnModuleInit, OnModuleDestroy {
  private cleanup?: ReturnType<typeof setInterval>;
  private sweeping = false;
  private activeUploads = 0;
  private readonly logger = new Logger(MediaService.name);

  constructor(private readonly db: PrismaService) {}

  onModuleInit() {
    void this.clearStaleUploads();
    this.cleanup = setInterval(() => void this.clearStaleUploads(), 15 * 60 * 1000);
    this.cleanup.unref();
  }

  onModuleDestroy() {
    clearInterval(this.cleanup);
  }

  private async clearStaleUploads() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const storage = await prepareMediaStorage();
      const cutoff = new Date(Date.now() - 60 * 60 * 1000);
      const unfinished = await this.db.media.findMany({
        where: { status: "UPLOADING", createdAt: { lt: cutoff } },
        select: { id: true, storageKey: true },
        take: 50,
        orderBy: { createdAt: "asc" },
      });
      for (const { id, storageKey } of unfinished) {
        const result = await this.db.media.updateMany({
          where: { id, status: "UPLOADING" },
          data: { status: "FAILED" },
        });
        if (result.count && /^[a-f0-9-]{36}$/.test(storageKey)) {
          await this.removeStoredUpload(storage.originals, storageKey);
        }
      }
      const temporary = await readdir(storage.quarantine, { withFileTypes: true });
      for (const file of temporary) {
        if (!file.isFile()) continue;
        const path = join(storage.quarantine, file.name);
        const info = await stat(path).catch(() => undefined);
        if (info && info.mtime < cutoff) await this.removeFile(path);
      }
    } catch {
      this.logger.warn("No se pudo completar la limpieza periódica de cargas");
    } finally {
      this.sweeping = false;
    }
  }

  private async removeFile(path: string) {
    try {
      await unlink(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.logger.error("No se pudo limpiar un archivo temporal de medios");
      }
    }
  }

  private async removeStoredUpload(directory: string, originalKey: string) {
    await this.removeFile(join(directory, originalKey));
    const files = await readdir(directory).catch(() => []);
    for (const file of files) {
      if (file.startsWith(`${originalKey}-w`) && file.endsWith(".webp")) {
        await this.removeFile(join(directory, file));
      }
    }
  }

  async list(query: string, type: "image" | "pdf" | undefined, requestedPage: number) {
    const pageSize = 12;
    const where = {
      status: "READY" as const,
      ...(query && { name: { contains: query.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const } }),
      ...(type === "pdf" ? { mime: "application/pdf" } : type === "image" ? { mime: { startsWith: "image/" } } : {}),
    };
    return this.db.$transaction(async (tx) => {
      const total = await tx.media.count({ where });
      const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
      const items = await tx.media.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, name: true, mime: true, sizeBytes: true, createdAt: true, width: true, height: true, alt: true },
      });
      return { page, pageSize, total, items };
    }, { isolationLevel: "RepeatableRead" });
  }

  async upload(file: Express.Multer.File, actorId: string) {
    if (this.activeUploads >= 2) {
      await this.removeFile(file.path);
      throw new ServiceUnavailableException("Hay otras cargas en curso. Inténtalo de nuevo.");
    }

    this.activeUploads++;
    let id: string | undefined;
    let original: { directory: string; storageKey: string } | undefined;

    try {
      const buffer = await readFile(file.path);
      const mime = await validateUpload(buffer);
      const storage = await prepareMediaStorage();
      const storageKey = randomUUID();
      const name = file.originalname.split(/[\\/]/).pop()
        ?.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 180) || "Archivo";
      const item = await this.db.media.create({
        data: {
          name, mime, storageKey, sizeBytes: buffer.length,
          sha256: createHash("sha256").update(buffer).digest("hex"),
        },
        select: { id: true },
      });

      id = item.id;
      original = { directory: storage.originals, storageKey };
      await rename(file.path, join(storage.originals, storageKey));
      const image = mime.startsWith("image/") ? await createImageVariants(buffer, storage.originals, storageKey) : null;

      return await this.db.$transaction(async (tx) => {
        const uploaded = await tx.media.update({
          where: { id: item.id, status: "UPLOADING" },
          data: {
            status: "READY",
            ...(image && { width: image.width, height: image.height, variants: { create: image.variants } }),
          },
          select: {
            id: true, name: true, mime: true, sizeBytes: true, createdAt: true, width: true, height: true,
            variants: { select: { name: true, width: true, height: true, sizeBytes: true } },
          },
        });
        await recordActivity(tx, { actorId, action: "media.upload", entityType: "Media", entityId: item.id, result: "success" });
        return uploaded;
      });
    } catch (error) {
      if (id) {
        const failed = await this.db.media.updateMany({
          where: { id, status: "UPLOADING" }, data: { status: "FAILED" },
        }).catch(() => {
          this.logger.error("No se pudo registrar el fallo de una carga; queda pendiente de revisión automática");
          return undefined;
        });
        if (original && failed?.count) await this.removeStoredUpload(original.directory, original.storageKey);
      }
      throw error;
    } finally {
      this.activeUploads--;
      await this.removeFile(file.path);
    }
  }
}
