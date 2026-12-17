// código nuevo edizon
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Put, Query, Redirect, Req } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { RequirePermissions } from "../access/permissions";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { publicationLocale, publicationPath } from "../publication/publication-path";

export function legacyPath(value: unknown) {
  if (typeof value !== "string" || value.length > 500 ||
    !/^\/(?:[a-zA-Z0-9_~!$&'()+.,;=@-]|%[0-9A-Fa-f]{2})+(?:\/(?:[a-zA-Z0-9_~!$&'()+.,;=@-]|%[0-9A-Fa-f]{2})+)*\/?$/.test(value) ||
    value.split("/").some((segment) => /^(?:\.|%2e)+$/i.test(segment)) || /%(?:2f|5c|00)/i.test(value) ||
    /^\/(?:api|preview|_next|cms-media|images|\.well-known|robots\.txt|sitemap\.xml|favicon\.ico|icon\.png|es)(?:\/|$)/i.test(value) || value === "/en" || value === "/en/") {
    throw new BadRequestException("Introduce una ruta heredada interna válida");
  }
  return value;
}

@Controller("api/admin/redirects")
@RequirePermissions("seo.manage")
export class RedirectsController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  list() {
    return this.db.redirect.findMany({
      orderBy: [{ createdAt: "desc" }, { sourceId: "asc" }], take: 100,
      // código nuevo edizon
      select: { sourceId: true, source: { select: { path: true } }, target: { select: { path: true } } },
    });
  }

  @Put()
  async save(@Body() body: { source?: unknown; target?: unknown }, @Req() request: { operator: { id: string } }) {
    const sourcePath = legacyPath(body?.source);
    const locale = publicationLocale(sourcePath);
    const targetPath = publicationPath(body?.target, locale);
    if (sourcePath === targetPath) throw new BadRequestException("El origen y el destino deben ser diferentes");
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Route" WHERE locale = ${locale} AND path = ${targetPath} FOR SHARE`;
        const target = await tx.route.findFirst({
          where: { locale, path: targetPath, redirectSource: null, content: { archivedAt: null, publishedRevisionId: { not: null } } },
          select: { id: true },
        });
        if (!target) throw new BadRequestException("Selecciona un destino directo publicado en el mismo idioma");
        await tx.$queryRaw`SELECT id FROM "Route" WHERE locale = ${locale} AND path = ${sourcePath} FOR UPDATE`;
        const source = await tx.route.findUnique({
          where: { locale_path: { locale, path: sourcePath } },
          select: { id: true, contentId: true, pendingDraft: { select: { contentId: true } }, _count: { select: { redirectTargets: true } } },
        });
        if (source && (source.contentId || source.pendingDraft || source._count.redirectTargets)) {
          throw new ConflictException("El origen está asignado a contenido o ya es destino de otra regla");
        }
        const sourceId = source?.id ?? (await tx.route.create({ data: { locale, path: sourcePath }, select: { id: true } })).id;
        await tx.redirect.upsert({ where: { sourceId }, create: { sourceId, targetId: target.id }, update: { targetId: target.id } });
        await tx.outbox.create({ data: {
          eventKey: `redirect.save:${sourceId}:${randomUUID()}`, eventType: "redirect.updated",
          payload: { routes: [sourcePath, targetPath] },
        } });
        await recordActivity(tx, { actorId: request.operator.id, action: "seo.redirect.save", entityType: "Route", entityId: sourceId, result: "success" });
        return { sourceId, source: sourcePath, target: targetPath, statusCode: 301 };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("La ruta de origen cambió. Intenta de nuevo.");
      }
      throw error;
    }
  }

  // código nuevo edizon
  // Qué hace: actualiza la ruta origen o destino de una redirección 301 existente.
  // Para qué: permitir editar reglas desde /redirecciones sin perder consistencia ni crear bucles.
  // Pasos: valida origen y destino publicado en el mismo idioma, reemplaza o actualiza el registro en transacción y registra auditoría.
  // Cómo cambiarla: agrega validación de código HTTP si en el futuro se soportan 302 o 308.
  @Patch(":sourceId")
  async update(
    @Param("sourceId", ParseUUIDPipe) currentSourceId: string,
    @Body() body: { source?: unknown; target?: unknown },
    @Req() request: { operator: { id: string } },
  ) {
    const sourcePath = legacyPath(body?.source);
    const locale = publicationLocale(sourcePath);
    const targetPath = publicationPath(body?.target, locale);
    if (sourcePath === targetPath) throw new BadRequestException("El origen y el destino deben ser diferentes");
    return this.db.$transaction(async (tx) => {
      const existing = await tx.redirect.findUnique({
        where: { sourceId: currentSourceId },
        select: { sourceId: true, source: { select: { path: true } } },
      });
      if (!existing) throw new NotFoundException("No se encontró la redirección");

      await tx.$queryRaw`SELECT id FROM "Route" WHERE locale = ${locale} AND path = ${targetPath} FOR SHARE`;
      const target = await tx.route.findFirst({
        where: { locale, path: targetPath, redirectSource: null, content: { archivedAt: null, publishedRevisionId: { not: null } } },
        select: { id: true },
      });
      if (!target) throw new BadRequestException("Selecciona un destino directo publicado en el mismo idioma");

      if (existing.source.path === sourcePath) {
        await tx.redirect.update({ where: { sourceId: currentSourceId }, data: { targetId: target.id } });
        await tx.outbox.create({
          data: {
            eventKey: `redirect.update:${currentSourceId}:${randomUUID()}`,
            eventType: "redirect.updated",
            payload: { routes: [sourcePath, targetPath] },
          },
        });
        await recordActivity(tx, { actorId: request.operator.id, action: "seo.redirect.update", entityType: "Route", entityId: currentSourceId, result: "success" });
        return { sourceId: currentSourceId, source: sourcePath, target: targetPath, statusCode: 301 };
      }

      await tx.$queryRaw`SELECT id FROM "Route" WHERE locale = ${locale} AND path = ${sourcePath} FOR UPDATE`;
      const source = await tx.route.findUnique({
        where: { locale_path: { locale, path: sourcePath } },
        select: { id: true, contentId: true, pendingDraft: { select: { contentId: true } }, redirectSource: { select: { sourceId: true } }, _count: { select: { redirectTargets: true } } },
      });
      if (source && (source.contentId || source.pendingDraft || source._count.redirectTargets || source.redirectSource)) {
        throw new ConflictException("La nueva ruta de origen ya está en uso");
      }
      const nextSourceId = source?.id ?? (await tx.route.create({ data: { locale, path: sourcePath }, select: { id: true } })).id;
      await tx.redirect.delete({ where: { sourceId: currentSourceId } });
      await tx.redirect.create({ data: { sourceId: nextSourceId, targetId: target.id } });
      await tx.route.deleteMany({
        where: { id: currentSourceId, contentId: null, pendingDraft: null, redirectTargets: { none: {} }, redirectSource: null },
      });
      await tx.outbox.create({
        data: {
          eventKey: `redirect.update:${nextSourceId}:${randomUUID()}`,
          eventType: "redirect.updated",
          payload: { routes: [existing.source.path, sourcePath, targetPath] },
        },
      });
      await recordActivity(tx, { actorId: request.operator.id, action: "seo.redirect.update", entityType: "Route", entityId: nextSourceId, result: "success" });
      return { sourceId: nextSourceId, source: sourcePath, target: targetPath, statusCode: 301 };
    });
  }

  // código nuevo edizon
  // Qué hace: elimina una redirección 301 y libera su ruta origen huérfana.
  // Para qué: corregir reglas obsoletas o equivocadas directamente desde /redirecciones sin usar la base de datos.
  // Pasos: borra la regla dentro de una transacción, limpia la ruta origen si no está asignada y registra el cambio.
  // Cómo cambiarla: conserva la ruta origen si deseas mantener un historial distinto en Route.
  @Delete(":sourceId")
  async remove(@Param("sourceId", ParseUUIDPipe) sourceId: string, @Req() request: { operator: { id: string } }) {
    return this.db.$transaction(async (tx) => {
      const existing = await tx.redirect.findUnique({
        where: { sourceId },
        select: { source: { select: { path: true } }, target: { select: { path: true } } },
      });
      if (!existing) throw new NotFoundException("No se encontró la redirección");
      await tx.redirect.delete({ where: { sourceId } });
      await tx.route.deleteMany({
        where: { id: sourceId, contentId: null, pendingDraft: null, redirectTargets: { none: {} }, redirectSource: null },
      });
      await tx.outbox.create({
        data: {
          eventKey: `redirect.delete:${sourceId}:${randomUUID()}`,
          eventType: "redirect.updated",
          payload: { routes: [existing.source.path, existing.target.path] },
        },
      });
      await recordActivity(tx, { actorId: request.operator.id, action: "seo.redirect.delete", entityType: "Route", entityId: sourceId, result: "success" });
      return { deleted: true, sourceId };
    });
  }
}

@Controller("api/v1/public/redirect")
export class PublicRedirectController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  @Redirect()
  async resolve(@Query("path") rawPath?: string) {
    const path = legacyPath(rawPath);
    const row = await this.db.redirect.findFirst({
      where: { source: { path, locale: publicationLocale(path) },
        target: { redirectSource: null, content: { archivedAt: null, publishedRevisionId: { not: null } } } },
      select: { target: { select: { path: true } } },
    });
    if (!row) throw new NotFoundException("No hay una redirección publicada para esta ruta");
    return { url: row.target.path, statusCode: 301 };
  }
}
