import { saveArticleSlug } from "./article-slug";
import { articleFilters, articleList } from "./article-list";
import { duplicateArticle } from "./duplicate-article";
import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Req } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { publishedAuthor } from "./article-author";
import { CatalogService } from "../content/catalog.service";

@Controller("api/admin/posts")
export class PostsController {
  constructor(private readonly catalog: CatalogService, private readonly db: PrismaService) {}

  @Get()
  @RequirePermissions("content.read")
  list(@Query() query: Record<string, unknown>) {
    const { page } = query;
    if (page !== undefined && (typeof page !== "string" || !/^[1-9]\d{0,7}$/.test(page))) {
      throw new BadRequestException("Número de página inválido");
    }
    return articleList(this.db, page ? Number(page) : 1, articleFilters(query));
  }

  @Get("reference-options")
  @RequirePermissions("content.read")
  async referenceOptions(@Query("locale") locale: unknown) {
    if (locale !== "es" && locale !== "en") throw new BadRequestException("Selecciona el idioma del contenido");
    const articles = await this.db.content.findMany({
      where: { kind: "ARTICLE", locale, archivedAt: null, publishedRevisionId: { not: null },
        routes: { some: { redirectSource: null } } },
      orderBy: [{ publishedRevision: { title: "asc" } }, { id: "asc" }],
      select: { id: true, publishedRevision: { select: { title: true } } },
    });
    return { items: articles.flatMap(({ id, publishedRevision }) => publishedRevision ? [{ id, title: publishedRevision.title }] : []) };
  }

  @Post()
  @RequirePermissions("content.read", "content.write")
  create(
    @Body() body: { locale?: unknown; title?: unknown } | undefined,
    @Req() request: { operator: { id: string } },
  ) {
    const title = typeof body?.title === "string" ? body.title.trim() : "";
    if (!body || (body.locale !== "es" && body.locale !== "en") || !title || title.length > 180) {
      throw new BadRequestException("Introduce un título y un idioma válidos");
    }
    return this.catalog.create("ARTICLE", body.locale, title, request.operator.id);
  }
  @Get(":id/author")
  @RequirePermissions("content.read")
  async authors(@Param("id", ParseUUIDPipe) id: string) {
    const draft = await this.db.draft.findFirst({
      where: { contentId: id, content: { kind: "ARTICLE", archivedAt: null } },
      select: { authorId: true, lockVersion: true, content: { select: { locale: true } } },
    });
    if (!draft) throw new NotFoundException("No se encontró el artículo");
    const choices = await this.db.content.findMany({
      where: { locale: draft.content.locale, kind: "PROFILE", archivedAt: null,
        publishedRevisionId: { not: null }, routes: { some: { redirectSource: null } } },
      select: { id: true, publishedRevision: { select: { title: true } } },
      orderBy: [{ publishedRevision: { title: "asc" } }, { id: "asc" }],
    });
    return { authorId: draft.authorId, lockVersion: draft.lockVersion,
      choices: choices.flatMap(({ id, publishedRevision }) => publishedRevision ? [{ id, name: publishedRevision.title }] : []) };
  }

  @Put(":id/author")
  @RequirePermissions("content.write")
  assignAuthor(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { authorId?: unknown; lockVersion?: unknown },
    @Req() request: { operator: { id: string } },
  ) {
    const { authorId, lockVersion } = body ?? {};
    if ((authorId !== null && (typeof authorId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(authorId))) ||
      typeof lockVersion !== "number" || !Number.isSafeInteger(lockVersion) || lockVersion < 1) {
      throw new BadRequestException("Revisa el autor seleccionado y la versión del artículo");
    }
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${id}::uuid FOR NO KEY UPDATE`;
      const draft = await tx.draft.findFirst({
        where: { contentId: id, content: { kind: "ARTICLE", archivedAt: null } },
        select: { lockVersion: true, content: { select: { locale: true } } },
      });
      if (!draft) throw new NotFoundException("No se encontró el artículo");
      if (draft.lockVersion !== lockVersion) throw new ConflictException("Recarga el artículo antes de cambiar el autor");
      if (authorId && !await publishedAuthor(tx, authorId, draft.content.locale)) {
        throw new BadRequestException("Selecciona un perfil publicado en el idioma del artículo");
      }
      const updated = await tx.draft.update({ where: { contentId: id },
        data: { authorId, lockVersion: { increment: 1 } }, select: { authorId: true, lockVersion: true } });
      await recordActivity(tx, { actorId: request.operator.id, action: "content.author.assign", entityType: "Content", entityId: id, result: "success" });
      return updated;
    });
  }

  @Post(":id/duplicate")
  @RequirePermissions("content.read", "content.write", "media.read")
  duplicate(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { lockVersion?: unknown },
    @Req() request: { operator: { id: string } },
  ) {
    const version = body?.lockVersion;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
      throw new BadRequestException("Revisa la versión del artículo");
    }
    return duplicateArticle(this.db, id, version, request.operator.id);
  }

  @Put(":id/slug")
  @RequirePermissions("content.write")
  slug(@Param("id", ParseUUIDPipe) id: string, @Body() body: { slug?: unknown; lockVersion?: unknown },
    @Req() request: { operator: { id: string } }) {
    const version = body?.lockVersion;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
      throw new BadRequestException("Revisa la versión del artículo");
    }
    return saveArticleSlug(this.db, id, body.slug, version, request.operator.id);
  }

}
