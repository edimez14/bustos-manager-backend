import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Put } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { PrismaService } from "../database/prisma.service";
import { lockMedia } from "./media-lock";

function optionalText(value: unknown) {
  if (value === null) return null;
  if (typeof value !== "string" || !value.trim() || value.length > 250) {
    throw new BadRequestException("Introduce un texto alternativo de hasta 250 caracteres");
  }
  return value.trim();
}

@Controller("api/admin")
export class MediaAltController {
  constructor(private readonly db: PrismaService) {}

  @Patch("media/:id/alt")
  @RequirePermissions("media.write")
  async updateDefaultAlt(@Param("id", ParseUUIDPipe) id: string, @Body() body: { alt?: unknown } | undefined) {
    const alt = optionalText(body?.alt);
    const changed = await this.db.media.updateMany({
      where: { id, status: "READY", mime: { startsWith: "image/" } }, data: { alt },
    });
    if (!changed.count) throw new NotFoundException("No se encontró la imagen");
    return { alt };
  }

  @Get("drafts/:draftId/media")
  @RequirePermissions("content.read", "media.read")
  async list(@Param("draftId", ParseUUIDPipe) draftId: string) {
    if (!await this.db.draft.findFirst({ where: { contentId: draftId, content: { archivedAt: null } } })) {
      throw new NotFoundException("El borrador no está disponible");
    }
    const items = await this.db.mediaUse.findMany({
      where: { draftId, media: { mime: { startsWith: "image/" } } },
      orderBy: { location: "asc" },
      select: { id: true, location: true, altOverride: true, decorative: true, media: { select: { id: true, name: true, alt: true } } },
    });
    return items.map((item) => ({
      ...item, effectiveAlt: item.decorative ? "" : item.altOverride ?? item.media.alt,
    }));
  }

  @Put("drafts/:draftId/media/:location")
  @RequirePermissions("content.write", "media.read")
  async setUse(
    @Param("draftId", ParseUUIDPipe) draftId: string,
    @Param("location") location: string,
    @Body() body: { mediaId?: unknown; alt?: unknown; mode?: unknown } | undefined,
  ) {
    if (!body || typeof body.mediaId !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(body.mediaId) ||
      !/^[a-zA-Z0-9_.:-]{1,140}$/.test(location) ||
      (body.mode !== "inherit" && body.mode !== "text" && body.mode !== "decorative")) {
      throw new BadRequestException("Revisa la imagen y su descripción");
    }

    const mediaId = body.mediaId;
    const decorative = body.mode === "decorative";
    const altOverride = body.mode === "text" ? optionalText(body.alt) : null;
    if (body.mode === "text" && altOverride === null) {
      throw new BadRequestException("Introduce el texto de este uso");
    }

    return this.db.$transaction(async (tx) => {
      await lockMedia(tx, mediaId);
      const media = await tx.media.findFirst({
        where: { id: mediaId, status: "READY", mime: { startsWith: "image/" } }, select: { alt: true },
      });
      if (!media) throw new NotFoundException("No se encontró la imagen");
      const draft = await tx.draft.findFirst({ where: { contentId: draftId, content: { archivedAt: null } } });
      if (!draft) throw new NotFoundException("El borrador no está disponible");

      const data = { mediaId, altOverride, decorative };
      const use = await tx.mediaUse.upsert({
        where: { draftId_location: { draftId, location } },
        update: data,
        create: { draftId, location, ...data },
        select: { id: true, location: true },
      });
      return { ...use, effectiveAlt: decorative ? "" : altOverride ?? media.alt };
    });
  }
}
