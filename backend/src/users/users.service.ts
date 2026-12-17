import { randomBytes } from "node:crypto";
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { argon2id, hash } from "argon2";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { recordActivity } from "../audit/audit.service";
import type { Permission } from "../access/permissions";
import { PasswordResetService } from "../auth/password-reset.service";

export const supportedRoles = ["ADMIN", "EDITOR", "CONTACTS"] as const;
export type RoleName = typeof supportedRoles[number];

const delegatedPermissions: Record<Exclude<RoleName, "ADMIN">, Permission[]> = {
  EDITOR: ["content.read", "content.write", "media.read", "media.write"],
  CONTACTS: ["contacts.read", "contacts.write"],
};

const userSummary = {
  id: true,
  email: true,
  displayName: true,
  disabledAt: true,
  role: { select: { name: true } },
} satisfies Prisma.UserSelect;

@Injectable()
export class UsersService {
  constructor(private readonly db: PrismaService, private readonly passwords: PasswordResetService) {}

  list() {
    return this.db.user.findMany({ select: userSummary, orderBy: [{ displayName: "asc" }, { id: "asc" }], take: 100 });
  }

  private async role(tx: Prisma.TransactionClient, name: RoleName) {
    const role = await tx.role.upsert({ where: { name }, create: { name }, update: {} });
    if (name !== "ADMIN") {
      const keys = delegatedPermissions[name];
      await tx.permission.createMany({ data: keys.map((key) => ({ key })), skipDuplicates: true });
      await tx.rolePermission.createMany({
        data: keys.map((permissionKey) => ({ roleId: role.id, permissionKey })),
        skipDuplicates: true,
      });
    }
    return role;
  }

  async invite(email: string, displayName: string, roleName: RoleName, ip: string, actorId?: string) {
    const passwordHash = await hash(randomBytes(32), { type: argon2id });
    let user;
    try {
      user = await this.db.$transaction(async (tx) => {
        const role = await this.role(tx, roleName);
        const created = await tx.user.create({ data: { email, displayName, passwordHash, roleId: role.id }, select: userSummary });
        await recordActivity(tx, { actorId, action: "user.invite", entityType: "User", entityId: created.id, result: "success" });
        return created;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("Ya existe una cuenta con este correo");
      }
      throw error;
    }
    return { user, delivered: await this.deliverInvitation(user.email, ip) };
  }

  private async deliverInvitation(email: string, ip: string) {
    try {
      return await this.passwords.request(email, ip);
    } catch {
      return false;
    }
  }

  async retryInvitation(id: string, ip: string) {
    const user = await this.db.user.findFirst({ where: { id, disabledAt: null }, select: { email: true } });
    if (!user) throw new NotFoundException("La cuenta no está disponible");
    return { delivered: await this.deliverInvitation(user.email, ip) };
  }

  async update(id: string, change: { role?: RoleName; disabled?: boolean }, actorId?: string) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(7324126)`;
      const user = await tx.user.findUnique({ where: { id }, include: { role: true } });
      if (!user) throw new NotFoundException("No se encontró la cuenta");
      const removesAdmin = user.role.name === "ADMIN" && !user.disabledAt
        && (change.disabled === true || (change.role && change.role !== "ADMIN"));
      if (removesAdmin && await tx.user.count({ where: { disabledAt: null, role: { name: "ADMIN" } } }) <= 1) {
        throw new ConflictException("Conserva al menos una cuenta administradora activa");
      }

      const role = change.role ? await this.role(tx, change.role) : user.role;
      const disabledAt = change.disabled === undefined ? user.disabledAt : change.disabled ? new Date() : null;
      const updated = await tx.user.update({
        where: { id }, data: { roleId: role.id, disabledAt }, select: userSummary,
      });
      if (role.id !== user.roleId || change.disabled) {
        await tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      await recordActivity(tx, { actorId, action: "user.update", entityType: "User", entityId: id, result: "success" });
      return updated;
    });
  }
}
