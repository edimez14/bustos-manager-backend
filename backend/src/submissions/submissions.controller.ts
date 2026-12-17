import { publishedContactNotice } from "./contact-notice";
import { Body, Controller, Header, Headers, HttpStatus, Ip, Post, Query } from "@nestjs/common";
import { createHmac, randomUUID } from "node:crypto";
// código nuevo edizon
import nodemailer from "nodemailer";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { chargeContactQuota, contactSource, type ContactHeaders } from "./submission-controls";
import { submissionError, submissionInput } from "./submission-input";

type DeliveryConfig = {
  saveToCms?: boolean;
  recipientEmail?: string;
  emailSubject?: string;
  webhookEnabled?: boolean;
  webhookUrl?: string;
};

@Controller("api/v1/public/submissions")
export class SubmissionsController {
  constructor(private readonly db: PrismaService) {}

  @Post()
  @Header("Cache-Control", "private, no-store")
  async submit(@Headers("idempotency-key") rawKey: string | undefined, @Body() body: unknown,
    @Headers() headers: ContactHeaders = {}, @Ip() ip?: string, @Query("locale") locale: unknown = "es") {
    const version = process.env.BUSTOS_CONTACT_NOTICE_VERSION;
    const secret = process.env.BUSTOS_CONTACT_FINGERPRINT_SECRET;
    if (!version || !secret || secret.length < 32) {
      return submissionError(HttpStatus.SERVICE_UNAVAILABLE, "CONTACT_UNAVAILABLE", "El formulario aún no está disponible");
    }
    const { origin, address } = contactSource(headers, ip);
    if (locale !== "es" && locale !== "en") {
      return submissionError(HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_LOCALE", "El idioma del formulario no es válido");
    }
    const environment = process.env.BUSTOS_SITE_ENV;
    if ((environment === "production" || environment === "staging") && !await publishedContactNotice(this.db, locale)) {
      return submissionError(HttpStatus.SERVICE_UNAVAILABLE, "NOTICE_UNAVAILABLE", "El formulario aún no está disponible");
    }
    const charge = () => chargeContactQuota(this.db, origin, address, secret);
    if (body && typeof body === "object" && "website" in body && body.website !== "") {
      await charge();
      return submissionError(HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_SUBMISSION", "Revisa los datos de la consulta");
    }
    let data: ReturnType<typeof submissionInput>;
    try {
      if (typeof rawKey !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(rawKey)) {
        return submissionError(HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_IDEMPOTENCY_KEY", "Reintenta con una clave de envío válida");
      }
      data = submissionInput(body);
    } catch (error) {
      await charge();
      throw error;
    }
    const { formSourcePath, ...submissionData } = data;
    const idempotencyKey = createHmac("sha256", secret).update("key\0").update(rawKey).digest("hex");
    const fingerprint = createHmac("sha256", secret).update("data\0").update(JSON.stringify(submissionData)).digest("hex");
    const select = { id: true, fingerprint: true } as const;
    const receipt = (existing: { id: string; fingerprint: string }) => {
      if (existing.fingerprint !== fingerprint) {
        return submissionError(HttpStatus.CONFLICT, "IDEMPOTENCY_CONFLICT", "Esta clave ya se usó para otra consulta");
      }
      return { id: existing.id };
    };
    const previous = await this.db.submission.findUnique({ where: { idempotencyKey }, select });
    if (previous) return receipt(previous);
    await charge();
    if (submissionData.noticeVersion !== version) {
      return submissionError(HttpStatus.UNPROCESSABLE_ENTITY, "NOTICE_VERSION_MISMATCH", "Consulta el aviso vigente antes de volver a enviar");
    }
    // código nuevo edizon
    const delivery = await this.resolveDeliveryConfig(locale, formSourcePath);
    const created = await this.db.$transaction(async (tx) => {
      const id = randomUUID();
      const insert = await tx.submission.createMany({
        data: { id, idempotencyKey, fingerprint, ...submissionData }, skipDuplicates: true,
      });
      if (!insert.count) return { receipt: receipt(await tx.submission.findUniqueOrThrow({ where: { idempotencyKey }, select })), inserted: false };
      await tx.statusEvent.create({ data: { submissionId: id, status: "NEW" } });
      if (delivery?.recipientEmail || (delivery?.webhookEnabled && delivery.webhookUrl)) {
        await tx.outbox.create({
          data: {
            eventKey: `submission-notify:${id}`,
            eventType: "submission.notify",
            payload: {
              submissionId: id,
              locale,
              recipientEmail: delivery.recipientEmail ?? null,
              emailSubject: delivery.emailSubject ?? null,
              webhookUrl: delivery.webhookEnabled ? (delivery.webhookUrl ?? null) : null,
            } as Prisma.InputJsonValue,
          },
        });
      }
      return { receipt: { id }, inserted: true };
    });

    if (created.inserted && delivery) {
      await this.dispatchSubmissionNotifications(created.receipt.id, locale, submissionData, delivery);
    }
    return created.receipt;
  }

  // código nuevo edizon
  // Qué hace: obtiene la configuración de entrega del formulario desde los ajustes publicados y la página origen.
  // Para qué: decidir en el servidor a qué correo o webhook enviar la consulta sin confiar en datos del cliente.
  // Pasos: lee SITE_SETTINGS publicado y, si la página tiene un bloque contact-form con entrega propia, la combina.
  // Cómo cambiarla: agrega otras reglas de enrutamiento por tema si en el futuro asignas abogados por área.
  private async resolveDeliveryConfig(locale: "es" | "en", formSourcePath?: string): Promise<DeliveryConfig | null> {
    try {
      const settings = await this.db.content.findFirst({
        where: { kind: "SITE_SETTINGS", locale, archivedAt: null, publishedRevisionId: { not: null } },
        select: { publishedRevision: { select: { blocks: true } } },
      });
      const settingsBlocks = Array.isArray(settings?.publishedRevision?.blocks) ? settings.publishedRevision.blocks : [];
      const settingsData = (settingsBlocks[0] as { data?: Record<string, unknown> } | undefined)?.data;
      const defaults = (settingsData?.contactFormDefaults as { delivery?: DeliveryConfig } | undefined)?.delivery ?? {};

      let blockDelivery: DeliveryConfig = {};
      if (formSourcePath) {
        const route = await this.db.route.findFirst({
          where: {
            path: formSourcePath,
            locale,
            redirectSource: null,
            content: { archivedAt: null, publishedRevisionId: { not: null } },
          },
          select: { content: { select: { publishedRevision: { select: { blocks: true } } } } },
        });
        const blocks = Array.isArray(route?.content?.publishedRevision?.blocks) ? route.content.publishedRevision.blocks : [];
        const formBlock = blocks.find((b) => Boolean(b && typeof b === "object" && (b as { type?: string }).type === "contact-form")) as { data?: { delivery?: DeliveryConfig } } | undefined;
        blockDelivery = formBlock?.data?.delivery ?? {};
      }

      const merged: DeliveryConfig = { ...defaults, ...blockDelivery };
      return Object.keys(merged).length ? merged : null;
    } catch {
      return null;
    }
  }

  // Qué hace: intenta notificar por correo (SMTP) o webhook HTTPS cuando entra una consulta nueva.
  // Para qué: cumplir el destino de entrega configurado en el CMS sin bloquear jamás el guardado de la consulta.
  // Pasos: envía por nodemailer si hay SMTP configurado (o registra en log si no) y dispara POST al webhook si aplica.
  // Cómo cambiarla: integra otro proveedor de correo (Resend, SES) reemplazando el bloque de transporte SMTP.
  private async dispatchSubmissionNotifications(
    submissionId: string,
    locale: "es" | "en",
    data: { name: string; email: string; phone: string | null; country: string | null; topic: string | null; message: string },
    delivery: DeliveryConfig,
  ) {
    if (delivery.recipientEmail) {
      const smtpUrl = process.env.BUSTOS_SMTP_URL;
      const sender = process.env.BUSTOS_SMTP_FROM;
      if (!smtpUrl || !sender) {
        console.info(`[submissions] SMTP no configurado en entorno local; consulta ${submissionId} guardada en CMS (destino configurado: ${delivery.recipientEmail})`);
      } else {
        try {
          const smtp = new URL(smtpUrl);
          const local = process.env.NODE_ENV !== "production" && ["127.0.0.1", "::1", "localhost"].includes(smtp.hostname);
          const transport = nodemailer.createTransport({
            host: smtp.hostname,
            port: smtp.port ? Number(smtp.port) : smtp.protocol === "smtps:" ? 465 : 587,
            secure: smtp.protocol === "smtps:",
            ...(smtp.username ? { auth: { user: decodeURIComponent(smtp.username), pass: decodeURIComponent(smtp.password) } } : {}),
            requireTLS: !local && smtp.protocol === "smtp:",
            connectionTimeout: 4000,
            greetingTimeout: 4000,
            socketTimeout: 6000,
          });
          await transport.sendMail({
            from: sender,
            to: delivery.recipientEmail,
            replyTo: data.email,
            subject: delivery.emailSubject || `Nueva consulta web (${data.topic || "General"}) - ${data.name}`,
            text: [
              `ID: ${submissionId}`,
              `Idioma: ${locale}`,
              `Nombre: ${data.name}`,
              `Correo: ${data.email}`,
              ...(data.phone ? [`Teléfono: ${data.phone}`] : []),
              ...(data.country ? [`País: ${data.country}`] : []),
              ...(data.topic ? [`Tema: ${data.topic}`] : []),
              "",
              "Mensaje:",
              data.message,
            ].join("\n"),
            disableFileAccess: true,
            disableUrlAccess: true,
          });
          console.info(`[submissions] Consulta ${submissionId} enviada por correo a ${delivery.recipientEmail}`);
        } catch (err) {
          console.warn(`[submissions] Error enviando correo para consulta ${submissionId}:`, err instanceof Error ? err.message : err);
        }
      }
    }

    if (delivery.webhookEnabled && delivery.webhookUrl && /^https:\/\/[^\s\\]+$/i.test(delivery.webhookUrl)) {
      try {
        const res = await fetch(delivery.webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: submissionId, locale, ...data }),
          signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) {
          console.warn(`[submissions] Webhook respondió ${res.status} para consulta ${submissionId}`);
        }
      } catch (err) {
        console.warn(`[submissions] Error enviando webhook para consulta ${submissionId}:`, err instanceof Error ? err.message : err);
      }
    }
  }
}
