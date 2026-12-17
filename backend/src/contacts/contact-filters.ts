import { BadRequestException } from "@nestjs/common";
import { SubmissionStatus, type Prisma } from "@prisma/client";
import { SUBMISSION_TOPIC_MAX_LENGTH } from "../submissions/submission-input";

function day(value: unknown) {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequestException("Selecciona fechas válidas");
  const date = new Date(`${value}T00:00:00-05:00`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new BadRequestException("Selecciona fechas válidas");
  return date;
}

function text(value: unknown, maxLength: number) {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || value.length > maxLength) throw new BadRequestException("Revisa los filtros de contactos");
  return value.trim() || undefined;
}

export function contactFilters(input: Record<string, unknown>): Prisma.SubmissionWhereInput {
  const q = text(input.q, 120);
  const topic = text(input.topic, SUBMISSION_TOPIC_MAX_LENGTH);
  const state = text(input.status, 20);
  if (state && !Object.values(SubmissionStatus).includes(state as SubmissionStatus)) {
    throw new BadRequestException("Selecciona un estado válido");
  }
  const from = day(input.from);
  const through = day(input.through);
  if (from && through && from > through) throw new BadRequestException("La fecha inicial debe preceder a la final");
  const until = through ? new Date(through.getTime() + 86_400_000) : undefined;
  return {
    ...(q && { OR: [
      { name: { contains: q, mode: "insensitive" } },
      { email: { contains: q, mode: "insensitive" } },
    ] }),
    ...(topic && { topic }),
    ...(state && { status: state as SubmissionStatus }),
    ...((from || until) && { createdAt: { ...(from && { gte: from }), ...(until && { lt: until }) } }),
  };
}
