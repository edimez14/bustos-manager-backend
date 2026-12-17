import { ForbiddenException, BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { recordActivity } from "../audit/audit.service";
import { validateEditorialBlocks } from "../content/block-registry";
import { PrismaService } from "../database/prisma.service";
import { lockMedia } from "../media/media-lock";

@Injectable()
export class RevisionRestoreService {
  constructor(private readonly db: PrismaService) {}

  async restore(contentId: string, revisionId: string, lockVersion: number, actorId: string, manageSettings=false) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Content" WHERE id = ${contentId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${contentId}::uuid FOR NO KEY UPDATE`;
      const draft = await tx.draft.findFirst({
        where: { contentId, content: { archivedAt: null } },
        select: {
          lockVersion: true,
          content: { select: { kind: true, publishedRevisionId: true } },
          mediaUses: { select: { mediaId: true } },
        },
      });
      if (!draft) throw new NotFoundException("El borrador no está disponible");
      if(draft.content.kind==="SITE_SETTINGS" && !manageSettings) throw new ForbiddenException();
      if (draft.lockVersion !== lockVersion) throw new ConflictException("El borrador cambió. Revisa la versión actual antes de restaurar.");

      const revision = await tx.revision.findUnique({
        where: { contentId_id: { contentId, id: revisionId } },
        select: {
          sequence: true, schemaVersion: true, title: true, blocks: true, metadata: true,
          authors: { orderBy: { authorId: "asc" }, select: { authorId: true }, take: 1 },
          taxonomies: { select: { taxonomyId: true } },
          mediaUses: { select: { mediaId: true, location: true, altOverride: true, decorative: true } },
        },
      });
      if (!revision) throw new NotFoundException("No se encontró la revisión para este contenido");
      const blocks = validateEditorialBlocks(draft.content.kind, revision.blocks);
      if (blocks.some((block) => block.version !== revision.schemaVersion)) {
        throw new BadRequestException("La estructura de esta revisión requiere una migración antes de restaurarla");
      }

      const ids = [...new Set([...draft.mediaUses, ...revision.mediaUses].map(({ mediaId }) => mediaId))].sort();
      for (const id of ids) await lockMedia(tx, id);
      const sourceIds = [...new Set(revision.mediaUses.map(({ mediaId }) => mediaId))];
      if (await tx.media.count({ where: { id: { in: sourceIds }, status: "READY" } }) !== sourceIds.length) {
        throw new ConflictException("Restaura los archivos de la revisión en la biblioteca antes de continuar");
      }

      await tx.mediaUse.deleteMany({ where: { draftId: contentId } });
      if (revision.mediaUses.length) {
        await tx.mediaUse.createMany({ data: revision.mediaUses.map((use) => ({ ...use, draftId: contentId })) });
      }
      if (draft.content.kind === "ARTICLE") {
        await tx.draftTaxonomy.deleteMany({ where: { draftId: contentId } });
        if (revision.taxonomies.length) await tx.draftTaxonomy.createMany({
          data: revision.taxonomies.map(({ taxonomyId }) => ({ draftId: contentId, taxonomyId })),
        });
      }
      const updated = await tx.draft.update({
        where: { contentId },
        data: {
          baseRevisionId: draft.content.publishedRevisionId,
          ...(draft.content.kind === "ARTICLE" && { authorId: revision.authors[0]?.authorId ?? null }),
          lockVersion: { increment: 1 }, schemaVersion: revision.schemaVersion, title: revision.title,
          blocks: revision.blocks as Prisma.InputJsonValue,
          metadata: revision.metadata === null ? Prisma.JsonNull : Object.fromEntries(
            Object.entries(revision.metadata).filter(([key])=>key!=="localePeer")
          ) as Prisma.InputJsonObject,
        },
        select: { lockVersion: true },
      });
      await recordActivity(tx, { actorId, action: "content.restore-draft", entityType: "Revision", entityId: revisionId, result: "success" });
      return { contentId, sequence: revision.sequence, lockVersion: updated.lockVersion };
    });
  }
}
