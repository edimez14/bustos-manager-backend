import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Put, Req } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { RequirePermissions } from "../access/permissions";
import { recordActivity } from "../audit/audit.service";
import { validateEditorialBlocks } from "../content/block-registry";
import { lockMedia } from "../media/media-lock";
import { PrismaService } from "../database/prisma.service";
import { editorialReview } from "./editorial-review";
import { effectiveSeo, jsonObject, seoDefaults } from "./seo-metadata";

const editorial = { in: ["PAGE", "ARTICLE"] } as const;
const activeContent = { archivedAt: null, kind: { in: [...editorial.in] } };

function field(value: unknown, max: number) {
  if (typeof value !== "string" || value.length > max) throw new BadRequestException("Revisa la longitud de los campos SEO");
  return value.trim().replace(/\s+/g, " ");
}

@Controller("api/admin/drafts")
@RequirePermissions("content.read", "seo.manage")
export class SeoEditorController {
  constructor(private readonly db: PrismaService) {}

  @Get(":id/seo")
  async read(@Param("id", ParseUUIDPipe) id: string) {
    const draft = await this.db.draft.findFirst({
      where: { contentId: id, content: activeContent },
      select: { title: true, blocks: true, metadata: true, lockVersion: true, content: { select: { kind: true } },
        mediaUses: { select: { location: true, altOverride: true, decorative: true, media: { select: { alt: true, status: true } } } },
      },
    });
    if (!draft) throw new NotFoundException("No se encontró la página o el artículo");
    const blocks = validateEditorialBlocks(draft.content.kind, draft.blocks);
    return {
      lockVersion: draft.lockVersion, seo: jsonObject(jsonObject(draft.metadata).seo),
      review: editorialReview(draft.title, blocks, draft.metadata, draft.mediaUses),
      defaults: seoDefaults(draft.title, blocks), effective: effectiveSeo(draft.title, blocks, draft.metadata),
    };
  }

  @Put(":id/seo/basic")
  @RequirePermissions("content.read", "content.write", "seo.manage")
  save(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { title?: unknown; description?: unknown; lockVersion?: unknown },
    @Req() request: { operator: { id: string } },
  ) {
    const version = body?.lockVersion;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
      throw new BadRequestException("Revisa la versión del borrador");
    }
    const title = field(body.title, 180);
    const description = field(body.description, 400);
    return this.update(id, version, request.operator.id, { title, description }, "basic");
  }

  @Put(":id/seo/advanced")
  @RequirePermissions("content.read", "content.write", "seo.manage")
  advanced(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { canonical?: unknown; indexable?: unknown; ogTitle?: unknown; ogDescription?: unknown; image?: unknown; lockVersion?: unknown },
    @Req() request: { operator: { id: string; permissions: string[] } },
  ) {
    const version = body?.lockVersion;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1 ||
      typeof body.indexable !== "boolean") throw new BadRequestException("Revisa la versión y la opción de indexación");
    const canonical = field(body.canonical, 1800);
    if (canonical) {
      try {
        const url = new URL(canonical);
        if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.hash || /[\s\\]/.test(canonical)) throw new Error();
      } catch {
        throw new BadRequestException("La dirección canónica debe ser HTTPS y no puede incluir credenciales ni anclas");
      }
    }

    let image: { id: string; alt: string } | null | undefined;
    if (body.image !== undefined) {
      if (!request.operator.permissions.includes("media.read")) throw new ForbiddenException("Acceso a la biblioteca requerido");
      if (body.image === null) image = null;
      else {
        const value = body.image as { id?: unknown; alt?: unknown };
        if (typeof value.id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.id)) {
          throw new BadRequestException("Selecciona una imagen válida");
        }
        image = { id: value.id, alt: field(value.alt ?? "", 250) };
      }
    }
    return this.update(id, version, request.operator.id, {
      canonical, indexable: body.indexable, ogTitle: field(body.ogTitle, 180), ogDescription: field(body.ogDescription, 400),
    }, "advanced", image);
  }

  private update(id: string, version: number, actorId: string, fields: Record<string, string | boolean>,
    operation: "basic" | "advanced", image?: { id: string; alt: string } | null,
  ) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${id}::uuid FOR NO KEY UPDATE`;
      const draft = await tx.draft.findFirst({
        where: { contentId: id, content: activeContent },
        select: { lockVersion: true, metadata: true },
      });
      if (!draft) throw new NotFoundException("No se encontró la página o el artículo");
      if (draft.lockVersion !== version) throw new ConflictException("El borrador cambió. Recarga antes de guardar SEO.");
      const metadata = jsonObject(draft.metadata);
      const seo = { ...jsonObject(metadata.seo) };
      for (const [key, value] of Object.entries(fields)) {
        if (value === "") delete seo[key];
        else seo[key] = value;
      }
      if (image !== undefined) {
        const location = "seo:open-graph";
        if (image) {
          await lockMedia(tx, image.id);
          if (!await tx.media.findFirst({ where: { id: image.id, status: "READY", mime: { startsWith: "image/" } } })) {
            throw new BadRequestException("La imagen seleccionada no está disponible");
          }
          await tx.mediaUse.upsert({
            where: { draftId_location: { draftId: id, location } },
            create: { draftId: id, location, mediaId: image.id, altOverride: image.alt || null },
            update: { mediaId: image.id, altOverride: image.alt || null },
          });
          seo.imageId = image.id;
        } else {
          await tx.mediaUse.deleteMany({ where: { draftId: id, location } });
          delete seo.imageId;
        }
      }
      const updated = await tx.draft.update({
        where: { contentId: id }, data: { metadata: { ...metadata, seo } as Prisma.InputJsonObject, lockVersion: { increment: 1 } },
        select: { lockVersion: true },
      });
      await recordActivity(tx, { actorId, action: `content.seo.${operation}`, entityType: "Content", entityId: id, result: "success" });
      return { ...updated, seo };
    });
  }
}
