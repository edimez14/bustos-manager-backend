import { syncDraft, editingTimeout } from "./bilingual";
import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { blockRegistry, validateEditorialBlocks } from "./block-registry";

export const catalogKinds = ["PAGE", "PRACTICE_AREA", "PROFILE", "FAQ"] as const;
export type CatalogKind = typeof catalogKinds[number];
type EditorialKind = CatalogKind | "ARTICLE";
export type CatalogLocale = "es" | "en";

const english = { faq: "Frequently asked questions" };
const spanish = { faq: "Preguntas frecuentes" };

// código nuevo edizon
// Qué hace: extrae un resumen breve de texto visible a partir de los bloques de un borrador.
// Para qué: mostrar en el listado de páginas qué contenido tiene cada ficha sin tener que abrirla.
// Pasos: recorre los bloques buscando bajada, texto plano o nodos TipTap y recorta a 140 caracteres.
// Cómo cambiarla: ajusta el límite de caracteres o añade otras propiedades de bloque al recorrido.
function collectRichText(node: unknown, parts: string[]) {
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  if (typeof obj.text === "string" && obj.text.trim()) parts.push(obj.text.trim());
  if (Array.isArray(obj.content)) {
    for (const child of obj.content) collectRichText(child, parts);
  }
}

export function extractPreviewSnippet(blocks: unknown): string {
  if (!Array.isArray(blocks)) return "";
  const parts: string[] = [];
  for (const raw of blocks) {
    if (!raw || typeof raw !== "object") continue;
    const data = (raw as Record<string, unknown>).data;
    if (!data || typeof data !== "object") continue;
    const record = data as Record<string, unknown>;
    if (typeof record.intro === "string" && record.intro.trim()) parts.push(record.intro.trim());
    if (typeof record.content === "string" && record.content.trim()) parts.push(record.content.trim());
    if (record.document) collectRichText(record.document, parts);
    if (parts.join(" ").length >= 160) break;
  }
  const combined = parts.join(" ").replace(/\s+/g, " ").trim();
  return combined.length > 140 ? `${combined.slice(0, 137)}...` : combined;
}

@Injectable()
export class CatalogService {
  constructor(private readonly db: PrismaService) {}

  // código nuevo edizon
  list(
    kind: EditorialKind | undefined,
    requestedPage: number,
    filters: { locale?: CatalogLocale; status?: "published" | "draft"; q?: string; sort?: "recent" | "title" | "path"; pageSize?: number; includeArticles?: boolean } = {},
  ) {
    const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 12));
    const contentWhere: Prisma.ContentWhereInput = {
      archivedAt: null,
      kind: kind ?? { in: filters.includeArticles ? [...catalogKinds, "ARTICLE"] : [...catalogKinds] },
      ...(filters.locale && { locale: filters.locale }),
      ...(filters.status === "published" && { publishedRevisionId: { not: null } }),
      ...(filters.status === "draft" && { publishedRevisionId: null }),
    };
    const searchFilter: Prisma.DraftWhereInput = filters.q
      ? {
          OR: [
            { title: { contains: filters.q, mode: "insensitive" } },
            { pendingRoute: { path: { contains: filters.q, mode: "insensitive" } } },
            { content: { routes: { some: { redirectSource: null, path: { contains: filters.q, mode: "insensitive" } } } } },
          ],
        }
      : {};
    const where: Prisma.DraftWhereInput = {
      content: contentWhere,
      ...searchFilter,
    };
    return this.db.$transaction(async (tx) => {
      const total = await tx.draft.count({ where });
      const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
      const orderBy: Prisma.DraftOrderByWithRelationInput[] =
        filters.sort === "title"
          ? [{ title: "asc" }, { contentId: "asc" }]
          : [{ updatedAt: "desc" }, { contentId: "asc" }];
      const rows = await tx.draft.findMany({
        where,
        orderBy,
        skip: filters.sort === "path" ? undefined : (page - 1) * pageSize,
        take: filters.sort === "path" ? undefined : pageSize,
        // código nuevo edizon
        select: {
          contentId: true,
          title: true,
          updatedAt: true,
          lockVersion: true,
          blocks: true,
          pendingRoute: { select: { path: true } },
          mediaUses: { take: 1, select: { mediaId: true } },
          content: {
            select: {
              kind: true,
              locale: true,
              publishedRevisionId: true,
              routes: { where: { redirectSource: null }, take: 1, select: { path: true } },
            },
          },
        },
      });
      const mapped = rows.map(({ blocks, pendingRoute, mediaUses, content: details, ...row }) => ({
        ...row,
        previewPath: details.routes[0]?.path ?? pendingRoute?.path ?? undefined,
        previewImageId: mediaUses[0]?.mediaId ?? undefined,
        previewSnippet: extractPreviewSnippet(blocks),
        sectionCount: Array.isArray(blocks)
          ? blocks.filter((b) => Boolean(b && typeof b === "object" && (b as { visible?: boolean }).visible !== false)).length
          : 0,
        content: {
          kind: details.kind,
          locale: details.locale,
          publishedRevisionId: details.publishedRevisionId,
        },
      }));
      const items = filters.sort === "path"
        ? mapped
            .sort((a, b) => (a.previewPath ?? "~").localeCompare(b.previewPath ?? "~"))
            .slice((page - 1) * pageSize, page * pageSize)
        : mapped;
      return { items, page, pageSize, total };
    }, { isolationLevel: "RepeatableRead" });
  }

  create(kind: EditorialKind, locale: CatalogLocale, title: string, actorId: string) {
    const version = blockRegistry.schemaVersion;
    // código nuevo edizon
    const starters: Record<string, unknown>[] = [{
      id: randomUUID(),
      type: "hero",
      variant: kind === "PAGE" ? "centered" : kind === "PROFILE" ? "split" : "compact",
      version, anchor: "hero-title",
      data: { heading: title },
    }];
    if (kind === "FAQ") {
      starters.push({
        id: randomUUID(),
        type: "faq",
        variant: "accordion",
        version, anchor: "faq-title",
        data: { heading: (locale === "en" ? english : spanish).faq },
      });
    } else if (kind === "ARTICLE") {
      starters.push({
        id: randomUUID(),
        type: "rich-text",
        variant: "prose",
        version, anchor: "articulo-cuerpo",
        data: { document: { type: "doc", content: [{ type: "paragraph" }] } },
      });
    }
    const blocks = validateEditorialBlocks(kind, starters) as unknown as Prisma.InputJsonArray;

    return this.db.$transaction(async (tx) => {
      const content = await tx.content.create({
        data: {
          id: randomUUID(), locale, kind,
          draft: { create: { title, blocks, schemaVersion: version } },
        },
        select: { id: true, kind: true, locale: true },
      });
      await recordActivity(tx, { actorId, action: "content.draft.create", entityType: "Content", entityId: content.id, result: "success" });
      if (kind === "PAGE" || kind === "ARTICLE") await syncDraft(tx, null, content.id, actorId);
      return content;
    }, editingTimeout);
  }
}
