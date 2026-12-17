import { randomBytes } from "node:crypto";
import { BadRequestException, HttpException, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { argon2id, hash } from "argon2";
import nodemailer from "nodemailer";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { sessionHash } from "./auth.service";

const TOKEN_MS = 30 * 60 * 1000;

@Injectable()
export class PasswordResetService {
  private readonly attempts = new Map<string, number>();
  constructor(private readonly db: PrismaService) {}

  async request(email: string, ip: string) {
    const smtpUrl = process.env.BUSTOS_SMTP_URL;
    const sender = process.env.BUSTOS_SMTP_FROM;
    const adminOrigin = process.env.BUSTOS_ADMIN_ORIGIN ?? "http://127.0.0.1:3410";
    if (!smtpUrl || !sender) throw new ServiceUnavailableException("Recuperación temporalmente no disponible");

    const now = Date.now();
    for (const [key, expires] of this.attempts) {
      if (expires <= now) this.attempts.delete(key);
    }
    const key = sessionHash(`${ip}\0${email}`);
    if (this.attempts.has(key) || this.attempts.size >= 5000) {
      throw new HttpException("Inténtalo de nuevo en unos minutos", 429);
    }
    this.attempts.set(key, now + 60_000);

    const user = await this.db.user.findUnique({ where: { email } });
    if (!user || user.disabledAt) return false;

    const token = randomBytes(32).toString("base64url");
    const url = new URL("/recuperar/cambiar", adminOrigin);
    url.hash = token;
    const link = url.toString();
    await this.db.passwordReset.create({
      data: { userId: user.id, tokenHash: sessionHash(token), expiresAt: new Date(now + TOKEN_MS) },
    });

    try {
      const smtp = new URL(smtpUrl);
      const local = process.env.NODE_ENV !== "production" && ["127.0.0.1", "::1", "localhost"].includes(smtp.hostname);
      if (!["smtp:", "smtps:"].includes(smtp.protocol)) throw new Error("Invalid SMTP protocol");
      const transport = nodemailer.createTransport({
        host: smtp.hostname,
        port: smtp.port ? Number(smtp.port) : smtp.protocol === "smtps:" ? 465 : 587,
        secure: smtp.protocol === "smtps:",
        ...(smtp.username ? { auth: { user: decodeURIComponent(smtp.username), pass: decodeURIComponent(smtp.password) } } : {}),
        requireTLS: !local && smtp.protocol === "smtp:",
        connectionTimeout: 5000,
        greetingTimeout: 5000,
        socketTimeout: 10000,
      });
      await transport.sendMail({
        from: sender,
        to: user.email,
        subject: "Restablece el acceso a Bustos Abogados",
        text: `Abre este enlace durante los próximos 30 minutos:\n${link}\n\nSi no solicitaste el cambio, puedes ignorar este mensaje.`,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      return true;
    } catch {
      await this.db.passwordReset.updateMany({
        where: { tokenHash: sessionHash(token) },
        data: { usedAt: new Date() },
      });
      return false;
    }
  }

  async reset(token: string, password: string) {
    const invalid = new BadRequestException("El enlace venció o ya fue utilizado");
    const tokenHash = sessionHash(token);
    const reset = await this.db.passwordReset.findUnique({
      where: { tokenHash },
      include: { user: { select: { disabledAt: true } } },
    });
    if (!reset || reset.usedAt || reset.expiresAt <= new Date() || reset.user.disabledAt) throw invalid;

    const passwordHash = await hash(password, { type: argon2id });
    await this.db.$transaction(async (tx) => {
      const now = new Date();
      const changed = await tx.user.updateMany({
        where: { id: reset.userId, disabledAt: null },
        data: { passwordHash },
      });
      if (!changed.count) throw invalid;

      const used = await tx.passwordReset.updateMany({
        where: { id: reset.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (!used.count) throw invalid;

      await tx.passwordReset.updateMany({
        where: { userId: reset.userId, usedAt: null },
        data: { usedAt: now },
      });
      await tx.session.updateMany({
        where: { userId: reset.userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await recordActivity(tx, { actorId: reset.userId, action: "password.reset", entityType: "User", entityId: reset.userId, result: "success" });
    });
  }
}
