import { publishedContactNotice } from "../submissions/contact-notice";
// código nuevo edizon
import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, Headers, NotFoundException, Param, Post, Put, Query, Req, ServiceUnavailableException } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { validateEditorialBlocks, type EditorialBlock } from "../content/block-registry";
import { PrismaService } from "../database/prisma.service";
import { requireSnapshotGrant } from "../preview/preview-access";
import { createPreviewGrant } from "../preview/preview-grant";
import { PublicationService } from "../publication/publication.service";
import { SiteNavigationService } from "./site-navigation.service";

import { contactDraft } from "./contact-settings";
import { brandPalettes, isBrandPalette } from "./brand-palettes";

function siteLocale(raw: string): "es" | "en" {
  if (raw === "es" || raw === "en") return raw;
  throw new BadRequestException("Selecciona un idioma disponible");
}

// código nuevo edizon
function trustedSettingsOrigin(raw?: string) {
  const own = new URL(process.env.BUSTOS_ADMIN_ORIGIN ?? "http://127.0.0.1:3410").origin;
  const renderer = process.env.BUSTOS_PREVIEW_RENDER_ORIGIN ?? (
    process.env.BUSTOS_SITE_ENV !== "production" ? "http://127.0.0.1:3431" : undefined
  );
  const origins = new Set([own, ...(renderer ? [new URL(renderer).origin] : [])]);
  const selected = raw ?? renderer ?? own;
  if (!origins.has(selected)) throw new BadRequestException("Origen de vista previa no permitido");
  return selected;
}

// código nuevo edizon
function buildPublicSettingsPayload(
  blocksInput: unknown,
  mediaUses: { mediaId: string; location: string; altOverride: string | null; media: { width: number | null; height: number | null; sha256: string } }[],
  sequence: number,
  contactForm: Awaited<ReturnType<typeof publishedContactNotice>> | undefined,
) {
  const [block] = validateEditorialBlocks("SITE_SETTINGS", blocksInput as EditorialBlock[]);
  const palette = block.data.palette;
  const logo = mediaUses.find((use) => use.location === `block:${block.id}:headerConfig.logoId`)
    ?? mediaUses.find((use) => use.location === `block:${block.id}:logoId`);
  const media = Object.fromEntries(
    mediaUses.map((use) => [
      use.location.startsWith(`block:${block.id}:`) ? use.location.slice(`block:${block.id}:`.length) : use.location,
      {
        id: use.mediaId,
        url: `/api/v1/public/media/${use.mediaId}`,
        alt: use.altOverride ?? "",
        width: use.media.width, height: use.media.height,
      },
    ]),
  );
  return {
    revision: sequence, navigation: block.data.navigation ?? [], legalLinks: block.data.legalLinks ?? [],
    ...(contactForm && { contactForm }),
    ...(block.data.contact !== undefined && { contact: block.data.contact }),
    ...(block.data.social !== undefined && { social: block.data.social }),
    ...(block.data.locations !== undefined && { locations: block.data.locations }),
    ...(block.data.headerConfig !== undefined && { headerConfig: block.data.headerConfig }),
    ...(block.data.articleTemplate !== undefined && { articleTemplate: block.data.articleTemplate }),
    ...(block.data.footerConfig !== undefined && { footerConfig: block.data.footerConfig }),
    ...(block.data.announcements !== undefined && { announcements: block.data.announcements }),
    ...(block.data.contactFormDefaults !== undefined && { contactFormDefaults: block.data.contactFormDefaults }),
    ...(Object.keys(media).length > 0 && { media }),
    ...(isBrandPalette(palette) && { brand: {
      preset: palette, colors: brandPalettes[palette],
      logo: logo ? { url: `/api/v1/public/media/${logo.mediaId}`, alt: logo.altOverride, width: logo.media.width, height: logo.media.height,
        // SHA-256 of the original public/images/logo.png before CMS recompression.
        originalLogo: logo.media.sha256 === "e138bab22cdc6935a2bafc289da49e70500efcbb4d5c86d126434e247c296fa5",
      } : null,
    } }),
  };
}

@Controller("api/admin/settings")
@RequirePermissions("settings.manage")
export class SiteNavigationController {
  constructor(private readonly navigation: SiteNavigationService, private readonly publication: PublicationService) {}

  @Get(":locale/navigation")
  async read(@Param("locale") locale: string) {
    return { settings: await this.navigation.read(siteLocale(locale)) };
  }

  @Put(":locale/navigation")
  save(
    @Param("locale") locale: string,
    @Body() body: { lockVersion?: unknown; navigation?: unknown; legalLinks?: unknown; contactDetails?: unknown; brand?: { palette?: unknown; logoId?: unknown; alt?: unknown } } | undefined,
    @Req() request: { operator: { id: string; permissions: string[] } },
  ) {
    if (typeof body?.lockVersion !== "number" || !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 0 ||
      !Array.isArray(body.navigation) || !Array.isArray(body.legalLinks)) {
      throw new BadRequestException("Revisa los enlaces y la versión del borrador");
    }
    const details = body.contactDetails === undefined ? undefined : contactDraft(body.contactDetails);
    const brand = body.brand;
    if (brand === undefined) return this.navigation.save(siteLocale(locale), body.lockVersion, body.navigation, body.legalLinks, request.operator.id, undefined, details);
    if (!request.operator.permissions.includes("media.read")) throw new ForbiddenException("No tienes acceso a la biblioteca multimedia");
    if (!brand || !isBrandPalette(brand.palette) || (brand.logoId !== null &&
      (typeof brand.logoId !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(brand.logoId))) ||
      typeof brand.alt !== "string" || brand.alt.length > 250 || (brand.logoId && !brand.alt.trim())) {
      throw new BadRequestException("Selecciona una paleta válida y describe el logo");
    }
    return this.navigation.save(siteLocale(locale), body.lockVersion, body.navigation, body.legalLinks, request.operator.id,
      { palette: brand.palette, logoId: brand.logoId, alt: brand.alt.trim() }, details);
  }

  // código nuevo edizon
  @Put(":locale/global-parts")
  saveGlobalParts(
    @Param("locale") locale: string,
    @Body() body: {
      lockVersion?: unknown;
      headerConfig?: unknown;
      articleTemplate?: unknown;
      footerConfig?: unknown;
      announcements?: unknown;
      contactFormDefaults?: unknown;
      navigation?: unknown;
      legalLinks?: unknown;
      contactDetails?: unknown;
    } | undefined,
    @Req() request: { operator: { id: string; permissions: string[] } },
  ) {
    if (typeof body?.lockVersion !== "number" || !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 0) {
      throw new BadRequestException("Versión del borrador de ajustes inválida");
    }
    if (body.navigation !== undefined && !Array.isArray(body.navigation)) {
      throw new BadRequestException("La navegación debe ser una lista");
    }
    if (body.legalLinks !== undefined && !Array.isArray(body.legalLinks)) {
      throw new BadRequestException("Los enlaces legales deben ser una lista");
    }
    const contactDetails = body.contactDetails === undefined ? undefined : contactDraft(body.contactDetails);
    return this.navigation.saveGlobalParts(
      siteLocale(locale),
      body.lockVersion,
      {
        headerConfig: body.headerConfig,
        articleTemplate: body.articleTemplate,
        footerConfig: body.footerConfig,
        announcements: body.announcements,
        contactFormDefaults: body.contactFormDefaults,
        navigation: body.navigation,
        legalLinks: body.legalLinks,
        contactDetails,
      },
      request.operator.id,
      request.operator.permissions.includes("media.read"),
    );
  }

  @Post(":locale/publish")
  @RequirePermissions("settings.manage", "content.publish")
  async publish(
    @Param("locale") locale: string,
    @Body() body: { confirm?: unknown; lockVersion?: unknown } | undefined,
    @Req() request: { operator: { id: string } },
  ) {
    if (body?.confirm !== true) throw new BadRequestException("Confirma la publicación de los ajustes");
    const settings = await this.navigation.read(siteLocale(locale));
    if (!settings) throw new NotFoundException("Guarda los ajustes antes de publicar");
    if (settings.lockVersion !== body.lockVersion) throw new BadRequestException("Recarga los ajustes antes de publicar");
    return this.publication.publish({ ...settings, path: "", settings: true, actorId: request.operator.id });
  }

  // código nuevo edizon
  @Post(":locale/preview")
  @Header("Cache-Control", "private, no-store")
  async issueDraftPreview(@Param("locale") rawLocale: string, @Query("origin") rawOrigin?: string) {
    const settings = await this.navigation.read(siteLocale(rawLocale));
    if (!settings) throw new NotFoundException("Guarda un borrador de partes globales para previsualizarlo");
    const origin = trustedSettingsOrigin(rawOrigin);
    try {
      const grant = createPreviewGrant({ kind: "snapshot", origin, id: settings.id });
      return { token: grant.token, origin, expiresAt: grant.expiresAt.toISOString() };
    } catch {
      throw new ServiceUnavailableException("La vista previa aún no está configurada");
    }
  }
}

@Controller("api/v1/public/settings")
export class PublicSettingsController {
  constructor(private readonly db: PrismaService) {}

  @Get(":locale")
  async read(@Param("locale") rawLocale: string) {
    const locale = siteLocale(rawLocale);
    const { revision, contactForm } = await this.db.$transaction(async (tx) => {
      const found = await tx.content.findFirst({
        where: { kind: "SITE_SETTINGS", locale, archivedAt: null },
        select: { publishedRevision: { select: { sequence: true, blocks: true, mediaUses: {
          where: { exposed: true }, select: { mediaId: true, location: true, altOverride: true, media: { select: { width: true, height: true, sha256: true } } },
        } } } },
      });
      if (!found?.publishedRevision) throw new NotFoundException("Aún no hay ajustes publicados en este idioma");
      return { revision: found.publishedRevision, contactForm: await publishedContactNotice(tx, locale) };
    }, { isolationLevel: "RepeatableRead" });
    return buildPublicSettingsPayload(revision.blocks, revision.mediaUses, revision.sequence, contactForm);
  }

  // código nuevo edizon
  // Qué hace: devuelve el borrador guardado de Partes Globales previa verificación HMAC de vista previa.
  // Para qué: permitir previsualizar Header, Footer, Anuncios y Formulario en /partes-globales antes de publicar.
  // Pasos: valida el token firmado en la cabecera, consulta el Draft de SITE_SETTINGS y retorna la estructura pública equivalente.
  // Cómo cambiarla: amplía los campos si se añaden más bloques dentro de ajustes globales.
  @Get(":locale/draft")
  @Header("Cache-Control", "private, no-store")
  async draftPreview(
    @Param("locale") rawLocale: string,
    @Headers("authorization") authorization?: string,
    @Headers("x-bustos-preview-origin") origin?: string,
  ) {
    const grant = requireSnapshotGrant(authorization, origin);
    const locale = siteLocale(rawLocale);
    const { found, contactForm } = await this.db.$transaction(async (tx) => {
      const record = await tx.content.findFirst({
        where: { id: grant.id, kind: "SITE_SETTINGS", locale, archivedAt: null },
        select: {
          draft: {
            select: {
              lockVersion: true,
              blocks: true,
              mediaUses: {
                select: {
                  mediaId: true, location: true, altOverride: true,
                  media: { select: { width: true, height: true, sha256: true } },
                },
              },
            },
          },
        },
      });
      if (!record?.draft) throw new NotFoundException("No se encontró el borrador de partes globales");
      return { found: record.draft, contactForm: await publishedContactNotice(tx, locale) };
    }, { isolationLevel: "RepeatableRead" });
    return buildPublicSettingsPayload(found.blocks, found.mediaUses, found.lockVersion, contactForm);
  }
}
