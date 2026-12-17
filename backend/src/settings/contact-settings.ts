import { BadRequestException } from "@nestjs/common";

type ContactLink = { label: string; href: string };
type Location = { label: string; address: string; href?: string };
export type ContactDraft = { contact: ContactLink[]; social: ContactLink[]; locations: Location[] };

function https(value: unknown) {
  if (typeof value !== "string" || /[\s\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

function channel(value: unknown) {
  if (typeof value !== "string") return false;
  if (/^tel:\+?[\d()-]+$/.test(value)) return value.replace(/\D/g, "").length >= 7 && value.replace(/\D/g, "").length <= 15;
  if (value.startsWith("mailto:")) return /^[^\s@?<>]+@[^\s@?<>]+\.[^\s@?<>]+$/.test(value.slice(7));
  if (!https(value)) return false;
  const url = new URL(value);
  if (url.hostname === "wa.me") return /^\/[1-9]\d{6,14}\/?$/.test(url.pathname);
  if (url.hostname === "api.whatsapp.com") {
    return url.pathname === "/send" && /^[1-9]\d{6,14}$/.test(url.searchParams.get("phone") ?? "");
  }
  return true;
}

function text(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

export function contactDraft(value: unknown): ContactDraft {
  if (!value || typeof value !== "object") throw new BadRequestException("Revisa los datos de contacto");
  const data = value as Partial<ContactDraft>;
  if (!Array.isArray(data.contact) || !Array.isArray(data.social) || !Array.isArray(data.locations) ||
    !data.contact.every((item) => text(item?.label) && channel(item.href)) ||
    !data.social.every((item) => text(item?.label) && https(item.href)) ||
    !data.locations.every((item) => text(item?.label) && text(item?.address) && (item.href === undefined || https(item.href)))) {
    throw new BadRequestException("Revisa los teléfonos, correos, enlaces HTTPS y direcciones");
  }
  return { contact: data.contact, social: data.social, locations: data.locations };
}
