/*
Por qué te di este código: valida y limpia la configuración de partes globales del sitio (encabezado, pie de página, anuncios y formulario por defecto) antes de guardarla en PostgreSQL.
Qué lógica usé: verifica cada objeto de configuración con reglas estrictas de tipos, colores hexadecimales, enlaces seguros y límites de tamaño para evitar datos corruptos o inseguros.
Por qué este enfoque: centraliza todas las validaciones globales en un único módulo reutilizable, evitando inflar el controlador o el servicio de navegación.
Qué hace paso a paso: recibe los ajustes enviados desde el CMS, valida cada sección cuando está presente y devuelve un objeto limpio listo para guardarse en los ajustes del sitio.
*/

import { BadRequestException } from "@nestjs/common";
import { isEditorialLink } from "../content/editorial-link";

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const UUID_PATTERN = /^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/;

export type GlobalNavChild = {
  label: string;
  href: string;
  icon?: string;
  openInNewTab?: boolean;
};

export type GlobalNavItem = {
  label: string;
  href: string;
  icon?: string;
  openInNewTab?: boolean;
  children?: GlobalNavChild[];
};

export type HeaderConfig = {
  showTopbar?: boolean;
  topbarBg?: string;
  topbarText?: string;
  topbarLocationText?: string;
  topbarLocationHref?: string;
  topbarPhone?: string;
  topbarEmail?: string;
  showLanguageSwitch?: boolean;
  headerBg?: string;
  headerText?: string;
  accentColor?: string;
  logoId?: string | null;
  logoHeightPx?: number;
  logoAlt?: string;
  ctaVisible?: boolean;
  ctaLabel?: string;
  ctaHref?: string;
  ctaBg?: string;
  ctaColor?: string;
  items?: GlobalNavItem[];
  mobile?: {
    style?: "dropdown" | "drawer" | "fullscreen";
    showTopbar?: boolean;
    bgColor?: string;
    textColor?: string;
    menuLabel?: string;
    ctaVisible?: boolean;
    ctaLabel?: string;
    ctaHref?: string;
  };
};

export type FooterColumn = {
  id: string;
  title: string;
  links: { label: string; href: string; openInNewTab?: boolean }[];
};

export type FooterConfig = {
  bgColor?: string;
  textColor?: string;
  accentColor?: string;
  brandTitle?: string;
  brandAccent?: string;
  brandDescription?: string;
  showSocials?: boolean;
  socials?: { label: string; href: string }[];
  columns?: FooterColumn[];
  showContactColumn?: boolean;
  contactTitle?: string;
  showOffices?: boolean;
  contacts?: { label: string; href: string }[];
  offices?: { label: string; address: string; href?: string }[];
  disclaimer?: string;
  privacyLabel?: string;
  privacyHref?: string;
  showBackToTop?: boolean;
  backToTopLabel?: string;
};

export type SiteAnnouncement = {
  id: string;
  enabled: boolean;
  title: string;
  message?: string;
  imageId?: string | null;
  imageAlt?: string;
  imagePosition?: "left" | "top" | "background";
  placement: "top-bar" | "after-hero" | "before-footer" | "floating-bottom" | "modal";
  scope: "all" | "home" | "selected";
  pages?: string[];
  ctaLabel?: string;
  ctaHref?: string;
  openInNewTab?: boolean;
  bgColor?: string;
  textColor?: string;
  buttonBg?: string;
  buttonColor?: string;
  dismissible?: boolean;
  size?: "compact" | "normal" | "large";
};

// Qué hace: valida una cadena de texto opcional o requerida aplicando límite de longitud.
// Para qué: evitar textos vacíos o excesivamente largos en la configuración global.
// Pasos: comprueba el tipo string, recorta espacios y verifica que no supere el máximo.
// Cómo cambiarla: ajusta el parámetro max o lanza otro mensaje de error si se requiere.
function str(value: unknown, max: number, label: string, required = false): string | undefined {
  if (value === undefined || value === null || value === "") {
    if (required) throw new BadRequestException(`Falta el campo: ${label}`);
    return undefined;
  }
  if (typeof value !== "string") throw new BadRequestException(`Formato inválido en: ${label}`);
  const clean = value.trim();
  if (!clean) {
    if (required) throw new BadRequestException(`Falta el campo: ${label}`);
    return undefined;
  }
  if (clean.length > max) throw new BadRequestException(`El campo ${label} supera ${max} caracteres`);
  return clean;
}

// Qué hace: valida un color hexadecimal opcional (#RRGGBB).
// Para qué: asegurar que todos los colores elegidos para header, footer o anuncios sean CSS válidos.
// Pasos: devuelve undefined si viene vacío y valida el patrón hexadecimal de 6 dígitos en caso contrario.
// Cómo cambiarla: amplía la expresión regular si deseas permitir transparencia RGBA.
function hex(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !HEX_COLOR.test(value.trim())) {
    throw new BadRequestException(`Color inválido en ${label}`);
  }
  return value.trim();
}

// Qué hace: valida un enlace editorial (ruta interna, ancla o URL HTTPS/mailto/tel).
// Para qué: proteger la navegación y los botones contra enlaces rotos o esquemas peligrosos.
// Pasos: ignora valores vacíos opcionales o comprueba con isEditorialLink el formato correcto.
// Cómo cambiarla: modifica isEditorialLink si en el futuro admites otros esquemas.
function link(value: unknown, label: string, required = false): string | undefined {
  const clean = str(value, 1800, label, required);
  if (!clean) return undefined;
  if (!isEditorialLink(clean)) throw new BadRequestException(`Enlace inválido en ${label}`);
  return clean;
}

// Qué hace: valida un identificador UUID de imagen multimedia opcional.
// Para qué: asegurar que logotipos e imágenes de anuncios apunten a archivos reales del CMS.
// Pasos: admite null o vacío para limpiar la imagen y valida el formato UUID en caso contrario.
// Cómo cambiarla: actualiza UUID_PATTERN si cambia el formato de identificadores de Media.
function uuidOrNull(value: unknown, label: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !UUID_PATTERN.test(value.trim())) {
    throw new BadRequestException(`Imagen inválida en ${label}`);
  }
  return value.trim();
}

// Qué hace: valida la configuración completa del encabezado (Header) para escritorio y móvil.
// Para qué: permitir personalizar barra superior, logo, menú con desplegables, botón y vista celular.
// Pasos: verifica propiedades del objeto, limpia cada enlace/submenú y devuelve el HeaderConfig validado.
// Cómo cambiarla: añade nuevas propiedades al bloque de retorno si incorporas más opciones al header.
export function sanitizeHeaderConfig(raw: unknown): HeaderConfig | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BadRequestException("La configuración del encabezado no es válida");
  }
  const input = raw as Record<string, unknown>;
  const rawItems = Array.isArray(input.items) ? input.items.slice(0, 12) : undefined;
  const items: GlobalNavItem[] | undefined = rawItems?.map((entry, idx) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new BadRequestException(`Elemento ${idx + 1} del menú inválido`);
    }
    const item = entry as Record<string, unknown>;
    const rawChildren = Array.isArray(item.children) ? item.children.slice(0, 12) : undefined;
    const children: GlobalNavChild[] | undefined = rawChildren?.map((sub, subIdx) => {
      if (!sub || typeof sub !== "object" || Array.isArray(sub)) {
        throw new BadRequestException(`Subenlace ${subIdx + 1} inválido`);
      }
      const child = sub as Record<string, unknown>;
      return {
        label: str(child.label, 120, "etiqueta del subenlace", true)!,
        href: link(child.href, "destino del subenlace", true)!,
        ...(str(child.icon, 40, "icono") ? { icon: str(child.icon, 40, "icono") } : {}),
        ...(typeof child.openInNewTab === "boolean" ? { openInNewTab: child.openInNewTab } : {}),
      };
    });
    return {
      label: str(item.label, 120, `etiqueta del menú ${idx + 1}`, true)!,
      href: link(item.href, `enlace del menú ${idx + 1}`, true)!,
      ...(str(item.icon, 40, "icono") ? { icon: str(item.icon, 40, "icono") } : {}),
      ...(typeof item.openInNewTab === "boolean" ? { openInNewTab: item.openInNewTab } : {}),
      ...(children?.length ? { children } : {}),
    };
  });

  const mobileRaw = input.mobile && typeof input.mobile === "object" && !Array.isArray(input.mobile)
    ? input.mobile as Record<string, unknown>
    : undefined;
  const mobileStyle = mobileRaw?.style;
  if (mobileStyle !== undefined && mobileStyle !== "dropdown" && mobileStyle !== "drawer" && mobileStyle !== "fullscreen") {
    throw new BadRequestException("Estilo de menú móvil inválido");
  }

  const logoHeight = typeof input.logoHeightPx === "number" && Number.isFinite(input.logoHeightPx)
    ? Math.min(120, Math.max(24, Math.round(input.logoHeightPx)))
    : undefined;

  return {
    ...(typeof input.showTopbar === "boolean" ? { showTopbar: input.showTopbar } : {}),
    ...(hex(input.topbarBg, "fondo de barra superior") ? { topbarBg: hex(input.topbarBg, "fondo de barra superior") } : {}),
    ...(hex(input.topbarText, "texto de barra superior") ? { topbarText: hex(input.topbarText, "texto de barra superior") } : {}),
    ...(str(input.topbarLocationText, 120, "ubicaciones") ? { topbarLocationText: str(input.topbarLocationText, 120, "ubicaciones") } : {}),
    ...(link(input.topbarLocationHref, "enlace de ubicaciones") ? { topbarLocationHref: link(input.topbarLocationHref, "enlace de ubicaciones") } : {}),
    ...(str(input.topbarPhone, 40, "teléfono superior") ? { topbarPhone: str(input.topbarPhone, 40, "teléfono superior") } : {}),
    ...(str(input.topbarEmail, 160, "correo superior") ? { topbarEmail: str(input.topbarEmail, 160, "correo superior") } : {}),
    ...(typeof input.showLanguageSwitch === "boolean" ? { showLanguageSwitch: input.showLanguageSwitch } : {}),
    ...(hex(input.headerBg, "fondo del encabezado") ? { headerBg: hex(input.headerBg, "fondo del encabezado") } : {}),
    ...(hex(input.headerText, "texto del encabezado") ? { headerText: hex(input.headerText, "texto del encabezado") } : {}),
    ...(hex(input.accentColor, "color acento") ? { accentColor: hex(input.accentColor, "color acento") } : {}),
    ...(input.logoId !== undefined ? { logoId: uuidOrNull(input.logoId, "logo del encabezado") } : {}),
    ...(logoHeight !== undefined ? { logoHeightPx: logoHeight } : {}),
    ...(str(input.logoAlt, 250, "texto alternativo del logo") ? { logoAlt: str(input.logoAlt, 250, "texto alternativo del logo") } : {}),
    ...(typeof input.ctaVisible === "boolean" ? { ctaVisible: input.ctaVisible } : {}),
    ...(str(input.ctaLabel, 80, "botón del encabezado") ? { ctaLabel: str(input.ctaLabel, 80, "botón del encabezado") } : {}),
    ...(link(input.ctaHref, "enlace del botón del encabezado") ? { ctaHref: link(input.ctaHref, "enlace del botón del encabezado") } : {}),
    ...(hex(input.ctaBg, "fondo del botón") ? { ctaBg: hex(input.ctaBg, "fondo del botón") } : {}),
    ...(hex(input.ctaColor, "texto del botón") ? { ctaColor: hex(input.ctaColor, "texto del botón") } : {}),
    ...(items ? { items } : {}),
    ...(mobileRaw ? {
      mobile: {
        ...(mobileStyle ? { style: mobileStyle } : {}),
        ...(typeof mobileRaw.showTopbar === "boolean" ? { showTopbar: mobileRaw.showTopbar } : {}),
        ...(hex(mobileRaw.bgColor, "fondo menú móvil") ? { bgColor: hex(mobileRaw.bgColor, "fondo menú móvil") } : {}),
        ...(hex(mobileRaw.textColor, "texto menú móvil") ? { textColor: hex(mobileRaw.textColor, "texto menú móvil") } : {}),
        ...(str(mobileRaw.menuLabel, 60, "etiqueta menú móvil") ? { menuLabel: str(mobileRaw.menuLabel, 60, "etiqueta menú móvil") } : {}),
        ...(typeof mobileRaw.ctaVisible === "boolean" ? { ctaVisible: mobileRaw.ctaVisible } : {}),
        ...(str(mobileRaw.ctaLabel, 80, "botón móvil") ? { ctaLabel: str(mobileRaw.ctaLabel, 80, "botón móvil") } : {}),
        ...(link(mobileRaw.ctaHref, "enlace botón móvil") ? { ctaHref: link(mobileRaw.ctaHref, "enlace botón móvil") } : {}),
      },
    } : {}),
  };
}

// Qué hace: valida y limpia la configuración completa del pie de página (Footer).
// Para qué: garantizar que columnas, enlaces, redes, marca y textos legales queden bien estructurados.
// Pasos: valida colores, columnas reordenables con sus enlaces y textos de pie de página.
// Cómo cambiarla: agrega nuevos campos opcionales si el footer incorpora elementos extra.
export function sanitizeFooterConfig(raw: unknown): FooterConfig | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BadRequestException("La configuración del pie de página no es válida");
  }
  const input = raw as Record<string, unknown>;
  const columns = Array.isArray(input.columns)
    ? input.columns.slice(0, 6).map((col, idx): FooterColumn => {
        if (!col || typeof col !== "object" || Array.isArray(col)) {
          throw new BadRequestException(`Columna ${idx + 1} del pie inválida`);
        }
        const entry = col as Record<string, unknown>;
        const links = Array.isArray(entry.links)
          ? entry.links.slice(0, 15).map((item, lIdx) => {
              if (!item || typeof item !== "object" || Array.isArray(item)) {
                throw new BadRequestException(`Enlace ${lIdx + 1} de columna inválido`);
              }
              const row = item as Record<string, unknown>;
              return {
                label: str(row.label, 120, "etiqueta del enlace", true)!,
                href: link(row.href, "destino del enlace", true)!,
                ...(typeof row.openInNewTab === "boolean" ? { openInNewTab: row.openInNewTab } : {}),
              };
            })
          : [];
        return {
          id: str(entry.id, 60, "id de columna") ?? `col-${idx + 1}`,
          title: str(entry.title, 120, `título columna ${idx + 1}`, true)!,
          links,
        };
      })
    : undefined;

  const socials = Array.isArray(input.socials)
    ? input.socials.slice(0, 10).map((item, idx) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          throw new BadRequestException(`Red social ${idx + 1} inválida`);
        }
        const row = item as Record<string, unknown>;
        return {
          label: str(row.label, 80, "red social", true)!,
          href: link(row.href, "enlace de red social", true)!,
        };
      })
    : undefined;

  return {
    ...(hex(input.bgColor, "fondo del pie") ? { bgColor: hex(input.bgColor, "fondo del pie") } : {}),
    ...(hex(input.textColor, "texto del pie") ? { textColor: hex(input.textColor, "texto del pie") } : {}),
    ...(hex(input.accentColor, "acento del pie") ? { accentColor: hex(input.accentColor, "acento del pie") } : {}),
    ...(str(input.brandTitle, 80, "nombre en pie") ? { brandTitle: str(input.brandTitle, 80, "nombre en pie") } : {}),
    ...(str(input.brandAccent, 80, "subtítulo en pie") ? { brandAccent: str(input.brandAccent, 80, "subtítulo en pie") } : {}),
    ...(str(input.brandDescription, 400, "descripción del pie") ? { brandDescription: str(input.brandDescription, 400, "descripción del pie") } : {}),
    ...(typeof input.showSocials === "boolean" ? { showSocials: input.showSocials } : {}),
    ...(socials ? { socials } : {}),
    ...(columns ? { columns } : {}),
    ...(typeof input.showContactColumn === "boolean" ? { showContactColumn: input.showContactColumn } : {}),
    ...(str(input.contactTitle, 120, "título de contacto") ? { contactTitle: str(input.contactTitle, 120, "título de contacto") } : {}),
    ...(typeof input.showOffices === "boolean" ? { showOffices: input.showOffices } : {}),
    ...(Array.isArray(input.contacts) ? { contacts: input.contacts.slice(0,10).map(row => ({
      label:str(row?.label,160,"contacto",true)!, href:link(row?.href,"enlace de contacto",true)!
    })) } : {}),
    ...(Array.isArray(input.offices) ? { offices: input.offices.slice(0,10).map(row => ({
      label:str(row?.label,160,"sede",true)!, address:str(row?.address,240,"dirección",true)!, href:link(row?.href,"mapa")
    })) } : {}),
    ...(str(input.disclaimer, 400, "aviso legal") ? { disclaimer: str(input.disclaimer, 400, "aviso legal") } : {}),
    ...(str(input.privacyLabel, 100, "etiqueta privacidad") ? { privacyLabel: str(input.privacyLabel, 100, "etiqueta privacidad") } : {}),
    ...(link(input.privacyHref, "enlace privacidad") ? { privacyHref: link(input.privacyHref, "enlace privacidad") } : {}),
    ...(typeof input.showBackToTop === "boolean" ? { showBackToTop: input.showBackToTop } : {}),
    ...(str(input.backToTopLabel, 80, "volver arriba") ? { backToTopLabel: str(input.backToTopLabel, 80, "volver arriba") } : {}),
  };
}

// Qué hace: valida el listado de anuncios configurables del sitio web.
// Para qué: permitir crear banners o avisos con imagen, enlace, posición y páginas seleccionadas.
// Pasos: recorre hasta 20 anuncios, valida colocación, alcance, colores, imagen y enlace de acción.
// Cómo cambiarla: agrega nuevas ubicaciones (placement) si creas más zonas para anuncios en la landing.
export function sanitizeAnnouncements(raw: unknown): SiteAnnouncement[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new BadRequestException("La lista de anuncios no es válida");
  const placements = new Set(["top-bar", "after-hero", "before-footer", "floating-bottom", "modal"]);
  const scopes = new Set(["all", "home", "selected"]);
  const imgPositions = new Set(["left", "top", "background"]);
  const sizes = new Set(["compact", "normal", "large"]);

  return raw.slice(0, 20).map((entry, idx): SiteAnnouncement => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new BadRequestException(`Anuncio ${idx + 1} inválido`);
    }
    const item = entry as Record<string, unknown>;
    const placement = typeof item.placement === "string" && placements.has(item.placement)
      ? item.placement as SiteAnnouncement["placement"]
      : "after-hero";
    const scope = typeof item.scope === "string" && scopes.has(item.scope)
      ? item.scope as SiteAnnouncement["scope"]
      : "all";
    const pages = Array.isArray(item.pages)
      ? item.pages.filter((p): p is string => typeof p === "string" && /^\/(?!\/)/.test(p.trim())).map((p) => p.trim()).slice(0, 50)
      : undefined;

    return {
      id: str(item.id, 60, "id del anuncio") ?? `ann-${idx + 1}`,
      enabled: item.enabled !== false,
      title: str(item.title, 180, `título del anuncio ${idx + 1}`, true)!,
      ...(str(item.message, 600, "mensaje del anuncio") ? { message: str(item.message, 600, "mensaje del anuncio") } : {}),
      ...(item.imageId !== undefined ? { imageId: uuidOrNull(item.imageId, "imagen del anuncio") } : {}),
      ...(str(item.imageAlt, 250, "alt del anuncio") ? { imageAlt: str(item.imageAlt, 250, "alt del anuncio") } : {}),
      ...(typeof item.imagePosition === "string" && imgPositions.has(item.imagePosition)
        ? { imagePosition: item.imagePosition as SiteAnnouncement["imagePosition"] }
        : {}),
      placement,
      scope,
      ...(pages?.length ? { pages } : {}),
      ...(str(item.ctaLabel, 80, "botón del anuncio") ? { ctaLabel: str(item.ctaLabel, 80, "botón del anuncio") } : {}),
      ...(link(item.ctaHref, "enlace del anuncio") ? { ctaHref: link(item.ctaHref, "enlace del anuncio") } : {}),
      ...(typeof item.openInNewTab === "boolean" ? { openInNewTab: item.openInNewTab } : {}),
      ...(hex(item.bgColor, "fondo del anuncio") ? { bgColor: hex(item.bgColor, "fondo del anuncio") } : {}),
      ...(hex(item.textColor, "texto del anuncio") ? { textColor: hex(item.textColor, "texto del anuncio") } : {}),
      ...(hex(item.buttonBg, "fondo botón anuncio") ? { buttonBg: hex(item.buttonBg, "fondo botón anuncio") } : {}),
      ...(hex(item.buttonColor, "texto botón anuncio") ? { buttonColor: hex(item.buttonColor, "texto botón anuncio") } : {}),
      ...(typeof item.dismissible === "boolean" ? { dismissible: item.dismissible } : {}),
      ...(typeof item.size === "string" && sizes.has(item.size) ? { size: item.size as SiteAnnouncement["size"] } : {}),
    };
  });
}

// Qué hace: valida los valores globales predeterminados del formulario de contacto.
// Para qué: editar campos, textos y destino de entrega del formulario desde Partes Globales.
// Pasos: valida textos, arreglo de campos dinámicos y objeto de entrega (correo, WhatsApp, webhook).
// Cómo cambiarla: agrega nuevos tipos de campo si amplías el constructor de formularios.
export function sanitizeContactFormDefaults(raw: unknown): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BadRequestException("La configuración del formulario de contacto no es válida");
  }
  const input = raw as Record<string, unknown>;
  const fieldTypes = new Set(["text", "email", "tel", "select", "textarea", "checkbox", "date"]);
  const fields = Array.isArray(input.fields)
    ? input.fields.slice(0, 20).map((f, idx) => {
        if (!f || typeof f !== "object" || Array.isArray(f)) {
          throw new BadRequestException(`Campo ${idx + 1} del formulario inválido`);
        }
        const row = f as Record<string, unknown>;
        const name = str(row.name, 40, `identificador del campo ${idx + 1}`, true)!;
        if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,40}$/.test(name)) {
          throw new BadRequestException(`El nombre interno del campo "${name}" solo debe usar letras, números, - o _`);
        }
        const type = typeof row.type === "string" && fieldTypes.has(row.type) ? row.type : "text";
        const options = Array.isArray(row.options)
          ? row.options.filter((opt): opt is string => typeof opt === "string" && Boolean(opt.trim())).map((opt) => opt.trim().slice(0, 120)).slice(0, 30)
          : undefined;
        return {
          id: str(row.id, 60, "id de campo") ?? `field-${idx + 1}`,
          name,
          label: str(row.label, 120, `etiqueta del campo ${idx + 1}`, true)!,
          type,
          ...(str(row.placeholder, 160, "placeholder") ? { placeholder: str(row.placeholder, 160, "placeholder") } : {}),
          ...(typeof row.required === "boolean" ? { required: row.required } : {}),
          ...(row.width === "half" || row.width === "full" ? { width: row.width } : {}),
          ...(options?.length ? { options } : {}),
        };
      })
    : undefined;

  const rawDelivery = input.delivery && typeof input.delivery === "object" && !Array.isArray(input.delivery)
    ? input.delivery as Record<string, unknown>
    : undefined;
  const recipientEmail = str(rawDelivery?.recipientEmail, 254, "correo destino");
  if (recipientEmail && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(recipientEmail)) {
    throw new BadRequestException("El correo de destino de los mensajes no es válido");
  }
  const webhookUrl = str(rawDelivery?.webhookUrl, 500, "URL del webhook");
  if (webhookUrl && !/^https:\/\/[^\s\\]+$/i.test(webhookUrl)) {
    throw new BadRequestException("La URL del webhook debe iniciar con https://");
  }

  return {
    ...(str(input.eyebrow, 100, "antetítulo") ? { eyebrow: str(input.eyebrow, 100, "antetítulo") } : {}),
    ...(str(input.heading, 180, "título del formulario") ? { heading: str(input.heading, 180, "título del formulario") } : {}),
    ...(str(input.intro, 600, "descripción del formulario") ? { intro: str(input.intro, 600, "descripción del formulario") } : {}),
    ...(str(input.notice, 1200, "aviso del formulario") ? { notice: str(input.notice, 1200, "aviso del formulario") } : {}),
    ...(link(input.privacyHref,"privacidad") ? {privacyHref:link(input.privacyHref,"privacidad")} : {}),
    ...(str(input.privacyLabel,180,"enlace") ? {privacyLabel:str(input.privacyLabel,180,"enlace")} : {}),
    ...(str(input.privacySuffix,200,"final") ? {privacySuffix:str(input.privacySuffix,200,"final")} : {}),
    ...(input.nativeFields && typeof input.nativeFields === "object" ? {nativeFields:Object.fromEntries(
      Object.entries(input.nativeFields).filter(([k])=>/^(label|placeholder)-(name|email|phone|country|topic|message)$/.test(k)).map(([k,val])=>[k,str(val,200,"campo") || ""])
    )} : {}),
    ...(str(input.privacyText, 500, "texto de privacidad") ? { privacyText: str(input.privacyText, 500, "texto de privacidad") } : {}),
    ...(str(input.submitLabel, 60, "texto del botón") ? { submitLabel: str(input.submitLabel, 60, "texto del botón") } : {}),
    ...(hex(input.buttonBg, "color del botón") ? { buttonBg: hex(input.buttonBg, "color del botón") } : {}),
    ...(hex(input.buttonText, "texto del botón") ? { buttonText: hex(input.buttonText, "texto del botón") } : {}),
    ...(str(input.successHeading, 120, "título de confirmación") ? { successHeading: str(input.successHeading, 120, "título de confirmación") } : {}),
    ...(str(input.successMessage, 500, "mensaje de confirmación") ? { successMessage: str(input.successMessage, 500, "mensaje de confirmación") } : {}),
    ...(str(input.errorMessage, 300, "mensaje de error") ? { errorMessage: str(input.errorMessage, 300, "mensaje de error") } : {}),
    ...(str(input.footnote, 400, "nota al pie") ? { footnote: str(input.footnote, 400, "nota al pie") } : {}),
    ...(fields ? { fields } : {}),
    ...(rawDelivery ? {
      delivery: {
        ...(typeof rawDelivery.saveToCms === "boolean" ? { saveToCms: rawDelivery.saveToCms } : {}),
        ...(recipientEmail ? { recipientEmail } : {}),
        ...(str(rawDelivery.emailSubject, 160, "asunto del correo") ? { emailSubject: str(rawDelivery.emailSubject, 160, "asunto del correo") } : {}),
        ...(typeof rawDelivery.whatsappEnabled === "boolean" ? { whatsappEnabled: rawDelivery.whatsappEnabled } : {}),
        ...(str(rawDelivery.whatsappNumber, 30, "número de WhatsApp") ? { whatsappNumber: str(rawDelivery.whatsappNumber, 30, "número de WhatsApp") } : {}),
        ...(str(rawDelivery.whatsappIntro, 200, "mensaje de WhatsApp") ? { whatsappIntro: str(rawDelivery.whatsappIntro, 200, "mensaje de WhatsApp") } : {}),
        ...(typeof rawDelivery.webhookEnabled === "boolean" ? { webhookEnabled: rawDelivery.webhookEnabled } : {}),
        ...(webhookUrl ? { webhookUrl } : {}),
      },
    } : {}),
  };
}

export function sanitizeArticleTemplate(raw: unknown) {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new BadRequestException("Plantilla de blog inválida");
  const value = raw as Record<string, unknown>;
  const layout = value.imageLayout;
  if (layout && !["left", "right", "top", "bottom", "background"].includes(String(layout))) throw new BadRequestException("Posición de portada inválida");
  const result: Record<string, string | boolean> = {};
  if (typeof layout === "string" && layout) result.imageLayout = layout;
  for (const key of ["sourceTitle", "sourceText", "asideTitle", "asideText", "asideLabel", "asideButton", "backLabel"]) {
    const clean = str(value[key], key.endsWith("Text") ? 600 : 120, key);
    if (clean) result[key] = clean;
  }
  for (const key of ["showAside", "showSource", "showIndex", "showShare", "showRelated"]) {
    if (typeof value[key] === "boolean") result[key] = value[key];
  }
  return result;
}
