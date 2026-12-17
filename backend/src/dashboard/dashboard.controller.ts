import { Controller, Get, NotFoundException, Param, ParseUUIDPipe } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { PrismaService } from "../database/prisma.service";

@Controller("api/admin/dashboard")
@RequirePermissions("content.read")
export class DashboardController {
  constructor(private readonly db: PrismaService) {}

  @Get("drafts")
  drafts() {
    return this.db.draft.findMany({
      where: { content: { archivedAt: null } },
      orderBy: [{ updatedAt: "desc" }, { contentId: "desc" }],
      take: 8,
      select: {
        contentId: true,
        title: true,
        updatedAt: true,
        content: { select: { kind: true } },
      },
    });
  }

  @Get("drafts/:id")
  async draft(@Param("id", ParseUUIDPipe) id: string) {
    const draft = await this.db.draft.findFirst({
      where: { contentId: id, content: { archivedAt: null, kind: { not: "SITE_SETTINGS" } } },
      select: {
        title: true,
        updatedAt: true,
        schemaVersion: true, lockVersion: true, baseRevisionId: true,
        // código nuevo edizon
        pendingRoute: { select: { path: true } },
        blocks: true,
        content: {
          select: {
            kind: true, locale: true, publishedRevisionId: true,
            routes: { where: { redirectSource: null }, take: 1, select: { path: true } },
          },
        },
      },
    });

    if (!draft) throw new NotFoundException("El borrador no está disponible");
    return draft;
  }
}
