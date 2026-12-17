import { BadRequestException, Body, Controller, Get, Ip, Param, Patch, Post, Req, ParseUUIDPipe } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { supportedRoles, UsersService, type RoleName } from "./users.service";

function roleOf(value: unknown): RoleName {
  if (typeof value !== "string" || !supportedRoles.includes(value as RoleName)) {
    throw new BadRequestException("Selecciona un rol válido");
  }
  return value as RoleName;
}

type OperatorRequest = { operator: { id: string } };

@Controller("api/admin/users")
@RequirePermissions("users.manage")
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  list() {
    return this.users.list();
  }

  @Post()
  invite(@Body() body: { email?: unknown; displayName?: unknown; role?: unknown } | undefined, @Ip() ip: string, @Req() request: OperatorRequest) {
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const displayName = typeof body?.displayName === "string" ? body.displayName.trim() : "";
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !displayName || displayName.length > 120) {
      throw new BadRequestException("Revisa el nombre y el correo");
    }
    return this.users.invite(email, displayName, roleOf(body?.role), ip, request.operator.id);
  }

  @Patch(":id")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: { role?: unknown; disabled?: unknown } | undefined, @Req() request: OperatorRequest) {
    if (!body || (body.role === undefined && body.disabled === undefined)
      || (body.disabled !== undefined && typeof body.disabled !== "boolean")) {
      throw new BadRequestException("Indica un cambio válido");
    }
    return this.users.update(id, { role: body.role === undefined ? undefined : roleOf(body.role), disabled: body.disabled as boolean | undefined }, request.operator.id);
  }

  @Post(":id/invitation")
  resend(@Param("id", ParseUUIDPipe) id: string, @Ip() ip: string) {
    return this.users.retryInvitation(id, ip);
  }
}
