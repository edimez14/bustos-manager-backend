import { BadRequestException } from "@nestjs/common";

export function scheduledTime(wall: unknown, zone: unknown) {
  if (typeof wall !== "string" || typeof zone !== "string" || zone.length > 64 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(wall)) throw new BadRequestException("Indica una fecha y una zona horaria válidas");
  const guessed = Date.parse(wall + ":00Z");
  if (!Number.isFinite(guessed)) throw new BadRequestException("La fecha indicada no existe");
  try {
    const formatter = new Intl.DateTimeFormat("sv-SE", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    const local = (value: number) => formatter.format(value).replace(" ", "T");
    const offsets = new Set([-86400000, 0, 86400000].map((shift) => {
      const sample = guessed + shift;
      return Date.parse(local(sample) + ":00Z") - sample;
    }));
    const candidates = [...offsets].map((offset) => guessed - offset).filter((value) => local(value) === wall);
    if (candidates.length !== 1) throw new Error();
    return new Date(candidates[0]);
  } catch {
    throw new BadRequestException("Esa fecha u hora no es válida o es ambigua en la zona seleccionada");
  }
}
