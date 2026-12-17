import { BadRequestException, Body, Controller, Header, HttpException, HttpStatus, Post, Req } from "@nestjs/common";
import type { Prisma, SubmissionStatus } from "@prisma/client";
import { RequirePermissions } from "../access/permissions";
import { recordActivity } from "../audit/audit.service";
import { contactFilters } from "../contacts/contact-filters";
import { PrismaService } from "../database/prisma.service";

const maxRows = 5000;
const maxReportRows = 50000;
const labels: Record<SubmissionStatus, string> = { NEW: "Nuevo", IN_PROGRESS: "En seguimiento", CLOSED: "Cerrado" };
const colombiaDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Bogota", dateStyle: "short" });

export function csv(rows: (string | number | null)[][]) {
  return "\uFEFF" + rows.map((row) => row.map((cell) => {
    let value = String(cell ?? "");
    if (/^[\p{White_Space}\u0000-\u001f\u007f\uFEFF\u200b]*[=+\-@]/u.test(value) || /^[\t\r\n]/.test(value)) value = "'" + value;
    return '"' + value.replaceAll('"', '""') + '"';
  }).join(",")).join("\r\n") + "\r\n";
}

type Operator = { operator: { id: string } };

@Controller("api/admin/exports/contacts")
@RequirePermissions("contacts.read", "contacts.export")
export class ContactExportsController {
  constructor(private readonly db: PrismaService) {}

  @Post()
  @Header("Cache-Control", "private, no-store")
  @Header("Content-Type", "text/csv; charset=utf-8")
  @Header("Content-Disposition", 'attachment; filename="bustos-contactos.csv"')
  async records(@Body() input: { ids?: unknown; filters?: Record<string, unknown> }, @Req() request: Operator) {
    const ids = input?.ids;
    if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > maxRows ||
      !ids.every((id) => typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)))) {
      throw new BadRequestException("Selecciona registros válidos para exportar");
    }
    const where: Prisma.SubmissionWhereInput = { ...contactFilters(input?.filters ?? {}), ...(ids && { id: { in: ids } }) };
    const contacts = await this.db.$transaction(async (tx) => {
      const rows = await tx.submission.findMany({
        where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: maxRows + 1,
        select: { name: true, email: true, phone: true, country: true, topic: true, status: true, createdAt: true },
      });
      if (rows.length > maxRows) throw new HttpException("Acota los filtros para exportar hasta 5.000 registros", HttpStatus.PAYLOAD_TOO_LARGE);
      await recordActivity(tx, { actorId: request.operator.id, action: "contacts.export", entityType: "Submission", result: "success" });
      return rows;
    }, { isolationLevel: "RepeatableRead" });
    return csv([["Nombre", "Correo", "Teléfono", "País", "Tema", "Estado", "Fecha UTC"], ...contacts.map((row) => [
      row.name, row.email, row.phone, row.country, row.topic, labels[row.status], row.createdAt.toISOString(),
    ])]);
  }

  @Post("report")
  @Header("Cache-Control", "private, no-store")
  @Header("Content-Type", "text/csv; charset=utf-8")
  @Header("Content-Disposition", 'attachment; filename="bustos-reporte-contactos.csv"')
  async report(@Body() input: { filters?: Record<string, unknown> }, @Req() request: Operator) {
    const where = contactFilters(input?.filters ?? {});
    const dates = where.createdAt as Prisma.DateTimeFilter | undefined;
    if (!(dates?.gte instanceof Date) || !(dates.lt instanceof Date) ||
      dates.lt.getTime() - dates.gte.getTime() > 366 * 86_400_000) {
      throw new BadRequestException("Selecciona una fecha inicial y final dentro de un periodo máximo de 366 días");
    }
    const rows = await this.db.$transaction(async (tx) => {
      const contacts = await tx.submission.findMany({
        where, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: maxReportRows + 1,
        select: { createdAt: true, status: true },
      });
      if (contacts.length > maxReportRows) throw new HttpException("Selecciona un periodo más corto", HttpStatus.PAYLOAD_TOO_LARGE);
      await recordActivity(tx, { actorId: request.operator.id, action: "contacts.report", entityType: "Submission", result: "success" });
      return contacts;
    }, { isolationLevel: "RepeatableRead" });
    const counts = new Map<string, Record<SubmissionStatus, number>>();
    for (const contact of rows) {
      const day = colombiaDay.format(contact.createdAt);
      const current = counts.get(day) ?? { NEW: 0, IN_PROGRESS: 0, CLOSED: 0 };
      current[contact.status]++;
      counts.set(day, current);
    }
    return csv([["Fecha Bogotá", "Nuevo", "En seguimiento", "Cerrado", "Total"], ...[...counts.entries()].map(([date, count]) =>
      [date, count.NEW, count.IN_PROGRESS, count.CLOSED, count.NEW + count.IN_PROGRESS + count.CLOSED])]);
  }
}
