import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthService, readToken } from "../auth/auth.service";
import { ANONYMOUS, REQUIRED_PERMISSIONS, type Permission } from "./permissions";

type AdminRequest = {
  path: string;
  headers: { cookie?: string };
  operator?: { id: string; displayName: string; roleId: string; permissions: string[] };
};

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AdminRequest>();
    if (request.path !== "/api/admin" && !request.path.startsWith("/api/admin/")) return true;

    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(ANONYMOUS, targets)) return true;

    const operator = await this.auth.operator(readToken(request.headers.cookie));
    const required = this.reflector.getAllAndOverride<Permission[]>(REQUIRED_PERMISSIONS, targets);
    if (!required?.length || !required.every((permission) => operator.permissions.includes(permission))) {
      throw new ForbiddenException("No tienes permiso para esta acción");
    }
    request.operator = operator;
    return true;
  }
}
