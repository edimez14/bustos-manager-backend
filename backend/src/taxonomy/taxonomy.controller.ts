import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { RequirePermissions } from "../access/permissions";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";

function locale(value: unknown) {
  if (value !== "es" && value !== "en") throw new BadRequestException("Selecciona un idioma válido");
  return value;
}

function term(value: { name?: unknown; slug?: unknown } | undefined) {
  const name = typeof value?.name === "string" ? value.name.trim() : "";
  const slug = value?.slug;
  if (!name || name.length > 100 || typeof slug !== "string" || slug.length > 100 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new BadRequestException("Introduce un nombre y una URL corta con letras minúsculas, números o guiones");
  }
  return { name, slug };
}

type Operator = { operator: { id: string } };

@Controller("api/admin")
export class TaxonomyController {
  constructor(private readonly db: PrismaService) {}

  @Get("taxonomy")
  @RequirePermissions("content.read")
  catalog(@Query("locale") rawLocale: string) {
    return this.db.taxonomy.findMany({
      where: { locale: locale(rawLocale) }, orderBy: [{ kind: "asc" }, { name: "asc" }, { id: "asc" }],
    });
  }

  @Post("taxonomy")
  @RequirePermissions("content.write")
  create(@Body() body: { kind?: unknown; locale?: unknown; name?: unknown; slug?: unknown }, @Req() request: Operator) {
    const { kind } = body ?? {};
    if (kind !== "CATEGORY" && kind !== "TAG") throw new BadRequestException("Selecciona categoría o etiqueta");
    return this.mutate(async (tx) => {
      const entry = await tx.taxonomy.create({ data: { ...term(body), kind, locale: locale(body.locale) } });
      await this.audit(tx, request, entry.id, "create");
      return entry;
    });
  }

  @Patch("taxonomy/:id")
  @RequirePermissions("content.write")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: { name?: unknown; slug?: unknown }, @Req() request: Operator) {
    return this.mutate(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Taxonomy" WHERE id = ${id}::uuid FOR UPDATE`;
      const existing = await tx.taxonomy.findUnique({ where: { id }, select: { slug: true } });
      if (!existing) throw new NotFoundException("No se encontró el término");
      const changes = term(body);
      if (existing.slug !== changes.slug && await tx.revisionTaxonomy.count({ where: { taxonomyId: id } })) {
        throw new ConflictException("La URL corta se conserva porque ya se usó en una publicación");
      }
      const entry = await tx.taxonomy.update({ where: { id }, data: changes });
      await this.audit(tx, request, id, "update");
      return entry;
    });
  }

  @Delete("taxonomy/:id")
  @RequirePermissions("content.write", "content.restore")
  remove(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { confirm?: unknown },
    @Req() request: Operator,
  ) {
    if (body?.confirm !== true) throw new BadRequestException("Confirma la eliminación del término");
    return this.mutate(async (tx) => {
      await tx.taxonomy.delete({ where: { id } });
      await this.audit(tx, request, id, "delete");
      return { id };
    });
  }

  @Get("posts/:id/taxonomy")
  @RequirePermissions("content.read")
  async selections(@Param("id", ParseUUIDPipe) id: string) {
    const draft = await this.db.draft.findFirst({
      where: { contentId: id, content: { kind: "ARTICLE", archivedAt: null } },
      select: { lockVersion: true, taxonomies: { select: { taxonomyId: true } } },
    });
    if (!draft) throw new NotFoundException("No se encontró el artículo");
    return { lockVersion: draft.lockVersion, ids: draft.taxonomies.map(({ taxonomyId }) => taxonomyId) };
  }

  @Put("posts/:id/taxonomy")
  @RequirePermissions("content.write")
  assign(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { ids?: unknown; lockVersion?: unknown },
    @Req() request: Operator,
  ) {
    const { ids, lockVersion } = body ?? {};
    if (!Array.isArray(ids) || ids.length > 30 ||
      !ids.every((value) => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) ||
      typeof lockVersion !== "number" || !Number.isSafeInteger(lockVersion) || lockVersion < 1) {
      throw new BadRequestException("Revisa los términos seleccionados y la versión del borrador");
    }
    const unique = [...new Set<string>(ids.map((value: string) => value.toLowerCase()))];
    return this.mutate(async (tx) => {
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${id}::uuid FOR NO KEY UPDATE`;
      const draft = await tx.draft.findFirst({
        where: { contentId: id, content: { kind: "ARTICLE", archivedAt: null } },
        select: { lockVersion: true, content: { select: { locale: true } } },
      });
      if (!draft) throw new NotFoundException("No se encontró el artículo");
      if (draft.lockVersion !== lockVersion) throw new ConflictException("Recarga el artículo antes de cambiar la clasificación");
      if (await tx.taxonomy.count({ where: { id: { in: unique }, locale: draft.content.locale } }) !== unique.length) {
        throw new BadRequestException("Los términos deben existir y corresponder al idioma del artículo");
      }
      await tx.draftTaxonomy.deleteMany({ where: { draftId: id } });
      await tx.draftTaxonomy.createMany({ data: unique.map((taxonomyId) => ({ draftId: id, taxonomyId })) });
      const updated = await tx.draft.update({
        where: { contentId: id }, data: { lockVersion: { increment: 1 } }, select: { lockVersion: true },
      });
      await recordActivity(tx, { actorId: request.operator.id, action: "content.taxonomy.assign", entityType: "Content", entityId: id, result: "success" });
      return { ...updated, ids: unique };
    });
  }

  private async mutate<T>(update: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      return await this.db.$transaction(update);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === "P2002") throw new ConflictException("Ya existe un término de este tipo con esa URL corta");
        if (error.code === "P2003") throw new ConflictException("El término está vinculado a un borrador o una revisión");
        if (error.code === "P2025") throw new NotFoundException("No se encontró el término");
      }
      throw error;
    }
  }

  private audit(tx: Prisma.TransactionClient, request: Operator, id: string, action: string) {
    return recordActivity(tx, { actorId: request.operator.id, action: `taxonomy.${action}`, entityType: "Taxonomy", entityId: id, result: "success" });
  }
}

@Controller("api/v1/public/taxonomy")
export class PublicTaxonomyController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  async catalog(@Query("locale") value: string) {
    const language = locale(value);
    const published = await this.db.revisionTaxonomy.findMany({
      where: { revision: { publication: { kind: "ARTICLE", locale: language, archivedAt: null } } },
      orderBy: [{ revision: { createdAt: "desc" } }, { revisionId: "asc" }],
      distinct: ["taxonomyId"],
      select: { snapshot: true },
    });
    return { items: published.map(({ snapshot }) => snapshot) };
  }
}
