import { stat } from "node:fs/promises";
import { join } from "node:path";
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { mediaRestorable } from "./media-retention";
import { mediaStorage } from "./media-storage";
import { lockMedia } from "./media-lock";

@Injectable()
export class MediaArchiveService {
  constructor(private readonly db: PrismaService) {}

  async trash(requestedPage: number) {
    const pageSize = 12;
    const where = { status: { in: ["ARCHIVED", "PURGING"] as ("ARCHIVED" | "PURGING")[] } };
    return this.db.$transaction(async (tx) => {
      const total = await tx.media.count({ where });
      const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
      const items = await tx.media.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: [{ archivedAt: "desc" }, { id: "desc" }],
        select: { id: true, name: true, mime: true, archivedAt: true, status: true },
      });
      return {
        page, pageSize, total,
        items: items.map((item) => {
          const withinRetention = mediaRestorable(item.archivedAt);
          return {
            ...item,
            canRestore: item.status === "ARCHIVED" && withinRetention,
            // código nuevo edizon
            canPurge: item.status === "ARCHIVED" && !!item.archivedAt,
          };
        }),
      };
    }, { isolationLevel: "RepeatableRead" });
  }

  restore(id: string, actorId: string) {
    return this.db.$transaction(async (tx) => {
      await lockMedia(tx, id);
      const item = await tx.media.findUnique({
        where: { id },
        select: {
          status: true, archivedAt: true, storageKey: true, sizeBytes: true,
          variants: { select: { storageKey: true, sizeBytes: true } },
        },
      });
      if (!item) throw new NotFoundException("No se encontró el archivo");
      if (item.status === "READY") return { status: "READY" };
      if (item.status !== "ARCHIVED" || !mediaRestorable(item.archivedAt)) {
        throw new ConflictException("El archivo ya no se puede restaurar");
      }

      const { originals } = mediaStorage();
      for (const file of [item, ...item.variants]) {
        if (!/^[a-f0-9-]{36}(-w[1-9]\d{0,3}\.webp)?$/.test(file.storageKey)) {
          throw new ConflictException("El archivo almacenado no es válido");
        }
        const info = await stat(join(originals, file.storageKey)).catch(() => undefined);
        if (!info?.isFile() || info.size !== file.sizeBytes) {
          throw new ConflictException("No se pudo comprobar el original o alguna de sus variantes");
        }
      }

      await tx.media.update({ where: { id }, data: { status: "READY", archivedAt: null } });
      await recordActivity(tx, { actorId, action: "media.restore", entityType: "Media", entityId: id, result: "success" });
      return { status: "READY" };
    });
  }

  queuePurge(id: string, actorId: string) {
    return this.db.$transaction(async (tx) => {
      await lockMedia(tx, id);
      const item = await tx.media.findUnique({ where: { id }, select: { status: true, archivedAt: true } });
      if (!item) throw new NotFoundException("No se encontró el archivo");
      if (item.status === "PURGING") return { status: "PURGING" };
      // código nuevo edizon
      if (item.status !== "ARCHIVED" || !item.archivedAt) {
        throw new ConflictException("El archivo todavía no se puede eliminar de forma definitiva");
      }
      if (await tx.mediaUse.count({ where: { mediaId: id } })) {
        throw new ConflictException("El archivo está en uso y no se puede eliminar");
      }

      await tx.media.update({ where: { id }, data: { status: "PURGING" } });
      await tx.mediaPurge.create({ data: { mediaId: id, actorId } });
      await recordActivity(tx, { actorId, action: "media.purge.request", entityType: "Media", entityId: id, result: "success" });
      return { status: "PURGING" };
    });
  }

  async uses(id: string, canReadContent: boolean) {
    const media = await this.db.media.findUnique({
      where: { id },
      select: {
        _count: { select: { uses: true } },
        uses: {
          take: 25,
          orderBy: { id: "asc" },
          select: {
            id: true, location: true, draft: { select: { title: true } },
            preset: { select: { name: true, version: true } },
            revision: { select: { sequence: true, title: true, publication: { select: { id: true } } } },
          },
        },
      },
    });
    if (!media) throw new NotFoundException("No se encontró el archivo");
    return {
      total: media._count.uses,
      items: media.uses.map(({ id, location, draft, revision, preset }) => ({
        id,
        title: canReadContent ? draft?.title ?? revision?.title ?? preset?.name : undefined,
        location: canReadContent ? location : undefined,
        state: preset ? "Preset" : draft ? "Borrador" : revision?.publication ? "Publicado" : "Revisión anterior",
        sequence: canReadContent ? revision?.sequence ?? preset?.version : undefined,
      })),
    };
  }

  archive(id: string, actorId: string) {
    return this.db.$transaction(async (tx) => {
      await lockMedia(tx, id);
      const item = await tx.media.findUnique({ where: { id }, select: { status: true } });
      if (!item) throw new NotFoundException("No se encontró el archivo");
      if (item.status === "ARCHIVED") return { status: "ARCHIVED" };
      if (item.status !== "READY") throw new ConflictException("El archivo todavía no está disponible");
      if (await tx.mediaUse.count({ where: { mediaId: id } })) {
        throw new ConflictException("El archivo está en uso y no se puede mover a la papelera");
      }
      await tx.media.update({
        where: { id },
        data: { status: "ARCHIVED", archivedAt: new Date() },
      });
      await recordActivity(tx, { actorId, action: "media.archive", entityType: "Media", entityId: id, result: "success" });
      return { status: "ARCHIVED" };
    });
  }
}
