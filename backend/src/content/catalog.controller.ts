import { BadRequestException, Body, Controller, Get, Post, Query, Req } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { CatalogService, catalogKinds, type CatalogKind } from "./catalog.service";

function isCatalogKind(kind: unknown): kind is CatalogKind {
  return typeof kind === "string" && catalogKinds.some((allowed) => allowed === kind);
}

@Controller("api/admin/catalog")
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @RequirePermissions("content.read")
  // código nuevo edizon
  list(
    @Query("kind") kind?: string,
    @Query("page") page?: string,
    @Query("locale") locale?: string,
    @Query("status") status?: string,
    @Query("q") q?: string,
    @Query("sort") sort?: string,
    @Query("pageSize") pageSize?: string,
    @Query("includeArticles") includeArticles?: string,
  ) {
    if ((kind !== undefined && kind !== "" && kind !== "ARTICLE" && !isCatalogKind(kind)) ||
      (page !== undefined && (typeof page !== "string" || !/^[1-9]\d{0,7}$/.test(page))) ||
      (locale !== undefined && locale !== "" && locale !== "es" && locale !== "en") ||
      (status !== undefined && status !== "" && status !== "published" && status !== "draft") ||
      (sort !== undefined && sort !== "" && sort !== "recent" && sort !== "title" && sort !== "path") ||
      (pageSize !== undefined && (typeof pageSize !== "string" || !/^[1-9]\d{0,2}$/.test(pageSize) || Number(pageSize) > 100))) {
      throw new BadRequestException("Revisa los filtros del catálogo");
    }
    const cleanQuery = typeof q === "string" ? q.trim().slice(0, 100) : "";
    return this.catalog.list(
      kind === "ARTICLE" || isCatalogKind(kind) ? kind : undefined,
      page ? Number(page) : 1,
      {
        locale: locale === "es" || locale === "en" ? locale : undefined,
        status: status === "published" || status === "draft" ? status : undefined,
        q: cleanQuery || undefined,
        sort: sort === "title" || sort === "path" || sort === "recent" ? sort : "recent",
        includeArticles: includeArticles === "1",
        pageSize: pageSize ? Number(pageSize) : 12,
      },
    );
  }

  @Post()
  @RequirePermissions("content.write")
  create(
    @Body() body: { kind?: unknown; locale?: unknown; title?: unknown } | undefined,
    @Req() request: { operator: { id: string } },
  ) {
    const title = typeof body?.title === "string" ? body.title.trim() : "";
    if (!body || !isCatalogKind(body.kind) || (body.locale !== "es" && body.locale !== "en") ||
      !title || title.length > 180) throw new BadRequestException("Introduce un título, idioma y tipo válidos");
    return this.catalog.create(body.kind, body.locale, title, request.operator.id);
  }
}
