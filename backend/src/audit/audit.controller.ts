import { BadRequestException, Controller, Get, Query } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { AuditService } from "./audit.service";

@Controller("api/admin/activity")
@RequirePermissions("audit.read")
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  list(@Query("before") before?: string) {
    if (before && !/^\d{1,18}$/.test(before)) throw new BadRequestException("Paginación inválida");
    return this.audit.list(before ? BigInt(before) : undefined);
  }
}
