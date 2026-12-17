import { createHash, randomBytes } from "node:crypto";
import { Injectable, UnauthorizedException, HttpException } from "@nestjs/common";
import { argon2id, hash, verify } from "argon2";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";

const SESSION_MILLISECONDS = 8 * 60 * 60 * 1000;
const WINDOW_MILLISECONDS = 15 * 60 * 1000;
// código nuevo edizon
const MAX_ATTEMPTS = 5;
const MAX_WINDOW_ENTRIES = 5000;

export const SESSION_COOKIE = "bustos_session";
export const sessionHash = (token: string) => createHash("sha256").update(token).digest("hex");

export function readToken(cookies: string | undefined) {
  const token = cookies?.split(";")
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined;
}

@Injectable()
export class AuthService {
  private readonly absentPasswordHash = hash(randomBytes(32), { type: argon2id });
  private readonly attempts = new Map<string, { count: number; expiresAt: number }>();

  constructor(private readonly db: PrismaService) {}

  private checkAttempt(email: string, ip: string) {
    const now = Date.now();
    const key = sessionHash(`${ip}\0${email}`);
    for (const [current, attempt] of this.attempts) {
      if (attempt.expiresAt <= now) this.attempts.delete(current);
    }
    const attempt = this.attempts.get(key) ?? { count: 0, expiresAt: now + WINDOW_MILLISECONDS };
    if (attempt.count >= MAX_ATTEMPTS || (!this.attempts.has(key) && this.attempts.size >= MAX_WINDOW_ENTRIES)) {
      throw new HttpException("Demasiados intentos. Inténtalo más tarde.", 429);
    }
    attempt.count++;
    this.attempts.set(key, attempt);
  }

  async login(email: string, password: string, ip: string, priorToken?: string) {
    this.checkAttempt(email, ip);

    const user = await this.db.user.findUnique({ where: { email } });
    const verified = await verify(user?.passwordHash ?? await this.absentPasswordHash, password).catch(() => false);
    if (!user || user.disabledAt || !verified) {
      throw new UnauthorizedException("Correo o contraseña incorrectos");
    }
    // código nuevo edizon
    this.attempts.delete(sessionHash(`${ip}\0${email}`));

    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + SESSION_MILLISECONDS);
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id}::uuid FOR UPDATE`;
      const current = await tx.user.findUnique({ where: { id: user.id } });
      if (!current || current.disabledAt || current.passwordHash !== user.passwordHash) {
        throw new UnauthorizedException("Correo o contraseña incorrectos");
      }
      if (priorToken) {
        await tx.session.updateMany({
          where: { tokenHash: sessionHash(priorToken), revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      const session = await tx.session.create({ data: { userId: user.id, tokenHash: sessionHash(token), expiresAt } });
      await recordActivity(tx, { actorId: user.id, action: "session.login", entityType: "Session", entityId: session.id, result: "success" });
    });
    return { token, expiresAt, user: { id: user.id, displayName: user.displayName } };
  }

  async operator(token?: string) {
    const session = token ? await this.db.session.findFirst({
      where: { tokenHash: sessionHash(token), revokedAt: null, expiresAt: { gt: new Date() }, user: { disabledAt: null } },
      select: {
        user: {
          select: {
            id: true,
            displayName: true,
            roleId: true,
            role: { select: { permissions: { select: { permissionKey: true } } } },
          },
        },
      },
    }) : null;
    if (!session) throw new UnauthorizedException("La sesión no está activa");
    const { id, displayName, roleId, role } = session.user;
    return { id, displayName, roleId, permissions: role.permissions.map(({ permissionKey }) => permissionKey) };
  }

  async current(token?: string) {
    const { id, displayName, permissions } = await this.operator(token);
    return { id, displayName, permissions };
  }

  async logout(token?: string) {
    if (!token) return;
    await this.db.session.updateMany({
      where: { tokenHash: sessionHash(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
