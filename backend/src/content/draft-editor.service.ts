import {articleBody} from "../posts/article-body";
import { syncDraft, editingTimeout } from "./bilingual";
import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { lockMedia } from "../media/media-lock";
// código nuevo edizon
import { blockMediaReferences } from "./block-media";
// código nuevo edizon
// código nuevo edizon
import { blockRegistry, validateEditorialBlocks, type BlockElement, type BlockStyle, type EditorialBlock, type NativeBoxOverride, type NativeImageOverride, type TextSlotStyle } from "./block-registry";

// Qué hace: limpia un objeto de estilo opcional quitando valores vacíos.
// Para qué: permite guardar solo propiedades válidas o restablecer el estilo del bloque.
// Pasos: verifica si es null/objeto, filtra claves con valor útil y devuelve el estilo limpio o undefined.
// Cómo cambiarla: agrega o ajusta los nombres de propiedades permitidas según el esquema de estilo.
function normalizeStyleInput(input: unknown): BlockStyle | undefined | null {
  if (input === null) return null;
  if (input === undefined) return undefined;
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new BadRequestException("El formato de estilo del bloque es inválido");
  }
  const entries = Object.entries(input as Record<string, unknown>).filter(([, val]) => val !== undefined && val !== "");
  if (!entries.length) return null;
  return Object.fromEntries(entries) as BlockStyle;
}

type ImageChoice = { path: string; id: string; mode: "inherit" | "text" | "decorative"; alt?: string };

function parseChoices(input: unknown): Map<string, ImageChoice> {
  if (input === undefined) return new Map();
  if (!Array.isArray(input) || input.length > 100) throw new BadRequestException("Revisa las selecciones de imagen");
  const result = new Map<string, ImageChoice>();
  for (const item of input) {
    if (!item || typeof item.path !== "string" || typeof item.id !== "string" ||
      !/^[A-Za-z0-9_.-]{1,120}$/.test(item.path) || result.has(item.path) ||
      !["inherit", "text", "decorative"].includes(item.mode) ||
      (item.mode === "text" && (typeof item.alt !== "string" || !item.alt.trim() || item.alt.length > 250))) {
      throw new BadRequestException("Revisa las selecciones y textos alternativos");
    }
    result.set(item.path, item);
  }
  return result;
}

// código nuevo edizon
// Qué hace: valida y limpia el mapa de textos personalizados enviados por el editor para cada bloque.
// Para qué: guardar en la base de datos cualquier texto editado directamente en cualquier sección de la página.
// Pasos: verifica claves válidas (t0..t99), recorta valores a 2000 caracteres y retorna null si queda vacío.
// Cómo cambiarla: amplía el patrón de clave o el límite máximo de caracteres permitido por texto.
function normalizeEditsInput(raw: unknown): Record<string, string> | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new BadRequestException("Los textos editados del bloque no son válidos");
  }
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^t\d{1,2}$/.test(key) || typeof value !== "string") continue;
    const clean = value.slice(0, 2000);
    if (clean.trim()) output[key] = clean;
  }
  return Object.keys(output).length ? output : null;
}

// código nuevo edizon
// Qué hace: elimina recursivamente propiedades vacías dentro de elementos y objetos anidados conservando celdas vacías en tablas.
// Para qué: evitar errores de validación AJV cuando algún campo opcional se deja en blanco sin romper la estructura de columnas de una tabla.
// Pasos: limpia arreglos recursivamente, respeta rows de tableConfig y remueve claves con undefined, null o cadena vacía.
// Cómo cambiarla: agrega excepciones de clave si otro componente necesita conservar cadenas vacías.
function stripEmptyNested(value: unknown, parentKey?: string): unknown {
  if (Array.isArray(value)) {
    if (parentKey === "rows") {
      return value.map((row) => Array.isArray(row) ? row.map((cell) => typeof cell === "string" ? cell : "") : []);
    }
    if (parentKey === "headers") {
      return value.map((cell) => typeof cell === "string" ? cell : "");
    }
    return value
      .map((item) => stripEmptyNested(item))
      .filter((item) => item !== undefined);
  }
  if (value && typeof value === "object") {
    const cleanedEntries = Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => [k, stripEmptyNested(v, k)] as const)
      .filter(([, v]) => v !== undefined && v !== null && v !== "");
    return cleanedEntries.length ? Object.fromEntries(cleanedEntries) : undefined;
  }
  return value === undefined || value === null || value === "" ? undefined : value;
}

// código nuevo edizon
// Qué hace: limpia el nombre opcional, las notas internas y el bloqueo de una sección.
// Para qué: guardar metadatos propios de cada sección del constructor Canva sin ensuciar el JSON.
// Pasos: valida cadenas y booleanos opcionales devolviendo null cuando el usuario borra el valor.
// Cómo cambiarla: ajusta los límites de longitud si se amplían los campos del bloque.
function normalizeBlockMeta(meta?: { sectionName?: unknown; notes?: unknown; locked?: unknown }) {
  const sectionName = meta?.sectionName === null
    ? null
    : typeof meta?.sectionName === "string"
      ? (meta.sectionName.trim().slice(0, 80) || null)
      : undefined;
  const notes = meta?.notes === null
    ? null
    : typeof meta?.notes === "string"
      ? (meta.notes.trim().slice(0, 2000) || null)
      : undefined;
  const locked = typeof meta?.locked === "boolean" ? meta.locked : undefined;
  return { sectionName, notes, locked };
}

// código nuevo edizon
// Qué hace: limpia el arreglo de elementos visuales (imágenes, textos, botones, iconos, carruseles) de una sección.
// Para qué: guardar elementos posicionables al estilo Canva eliminando claves vacías o inválidas en profundidad.
// Pasos: valida si es null/arreglo, limpia recursivamente cada elemento y devuelve null si queda vacío.
// Cómo cambiarla: amplía los campos permitidos si se añaden nuevas propiedades de elemento.
function normalizeElementsInput(raw: unknown): BlockElement[] | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (!Array.isArray(raw)) {
    throw new BadRequestException("Los elementos de la sección no son válidos");
  }
  const cleaned = raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item)))
    .map((item) => stripEmptyNested(item) as BlockElement | undefined)
    .filter((item): item is BlockElement => Boolean(item));
  return cleaned.length ? cleaned : null;
}

// código nuevo edizon
// Qué hace: limpia el mapa de estilos tipográficos por texto individual (t0..t79).
// Para qué: guardar color, tamaño, tipografía, peso o alineación por cada texto dentro de una sección.
// Pasos: valida claves t0..t99, filtra propiedades vacías y devuelve null cuando no quedan estilos activos.
// Cómo cambiarla: ajusta las propiedades válidas de TextSlotStyle si agregas decoraciones nuevas.
function normalizeTextStylesInput(raw: unknown): Record<string, TextSlotStyle> | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new BadRequestException("Los estilos de texto del bloque no son válidos");
  }
  const output: Record<string, TextSlotStyle> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^t\d{1,2}$/.test(key) || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const clean = Object.fromEntries(
      Object.entries(value as Record<string, unknown>).filter(([, val]) => val !== undefined && val !== null && val !== ""),
    ) as TextSlotStyle;
    if (Object.keys(clean).length) output[key] = clean;
  }
  return Object.keys(output).length ? output : null;
}

// código nuevo edizon
// Qué hace: valida y limpia los ajustes personalizados por imagen nativa (m0..m29) dentro de una sección.
// Para qué: guardar posición (tx/ty), tamaño, rotación, reemplazo de foto, bordes y visibilidad de cualquier foto original.
// Pasos: filtra claves m0..m29 y descarta propiedades vacías o nulas sin eliminar números 0 ni booleanos.
// Cómo cambiarla: amplía el rango de claves si alguna sección futura supera 30 fotos nativas.
function normalizeImageOverridesInput(raw: unknown): Record<string, NativeImageOverride> | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new BadRequestException("Los ajustes de imágenes del bloque no son válidos");
  }
  const output: Record<string, NativeImageOverride> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^m\d{1,2}$/.test(key) || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const clean = Object.fromEntries(
      Object.entries(value as Record<string, unknown>).filter(([, val]) => val !== undefined && val !== null && val !== ""),
    ) as NativeImageOverride;
    if (Object.keys(clean).length) output[key] = clean;
  }
  return Object.keys(output).length ? output : null;
}

// código nuevo edizon
// Qué hace: valida y limpia los ajustes de cajas, paneles y carrusel nativos (b0..b39 y carousel) dentro de una sección.
// Para qué: guardar posición, tamaño, color o transparencia de paneles como el cuadro vinotinto del Hero o tarjetas de la página.
// Pasos: filtra claves b0..b39 o carousel y descarta valores nulos o vacíos manteniendo 0 y false intactos.
// Cómo cambiarla: amplía la expresión regular si en el futuro se etiquetan más de 40 contenedores por bloque.
function normalizeBoxOverridesInput(raw: unknown): Record<string, NativeBoxOverride> | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new BadRequestException("Los ajustes de paneles y tarjetas del bloque no son válidos");
  }
  const output: Record<string, NativeBoxOverride> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^(?:b\d{1,2}|i\d{1,2}|carousel)$/.test(key) || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const clean = Object.fromEntries(
      Object.entries(value as Record<string, unknown>).filter(([, val]) => val !== undefined && val !== null && val !== ""),
    ) as NativeBoxOverride;
    if (Object.keys(clean).length) output[key] = clean;
  }
  return Object.keys(output).length ? output : null;
}

// código nuevo edizon
// Qué hace: valida y limpia los reemplazos de iconos personalizados por ranura (i0..i49) en una sección.
// Para qué: guardar en PostgreSQL el icono Lucide elegido por el cliente para cada icono original de la sección.
// Pasos: filtra claves válidas i0..i49 con valores de texto hasta 40 caracteres y devuelve null si queda vacío.
// Cómo cambiarla: amplía el rango de claves o la longitud máxima si en el futuro se agregan más iconos por bloque.
function normalizeIconOverridesInput(raw: unknown): Record<string, string> | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new BadRequestException("Los iconos personalizados del bloque no son válidos");
  }
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^i\d{1,2}$/.test(key) || typeof value !== "string") continue;
    const clean = value.trim().slice(0, 40);
    if (clean) output[key] = clean;
  }
  return Object.keys(output).length ? output : null;
}

@Injectable()
export class DraftEditorService {
  constructor(private readonly db: PrismaService) {}

  async read(draftId: string) {
    const draft = await this.db.draft.findFirst({
      where: { contentId: draftId, content: { archivedAt: null } },
      select: {
        title: true, schemaVersion: true, lockVersion: true, baseRevisionId: true, blocks: true, metadata: true,
        content: { select: { kind: true, locale: true } },
        mediaUses: {
          where: { location: { startsWith: "block:" } },
          select: {
            location: true, altOverride: true, decorative: true,
            media: { select: { id: true, name: true, alt: true } },
          },
        },
      },
    });
    if (!draft) throw new NotFoundException("No se encontró el borrador");
    const allowed = blockRegistry.contentKinds[draft.content.kind].allowed;
    // código nuevo edizon
    const meta = (draft.metadata && typeof draft.metadata === "object" && !Array.isArray(draft.metadata))
      ? draft.metadata as Record<string, unknown>
      : {};
    const notes = typeof meta.notes === "string" ? meta.notes : "";
    return {
      ...draft,
      blocks:draft.content.kind==="ARTICLE"?articleBody(validateEditorialBlocks("ARTICLE",draft.blocks)):draft.blocks,
      notes,
      schema: Object.fromEntries(allowed.map((type) => [type, blockRegistry.definitions[type]])),
    };
  }

  // código nuevo edizon
  // Qué hace: actualiza el título visible y las notas internas del borrador.
  // Para qué: permitir renombrar páginas o artículos desde la barra superior y guardar notas de diseño desde la barra inferior.
  // Pasos: bloquea el registro del borrador, valida lockVersion, fusiona notes en metadata y retorna la nueva versión.
  // Cómo cambiarla: agrega aquí nuevos metadatos del estudio como etiquetas de estado editorial.
  async updateMeta(draftId: string, lockVersion: number, rawTitle: unknown, rawNotes: unknown, actorId: string) {
    const nextTitle = typeof rawTitle === "string" ? rawTitle.trim().slice(0, 180) : undefined;
    if (nextTitle !== undefined && !nextTitle) {
      throw new BadRequestException("El nombre del documento no puede estar vacío");
    }
    const nextNotes = rawNotes === null ? "" : typeof rawNotes === "string" ? rawNotes.slice(0, 4000) : undefined;

    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${draftId}::uuid FOR NO KEY UPDATE`;
      const draft = await tx.draft.findFirst({
        where: { contentId: draftId, content: { archivedAt: null } },
        select: { contentId: true, blocks: true, title: true, lockVersion: true, metadata: true },
      });
      if (!draft) throw new NotFoundException("No se encontró el borrador");
      if (draft.lockVersion !== lockVersion) {
        throw new ConflictException("El borrador cambió. Recarga antes de actualizar sus detalles.");
      }
      const prevMeta = (draft.metadata && typeof draft.metadata === "object" && !Array.isArray(draft.metadata))
        ? { ...(draft.metadata as Record<string, unknown>) }
        : {};
      if (nextNotes !== undefined) {
        if (nextNotes.trim()) prevMeta.notes = nextNotes;
        else delete prevMeta.notes;
      }
      const updated = await tx.draft.update({
        where: { contentId: draftId },
        data: {
          ...(nextTitle !== undefined ? { title: nextTitle } : {}),
          ...(nextNotes !== undefined ? { metadata: prevMeta as Prisma.InputJsonObject } : {}),
          lockVersion: { increment: 1 },
        },
        select: { title: true, lockVersion: true, metadata: true },
      });
      if (nextTitle && nextTitle !== draft.title) await syncDraft(tx, draft, draftId, actorId);
      await recordActivity(tx, { actorId, action: "content.meta.update", entityType: "Content", entityId: draftId, result: "success" });
      const savedMeta = (updated.metadata && typeof updated.metadata === "object" && !Array.isArray(updated.metadata))
        ? updated.metadata as Record<string, unknown>
        : {};
      return {
        title: updated.title,
        notes: typeof savedMeta.notes === "string" ? savedMeta.notes : "",
        lockVersion: updated.lockVersion,
      };
    }, editingTimeout);
  }

  // código nuevo edizon
  // Qué hace: guarda en una sola transacción la portada, título, resumen, cuerpo TipTap y notas de un artículo.
  // Para qué: permitir que el editor clásico de blogs persista todo el artículo sin bloques estilo Canva ni choques de lockVersion.
  // Pasos: bloquea el borrador, consolida los bloques rich-text en un documento, migra usos de imágenes y valida con AJV antes de guardar.
  // Cómo cambiarla: agrega aquí nuevos campos nativos del artículo (como subtítulo o extracto separado) manteniendo compatibilidad con hero y rich-text.
  async saveArticle(
    draftId: string,
    lockVersion: number,
    baseRevisionId: string | null,
    payload: {
      title: string;
      eyebrow?: unknown;
      intro?: unknown;
      coverImageId?: unknown;
      imageLayout?: unknown;
      imagePosition?: unknown;
      document: unknown;
      notes?: unknown;
      articleFields?: unknown;
      heroImageChoices?: unknown;
      bodyImageChoices?: unknown;
    },
    actorId: string,
    canReadMedia: boolean,
  ) {
    const trimmedTitle = payload.title.trim();
    if (!trimmedTitle || trimmedTitle.length > 180) {
      throw new BadRequestException("El título del artículo es obligatorio (máximo 180 caracteres)");
    }
    const eyebrow = typeof payload.eyebrow === "string" ? payload.eyebrow.trim() : "";
    if (eyebrow.length > 70) {
      throw new BadRequestException("La etiqueta superior supera los 70 caracteres");
    }
    const intro = typeof payload.intro === "string" ? payload.intro.trim() : "";
    if (intro.length > 1000) {
      throw new BadRequestException("El resumen supera los 1000 caracteres");
    }
    const coverImageId = payload.coverImageId === null || payload.coverImageId === "" || payload.coverImageId === undefined
      ? null
      : typeof payload.coverImageId === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(payload.coverImageId)
        ? payload.coverImageId
        : undefined;
    if (coverImageId === undefined) {
      throw new BadRequestException("La imagen de portada seleccionada no es válida");
    }
    const nextNotes = payload.notes === null ? "" : typeof payload.notes === "string" ? payload.notes.slice(0, 4000) : undefined;
    const heroChoices = parseChoices(payload.heroImageChoices);
    const bodyChoices = parseChoices(payload.bodyImageChoices);

    const collectDocumentUsageIds = (node: unknown, out = new Set<string>()): Set<string> => {
      if (!node || typeof node !== "object") return out;
      const rec = node as { type?: unknown; attrs?: { usageId?: unknown }; content?: unknown };
      if (rec.type === "libraryImage" && typeof rec.attrs?.usageId === "string") {
        out.add(rec.attrs.usageId);
      }
      if (Array.isArray(rec.content)) {
        for (const child of rec.content) collectDocumentUsageIds(child, out);
      }
      return out;
    };

    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${draftId}::uuid FOR NO KEY UPDATE`;
      const draft = await tx.draft.findFirst({
        where: { contentId: draftId, content: { archivedAt: null } },
        include: { content: { select: { kind: true } } },
      });
      if (!draft) throw new NotFoundException("No se encontró el artículo");
      if (draft.content.kind !== "ARTICLE") {
        throw new BadRequestException("Este guardado simplificado solo aplica para artículos del blog");
      }
      if (draft.lockVersion !== lockVersion || draft.baseRevisionId !== baseRevisionId) {
        throw new ConflictException("El artículo cambió en otro lugar. Recarga la versión más reciente antes de guardar.");
      }

      const current = validateEditorialBlocks("ARTICLE", draft.blocks);
      const currentHero = current.find((block) => block.type === "hero") ?? current[0];
      const nextHeroData: Record<string, unknown> = { ...(currentHero.data ?? {}), heading: trimmedTitle };
      if (eyebrow) nextHeroData.eyebrow = eyebrow;
      else delete nextHeroData.eyebrow;
      if (intro) nextHeroData.intro = intro;
      else delete nextHeroData.intro;
      if (coverImageId) nextHeroData.imageId = coverImageId;
      else delete nextHeroData.imageId;

      if (payload.imageLayout !== undefined) {
        if (payload.imageLayout === "") delete nextHeroData.imageLayout;
        else if (typeof payload.imageLayout === "string" && ["left", "right", "bottom", "top", "background"].includes(payload.imageLayout)) nextHeroData.imageLayout = payload.imageLayout;
        else throw new BadRequestException("Posición de portada inválida");
      }
      if (payload.imagePosition !== undefined) {
        if (typeof payload.imagePosition !== "string" || !/^(?:100|[0-9]{1,2})% (?:100|[0-9]{1,2})%$/.test(payload.imagePosition)) {
          throw new BadRequestException("Punto de enfoque inválido");
        }
        nextHeroData.imagePosition = payload.imagePosition;
      }
      if (payload.articleFields !== undefined) nextHeroData.articleFields = payload.articleFields;
      const nextHero: EditorialBlock = { ...currentHero, data: nextHeroData };

      const richTextBlocks = current.filter((block) => block.type === "rich-text");
      const primaryBodyBase = richTextBlocks[0];
      const primaryBodyId = primaryBodyBase?.id ?? randomUUID();
      const extraRichTextIds = new Set(richTextBlocks.slice(1).map((block) => block.id));
      const nextBody: EditorialBlock = primaryBodyBase
        ? { ...primaryBodyBase, data: { document: payload.document } }
        : {
            id: primaryBodyId,
            type: "rich-text",
            variant: "prose",
            version: blockRegistry.schemaVersion,
            anchor: "articulo-cuerpo",
            data: { document: payload.document },
          };

      const preservedOtherBlocks = current.filter((block) => block.id !== currentHero.id && block.type !== "rich-text");
      const candidateBlocks = validateEditorialBlocks("ARTICLE", [nextHero, nextBody, ...preservedOtherBlocks]);

      if (extraRichTextIds.size > 0) {
        const docUsages = collectDocumentUsageIds(payload.document);
        const allUses = await tx.mediaUse.findMany({ where: { draftId } });
        const primaryLocations = new Set(
          allUses.filter((use) => use.location.startsWith(`block:${primaryBodyId}:`)).map((use) => use.location),
        );
        const removeIds: string[] = [];
        for (const use of allUses) {
          const match = /^block:([^:]+):document\.media\.([^:]+)$/.exec(use.location);
          const extraOwner = match && extraRichTextIds.has(match[1]);
          const blockPrefix = [...extraRichTextIds].some((extraId) => use.location.startsWith(`block:${extraId}:`));
          if (!blockPrefix) continue;
          if (extraOwner && docUsages.has(match[2])) {
            const targetLocation = `block:${primaryBodyId}:document.media.${match[2]}`;
            if (!primaryLocations.has(targetLocation)) {
              await tx.mediaUse.update({ where: { id: use.id }, data: { location: targetLocation } });
              primaryLocations.add(targetLocation);
            } else {
              removeIds.push(use.id);
            }
          } else {
            removeIds.push(use.id);
          }
        }
        if (removeIds.length) await tx.mediaUse.deleteMany({ where: { id: { in: removeIds } } });
      }

      await this.syncBlockImages(tx, draftId, nextHero, heroChoices, canReadMedia);
      await this.syncBlockImages(tx, draftId, nextBody, bodyChoices, canReadMedia);

      const prevMeta = (draft.metadata && typeof draft.metadata === "object" && !Array.isArray(draft.metadata))
        ? { ...(draft.metadata as Record<string, unknown>) }
        : {};
      if (nextNotes !== undefined) {
        if (nextNotes.trim()) prevMeta.notes = nextNotes;
        else delete prevMeta.notes;
      }

      const updated = await tx.draft.update({
        where: { contentId: draftId },
        data: {
          title: trimmedTitle,
          blocks: candidateBlocks as unknown as Prisma.InputJsonArray,
          ...(nextNotes !== undefined ? { metadata: prevMeta as Prisma.InputJsonObject } : {}),
          lockVersion: { increment: 1 },
        },
        select: { title: true, lockVersion: true, metadata: true },
      });

      await syncDraft(tx, draft, draftId, actorId);
      await recordActivity(tx, { actorId, action: "content.block.update", entityType: "Content", entityId: draftId, result: "success" });
      const savedMeta = (updated.metadata && typeof updated.metadata === "object" && !Array.isArray(updated.metadata))
        ? updated.metadata as Record<string, unknown>
        : {};
      return {
        title: updated.title,
        notes: typeof savedMeta.notes === "string" ? savedMeta.notes : "",
        blocks: candidateBlocks,
        lockVersion: updated.lockVersion,
      };
    }, editingTimeout);
  }

  async edit(
    draftId: string, blockId: string, lockVersion: number, baseRevisionId: string | null, data: unknown, variant: string, imageChoices: unknown, actorId: string,
    canReadMedia: boolean, rawStyle?: unknown, rawEdits?: unknown, rawElements?: unknown, rawTextStyles?: unknown, rawIconOverrides?: unknown,
    rawBlockMeta?: { sectionName?: unknown; notes?: unknown; locked?: unknown }, rawImageOverrides?: unknown, rawBoxOverrides?: unknown,
  ) {
    const choices = parseChoices(imageChoices);
    // código nuevo edizon
    const nextStyle = normalizeStyleInput(rawStyle);
    const nextEdits = normalizeEditsInput(rawEdits);
    const nextElements = normalizeElementsInput(rawElements);
    const nextTextStyles = normalizeTextStylesInput(rawTextStyles);
    const nextIconOverrides = normalizeIconOverridesInput(rawIconOverrides);
    const nextImageOverrides = normalizeImageOverridesInput(rawImageOverrides);
    const nextBoxOverrides = normalizeBoxOverridesInput(rawBoxOverrides);
    const blockMeta = normalizeBlockMeta(rawBlockMeta);

    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${draftId}::uuid FOR NO KEY UPDATE`;
      const draft = await tx.draft.findFirst({
        where: { contentId: draftId, content: { archivedAt: null } },
        include: { content: { select: { kind: true } } },
      });
      if (!draft) throw new NotFoundException("No se encontró el borrador");
      if (draft.lockVersion !== lockVersion || draft.baseRevisionId !== baseRevisionId) {
        throw new ConflictException("El borrador cambió. Revisa la versión más reciente antes de guardar.");
      }
      const current = validateEditorialBlocks(draft.content.kind, draft.blocks);
      const source = current.find((block) => block.id === blockId);
      if (!source) throw new NotFoundException("No se encontró el bloque");

      const candidate = current.map((block) => {
        if (block.id !== blockId) return block;
        const {
          style: prevStyle,
          edits: prevEdits,
          elements: prevElements,
          textStyles: prevTextStyles,
          iconOverrides: prevIcons,
          imageOverrides: prevImages,
          boxOverrides: prevBoxes,
          sectionName: prevSectionName,
          notes: prevNotes,
          locked: prevLocked,
          ...rest
        } = block;
        const resolvedStyle = nextStyle === null ? undefined : nextStyle !== undefined ? nextStyle : prevStyle;
        const resolvedEdits = nextEdits === null ? undefined : nextEdits !== undefined ? nextEdits : prevEdits;
        const resolvedElements = nextElements === null ? undefined : nextElements !== undefined ? nextElements : prevElements;
        const resolvedTextStyles = nextTextStyles === null ? undefined : nextTextStyles !== undefined ? nextTextStyles : prevTextStyles;
        const resolvedIcons = nextIconOverrides === null ? undefined : nextIconOverrides !== undefined ? nextIconOverrides : prevIcons;
        const resolvedImages = nextImageOverrides === null ? undefined : nextImageOverrides !== undefined ? nextImageOverrides : prevImages;
        const resolvedBoxes = nextBoxOverrides === null ? undefined : nextBoxOverrides !== undefined ? nextBoxOverrides : prevBoxes;
        const resolvedSectionName = blockMeta.sectionName === null ? undefined : blockMeta.sectionName !== undefined ? blockMeta.sectionName : prevSectionName;
        const resolvedNotes = blockMeta.notes === null ? undefined : blockMeta.notes !== undefined ? blockMeta.notes : prevNotes;
        const resolvedLocked = blockMeta.locked !== undefined ? (blockMeta.locked || undefined) : prevLocked;
        return {
          ...rest,
          variant,
          data,
          ...(resolvedSectionName ? { sectionName: resolvedSectionName } : {}),
          ...(resolvedNotes ? { notes: resolvedNotes } : {}),
          ...(resolvedLocked ? { locked: resolvedLocked } : {}),
          ...(resolvedStyle ? { style: resolvedStyle } : {}),
          ...(resolvedEdits ? { edits: resolvedEdits } : {}),
          ...(resolvedElements ? { elements: resolvedElements } : {}),
          ...(resolvedTextStyles ? { textStyles: resolvedTextStyles } : {}),
          ...(resolvedIcons ? { iconOverrides: resolvedIcons } : {}),
          ...(resolvedImages ? { imageOverrides: resolvedImages } : {}),
          ...(resolvedBoxes ? { boxOverrides: resolvedBoxes } : {}),
        };
      });
      const blocks = validateEditorialBlocks(draft.content.kind, candidate);
      const block = blocks.find((item) => item.id === blockId)!;
      await this.syncBlockImages(tx, draftId, block, choices, canReadMedia);

      const updated = await tx.draft.update({
        where: { contentId: draftId },
        data: {
          ...(block.type === "hero" && typeof block.data.heading === "string" && { title: block.data.heading.trim() }),
          blocks: blocks as unknown as Prisma.InputJsonArray,
          lockVersion: { increment: 1 },
        },
        select: { title: true, lockVersion: true },
      });
      await syncDraft(tx, draft, draftId, actorId);
      await recordActivity(tx, { actorId, action: "content.block.update", entityType: "Content", entityId: draftId, result: "success" });
      return { ...updated, block };
    }, editingTimeout);
  }

  async add(
    draftId: string, type: string, lockVersion: number, baseRevisionId: string | null, data: unknown, variant: string, imageChoices: unknown,
    actorId: string, canReadMedia: boolean, rawStyle?: unknown, insertAfterBlockId?: string, rawEdits?: unknown, rawElements?: unknown, rawTextStyles?: unknown, rawIconOverrides?: unknown,
    rawBlockMeta?: { sectionName?: unknown; notes?: unknown; locked?: unknown }, rawImageOverrides?: unknown, rawBoxOverrides?: unknown,
  ) {
    const choices = parseChoices(imageChoices);
    // código nuevo edizon
    const style = normalizeStyleInput(rawStyle);
    const edits = normalizeEditsInput(rawEdits);
    const elements = normalizeElementsInput(rawElements);
    const textStyles = normalizeTextStylesInput(rawTextStyles);
    const iconOverrides = normalizeIconOverridesInput(rawIconOverrides);
    const imageOverrides = normalizeImageOverridesInput(rawImageOverrides);
    const boxOverrides = normalizeBoxOverridesInput(rawBoxOverrides);
    const blockMeta = normalizeBlockMeta(rawBlockMeta);

    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${draftId}::uuid FOR NO KEY UPDATE`;
      const draft = await tx.draft.findFirst({
        where: { contentId: draftId, content: { archivedAt: null } },
        include: { content: { select: { kind: true } } },
      });
      if (!draft) throw new NotFoundException("No se encontró el borrador");
      if (draft.lockVersion !== lockVersion || draft.baseRevisionId !== baseRevisionId) {
        throw new ConflictException("El borrador cambió. Revisa la versión más reciente antes de guardar.");
      }
      const current = validateEditorialBlocks(draft.content.kind, draft.blocks);
      const id = randomUUID();
      const createdBlock = {
        id, type, variant, data, version: draft.schemaVersion,
        ...(blockMeta.sectionName ? { sectionName: blockMeta.sectionName } : {}),
        ...(blockMeta.notes ? { notes: blockMeta.notes } : {}),
        ...(blockMeta.locked ? { locked: true } : {}),
        ...(style && style !== null ? { style } : {}),
        ...(edits && edits !== null ? { edits } : {}),
        ...(elements && elements !== null ? { elements } : {}),
        ...(textStyles && textStyles !== null ? { textStyles } : {}),
        ...(iconOverrides && iconOverrides !== null ? { iconOverrides } : {}),
        ...(imageOverrides && imageOverrides !== null ? { imageOverrides } : {}),
        ...(boxOverrides && boxOverrides !== null ? { boxOverrides } : {}),
      };
      const anchorIndex = insertAfterBlockId ? current.findIndex((item) => item.id === insertAfterBlockId) : -1;
      const nextList = anchorIndex >= 0
        ? [...current.slice(0, anchorIndex + 1), createdBlock, ...current.slice(anchorIndex + 1)]
        : [...current, createdBlock];
      const blocks = validateEditorialBlocks(draft.content.kind, nextList);
      const block = blocks.find((item) => item.id === id)!;
      await this.syncBlockImages(tx, draftId, block, choices, canReadMedia);

      const updated = await tx.draft.update({
        where: { contentId: draftId },
        data: { blocks: blocks as unknown as Prisma.InputJsonArray, lockVersion: { increment: 1 } },
        select: { lockVersion: true },
      });
      await syncDraft(tx, draft, draftId, actorId);
      await recordActivity(tx, { actorId, action: "content.block.add", entityType: "Content", entityId: draftId, result: "success" });
      return { block, blocks, ...updated };
    }, editingTimeout);
  }

  async duplicate(draftId: string, blockId: string, lockVersion: number, actorId: string, canReadMedia: boolean) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${draftId}::uuid FOR NO KEY UPDATE`;
      const draft = await tx.draft.findFirst({
        where: { contentId: draftId, content: { archivedAt: null } },
        include: { content: { select: { kind: true } } },
      });
      if (!draft) throw new NotFoundException("No se encontró el borrador");
      if (draft.lockVersion !== lockVersion) throw new ConflictException("El borrador cambió. Recarga antes de editar.");
      const current = validateEditorialBlocks(draft.content.kind, draft.blocks);
      const position = current.findIndex((block) => block.id === blockId);
      if (position < 0) throw new NotFoundException("No se encontró el bloque");
      const source = current[position];
      const id = randomUUID();
      const block: EditorialBlock = {
        ...source, id,
        ...(source.anchor && { anchor: `${source.anchor.slice(0, 70)}-${id.slice(0, 8)}` }),
        data: structuredClone(source.data),
      };
      const blocks = validateEditorialBlocks(draft.content.kind, [
        ...current.slice(0, position + 1), block, ...current.slice(position + 1),
      ]);

      const prefix = `block:${blockId}:`;
      const uses = (await tx.mediaUse.findMany({ where: { draftId } })).filter(({ location }) => location.startsWith(prefix));
      const choices = new Map<string, ImageChoice>(uses.map((use) => {
        const path = use.location.slice(prefix.length);
        return [path, {
          path, id: use.mediaId,
          mode: use.decorative ? "decorative" : use.altOverride ? "text" : "inherit",
          alt: use.altOverride ?? undefined,
        }];
      }));
      await this.syncBlockImages(tx, draftId, block, choices, canReadMedia);

      const updated = await tx.draft.update({
        where: { contentId: draftId },
        data: { blocks: blocks as unknown as Prisma.InputJsonArray, lockVersion: { increment: 1 } },
        select: { lockVersion: true },
      });
      await syncDraft(tx, draft, draftId, actorId);
      await recordActivity(tx, { actorId, action: "content.block.duplicate", entityType: "Content", entityId: draftId, result: "success" });
      return { block, blocks, ...updated };
    }, editingTimeout);
  }

  move(draftId: string, blockId: string, lockVersion: number, direction: "up" | "down", actorId: string) {
    return this.changeStructure(draftId, blockId, lockVersion, "content.block.move", actorId, (current, position) => {
      const target = position + (direction === "up" ? -1 : 1);
      if (target < 1 || target >= current.length || position === 0) {
        throw new BadRequestException("El bloque no puede moverse a esa posición");
      }
      const ordered = [...current];
      [ordered[position], ordered[target]] = [ordered[target], ordered[position]];
      return ordered;
    });
  }

  visibility(draftId: string, blockId: string, lockVersion: number, visible: boolean, actorId: string) {
    return this.changeStructure(draftId, blockId, lockVersion, "content.block.visibility", actorId, (current, position) =>
      current.map((block, index) => index === position ? { ...block, visible } : block));
  }

  remove(draftId: string, blockId: string, lockVersion: number, actorId: string) {
    return this.changeStructure(draftId, blockId, lockVersion, "content.block.remove", actorId, async (current, position, tx) => {
      if (blockRegistry.definitions[current[position].type].position === "first") {
        throw new BadRequestException("No se puede quitar un bloque obligatorio");
      }
      const prefix = `block:${blockId}:`;
      const uses = await tx.mediaUse.findMany({ where: { draftId }, select: { id: true, location: true } });
      const remove = uses.filter(({ location }) => location.startsWith(prefix)).map(({ id }) => id);
      if (remove.length) await tx.mediaUse.deleteMany({ where: { id: { in: remove } } });
      return current.filter((_, index) => index !== position);
    });
  }

  private changeStructure(
    draftId: string, blockId: string, lockVersion: number, action: string, actorId: string,
    transform: (current: EditorialBlock[], position: number, tx: Prisma.TransactionClient) => EditorialBlock[] | Promise<EditorialBlock[]>,
  ) {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${draftId}::uuid FOR NO KEY UPDATE`;
      const draft = await tx.draft.findFirst({
        where: { contentId: draftId, content: { archivedAt: null } },
        include: { content: { select: { kind: true } } },
      });
      if (!draft) throw new NotFoundException("No se encontró el borrador");
      if (draft.lockVersion !== lockVersion) throw new ConflictException("El borrador cambió. Recarga antes de editar.");
      const current = validateEditorialBlocks(draft.content.kind, draft.blocks);
      const position = current.findIndex((block) => block.id === blockId);
      if (position < 0) throw new NotFoundException("No se encontró el bloque");
      const blocks = validateEditorialBlocks(draft.content.kind, await transform(current, position, tx));
      const updated = await tx.draft.update({
        where: { contentId: draftId },
        data: { blocks: blocks as unknown as Prisma.InputJsonArray, lockVersion: { increment: 1 } },
        select: { lockVersion: true },
      });
      await syncDraft(tx, draft, draftId, actorId);
      await recordActivity(tx, { actorId, action, entityType: "Content", entityId: draftId, result: "success" });
      return { blocks, lockVersion: updated.lockVersion };
    }, editingTimeout);
  }

  private async syncBlockImages(
    tx: Prisma.TransactionClient, draftId: string, block: EditorialBlock, choices: Map<string, ImageChoice>, canReadMedia: boolean,
  ) {
    // código nuevo edizon
    const desired = blockMediaReferences(block);
    const prefix = `block:${block.id}:`;
    const previous = (await tx.mediaUse.findMany({ where: { draftId } })).filter(({ location }) => location.startsWith(prefix));
    const existing = new Map(previous.map((use) => [use.location, use]));
    // Las selecciones huérfanas (por ejemplo al eliminar un elemento con imagen) se limpian automáticamente.
    const validChoices = new Map(
      [...choices.entries()].filter(([path, choice]) => desired.some((item) => item.path === path && item.id === choice.id)),
    );
    const changed = desired.filter(({ path, id }) => existing.get(prefix + path)?.mediaId !== id || validChoices.has(path));
    if ((changed.length || previous.some(({ location }) => !desired.some(({ path }) => location === prefix + path))) && !canReadMedia) {
      throw new BadRequestException("No tienes permiso para cambiar las imágenes del bloque");
    }

    for (const id of [...new Set(changed.map(({ id }) => id))].sort()) {
      await lockMedia(tx, id);
      if (!await tx.media.findFirst({ where: { id, status: "READY", mime: { startsWith: "image/" } }, select: { id: true } })) {
        throw new BadRequestException("Una imagen seleccionada ya no está disponible");
      }
    }
    const removed = previous.filter(({ location }) => !desired.some(({ path }) => location === prefix + path)).map(({ id }) => id);
    if (removed.length) await tx.mediaUse.deleteMany({ where: { id: { in: removed } } });

    for (const { path, id } of changed) {
      const location = prefix + path;
      const choice = validChoices.get(path);
      const values = { mediaId: id, decorative: choice?.mode === "decorative", altOverride: choice?.mode === "text" ? choice.alt!.trim() : null };
      await tx.mediaUse.upsert({
        where: { draftId_location: { draftId, location } },
        create: { draftId, location, ...values },
        update: values,
      });
    }
  }
}
