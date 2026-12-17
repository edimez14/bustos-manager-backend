import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Req } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { PublicationService } from "./publication.service";
import { scheduledTime } from "./scheduled-time";

type Operator = { operator: { id: string } };

@Controller("api/admin/posts")
export class SchedulingController {
  constructor(private readonly db: PrismaService, private readonly publisher: PublicationService) {}

  @Get(":id/schedule")
  @RequirePermissions("content.read")
  async get(@Param("id", ParseUUIDPipe) id: string) {
    const draft = await this.db.draft.findFirst({
      where: { contentId: id, content: { kind: "ARTICLE", archivedAt: null } },
      select: { lockVersion: true, baseRevisionId: true, content: { select: { locale: true, routes: {
        where: { redirectSource: null }, take: 1, select: { path: true },
      } } } },
    });
    if (!draft) throw new NotFoundException("No se encontró el artículo");
    const job = await this.db.publicationJob.findFirst({
      where: { contentId: id, status: "PENDING" },
      select: { id: true, dueAt: true, revision: { select: { sequence: true } } },
    });
    return { ...draft, job };
  }

  @Post(":id/schedule")
  @RequirePermissions("content.schedule")
  schedule(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { confirm?: unknown; local?: unknown; timezone?: unknown; path?: unknown; lockVersion?: unknown; baseRevisionId?: unknown },
    @Req() request: Operator,
  ) {
    if (body?.confirm !== true || typeof body.path !== "string" ||
      typeof body.lockVersion !== "number" || !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 1 ||
      (body.baseRevisionId !== null && (typeof body.baseRevisionId !== "string" ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.baseRevisionId)))) {
      throw new BadRequestException("Confirma la fecha, URL y revisión del artículo");
    }
    return this.publisher.publish({
      id, actorId: request.operator.id, path: body.path, lockVersion: body.lockVersion, baseRevisionId: body.baseRevisionId,
      dueAt: scheduledTime(body.local, body.timezone),
    });
  }

  @Post(":id/schedule/:jobId/cancel")
  @RequirePermissions("content.schedule")
  cancel(
    @Param("id", ParseUUIDPipe) id: string, @Param("jobId", ParseUUIDPipe) jobId: string,
    @Body() body: { confirm?: unknown }, @Req() request: Operator,
  ) {
    if (body?.confirm !== true) throw new BadRequestException("Confirma la cancelación");
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Content" WHERE id = ${id}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${id}::uuid FOR NO KEY UPDATE`;
      const result = await tx.publicationJob.updateMany({
        where: { id: jobId, contentId: id, status: "PENDING" }, data: { status: "CANCELLED", finishedAt: new Date() },
      });
      if (!result.count) throw new ConflictException("Este trabajo ya no está pendiente");
      // código nuevo edizon
      const updated = await tx.draft.update({
        where: { contentId: id },
        data: { lockVersion: { increment: 1 } },
        select: { lockVersion: true },
      });
      await recordActivity(tx, { actorId: request.operator.id, action: "content.schedule.cancel", entityType: "Content", entityId: id, result: "success" });
      return { id: jobId, cancelled: true, lockVersion: updated.lockVersion };
    });
  }
}
