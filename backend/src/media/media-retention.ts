const DAY_MS = 24 * 60 * 60 * 1000;

export function mediaRetentionDays() {
  const raw = process.env.BUSTOS_MEDIA_RETENTION_DAYS;
  if (!raw && process.env.NODE_ENV !== "production") return 30;
  if (!raw || !/^\d{1,4}$/.test(raw) || Number(raw) < 1 || Number(raw) > 3650) {
    throw new Error("Configura el plazo de retención de medios aprobado para este entorno");
  }
  return Number(raw);
}

export function mediaRestorable(archivedAt: Date | null, now = Date.now()) {
  return !!archivedAt && archivedAt.getTime() + mediaRetentionDays() * DAY_MS > now;
}
