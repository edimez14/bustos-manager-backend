import { HttpException, HttpStatus } from "@nestjs/common";

export function submissionError(status: number, code: string, message: string): never {
  throw new HttpException({ code, message }, status);
}

function invalid(message: string): never {
  return submissionError(HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_SUBMISSION", message);
}

function text(value: unknown, limit: number, label: string, optional = false) {
  if (optional && (value === null || value === undefined || value === "")) return null;
  if (typeof value !== "string" || !value.trim() || value.length > limit ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    return invalid(`Revisa el campo ${label}`);
  }
  return value.normalize("NFC").trim().replace(/\r\n?/g, "\n");
}

export const SUBMISSION_TOPIC_MAX_LENGTH = 180;

export function submissionInput(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid("Introduce los datos de la consulta");
  const input = value as Record<string, unknown>;
  const name = text(input.name, 120, "nombre")!;
  const email = text(input.email, 254, "correo")!.toLowerCase();
  const baseMessage = text(input.message, 3400, "mensaje")!;
  const noticeVersion = text(input.noticeVersion, 80, "versión del aviso")!;
  const phone = text(input.phone, 35, "teléfono", true);
  const country = text(input.country, 80, "país", true);
  const topic = text(input.topic, SUBMISSION_TOPIC_MAX_LENGTH, "tema", true);
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return invalid("Introduce un correo válido");
  if (phone && (!/^\+?[0-9 ().-]{7,35}$/.test(phone) || phone.replace(/[^0-9]/g, "").length < 7)) return invalid("Introduce un teléfono válido");

  // código nuevo edizon
  let extraBlock = "";
  if (input.extraFields && typeof input.extraFields === "object" && !Array.isArray(input.extraFields)) {
    const lines: string[] = [];
    for (const [rawKey, rawVal] of Object.entries(input.extraFields as Record<string, unknown>).slice(0, 20)) {
      if (typeof rawKey !== "string" || typeof rawVal !== "string") continue;
      const key = rawKey.normalize("NFC").trim().slice(0, 60);
      const val = rawVal.normalize("NFC").trim().slice(0, 500);
      if (key && val && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(key + val)) {
        lines.push(`${key}: ${val}`);
      }
    }
    if (lines.length) {
      extraBlock = `\n\n--- Campos adicionales ---\n${lines.join("\n")}`;
    }
  }
  const message = (baseMessage + extraBlock).slice(0, 4000);
  const formSourcePath = typeof input.formSourcePath === "string" && /^\/(?!\/)[^\s\\]{0,199}$/.test(input.formSourcePath.trim())
    ? input.formSourcePath.trim()
    : undefined;

  return { name, email, message, noticeVersion, phone, country, topic, formSourcePath };
}
