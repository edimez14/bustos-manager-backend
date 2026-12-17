import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Injectable, NotFoundException, StreamableFile } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import type { PreviewScope } from "../preview/preview-grant";
import { mediaStorage } from "./media-storage";

type Access = "editor" | "public" | PreviewScope;

@Injectable()
export class MediaDeliveryService {
  constructor(private readonly db: PrismaService) {}

  async open(id: string, access: Access, requestedVariant?: string) {
    const where: Prisma.MediaWhereInput = { id, status: "READY" };

    if (access === "public") {
      where.uses = { some: { exposed: true, revision: { publication: { is: { archivedAt: null } } } } };
    } else if (access !== "editor") {
      where.uses = { some: access.kind === "snapshot"
        ? { preview: { is: { id: access.id, origin: access.origin, expiresAt: { gt: new Date() } } } }
        : access.kind === "revision" ? { revisionId: access.id } : { draftId: access.id } };
    }

    if (requestedVariant && !/^w[1-9]\d{0,3}$/.test(requestedVariant)) throw new NotFoundException();

    const item = await this.db.media.findFirst({
      where,
      select: {
        storageKey: true, mime: true, name: true,
        variants: { ...(requestedVariant && { where: { name: requestedVariant } }),
          orderBy: { width: "desc" }, take: 1, select: { storageKey: true } },
      },
    });

    if (!item || (requestedVariant && !item.variants.length)) throw new NotFoundException();
    const variant = item.variants[0];
    const key = variant?.storageKey ?? item.storageKey;
    if (!/^[a-f0-9-]{36}(-w[1-9]\d{0,3}\.webp)?$/.test(key)) throw new NotFoundException();

    const path = join(mediaStorage().originals, key);
    const file = await stat(path).catch(() => undefined);
    if (!file?.isFile()) throw new NotFoundException();
    const type = variant ? "image/webp" : item.mime;
    const disposition = type === "application/pdf"
      ? `attachment; filename="documento.pdf"; filename*=UTF-8''${encodeURIComponent(item.name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`
      : "inline";
    return new StreamableFile(createReadStream(path), { type, disposition, length: file.size });
  }
}
