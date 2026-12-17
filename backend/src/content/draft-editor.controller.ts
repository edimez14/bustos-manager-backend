import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Req } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { DraftEditorService } from "./draft-editor.service";

function isBaseRevision(value: unknown): value is string | null {
  return value === null || typeof value === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
}

@Controller("api/admin/drafts")
export class DraftEditorController {
  constructor(private readonly drafts: DraftEditorService) {}

  @Get(":id/editor")
  @RequirePermissions("content.read")
  read(@Param("id", ParseUUIDPipe) id: string) {
    return this.drafts.read(id);
  }

  @Post(":id/blocks")
  @RequirePermissions("content.write")
  add(
    @Param("id", ParseUUIDPipe) id: string,
    // código nuevo edizon
    @Body() body: { type?: unknown; data?: unknown; variant?: unknown; lockVersion?: unknown; baseRevisionId?: unknown; imageChoices?: unknown; style?: unknown; edits?: unknown; elements?: unknown; textStyles?: unknown; iconOverrides?: unknown; imageOverrides?: unknown; boxOverrides?: unknown; insertAfterBlockId?: unknown; sectionName?: unknown; notes?: unknown; locked?: unknown } | undefined,
    @Req() request: { operator: { id: string; permissions: string[] } },
  ) {
    if (!body || typeof body.type !== "string" || typeof body.variant !== "string" ||
      typeof body.lockVersion !== "number" || !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 1 || !isBaseRevision(body.baseRevisionId)) {
      throw new BadRequestException("Datos del bloque inválidos");
    }
    return this.drafts.add(id, body.type, body.lockVersion, body.baseRevisionId, body.data, body.variant, body.imageChoices,
      request.operator.id, request.operator.permissions.includes("media.read"), body.style,
      typeof body.insertAfterBlockId === "string" ? body.insertAfterBlockId : undefined, body.edits, body.elements, body.textStyles, body.iconOverrides,
      { sectionName: body.sectionName, notes: body.notes, locked: body.locked }, body.imageOverrides, body.boxOverrides);
  }

  @Post(":id/blocks/:blockId/duplicate")
  @RequirePermissions("content.write")
  duplicate(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("blockId") blockId: string,
    @Body() body: { lockVersion?: unknown } | undefined,
    @Req() request: { operator: { id: string; permissions: string[] } },
  ) {
    if (typeof body?.lockVersion !== "number" || !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 1) {
      throw new BadRequestException("Datos del bloque inválidos");
    }
    return this.drafts.duplicate(id, blockId, body.lockVersion,
      request.operator.id, request.operator.permissions.includes("media.read"));
  }

  @Patch(":id/blocks/:blockId/order")
  @RequirePermissions("content.write")
  move(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("blockId") blockId: string,
    @Body() body: { lockVersion?: unknown; direction?: unknown } | undefined,
    @Req() request: { operator: { id: string } },
  ) {
    if (!body || typeof body.lockVersion !== "number" || !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 1 ||
      (body.direction !== "up" && body.direction !== "down")) {
      throw new BadRequestException("Datos de orden inválidos");
    }
    return this.drafts.move(id, blockId, body.lockVersion, body.direction, request.operator.id);
  }

  @Patch(":id/blocks/:blockId/visibility")
  @RequirePermissions("content.write")
  visibility(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("blockId") blockId: string,
    @Body() body: { lockVersion?: unknown; visible?: unknown } | undefined,
    @Req() request: { operator: { id: string } },
  ) {
    if (!body || typeof body.lockVersion !== "number" || !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 1 ||
      typeof body.visible !== "boolean") throw new BadRequestException("Datos de visibilidad inválidos");
    return this.drafts.visibility(id, blockId, body.lockVersion, body.visible, request.operator.id);
  }

  @Patch(":id/blocks/:blockId/remove")
  @RequirePermissions("content.write")
  remove(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("blockId") blockId: string,
    @Body() body: { lockVersion?: unknown; confirm?: unknown } | undefined,
    @Req() request: { operator: { id: string } },
  ) {
    if (!body || typeof body.lockVersion !== "number" || !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 1 ||
      body.confirm !== true) throw new BadRequestException("Confirma que deseas quitar el bloque");
    return this.drafts.remove(id, blockId, body.lockVersion, request.operator.id);
  }

  // código nuevo edizon
  @Patch(":id/meta")
  @RequirePermissions("content.write")
  meta(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { lockVersion?: unknown; title?: unknown; notes?: unknown } | undefined,
    @Req() request: { operator: { id: string } },
  ) {
    if (!body || typeof body.lockVersion !== "number" || !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 1) {
      throw new BadRequestException("Datos de metadatos del borrador inválidos");
    }
    return this.drafts.updateMeta(id, body.lockVersion, body.title, body.notes, request.operator.id);
  }

  // código nuevo edizon
  @Patch(":id/article")
  @RequirePermissions("content.write")
  saveArticle(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: {
      title?: unknown;
      eyebrow?: unknown;
      intro?: unknown;
      coverImageId?: unknown;
      imageLayout?: unknown;
      imagePosition?: unknown;
      document?: unknown;
      notes?: unknown;
      lockVersion?: unknown;
      baseRevisionId?: unknown;
      articleFields?: unknown;
      heroImageChoices?: unknown;
      bodyImageChoices?: unknown;
    } | undefined,
    @Req() request: { operator: { id: string; permissions: string[] } },
  ) {
    if (!body || typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 180 ||
      typeof body.lockVersion !== "number" || !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 1 ||
      !isBaseRevision(body.baseRevisionId)) {
      throw new BadRequestException("Revisa el título y la versión del artículo antes de guardar");
    }
    return this.drafts.saveArticle(
      id,
      body.lockVersion,
      body.baseRevisionId,
      {
        title: body.title,
        eyebrow: body.eyebrow,
        intro: body.intro,
        coverImageId: body.coverImageId,
        imageLayout: body.imageLayout,
        imagePosition: body.imagePosition,
        document: body.document,
        notes: body.notes,
        articleFields: body.articleFields,
        heroImageChoices: body.heroImageChoices,
        bodyImageChoices: body.bodyImageChoices,
      },
      request.operator.id,
      request.operator.permissions.includes("media.read"),
    );
  }

  @Patch(":id/blocks/:blockId")
  @RequirePermissions("content.write")
  edit(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("blockId") blockId: string,
    // código nuevo edizon
    @Body() body: { data?: unknown; variant?: unknown; lockVersion?: unknown; baseRevisionId?: unknown; imageChoices?: unknown; style?: unknown; edits?: unknown; elements?: unknown; textStyles?: unknown; iconOverrides?: unknown; imageOverrides?: unknown; boxOverrides?: unknown; sectionName?: unknown; notes?: unknown; locked?: unknown } | undefined,
    @Req() request: { operator: { id: string; permissions: string[] } },
  ) {
    if (!body || typeof body.variant !== "string" || typeof body.lockVersion !== "number" ||
      !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 1 || !isBaseRevision(body.baseRevisionId)) {
      throw new BadRequestException("Datos de edición inválidos");
    }
    return this.drafts.edit(id, blockId, body.lockVersion, body.baseRevisionId, body.data, body.variant, body.imageChoices,
      request.operator.id, request.operator.permissions.includes("media.read"), body.style, body.edits, body.elements, body.textStyles, body.iconOverrides,
      { sectionName: body.sectionName, notes: body.notes, locked: body.locked }, body.imageOverrides, body.boxOverrides);
  }
}
