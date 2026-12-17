import {articleBody} from "../posts/article-body";
import { publishedRelated } from "../public/published-related";
import { randomUUID } from "node:crypto";
import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { lockMedia } from "../media/media-lock";
import { validateEditorialBlocks, visibleEditorialBlocks } from "../content/block-registry";
import { createPreviewGrant } from "./preview-grant";

function trustedOrigin(raw?: string) {
  const own = new URL(process.env.BUSTOS_ADMIN_ORIGIN ?? "http://127.0.0.1:3410").origin;
  // código nuevo edizon
  const renderer = process.env.BUSTOS_PREVIEW_RENDER_ORIGIN ?? (
    process.env.BUSTOS_SITE_ENV !== "production" ? "http://127.0.0.1:3431" : undefined
  );
  const origins = new Set([own, ...(renderer ? [new URL(renderer).origin] : [])]);
  const selected = raw ?? own;
  if (!origins.has(selected)) throw new BadRequestException("Origen de vista previa no permitido");
  return selected;
}

const mediaSelect = {
  location: true, mediaId: true, altOverride: true, decorative: true,
  media: { select: { alt: true, width: true, height: true } },
} satisfies Prisma.MediaUseSelect;

@Injectable()
export class PreviewService {
  constructor(private readonly db: PrismaService) {}

  async issue(id: string, source: "draft" | "revision", rawOrigin: string | undefined, canReadMedia: boolean) {
    const origin = trustedOrigin(rawOrigin);
    const snapshotId = randomUUID();
    let grant;
    try {
      grant = createPreviewGrant({ kind: "snapshot", origin, id: snapshotId });
    } catch {
      throw new ServiceUnavailableException("La vista previa aún no está configurada");
    }

    await this.db.$transaction(async (tx) => {
      const shape = {
        title: true, blocks: true, metadata: true,
        content: { select: { id: true, locale: true, kind: true } },
        mediaUses: { select: mediaSelect },
      } as const;
      const draft = source === "draft" ? await tx.draft.findFirst({
        where: { contentId: id, content: { archivedAt: null } },
        select: { ...shape, lockVersion: true,
          pendingRoute: { select: { path: true } },
          author: { select: { id: true, archivedAt: true, publishedRevision: { select: { title: true } } } },
          taxonomies: { select: { taxonomy: { select: { id: true, kind: true, name: true, slug: true } } } },
        },
      }) : null;
      const revision = source === "revision" ? await tx.revision.findFirst({
        where: { id, content: { archivedAt: null } },
        select: { ...shape, sequence: true,
          authors: { select: { snapshot: true } }, taxonomies: { select: { snapshot: true } },
        },
      }) : null;
      const data = draft ?? revision;
      if (!data) throw new NotFoundException("No se encontró contenido para previsualizar");
      const blocks = visibleEditorialBlocks(validateEditorialBlocks(data.content.kind, data.blocks));
      const visible = new Set(blocks.map((block) => block.id));
      const uses = canReadMedia ? data.mediaUses.filter(({ location }) =>
        visible.has(/^block:([^:]+):/.exec(location)?.[1] ?? "")) : [];
      for (const id of [...new Set(uses.map(({ mediaId }) => mediaId))].sort()) {
        await lockMedia(tx, id);
      }
      const route = await tx.route.findFirst({
        where: { contentId: data.content.id, locale: data.content.locale, redirectSource: null }, select: { path: true },
      });
      const author = draft?.author;
      const authors = revision?.authors.map(({ snapshot }) => snapshot) ??
        (author?.archivedAt === null && author.publishedRevision ? [{ id: author.id, name: author.publishedRevision.title }] : []);
      const taxonomies = revision?.taxonomies.map(({ snapshot }) => snapshot) ?? draft?.taxonomies.map(({ taxonomy }) => taxonomy) ?? [];
      const related = await publishedRelated(tx, data.content.locale, blocks);
      const document = {
        id: data.content.id,
        path: draft?.pendingRoute?.path ?? route?.path ?? (data.content.locale === "en" ? "/en/vista-previa" : "/vista-previa"),
        locale: data.content.locale,
        revision: { id: snapshotId, sequence: draft?.lockVersion ?? revision?.sequence ?? 1, blocks:data.content.kind==="ARTICLE"?articleBody(blocks):blocks },
        metadata: {
          ...(data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata) ? data.metadata : {}),
          title: data.title, kind: data.content.kind, related,
          ...(data.content.kind === "ARTICLE" && { authors, taxonomies }),
          media: Object.fromEntries(uses.map((use) => [
            use.location, {
              id: use.mediaId, width: use.media.width, height: use.media.height,
              alt: use.decorative ? "" : use.altOverride ?? use.media.alt ?? "",
            },
          ])),
        },
      };
      await tx.previewSnapshot.create({
        data: {
          id: snapshotId, origin, expiresAt: grant.expiresAt, document: document as unknown as Prisma.InputJsonValue,
          ...(uses.length && { mediaUses: { createMany: { data: uses.map(({ media: _, ...use }) => use) } } }),
        },
      });
    }, { isolationLevel: "RepeatableRead" });

    return { token: grant.token, revisionId: snapshotId, expiresAt: grant.expiresAt };
  }

  async document(id: string, origin: string) {
    const snapshot = await this.db.previewSnapshot.findFirst({
      where: { id, origin, expiresAt: { gt: new Date() } }, select: { document: true },
    });
    if (!snapshot) throw new NotFoundException();
    return snapshot.document;
  }
}
