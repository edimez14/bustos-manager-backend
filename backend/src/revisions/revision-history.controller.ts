import { otherPath } from "../content/bilingual";
import { isDeepStrictEqual } from "node:util";
import { BadRequestException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { blockRegistry, type EditorialBlock } from "../content/block-registry";
import { PrismaService } from "../database/prisma.service";
import { Body, ConflictException, Post, Req } from "@nestjs/common";
import { Prisma } from "@prisma/client";

function sequence(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[1-9]\d{0,9}$/.test(value) || Number(value) > 2147483647) {
    throw new BadRequestException("Número de revisión inválido");
  }
  return Number(value);
}

const summary = { id: true, sequence: true, title: true, createdAt: true, createdById: true } as const;
const pageSize = 6;

@Controller("api/admin/drafts")
export class RevisionHistoryController {
  constructor(private readonly db: PrismaService) {}

  @Post(":id/revisions")
  @RequirePermissions("content.read", "content.write")
  async saveVersion(
    @Param("id", ParseUUIDPipe) contentId: string,
    @Body() body: { lockVersion?: number },
    @Req() request: { operator: { id: string } },
  ) {
    return this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Content" WHERE id = ${contentId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${contentId}::uuid FOR NO KEY UPDATE`;
      const media = { mediaId: true, location: true, altOverride: true, decorative: true } as const;
      const draft = await tx.draft.findFirst({
        where: { contentId, content: { archivedAt: null, kind: { in: ["PAGE", "ARTICLE"] } } },
        include: {
          mediaUses: { select: media, orderBy: { location: "asc" } },
          taxonomies: { include: { taxonomy: true }, orderBy: { taxonomyId: "asc" } },
          author: { include: { publishedRevision: true, routes: { where: { redirectSource: null }, take: 1 } } },
        },
      });
      if (!draft) throw new NotFoundException("Borrador no disponible.");
      if (draft.lockVersion !== body?.lockVersion) throw new ConflictException("El borrador cambió. Recarga antes de guardar la versión.");
      const latest = await tx.revision.findFirst({
        where: { contentId }, orderBy: { sequence: "desc" },
        include: {
          mediaUses: { select: media, orderBy: { location: "asc" } },
          taxonomies: { select: { taxonomyId: true, snapshot: true }, orderBy: { taxonomyId: "asc" } },
          authors: { select: { authorId: true, snapshot: true } },
        },
      });
      const taxonomies = draft.taxonomies.map(({ taxonomy: { id, kind, name, slug } }) =>
        ({ taxonomyId: id, snapshot: { id, kind, name, slug } }));
      const author = draft.author;
      const authors = author ? [{ authorId: author.id, snapshot: {
        id: author.id, name: author.publishedRevision?.title ?? "", path: author.routes[0]?.path ?? "",
        revisionId: author.publishedRevision?.id ?? null,
      } }] : [];
      if (latest && latest.title === draft.title && latest.schemaVersion === draft.schemaVersion &&
          isDeepStrictEqual(latest.blocks, draft.blocks) && isDeepStrictEqual(latest.metadata, draft.metadata) &&
          isDeepStrictEqual(latest.mediaUses, draft.mediaUses) && isDeepStrictEqual(latest.taxonomies, taxonomies) &&
          isDeepStrictEqual(latest.authors, authors)) {
        return { sequence: latest.sequence, repeated: true };
      }
      return tx.revision.create({
        data: {
          contentId, sequence: (latest?.sequence ?? 0) + 1, createdById: request.operator.id,
          schemaVersion: draft.schemaVersion, title: draft.title,
          blocks: draft.blocks as Prisma.InputJsonValue, metadata: draft.metadata as Prisma.InputJsonValue,
          mediaUses: { create: draft.mediaUses }, taxonomies: { create: taxonomies }, authors: { create: authors },
        },
        select: { sequence: true },
      });
    });
  }

  @Get(":id/revisions")
  @RequirePermissions("content.read")
  async history(
    @Param("id", ParseUUIDPipe) contentId: string,
    @Query("before") rawBefore?: string,
    @Query("selected") rawSelected?: string,
    @Query("compare") rawCompare?: string,
  ) {
    const before = sequence(rawBefore);
    const selected = sequence(rawSelected);
    const compare = sequence(rawCompare);
    if (selected !== undefined && compare === selected) throw new BadRequestException("Selecciona dos revisiones diferentes");
    return this.db.$transaction(async (tx) => {
      const content = await tx.content.findUnique({ where: { id: contentId }, select: { publishedRevisionId:true, locale:true,kind:true,routes:{where:{redirectSource:null},take:1,select:{path:true}} } });
      if (!content) throw new NotFoundException("No se encontró el contenido");
      const path=content.routes[0]?.path;
      const draftLink=await tx.draft.findUnique({where:{contentId},select:{metadata:true}});
      const linked=(draftLink?.metadata as {localePeer?:{id?:string}}|null)?.localePeer?.id;
      const peer=linked ? await tx.content.findFirst({where:{id:linked,kind:content.kind,locale:content.locale==="en"?"es":"en",archivedAt:null},select:{id:true}}) : path ? await tx.content.findFirst({where:{kind:content.kind,archivedAt:null,locale:content.locale==="en"?"es":"en",routes:{some:{path:otherPath(path,content.locale),redirectSource:null}}},select:{id:true}}):null;
      const entries = await tx.revision.findMany({
        where: { contentId, sequence: before ? { lt: before } : undefined },
        orderBy: { sequence: "desc" }, take: pageSize + 1, select: summary,
      });
      const pin = await tx.originalRevision.findUnique({
        where: { contentId },
        include: { revision: { select: { id: true } } },
      });
      const original = pin?.sequence;
      const reference = selected ?? entries[0]?.sequence;
      const revisions = reference === undefined ? [] : await tx.revision.findMany({
        where: {
          contentId,
          sequence: compare === undefined ? { lte: reference } : { in: [reference, compare] },
        },
        orderBy: { sequence: "desc" }, take: 2,
        select: {
          ...summary, schemaVersion: true, blocks: true, metadata: true,
          authors: { orderBy: { authorId: "asc" }, select: { snapshot: true } },
          taxonomies: { orderBy: { taxonomyId: "asc" }, select: { snapshot: true } },
          mediaUses: { orderBy: { location: "asc" }, select: {
            location: true, altOverride: true, decorative: true, mediaId: true,
            media: { select: { name: true, status: true } },
          } },
        },
      });
      const current = revisions.find((revision) => revision.sequence === reference);
      const baseline = revisions.find((revision) => revision.sequence !== reference);
      if (selected !== undefined && !current || compare !== undefined && !baseline) {
        throw new NotFoundException("No se encontró la revisión solicitada");
      }
      const visibleEntries = entries.slice(0, pageSize);
      const userIds = [...new Set([...visibleEntries, ...revisions].flatMap(({ createdById }) => createdById ? [createdById] : []))];
      const users = new Map((await tx.user.findMany({
        where: { id: { in: userIds } }, select: { id: true, displayName: true },
      })).map(({ id, displayName }) => [id, displayName]));
      const describe = (revision: typeof entries[number]) => ({
        id: revision.id, sequence: revision.sequence, title: revision.title, createdAt: revision.createdAt,
        author: revision.createdById ? users.get(revision.createdById) ?? null : null,
        published: revision.id === content.publishedRevisionId,
      });
      return {
        kind:content.kind, locale:content.locale, peerId:peer?.id, original, originalId: pin?.revision.id, entries: visibleEntries.map(describe),
        next: entries.length > pageSize ? visibleEntries.at(-1)?.sequence : null,
        current: current ? { ...describe(current), media: current.mediaUses } : null,
        baseline: baseline ? { ...describe(baseline), media: baseline.mediaUses } : null,
        changes: current && baseline ? compareRevisions(baseline, current) : [],
      };
    }, { isolationLevel: "RepeatableRead" });
  }
}

type Snapshot = {
  title: string; blocks: unknown; metadata: unknown; schemaVersion: number;
  authors: { snapshot: unknown }[]; taxonomies: { snapshot: unknown }[];
};

function names(records: { snapshot: unknown }[], kind?: "CATEGORY" | "TAG") {
  return records.flatMap(({ snapshot }) => {
    if (!snapshot || typeof snapshot !== "object") return [];
    const term = snapshot as { name?: unknown; kind?: unknown; slug?: unknown };
    if (typeof term.name !== "string" || (kind && term.kind !== kind)) return [];
    return [kind && typeof term.slug === "string" ? `${term.name} (${term.slug})` : term.name];
  }).join(", ") || null;
}
type Change = { section: string; field: string; before: unknown; after: unknown };

function compareRevisions(before: Snapshot, after: Snapshot) {
  const changes: Change[] = [];
  function add(section: string, field: string, previous: unknown, next: unknown) {
    if (!isDeepStrictEqual(previous, next)) changes.push({ section, field, before: previous ?? null, after: next ?? null });
  }
  add("Documento", "Título", before.title, after.title);
  add("Documento", "Versión de estructura", before.schemaVersion, after.schemaVersion);
  add("Documento", "Configuración", before.metadata, after.metadata);
  add("Artículo", "Autoría", names(before.authors), names(after.authors));
  add("Artículo", "Categorías", names(before.taxonomies, "CATEGORY"), names(after.taxonomies, "CATEGORY"));
  add("Artículo", "Etiquetas", names(before.taxonomies, "TAG"), names(after.taxonomies, "TAG"));
  const older = before.blocks as EditorialBlock[];
  const newer = after.blocks as EditorialBlock[];
  const oldBlocks = new Map(older.map((block, index) => [block.id, { block, index }]));
  const newBlocks = new Map(newer.map((block, index) => [block.id, { block, index }]));
  const ids = new Set([...newBlocks.keys(), ...oldBlocks.keys()]);
  for (const id of ids) {
    const previous = oldBlocks.get(id);
    const next = newBlocks.get(id);
    const block = (next ?? previous)!.block;
    const section = `${blockRegistry.definitions[block.type]?.label ?? block.type} · bloque ${(next ?? previous)!.index + 1}`;
    if (!previous || !next) {
      add(section, "Presencia", previous ? "Presente" : "Ausente", next ? "Presente" : "Ausente");
      continue;
    }
    add(section, "Posición", previous.index + 1, next.index + 1);
    add(section, "Visible", previous.block.visible !== false, next.block.visible !== false);
    add(section, "Edición visual", previous.block.edits, next.block.edits);
    add(section, "Elementos", previous.block.elements, next.block.elements);
    add(section, "Variante", previous.block.variant, next.block.variant);
    add(section, "Ancla", previous.block.anchor, next.block.anchor);
    for (const field of new Set([...Object.keys(previous.block.data), ...Object.keys(next.block.data)])) {
      add(section, field, previous.block.data[field], next.block.data[field]);
    }
  }
  return changes;
}
