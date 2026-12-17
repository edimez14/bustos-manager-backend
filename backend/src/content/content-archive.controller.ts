import { randomUUID } from "node:crypto";
// código nuevo edizon
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Query, NotFoundException, Param, ParseUUIDPipe, Post, Req } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { publishedAuthor } from "../posts/article-author";
import { lockMedia } from "../media/media-lock";
import { validateEditorialBlocks } from "./block-registry";
import { catalogKinds } from "./catalog.service";

const archivableKinds = [...catalogKinds, "ARTICLE"] as const;
const protectedRoutes = new Set(["/", "/en", "/contacto", "/en/contact", "/privacidad", "/en/privacy"]);

@Controller("api/admin/catalog")
export class ContentArchiveController {
  constructor(private readonly db: PrismaService) {}

  @Post(":id/archive")
  @RequirePermissions("content.write", "content.publish")
  archive(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { confirm?: unknown; lockVersion?: unknown } | undefined,
    @Req() request: { operator: { id: string } },
  ) {
    const version = body?.lockVersion;
    if (body?.confirm !== true || typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
      throw new BadRequestException("Confirma el archivado del borrador actual");
    }
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Content" WHERE id = ${id}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${id}::uuid FOR NO KEY UPDATE`;
      const content = await tx.content.findFirst({
        where: { id, kind: { in: [...archivableKinds] } },
        select: {
          archivedAt: true, publishedRevisionId: true, kind: true,
          draft: { select: { lockVersion: true } },
          routes: { where: { redirectSource: null }, select: { path: true } },
        },
      });
      if (!content?.draft) throw new NotFoundException("No se encontró la página o entrada");
      if (content.archivedAt) return { id, archived: true };
      if (content.draft.lockVersion !== version) throw new ConflictException("El borrador cambió. Recarga la página antes de archivar.");
      const routes = content.routes.map(({ path }) => path);
      if (routes.some((path) => protectedRoutes.has(path))) {
        throw new ConflictException("Esta página es necesaria para el sitio y está protegida");
      }
      const archivedAt = new Date();
      if (content.kind === "ARTICLE") await tx.publicationJob.updateMany({
        where: { contentId: id, status: "PENDING" },
        data: { status: "CANCELLED", finishedAt: archivedAt },
      });
      await tx.content.update({ where: { id }, data: { archivedAt, publishedRevisionId: null, publishedAt: null } });
      await tx.draft.update({ where: { contentId: id }, data: { lockVersion: { increment: 1 } } });
      await tx.outbox.create({
        data: {
          eventKey: `content.archive:${id}:${randomUUID()}`, eventType: "content.archived",
          payload: { id, routes, revisionId: content.publishedRevisionId },
        },
      });
      await recordActivity(tx, { actorId: request.operator.id, action: "content.archive", entityType: "Content", entityId: id, result: "success" });
      return { id, archived: true };
    });
  }
  @Get("trash")
  @RequirePermissions("content.read")
  // código nuevo edizon
  async trash(@Query("page") rawPage?: string, @Query("q") rawQ?: string) {
    const page = rawPage === undefined ? 1 : Number(rawPage);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new BadRequestException("Número de página inválido");
    const q = typeof rawQ === "string" ? rawQ.trim().slice(0, 100) : "";
    const limit = 20;
    const rows = await this.db.draft.findMany({
      where: {
        content: { archivedAt: { not: null }, kind: { in: [...archivableKinds] } },
        ...(q ? { title: { contains: q, mode: "insensitive" as const } } : {}),
      },
      orderBy: [{ content: { archivedAt: "desc" } }, { contentId: "asc" }],
      skip: (page - 1) * limit, take: limit + 1,
      select: { contentId: true, title: true, lockVersion: true, content: { select: { kind: true, locale: true, archivedAt: true } } },
    });
    return { items: rows.slice(0, limit), page, next: rows.length > limit };
  }

  @Post(":id/restore")
  @RequirePermissions("content.read", "content.write", "content.restore")
  restore(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { confirm?: unknown; lockVersion?: unknown } | undefined,
    @Req() request: { operator: { id: string } },
  ) {
    const version = body?.lockVersion;
    if (body?.confirm !== true || typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
      throw new BadRequestException("Confirma la recuperación del borrador");
    }
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Content" WHERE id = ${id}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${id}::uuid FOR NO KEY UPDATE`;
      const draft = await tx.draft.findFirst({
        where: { contentId: id, content: { archivedAt: { not: null }, kind: { in: [...archivableKinds] } } },
        select: {
          blocks: true, lockVersion: true, authorId: true,
          mediaUses: { select: { mediaId: true } },
          content: { select: { kind: true, locale: true } },
        },
      });
      if (!draft) throw new NotFoundException("No se encontró el borrador archivado");
      if (draft.lockVersion !== version) throw new ConflictException("La entrada cambió. Recarga la papelera.");
      validateEditorialBlocks(draft.content.kind, draft.blocks);
      if (draft.content.kind === "ARTICLE" && draft.authorId && !await publishedAuthor(tx, draft.authorId, draft.content.locale)) {
        throw new ConflictException("Recupera y publica el perfil del autor antes de recuperar el artículo.");
      }
      const ids = [...new Set(draft.mediaUses.map(({ mediaId }) => mediaId))].sort();
      for (const mediaId of ids) await lockMedia(tx, mediaId);
      if (await tx.media.count({ where: { id: { in: ids }, status: "READY" } }) !== ids.length) {
        throw new ConflictException("Recupera primero las imágenes de esta entrada en la biblioteca");
      }
      const previous = await tx.outbox.findFirst({
        where: { eventKey: { startsWith: `content.archive:${id}:` }, eventType: "content.archived" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { payload: true },
      });
      const paths = (previous?.payload as { routes?: string[] } | undefined)?.routes ?? [];
      for (const path of [...paths].sort()) {
        await tx.route.createMany({ data: [{ contentId: id, locale: draft.content.locale, path }], skipDuplicates: true });
        const route = await tx.route.findUnique({
          where: { locale_path: { locale: draft.content.locale, path } },
          select: { contentId: true, redirectSource: { select: { sourceId: true } } },
        });
        if (route?.contentId !== id || route.redirectSource) {
          throw new ConflictException("La ruta anterior está ocupada. Revisa la asignación antes de recuperar el contenido.");
        }
      }
      await tx.content.update({ where: { id }, data: { archivedAt: null, publishedRevisionId: null, publishedAt: null } });
      await tx.draft.update({ where: { contentId: id }, data: { lockVersion: { increment: 1 } } });
      await recordActivity(tx, { actorId: request.operator.id, action: "content.restore", entityType: "Content", entityId: id, result: "success" });
      return { id, restored: true };
    });
  }

  // código nuevo edizon
  // Qué hace: elimina definitivamente una página o artículo que ya está en la papelera y no tiene rutas ni protección crítica.
  // Para qué: permitir limpiar borradores o entradas obsoletas de /papelera desde el panel CMS para administradores.
  // Pasos: bloquea el registro archivado, valida confirmación y permisos, borra dependencias del borrador/revisión y registra auditoría.
  // Cómo cambiarla: agrega restricciones adicionales si deseas exigir antigüedad mínima en papelera antes de borrar.
  @Delete(":id/purge")
  @RequirePermissions("content.write", "content.publish")
  purge(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { confirm?: unknown } | undefined,
    @Req() request: { operator: { id: string } },
  ) {
    if (body?.confirm !== true) {
      throw new BadRequestException("Confirma la eliminación definitiva del contenido");
    }
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Content" WHERE id = ${id}::uuid FOR UPDATE`;
      const content = await tx.content.findFirst({
        where: { id, archivedAt: { not: null }, kind: { in: [...archivableKinds] } },
        select: {
          id: true,
          routes: { select: { id: true, path: true } },
        },
      });
      if (!content) throw new NotFoundException("No se encontró el contenido archivado en la papelera");
      if (await tx.originalRevision.findUnique({where:{contentId:id}})) {
        throw new ConflictException("Este contenido conserva una versión original protegida y no se puede eliminar definitivamente.");
      }
      if (content.routes.some((route) => protectedRoutes.has(route.path))) {
        throw new ConflictException("Este contenido está asociado a una ruta esencial y no puede eliminarse");
      }
      await tx.draft.updateMany({ where: { contentId: id }, data: { pendingRouteId: null } });
      // código nuevo edizon: desvincula redirecciones y borra registros borradores respetando la inmutabilidad del historial Revision en PostgreSQL
      const routeIds = content.routes.map((route) => route.id);
      if (routeIds.length) {
        await tx.redirect.deleteMany({
          where: { OR: [{ sourceId: { in: routeIds } }, { targetId: { in: routeIds } }] },
        });
      }
      await tx.mediaUse.deleteMany({ where: { draftId: id } });
      await tx.route.deleteMany({ where: { contentId: id } });
      await tx.publicationJob.deleteMany({ where: { contentId: id } });
      await tx.draft.deleteMany({ where: { contentId: id } });
      await tx.content.update({ where: { id }, data: { publishedRevisionId: null, publishedAt: null } });
      const revisionCount = await tx.revision.count({ where: { contentId: id } });
      if (revisionCount === 0) {
        await tx.contentImport.deleteMany({ where: { contentId: id } });
        await tx.content.delete({ where: { id } });
      }
      await recordActivity(tx, { actorId: request.operator.id, action: "content.purge", entityType: "Content", entityId: id, result: "success" });
      return { id, purged: true };
    });
  }

}
