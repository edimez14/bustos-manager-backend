import { BadRequestException, Body, Controller, Delete, NotFoundException, Param, ParseUUIDPipe, Put, Req } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { removeContact } from "./contact-retention";

type Operator = { operator: { id: string } };

@Controller("api/admin/contacts")
@RequirePermissions("contacts.read", "contacts.remove")
export class ContactRetentionController {
  constructor(private readonly db: PrismaService) {}

  @Put(":id/retention")
  hold(@Param("id", ParseUUIDPipe) id: string, @Body() value: { hold?: unknown; confirm?: unknown }, @Req() request: Operator) {
    const hold = value?.hold;
    if (typeof hold !== "boolean" || value.confirm !== true) throw new BadRequestException("Confirma el cambio de retención");
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Submission" WHERE id = ${id}::uuid FOR UPDATE`;
      const existing = await tx.submission.findUnique({ where: { id }, select: { retentionHold: true } });
      if (!existing) throw new NotFoundException("No se encontró la consulta");
      if (existing.retentionHold === hold) return { hold };
      await tx.submission.update({ where: { id }, data: { retentionHold: hold } });
      await recordActivity(tx, { actorId: request.operator.id, action: hold ? "contacts.retention.hold" : "contacts.retention.release",
        entityType: "Submission", result: "success" });
      return { hold };
    });
  }

  @Delete(":id")
  remove(@Param("id", ParseUUIDPipe) id: string, @Body() value: { confirm?: unknown }, @Req() request: Operator) {
    if (value?.confirm !== true) throw new BadRequestException("Confirma la eliminación definitiva");
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Submission" WHERE id = ${id}::uuid FOR UPDATE`;
      await removeContact(tx, id, request.operator.id);
      return { removed: true };
    });
  }
}
