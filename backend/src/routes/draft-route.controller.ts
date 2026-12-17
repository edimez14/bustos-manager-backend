import { BadRequestException, Body, ConflictException, Controller, NotFoundException, Param, ParseUUIDPipe, Put, Req } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { RequirePermissions } from "../access/permissions";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { publicationPath } from "../publication/publication-path";

@Controller("api/admin/drafts")
export class DraftRouteController {
  constructor(private readonly db: PrismaService) {}

  @Put(":id/route")
  @RequirePermissions("content.read", "content.write", "seo.manage")
  async save(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { path?: unknown; lockVersion?: unknown },
    @Req() request: { operator: { id: string } },
  ) {
    const version = body?.lockVersion;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1 ||
      (typeof body.path !== "string" && body.path !== null)) throw new BadRequestException("Revisa la ruta y la versión del borrador");
    const rawPath = body.path;
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Content" WHERE id = ${id}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${id}::uuid FOR NO KEY UPDATE`;
        const draft = await tx.draft.findFirst({
          where: { contentId: id, content: { archivedAt: null, kind: { not: "SITE_SETTINGS" } } },
          select: { lockVersion: true, pendingRouteId: true, content: {
            select: { locale: true, kind: true, routes: { where: { redirectSource: null }, take: 1, select: { path: true } } },
          } },
        });
        if (!draft) throw new NotFoundException("No se encontró el contenido");
        if (draft.lockVersion !== version) throw new ConflictException("Recarga el borrador antes de editar su ruta");
        const current = draft.content.routes[0]?.path;
        if (current === "/" || current === "/en") throw new ConflictException("La ruta principal se conserva");
        const path = rawPath === null ? null : publicationPath(rawPath, draft.content.locale);
        if (path && draft.content.kind === "ARTICLE" && !/^\/(?:en\/)?recursos\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path)) {
          throw new BadRequestException("La URL del artículo debe estar dentro de Recursos");
        }
        if (await tx.publicationJob.count({ where: { contentId: id, status: "PENDING" } })) {
          throw new ConflictException("Cancela la publicación programada antes de cambiar la ruta");
        }
        const occupied = path ? await tx.route.findUnique({
          where: { locale_path: { locale: draft.content.locale, path } }, select: { id: true },
        }) : null;
        if (path === current || (occupied && occupied.id === draft.pendingRouteId)) return { path, lockVersion: version };
        if (occupied) throw new ConflictException("La ruta está reservada para otra página o redirección");
        const reserved = path ? await tx.route.create({ data: { path, locale: draft.content.locale }, select: { id: true } }) : null;
        const saved = await tx.draft.update({ where: { contentId: id },
          data: { pendingRouteId: reserved?.id ?? null, lockVersion: { increment: 1 } }, select: { lockVersion: true } });
        if (draft.pendingRouteId) await tx.route.delete({ where: { id: draft.pendingRouteId } });
        await recordActivity(tx, { actorId: request.operator.id, action: "content.route.reserve", entityType: "Content", entityId: id, result: "success" });
        return { path, ...saved };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("La ruta está reservada para otra página o redirección");
      }
      throw error;
    }
  }
}
