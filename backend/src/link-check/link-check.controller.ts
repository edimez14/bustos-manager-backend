import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Req, HttpException, HttpStatus } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { RequirePermissions } from "../access/permissions";
import { PrismaService } from "../database/prisma.service";
import { validateEditorialBlocks, visibleEditorialBlocks } from "../content/block-registry";

export const checkEvent = "seo.links.check";
const maxLinks = 32;

function uniqueLinks(value: unknown, found: Set<string>) {
  if (found.size >= maxLinks || !value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) uniqueLinks(item, found);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (found.size >= maxLinks) return;
    if ((key === "href" || key === "url") && typeof item === "string" && item.length <= 1800 &&
      /^(?:\/|#|https:\/\/)/i.test(item)) found.add(item);
    else uniqueLinks(item, found);
  }
}

export type CheckPayload = { sourcePath: string; locale: string; targets: string[]; anchors: string[] };

@Controller("api/admin/drafts/:id/links")
@RequirePermissions("content.read", "seo.manage")
export class LinkCheckController {
  constructor(private readonly db: PrismaService) {}

  @Post()
  run(@Param("id", ParseUUIDPipe) id: string, @Req() request: { operator: { id: string } }) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('bustos.links.global'))`;
      const limitStart = new Date(Date.now() - 60_000);
      const recent = await tx.outbox.count({
        where: { eventType: checkEvent, createdAt: { gte: limitStart }, eventKey: { startsWith: `link-check:${id}:` } },
      });
      const global = await tx.outbox.count({ where: { eventType: checkEvent, createdAt: { gte: limitStart } } });
      if (recent || global >= 12) throw new HttpException("Espera un minuto antes de volver a revisar enlaces", HttpStatus.TOO_MANY_REQUESTS);
      const draft = await tx.draft.findFirst({
        where: { contentId: id, content: { archivedAt: null, kind: { in: ["PAGE", "ARTICLE"] } } },
        select: { blocks: true, content: { select: {
          locale: true, kind: true, routes: { where: { redirectSource: null }, take: 1, select: { path: true } },
        } } },
      });
      if (!draft) throw new NotFoundException("No se encontró la página o el artículo");
      const blocks = visibleEditorialBlocks(validateEditorialBlocks(draft.content.kind, draft.blocks));
      const targets = new Set<string>();
      uniqueLinks(blocks, targets);
      const payload: CheckPayload = {
        sourcePath: draft.content.routes[0]?.path ?? `borrador:${id}`,
        locale: draft.content.locale,
        targets: [...targets], anchors: blocks.flatMap(({ anchor }) => anchor ? [anchor] : []),
      };
      const report = await tx.outbox.create({ data: {
        eventKey: `link-check:${id}:${randomUUID()}`, eventType: checkEvent, payload: { ...payload, actorId: request.operator.id },
      }, select: { id: true } });
      return report;
    });
  }

  @Get()
  async latest(@Param("id", ParseUUIDPipe) id: string) {
    const run = await this.db.outbox.findFirst({
      where: { eventType: checkEvent, eventKey: { startsWith: `link-check:${id}:` } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { payload: true, createdAt: true, deliveredAt: true, failedAt: true },
    });
    if (!run) return { status: "none", results: [] };
    const sourcePath = (run.payload as CheckPayload).sourcePath;
    if (run.failedAt) return { status: "failed", sourcePath, results: [] };
    if (!run.deliveredAt) return { status: "pending", sourcePath, results: [] };
    const results = await this.db.linkCheck.findMany({
      where: { sourcePath, checkedAt: run.deliveredAt }, orderBy: { targetUrl: "asc" },
      select: { status: true, targetUrl: true, httpStatus: true, checkedAt: true },
    });
    return { status: "done", sourcePath, checkedAt: run.deliveredAt, results };
  }
}
