import { BadRequestException, Body, ConflictException, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Patch, Query, Req } from "@nestjs/common";
import { SubmissionStatus } from "@prisma/client";
import { RequirePermissions } from "../access/permissions";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { contactFilters } from "./contact-filters";

@Controller("api/admin/contacts")
@RequirePermissions("contacts.read")
export class ContactsController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  list(@Query() filters: Record<string, unknown>) {
    const input = filters.page ?? "1";
    if (typeof input !== "string" || !/^[1-9]\d{0,5}$/.test(input)) throw new BadRequestException("Número de página inválido");
    const pageSize = 20;
    const where = contactFilters(filters);
    return this.db.$transaction(async (tx) => {
      const total = await tx.submission.count({ where });
      const page = Math.min(Number(input), Math.max(1, Math.ceil(total / pageSize)));
      const items = await tx.submission.findMany({
        where, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize, take: pageSize,
        select: { id: true, name: true, status: true, topic: true, createdAt: true },
      });
      const topics = await tx.submission.findMany({
        where: { topic: { not: null } }, distinct: ["topic"], orderBy: { topic: "asc" }, select: { topic: true },
      });
      return { items, page, pageSize, total, topics: topics.flatMap(({ topic }) => topic ? [topic] : []) };
    }, { isolationLevel: "RepeatableRead" });
  }

  @Get(":id")
  @Header("Cache-Control", "private, no-store")
  async detail(@Param("id", ParseUUIDPipe) id: string) {
    const item = await this.db.submission.findUnique({
      where: { id },
      select: {
        id: true, name: true, email: true, phone: true, country: true, topic: true,
        message: true, noticeVersion: true, retentionHold: true, status: true, createdAt: true,
        events: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100,
          select: { id: true, status: true, createdAt: true, actor: { select: { displayName: true } } } },
      },
    });
    if (!item) throw new NotFoundException("No se encontró la consulta");
    return { ...item, version: item.events[0]?.id.toString() ?? "0",
      events: item.events.map(({ id, actor, ...event }) => ({ ...event, id: id.toString(), actor: actor?.displayName ?? null })),
    };
  }

  @Patch(":id/status")
  @RequirePermissions("contacts.read", "contacts.write")
  updateStatus(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { status?: unknown; version?: unknown },
    @Req() request: { operator: { id: string } },
  ) {
    const status = body?.status as SubmissionStatus;
    const version = body?.version;
    if (!Object.values(SubmissionStatus).includes(status) || typeof version !== "string" || !/^\d{1,19}$/.test(version)) {
      throw new BadRequestException("Selecciona un estado y una versión válidos");
    }
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Submission" WHERE id = ${id}::uuid FOR UPDATE`;
      const item = await tx.submission.findUnique({
        where: { id }, select: { status: true, events: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1, select: { id: true } } },
      });
      if (!item) throw new NotFoundException("No se encontró la consulta");
      if ((item.events[0]?.id.toString() ?? "0") !== version) throw new ConflictException("El estado cambió. Recarga la consulta.");
      if (item.status === status) return { id, status, version };
      await tx.submission.update({ where: { id }, data: { status } });
      const event = await tx.statusEvent.create({ data: { submissionId: id, status, actorId: request.operator.id }, select: { id: true } });
      await recordActivity(tx, { actorId: request.operator.id, action: "contacts.status", entityType: "Submission", entityId: id, result: "success" });
      return { id, status, version: event.id.toString() };
    });
  }
}
