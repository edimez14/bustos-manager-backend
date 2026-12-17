import { randomUUID } from "node:crypto";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { recordActivity } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import { lockMedia } from "../media/media-lock";
// código nuevo edizon
import { blockMediaReferences } from "./block-media";
import { blockRegistry, validateEditorialBlocks, type EditorialBlock } from "./block-registry";

type UseData = { mediaId: string; location: string; altOverride: string | null; decorative: boolean };

function remapLinks(value: unknown, anchors: Map<string, string>): unknown {
  if (Array.isArray(value)) return value.map((item) => remapLinks(item, anchors));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [
    key,
    typeof child === "string" && ["href", "url", "mapUrl"].includes(key) && child.startsWith("#") && anchors.has(child.slice(1))
      ? `#${anchors.get(child.slice(1))}`
      : remapLinks(child, anchors),
  ]));
}

@Injectable()
export class EditorialPresetsService {
  constructor(private readonly db: PrismaService) {}

  async list(draftId: string) {
    const draft = await this.db.draft.findFirst({
      where: { contentId: draftId, content: { archivedAt: null } },
      select: { content: { select: { kind: true } }, schemaVersion: true },
    });
    if (!draft) throw new NotFoundException("No se encontró el borrador");
    const rows = await this.db.editorialPreset.findMany({
      where: { kind: draft.content.kind, schemaVersion: draft.schemaVersion },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
      select: { id: true, name: true, version: true, createdAt: true, blocks: true },
    });
    // código nuevo edizon
    return rows.map((row) => {
      const blocks = Array.isArray(row.blocks) ? (row.blocks as unknown as EditorialBlock[]) : [];
      const first = blocks[0];
      const tagMatch = /^\[([^\]]+)\]\s*(.+)$/.exec(row.name);
      return {
        id: row.id,
        name: tagMatch ? tagMatch[2] : row.name,
        rawName: row.name,
        category: tagMatch ? tagMatch[1] : "Secciones",
        version: row.version,
        createdAt: row.createdAt,
        blockCount: blocks.length,
        firstBlockType: first?.type ?? "canvas",
        previewLabel: first?.sectionName || (typeof first?.data?.heading === "string" ? first.data.heading : "") || row.name,
      };
    });
  }

  private async current(tx: Prisma.TransactionClient, draftId: string, lockVersion: number) {
    await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${draftId}::uuid FOR NO KEY UPDATE`;
    const draft = await tx.draft.findFirst({
      where: { contentId: draftId, content: { archivedAt: null } },
      include: { content: { select: { kind: true } } },
    });
    if (!draft) throw new NotFoundException("No se encontró el borrador");
    if (draft.lockVersion !== lockVersion) throw new ConflictException("El borrador cambió. Recarga antes de editar.");
    return draft;
  }

  private async verifyImages(tx: Prisma.TransactionClient, uses: UseData[], canReadMedia: boolean) {
    if (uses.length && !canReadMedia) throw new BadRequestException("Necesitas permiso para reutilizar las imágenes");
    for (const id of [...new Set(uses.map((use) => use.mediaId))].sort()) {
      await lockMedia(tx, id);
      const media = await tx.media.findFirst({
        where: { id, status: "READY", mime: { startsWith: "image/" } }, select: { id: true },
      });
      if (!media) throw new BadRequestException("Una imagen del preset ya no está disponible");
    }
  }

  create(
    draftId: string, lockVersion: number, name: string, ids: string[], actorId: string, canReadMedia: boolean,
  ) {
    return this.db.$transaction(async (tx) => {
      const draft = await this.current(tx, draftId, lockVersion);
      const kind = draft.content.kind;
      const selected = validateEditorialBlocks(kind, draft.blocks).filter((block) => ids.includes(block.id));
      if (selected.length !== ids.length) {
        throw new BadRequestException("Selecciona únicamente bloques compatibles con un preset");
      }
      // código nuevo edizon
      // Si el usuario guarda una portada Hero como plantilla, la adaptamos a bloque canvas libre para poder insertarla en cualquier parte.
      const blocks = selected.map((block) => {
        if (blockRegistry.definitions[block.type].position !== "first") return block;
        const { anchor: _anchor, ...restBlock } = block;
        const nextStyle = block.style ? { ...block.style } : {};
        if (typeof block.data.imageId === "string" && !nextStyle.backgroundImageId) {
          nextStyle.backgroundImageId = block.data.imageId;
        }
        return {
          ...restBlock,
          type: "canvas",
          variant: "free",
          sectionName: block.sectionName || "Portada guardada",
          data: {
            ...(typeof block.data.heading === "string" && block.data.heading.trim() ? { heading: block.data.heading } : {}),
            ...(typeof block.data.eyebrow === "string" && block.data.eyebrow.trim() ? { eyebrow: block.data.eyebrow } : {}),
            ...(typeof block.data.intro === "string" && block.data.intro.trim() ? { intro: block.data.intro } : {}),
          },
          ...(Object.keys(nextStyle).length ? { style: nextStyle } : {}),
        };
      });

      const currentUses = await tx.mediaUse.findMany({
        where: { draftId }, select: { mediaId: true, location: true, altOverride: true, decorative: true },
      });
      const usesByLocation = new Map(currentUses.map((use) => [use.location, use]));
      const uses = blocks.flatMap((block) => blockMediaReferences(block).map(({ path, id }) => {
        const location = `block:${block.id}:${path}`;
        const prior = usesByLocation.get(location);
        return { location, mediaId: id, altOverride: prior?.altOverride ?? null, decorative: prior?.decorative ?? false };
      }));
      await this.verifyImages(tx, uses, canReadMedia);

      const revisionKey = `editorial-preset:${kind}:${name}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${revisionKey}, 0))::text`;
      const latest = await tx.editorialPreset.findFirst({ where: { kind, name }, orderBy: { version: "desc" }, select: { version: true } });
      const preset = await tx.editorialPreset.create({
        data: {
          id: randomUUID(), name, kind, version: (latest?.version ?? 0) + 1, schemaVersion: draft.schemaVersion,
          blocks: blocks as unknown as Prisma.InputJsonArray,
          ...(uses.length && { mediaUses: { createMany: { data: uses } } }),
        },
        select: { id: true, name: true, version: true },
      });
      await recordActivity(tx, { actorId, action: "content.preset.create", entityType: "EditorialPreset", entityId: preset.id, result: "success" });
      return preset;
    });
  }

  apply(draftId: string, lockVersion: number, presetId: string, actorId: string, canReadMedia: boolean) {
    return this.db.$transaction(async (tx) => {
      const draft = await this.current(tx, draftId, lockVersion);
      const preset = await tx.editorialPreset.findFirst({
        where: { id: presetId, kind: draft.content.kind, schemaVersion: draft.schemaVersion },
        include: { mediaUses: { select: { mediaId: true, location: true, altOverride: true, decorative: true } } },
      });
      if (!preset || !Array.isArray(preset.blocks)) throw new NotFoundException("El preset no es compatible con este borrador");

      const source = preset.blocks as unknown as EditorialBlock[];
      const ids = new Map(source.map((block) => [block.id, randomUUID()]));
      const anchors = new Map<string, string>();
      for (const block of source) {
        if (block.anchor) anchors.set(block.anchor, `${block.anchor.slice(0, 70)}-${ids.get(block.id)!.slice(0, 8)}`);
      }
      const instances = source.map((block) => ({
        ...block, id: ids.get(block.id), ...(block.anchor && { anchor: anchors.get(block.anchor) }),
        data: remapLinks(block.data, anchors),
      }));
      const current = validateEditorialBlocks(draft.content.kind, draft.blocks);
      const blocks = validateEditorialBlocks(draft.content.kind, [...current, ...instances]);
      const uses = preset.mediaUses.map((use) => {
        const [, original, path] = /^block:([^:]+):(.+)$/.exec(use.location) ?? [];
        const clone = ids.get(original);
        if (!clone) throw new ConflictException("Hay una referencia de preset inválida");
        return { ...use, location: `block:${clone}:${path}` };
      });
      await this.verifyImages(tx, uses, canReadMedia);
      if (uses.length) await tx.mediaUse.createMany({ data: uses.map((use) => ({ draftId, ...use })) });

      const updated = await tx.draft.update({
        where: { contentId: draftId },
        data: { blocks: blocks as unknown as Prisma.InputJsonArray, lockVersion: { increment: 1 } },
        select: { lockVersion: true },
      });
      await recordActivity(tx, { actorId, action: "content.preset.apply", entityType: "Content", entityId: draftId, result: "success" });
      return { blocks, lockVersion: updated.lockVersion, firstBlockId: instances[0]?.id };
    });
  }

  // código nuevo edizon
  // Qué hace: renombra o cambia la categoría de una plantilla guardada del usuario.
  // Para qué: permitir editar los nombres de "Mis plantillas" directamente desde la pestaña Plantillas.
  // Pasos: verifica que la plantilla pertenezca al tipo de contenido del borrador, actualiza su nombre y registra auditoría.
  // Cómo cambiarla: agrega actualización de bloques de plantilla si en el futuro se edita su contenido aislado.
  rename(draftId: string, presetId: string, name: string, actorId: string) {
    return this.db.$transaction(async (tx) => {
      const draft = await tx.draft.findFirst({
        where: { contentId: draftId, content: { archivedAt: null } },
        select: { content: { select: { kind: true } } },
      });
      if (!draft) throw new NotFoundException("No se encontró el borrador");
      const preset = await tx.editorialPreset.findFirst({
        where: { id: presetId, kind: draft.content.kind },
        select: { id: true, name: true, version: true },
      });
      if (!preset) throw new NotFoundException("No se encontró la plantilla solicitada");

      const updated = await tx.editorialPreset.update({
        where: { id: presetId },
        data: { name },
        select: { id: true, name: true, version: true },
      });
      await recordActivity(tx, { actorId, action: "content.preset.rename", entityType: "EditorialPreset", entityId: presetId, result: "success" });
      return updated;
    });
  }

  // código nuevo edizon
  // Qué hace: elimina definitivamente una plantilla propia guardada en "Mis plantillas".
  // Para qué: mantener limpio el catálogo personal del cliente desde la pestaña Plantillas.
  // Pasos: valida compatibilidad con el borrador, limpia sus referencias mediaUses, elimina el registro y registra auditoría.
  // Cómo cambiarla: reemplaza por archivado lógico si luego deseas papelera de plantillas.
  remove(draftId: string, presetId: string, actorId: string) {
    return this.db.$transaction(async (tx) => {
      const draft = await tx.draft.findFirst({
        where: { contentId: draftId, content: { archivedAt: null } },
        select: { content: { select: { kind: true } } },
      });
      if (!draft) throw new NotFoundException("No se encontró el borrador");
      const preset = await tx.editorialPreset.findFirst({
        where: { id: presetId, kind: draft.content.kind },
        select: { id: true },
      });
      if (!preset) throw new NotFoundException("No se encontró la plantilla solicitada");

      await tx.mediaUse.deleteMany({ where: { presetId } });
      await tx.editorialPreset.delete({ where: { id: presetId } });
      await recordActivity(tx, { actorId, action: "content.preset.remove", entityType: "EditorialPreset", entityId: presetId, result: "success" });
      return { removed: true, id: presetId };
    });
  }
}
