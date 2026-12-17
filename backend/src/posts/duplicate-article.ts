import { randomUUID } from "node:crypto";
import { ConflictException, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { recordActivity } from "../audit/audit.service";
import { validateEditorialBlocks } from "../content/block-registry";
import type { PrismaService } from "../database/prisma.service";
import { lockMedia } from "../media/media-lock";

export function duplicateArticle(db: PrismaService, id: string, lockVersion: number, actorId: string) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Content" WHERE id = ${id}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${id}::uuid FOR SHARE`;
    const draft = await tx.draft.findFirst({
      where: { contentId: id, content: { kind: "ARTICLE", archivedAt: null } },
      include: { content: { select: { locale: true } }, taxonomies: { select: { taxonomyId: true } },
        mediaUses: { select: { mediaId: true, location: true, altOverride: true, decorative: true } } },
    });
    if (!draft) throw new NotFoundException("No se encontró el artículo");
    if (draft.lockVersion !== lockVersion) throw new ConflictException("Recarga el artículo antes de duplicarlo");
    const suffix = draft.content.locale === "en" ? " (copy)" : " (copia)";
    const title = draft.title.slice(0, 180 - suffix.length).trimEnd() + suffix;
    const blockIds = new Map<string, string>();
    const blocks = validateEditorialBlocks("ARTICLE", draft.blocks).map((block) => {
      const id = randomUUID();
      blockIds.set(block.id, id);
      return { ...block, id, data: block.type === "hero" ? { ...block.data, heading: title } : block.data };
    });

    const metadata = draft.metadata && typeof draft.metadata === "object" && !Array.isArray(draft.metadata) ? { ...draft.metadata } : {};
    delete metadata.slug;
    const seo = metadata.seo;
    if (seo && typeof seo === "object" && !Array.isArray(seo)) {
      const clean = { ...seo };
      delete clean.canonical;
      metadata.seo = clean;
    }
    const ids = [...new Set(draft.mediaUses.map(({ mediaId }) => mediaId))].sort();
    for (const mediaId of ids) await lockMedia(tx, mediaId);
    if (ids.length !== await tx.media.count({ where: { id: { in: ids }, status: "READY" } })) {
      throw new ConflictException("Recupera las imágenes del artículo antes de duplicarlo");
    }
    const media = draft.mediaUses.map(({ location, ...use }) => {
      const match = /^block:([^:]+):(.+)$/.exec(location);
      const blockId = match && blockIds.get(match[1]);
      return { ...use, location: blockId ? `block:${blockId}:${match[2]}` : location };
    });
    const copy = await tx.content.create({
      data: {
        id: randomUUID(), locale: draft.content.locale, kind: "ARTICLE",
        draft: { create: {
          title, blocks: blocks as unknown as Prisma.InputJsonArray,
          metadata: metadata as Prisma.InputJsonObject, schemaVersion: draft.schemaVersion,
          authorId: draft.authorId,
          ...(media.length > 0 && { mediaUses: { createMany: { data: media } } }),
          ...(draft.taxonomies.length > 0 && { taxonomies: { createMany: { data: draft.taxonomies } } }),
        } },
      },
      select: { id: true, draft: { select: { title: true } } },
    });
    await recordActivity(tx, { actorId, action: "content.article.duplicate", entityType: "Content", entityId: copy.id, result: "success" });
    return copy;
  });
}
