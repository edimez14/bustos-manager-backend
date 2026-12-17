import { syncDraft, editingTimeout } from "../content/bilingual";
import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { recordActivity } from "../audit/audit.service";
import { blockRegistry, validateEditorialBlocks } from "../content/block-registry";
// código nuevo edizon
import { references } from "../content/block-media";
import { PrismaService } from "../database/prisma.service";

import { lockMedia } from "../media/media-lock";
import type { ContactDraft } from "./contact-settings";
import type { BrandPalette } from "./brand-palettes";
// código nuevo edizon
import {
  sanitizeAnnouncements,
  sanitizeArticleTemplate,
  sanitizeContactFormDefaults,
  sanitizeFooterConfig,
  sanitizeHeaderConfig,
} from "./global-parts-validation";

export type BrandDraft = { palette: BrandPalette; logoId: string | null; alt: string };

type Locale = "es" | "en";

@Injectable()
export class SiteNavigationService {
  constructor(private readonly db: PrismaService) {}

  async read(locale: Locale) {
    const settings = await this.db.content.findFirst({
      where: { kind: "SITE_SETTINGS", locale, archivedAt: null },
      select: {
        id: true,
        draft: { select: { lockVersion: true, baseRevisionId: true, blocks: true, mediaUses: { select: { location: true, mediaId: true, altOverride: true } } } },
        publishedRevision: { select: { sequence: true } },
      },
    });
    if (!settings?.draft) return null;
    const [block] = validateEditorialBlocks("SITE_SETTINGS", settings.draft.blocks);
    // código nuevo edizon
    const media = settings.draft.mediaUses.map((use) => ({
      location: use.location,
      mediaId: use.mediaId,
      alt: use.altOverride ?? "",
    }));
    return {
      id: settings.id,
      lockVersion: settings.draft.lockVersion,
      baseRevisionId: settings.draft.baseRevisionId,
      publishedSequence: settings.publishedRevision?.sequence ?? null,
      navigation: block.data.navigation ?? [],
      legalLinks: block.data.legalLinks ?? [],
      contactDetails: {
        contact: block.data.contact ?? [], social: block.data.social ?? [], locations: block.data.locations ?? [],
      },
      // código nuevo edizon
      headerConfig: block.data.headerConfig ?? null,
      articleTemplate: block.data.articleTemplate ?? {},
      footerConfig: block.data.footerConfig ?? null,
      announcements: block.data.announcements ?? [],
      contactFormDefaults: block.data.contactFormDefaults ?? null,
      media,
      brand: {
        palette: block.data.palette ?? "marino",
        logoId: block.data.logoId ?? null,
        alt: settings.draft.mediaUses.find((use) => use.location === `block:${block.id}:logoId`)?.altOverride ?? "",
      },
    };
  }

  save(locale: Locale, version: number, navigation: unknown, legalLinks: unknown, actorId: string, brand?: BrandDraft, contactDetails?: ContactDraft) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('bustos.site-settings'), hashtext(${locale}))`;
      const current = await tx.content.findFirst({
        where: { kind: "SITE_SETTINGS", locale, archivedAt: null },
        select: { id: true },
      });
      const contentId = current?.id ?? randomUUID();
      if (current) await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${contentId}::uuid FOR NO KEY UPDATE`;
      const draft = current ? await tx.draft.findUnique({ where: { contentId } }) : null;
      if ((draft?.lockVersion ?? 0) !== version) {
        throw new ConflictException("La navegación cambió. Consulta el borrador reciente antes de volver a guardar.");
      }
      const defaults = {
        id: randomUUID(), variant: "default", type: "site-settings", version: blockRegistry.schemaVersion,
        data: { siteName: "Bustos Abogados" },
      };
      const block = draft ? validateEditorialBlocks("SITE_SETTINGS", draft.blocks)[0] : defaults;
      const data = { ...block.data, navigation, legalLinks, ...contactDetails } as Record<string, unknown>;
      const location = `block:${block.id}:logoId`;
      if (brand) {
        const ids = new Set([data.logoId, brand.logoId].filter((id): id is string => typeof id === "string"));
        for (const id of [...ids].sort()) await lockMedia(tx, id);
        if (brand.logoId && !await tx.media.findFirst({
          where: { id: brand.logoId, status: "READY", mime: { startsWith: "image/" } }, select: { id: true },
        })) throw new BadRequestException("Selecciona una imagen disponible para el logo");
        data.palette = brand.palette;
        if (brand.logoId) data.logoId = brand.logoId;
        else delete data.logoId;
      }
      const blocks = validateEditorialBlocks("SITE_SETTINGS", [{
        ...block, data,
      }]) as unknown as Prisma.InputJsonArray;
      if (!current) {
        await tx.content.create({ data: {
          id: contentId, locale, kind: "SITE_SETTINGS",
          draft: { create: { title: locale === "en" ? "Ajustes del sitio en inglés" : "Ajustes del sitio", blocks } },
        } });
      } else if (draft) {
        await tx.draft.update({
          where: { contentId }, data: { blocks, lockVersion: { increment: 1 } },
        });
      } else {
        throw new ConflictException("La configuración existente requiere recuperar su borrador");
      }
      if (brand) {
        if (brand.logoId) {
          const logo = { mediaId: brand.logoId, altOverride: brand.alt };
          await tx.mediaUse.upsert({
            where: { draftId_location: { draftId: contentId, location } },
            create: { draftId: contentId, location, ...logo }, update: logo,
          });
        } else {
          await tx.mediaUse.deleteMany({ where: { draftId: contentId, location } });
        }
      }
      await syncDraft(tx, draft, contentId, actorId);
      await recordActivity(tx, { actorId, action: "settings.navigation.save", entityType: "Content", entityId: contentId, result: "success" });
      return { id: contentId, lockVersion: version + 1, baseRevisionId: draft?.baseRevisionId ?? null };
    }, editingTimeout);
  }

  // código nuevo edizon
  // Qué hace: guarda la configuración de partes globales (header, footer, anuncios y formulario por defecto).
  // Para qué: centralizar la edición de elementos que aparecen en todas las páginas y sincronizar sus imágenes.
  // Pasos: valida los datos recibidos, actualiza el bloque SITE_SETTINGS, sincroniza MediaUse y registra auditoría.
  // Cómo cambiarla: agrega nuevas secciones globales en payload y en la mezcla de block.data.
  saveGlobalParts(
    locale: Locale,
    version: number,
    payload: {
      headerConfig?: unknown;
      articleTemplate?: unknown;
      footerConfig?: unknown;
      announcements?: unknown;
      contactFormDefaults?: unknown;
      navigation?: unknown;
      legalLinks?: unknown;
      contactDetails?: ContactDraft;
    },
    actorId: string,
    canReadMedia: boolean,
  ) {
    const headerConfig = sanitizeHeaderConfig(payload.headerConfig);
    const articleTemplate = sanitizeArticleTemplate(payload.articleTemplate);
    const footerConfig = sanitizeFooterConfig(payload.footerConfig);
    const announcements = sanitizeAnnouncements(payload.announcements);
    const contactFormDefaults = sanitizeContactFormDefaults(payload.contactFormDefaults);

    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('bustos.site-settings'), hashtext(${locale}))`;
      const current = await tx.content.findFirst({
        where: { kind: "SITE_SETTINGS", locale, archivedAt: null },
        select: { id: true },
      });
      const contentId = current?.id ?? randomUUID();
      if (current) await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${contentId}::uuid FOR NO KEY UPDATE`;
      const draft = current ? await tx.draft.findUnique({ where: { contentId } }) : null;
      if ((draft?.lockVersion ?? 0) !== version) {
        throw new ConflictException("Los ajustes globales cambiaron. Recarga antes de volver a guardar.");
      }
      const defaults = {
        id: randomUUID(), variant: "default", type: "site-settings", version: blockRegistry.schemaVersion,
        data: { siteName: "Bustos Abogados" },
      };
      const block = draft ? validateEditorialBlocks("SITE_SETTINGS", draft.blocks)[0] : defaults;
      const data: Record<string, unknown> = { ...block.data };
      if (payload.navigation !== undefined) data.navigation = payload.navigation;
      if (payload.legalLinks !== undefined) data.legalLinks = payload.legalLinks;
      if (payload.contactDetails !== undefined) {
        data.contact = payload.contactDetails.contact;
        data.social = payload.contactDetails.social;
        data.locations = payload.contactDetails.locations;
      }
      if (headerConfig !== undefined) {
        data.headerConfig = headerConfig;
        if (headerConfig.logoId !== undefined) {
          if (headerConfig.logoId) data.logoId = headerConfig.logoId;
          else delete data.logoId;
        }
        if (headerConfig.items?.length) {
          data.navigation = headerConfig.items.map((item) => ({
            label: item.label,
            href: item.href,
            ...(item.children?.length
              ? { children: item.children.map((sub) => ({ label: sub.label, href: sub.href })) }
              : {}),
          }));
        }
      }
      if (articleTemplate !== undefined) data.articleTemplate = articleTemplate;
      if (footerConfig !== undefined) {
        data.footerConfig = footerConfig;
      }
      if (announcements !== undefined) {
        data.announcements = announcements;
      }
      if (contactFormDefaults !== undefined) {
        data.contactFormDefaults = contactFormDefaults;
      }

      const blocks = validateEditorialBlocks("SITE_SETTINGS", [{ ...block, data }]) as unknown as Prisma.InputJsonArray;

      if (!current) {
        await tx.content.create({
          data: {
            id: contentId, locale, kind: "SITE_SETTINGS",
            draft: { create: { title: locale === "en" ? "Ajustes del sitio en inglés" : "Ajustes del sitio", blocks } },
          },
        });
      } else if (draft) {
        await tx.draft.update({
          where: { contentId }, data: { blocks, lockVersion: { increment: 1 } },
        });
      } else {
        throw new ConflictException("La configuración existente requiere recuperar su borrador");
      }

      // Sincroniza todas las imágenes usadas en ajustes globales (logo, header, anuncios) con MediaUse.
      const prefix = `block:${block.id}:`;
      const desired = references(data);
      const existing = await tx.mediaUse.findMany({ where: { draftId: contentId } });
      const byLocation = new Map(existing.map((use) => [use.location, use]));
      const changed = desired.filter(({ path, id }) => byLocation.get(prefix + path)?.mediaId !== id);
      if (changed.length && !canReadMedia) {
        throw new BadRequestException("No tienes permiso para cambiar imágenes en los ajustes del sitio");
      }
      for (const mediaId of [...new Set(changed.map((item) => item.id))].sort()) {
        await lockMedia(tx, mediaId);
        const ready = await tx.media.findFirst({
          where: { id: mediaId, status: "READY", mime: { startsWith: "image/" } },
          select: { id: true },
        });
        if (!ready) throw new BadRequestException("Una imagen seleccionada en partes globales ya no está disponible");
      }
      const keepLocations = new Set(desired.map(({ path }) => prefix + path));
      const staleIds = existing
        .filter((use) => use.location.startsWith(prefix) && !keepLocations.has(use.location))
        .map((use) => use.id);
      if (staleIds.length) {
        await tx.mediaUse.deleteMany({ where: { id: { in: staleIds } } });
      }
      for (const { path, id } of desired) {
        const location = prefix + path;
        const altOverride = path === "logoId" || path === "headerConfig.logoId"
          ? headerConfig?.logoAlt ?? byLocation.get(location)?.altOverride ?? "Bustos Abogados"
          : byLocation.get(location)?.altOverride ?? null;
        await tx.mediaUse.upsert({
          where: { draftId_location: { draftId: contentId, location } },
          create: { draftId: contentId, location, mediaId: id, altOverride, decorative: false },
          update: { mediaId: id, ...(altOverride ? { altOverride } : {}) },
        });
      }

      await syncDraft(tx, draft, contentId, actorId);
      await recordActivity(tx, { actorId, action: "settings.globalParts.save", entityType: "Content", entityId: contentId, result: "success" });
      return { id: contentId, lockVersion: version + 1, baseRevisionId: draft?.baseRevisionId ?? null };
    }, editingTimeout);
  }
}
