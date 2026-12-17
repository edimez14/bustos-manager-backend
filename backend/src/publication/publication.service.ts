import { otherPath } from "../content/bilingual";
import { jsonObject } from "../seo/seo-metadata";
import { publishedAuthor } from "../posts/article-author";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { recordActivity } from "../audit/audit.service";
// código nuevo edizon
import { blockMediaReferences } from "../content/block-media";
import { validateEditorialBlocks, type EditorialBlock } from "../content/block-registry";
import { PrismaService } from "../database/prisma.service";
import { lockMedia } from "../media/media-lock";
import { publicationPath } from "./publication-path";

function seoMetadata(value: Prisma.JsonValue) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BadRequestException("Los metadatos de la revisión no son válidos");
  }
  const seo = value.seo;
  if (seo === undefined) return value;
  if (!seo || typeof seo !== "object" || Array.isArray(seo)) {
    throw new BadRequestException("Los ajustes SEO no son válidos");
  }
  for (const [name, maximum] of [["title", 180], ["description", 400]] as const) {
    const field = seo[name];
    if (field !== undefined && (typeof field !== "string" || !field.trim() || field.length > maximum)) {
      throw new BadRequestException("Revisa el título y la descripción SEO");
    }
  }
  if (seo.indexable !== undefined && typeof seo.indexable !== "boolean") {
    throw new BadRequestException("Revisa el ajuste de indexación");
  }
  if (seo.canonical !== undefined) {
    try {
      if (typeof seo.canonical !== "string") throw new Error();
      const url = new URL(seo.canonical);
      if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error();
    } catch {
      throw new BadRequestException("La URL canónica debe ser HTTPS y no puede incluir credenciales ni anclas");
    }
  }
  return value;
}

const revisionMedia = { mediaId: true, location: true, altOverride: true, decorative: true, exposed: true } as const;
type Media = {
  mediaId: string; location: string; altOverride: string | null; decorative: boolean; exposed: boolean;
};

function compareMedia(items: Media[]) {
  return [...items].sort((left, right) => left.location.localeCompare(right.location));
}

type PublishInput = {
  id: string; lockVersion: number; baseRevisionId: string | null; path: string; actorId: string; settings?: boolean; dueAt?: Date;
};

@Injectable()
export class PublicationService {
  constructor(private readonly db: PrismaService) {}

  async publish(input: PublishInput) {
    try {
      return await this.db.$transaction(async tx => {
        const result = await this.publishOne(tx, input);
        if (process.env.BUSTOS_BILINGUAL !== "1") return result;
        const source = await tx.draft.findUniqueOrThrow({where:{contentId:input.id},include:{content:true}});
        const link = jsonObject(jsonObject(source.metadata).localePeer);
        if (typeof link.id !== "string" || (result.repeated && !link.restored)) return result;
        const peer = await tx.draft.findUnique({where:{contentId:link.id},include:{content:true}});
        const reverse = jsonObject(jsonObject(peer?.metadata).localePeer);
        if (!peer || peer.content.locale === source.content.locale || peer.content.kind !== source.content.kind ||
            reverse.id !== source.contentId || reverse.generation !== link.generation ||
            reverse.version !== peer.lockVersion) {
          throw new ConflictException("La traducción cambió en otra sesión. Revisa las dos versiones antes de publicar.");
        }
        const paired = await this.publishOne(tx, {...input,id:peer.contentId,lockVersion:peer.lockVersion,
          baseRevisionId:peer.baseRevisionId,path:input.settings ? "" : otherPath(input.path,source.content.locale)});
        for (const [draft,version] of [[source,result.lockVersion],[peer,paired.lockVersion]] as const) {
          const meta = jsonObject(draft.metadata);
          await tx.draft.update({where:{contentId:draft.contentId},data:{metadata:{
            ...meta,localePeer:{...jsonObject(meta.localePeer),restored:false,version}
          } as Prisma.InputJsonObject}});
        }
        return result;
      }, { timeout: 20000 });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("La ruta o revisión ya está reservada");
      }
      throw error;
    }
  }

  private async publishOne(tx: Prisma.TransactionClient, input: PublishInput) {
    const { id, lockVersion, baseRevisionId, actorId, dueAt } = input;
        await tx.$queryRaw`SELECT id FROM "Content" WHERE id = ${id}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${id}::uuid FOR NO KEY UPDATE`;
        const draft = await tx.draft.findFirst({
          where: { contentId: id, content: { archivedAt: null } },
          include: {
            pendingRoute: { select: { id: true, path: true, contentId: true, redirectSource: { select: { sourceId: true } } } },
            taxonomies: { orderBy: { taxonomyId: "asc" }, select: { taxonomyId: true } },
            mediaUses: { select: { ...revisionMedia, media: { select: { alt: true } } } },
            content: {
              include: {
                publishedRevision: { include: { mediaUses: { select: revisionMedia }, taxonomies: { orderBy: { taxonomyId: "asc" }, select: { taxonomyId: true, snapshot: true } }, authors: { select: { authorId: true, snapshot: true } } } },
                routes: { where: { redirectSource: null }, select: { id: true, path: true }, take: 2 },
              },
            },
          },
        });
        if (!draft) throw new NotFoundException("No se encontró el borrador");
        const settings = draft.content.kind === "SITE_SETTINGS";
        if (settings !== (input.settings === true)) throw new NotFoundException("No se encontró el borrador");
        if (dueAt && (draft.content.kind !== "ARTICLE" || !(dueAt.getTime() > Date.now()))) {
          throw new BadRequestException("Selecciona una fecha futura para un artículo");
        }
        const path = settings ? "" : publicationPath(input.path, draft.content.locale);
        const jobKey = `schedule:${id}:${lockVersion}`;
        if (dueAt) {
          const savedJob = await tx.publicationJob.findUnique({ where: { idempotencyKey: jobKey } });
          if (savedJob) {
            if (savedJob.dueAt.getTime() !== dueAt.getTime()) throw new ConflictException("La revisión ya tiene otra fecha asignada");
            return { id, path, revisionId: savedJob.revisionId, lockVersion: lockVersion + 1, jobId: savedJob.id, dueAt: savedJob.dueAt, repeated: true };
          }
        }
        const eventKey = `publication:${id}:${lockVersion}`;
        const event = await tx.outbox.findUnique({ where: { eventKey }, select: { payload: true } });
        if (event) {
          const saved = event.payload as { revisionId: string; revisions: number; routes: string[]; lockVersion: number };
          if (!settings && !saved.routes.includes(path)) throw new ConflictException("Esta versión ya se publicó con otra ruta");
          return { id, path, revisionId: saved.revisionId, sequence: saved.revisions, lockVersion: saved.lockVersion, repeated: true };
        }

        if (draft.lockVersion !== lockVersion || draft.baseRevisionId !== baseRevisionId) {
          throw new ConflictException("El borrador cambió. Revisa la versión actual antes de publicar.");
        }

        const [route] = draft.content.routes;
        const reservation = draft.pendingRoute;
        if (reservation && (reservation.path !== path || reservation.contentId || reservation.redirectSource)) {
          throw new ConflictException("Publica con la ruta reservada o actualiza la reserva en el borrador");
        }
        if (dueAt && reservation) throw new ConflictException("Publica el cambio de URL antes de volver a programar");
        const moving = !!(reservation && route && route.id !== reservation.id);
        if (draft.content.kind === "ARTICLE" && !route && !/^\/(?:en\/)?recursos\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path)) {
          throw new BadRequestException("La ruta del artículo debe empezar en Recursos y terminar con su URL corta");
        }
        if (draft.content.routes.length > 1 || (route && route.path !== path && !moving)) {
          throw new ConflictException("Este contenido ya tiene una ruta publicada");
        }
        if(draft.content.kind==="ARTICLE" && ["[Borrador sin título]","[Untitled draft]"].includes(draft.title))
          throw new BadRequestException("Escribe el título del artículo antes de publicar.");
        const blocks = validateEditorialBlocks(draft.content.kind, draft.blocks);
        const metadata = { ...jsonObject(seoMetadata(draft.metadata)) };
        delete metadata.localePeer;
        await this.verifyLinkedContent(tx, blocks, draft.content.locale);
        const media = await this.snapshotMedia(tx, draft.mediaUses, blocks, metadata);

        const termIds = draft.taxonomies.map(({ taxonomyId }) => taxonomyId);
        for (const termId of termIds) await tx.$queryRaw`SELECT id FROM "Taxonomy" WHERE id = ${termId}::uuid FOR SHARE`;
        const terms = termIds.length ? await tx.taxonomy.findMany({ where: { id: { in: termIds } }, orderBy: { id: "asc" } }) : [];
        const taxonomies = terms.map(({ id: taxonomyId, kind, name, slug }) => ({
          taxonomyId, snapshot: { id: taxonomyId, kind, name, slug },
        }));
        const authors = [];
        if (draft.content.kind === "ARTICLE" && draft.authorId) {
          const profile = await publishedAuthor(tx, draft.authorId, draft.content.locale);
          if (!profile?.publishedRevision || !profile.routes[0]) throw new BadRequestException("El autor debe tener un perfil publicado");
          authors.push({ authorId: profile.id, snapshot: {
            id: profile.id, name: profile.publishedRevision.title, path: profile.routes[0].path,
            revisionId: profile.publishedRevision.id,
          } });
        }
        const pending = !dueAt && draft.content.kind === "ARTICLE"
          ? await tx.publicationJob.count({ where: { contentId: id, status: "PENDING" } }) : 0;
        const previous = draft.content.publishedRevision;
        if (!dueAt && !pending && !moving && (settings || route) && previous && previous.title === draft.title && previous.schemaVersion === draft.schemaVersion &&
          isDeepStrictEqual(previous.blocks, draft.blocks) && isDeepStrictEqual(previous.metadata, metadata) &&
          isDeepStrictEqual(previous.authors, authors) &&
          isDeepStrictEqual(previous.taxonomies, taxonomies) &&
          isDeepStrictEqual(compareMedia(previous.mediaUses), compareMedia(media))) {
          return { id, path, revisionId: previous.id, sequence: previous.sequence, lockVersion, repeated: true };
        }

        if (reservation) {
          await tx.route.update({ where: { id: reservation.id }, data: { contentId: id } });
          if (route && moving) {
            await tx.$queryRaw`SELECT id FROM "Route" WHERE id = ${route.id}::uuid FOR UPDATE`;
            if (draft.content.publishedRevisionId || await tx.revision.count({ where: { contentId: id } })) {
              await tx.redirect.updateMany({ where: { targetId: route.id }, data: { targetId: reservation.id } });
              await tx.redirect.create({ data: { sourceId: route.id, targetId: reservation.id } });
              await tx.route.update({ where: { id: route.id }, data: { contentId: null } });
            } else {
              await tx.route.delete({ where: { id: route.id } });
            }
          }
        } else if (!settings && !route) {
          const occupied = await tx.route.findUnique({ where: { locale_path: { locale: draft.content.locale, path } }, select: { id: true } });
          if (occupied) throw new ConflictException("La ruta ya está reservada para otro contenido");
          await tx.route.create({ data: { locale: draft.content.locale, path, contentId: id } });
        }
        const latest = await tx.revision.aggregate({ where: { contentId: id }, _max: { sequence: true } });
        const sequence = (latest._max.sequence ?? 0) + 1;
        const revisionId = randomUUID();
        await tx.revision.create({
          data: {
            id: revisionId, contentId: id, sequence, schemaVersion: draft.schemaVersion, title: draft.title,
            blocks: draft.blocks as Prisma.InputJsonValue, metadata: metadata as Prisma.InputJsonValue, createdById: actorId,
            ...(authors.length && { authors: { createMany: { data: authors } } }),
            ...(taxonomies.length && { taxonomies: { createMany: { data: taxonomies } } }),
            ...(media.length && { mediaUses: { createMany: { data: media } } }),
          },
        });
        if (draft.content.kind === "ARTICLE") await tx.publicationJob.updateMany({
          where: { contentId: id, status: "PENDING" }, data: { status: "CANCELLED", finishedAt: new Date() },
        });
        if (dueAt) {
          const job = await tx.publicationJob.create({ data: { id: randomUUID(), contentId: id, revisionId, idempotencyKey: jobKey, dueAt } });
          const next = await tx.draft.update({ where: { contentId: id },
            data: { lockVersion: { increment: 1 } }, select: { lockVersion: true } });
          await recordActivity(tx, { actorId, action: "content.schedule", entityType: "Content", entityId: id, result: "success" });
          return { id, path, revisionId, sequence, lockVersion: next.lockVersion, jobId: job.id, dueAt, repeated: false };
        }
        await tx.content.update({ where: { id }, data: { publishedRevisionId: revisionId, publishedAt: new Date() } });
        const next = await tx.draft.update({
          where: { contentId: id },
          data: { baseRevisionId: revisionId, pendingRouteId: null, lockVersion: { increment: 1 } },
          select: { lockVersion: true },
        });
        await tx.outbox.create({
          data: {
            eventKey, eventType: settings ? "settings.published" : "content.published",
            payload: { id, revisionId, revisions: sequence, routes: settings ? [] : moving && route ? [path, route.path] : [path], lockVersion: next.lockVersion },
          },
        });
        await recordActivity(tx, { actorId, action: "content.publish", entityType: "Content", entityId: id, result: "success" });
        return { id, path, revisionId, sequence, lockVersion: next.lockVersion, repeated: false };
  }

  private async verifyLinkedContent(tx: Prisma.TransactionClient, blocks: EditorialBlock[], locale: string) {
    const kinds = { areas: "PRACTICE_AREA", team: "PROFILE", articles: "ARTICLE", faq: "FAQ" } as const;
    for (const block of blocks) {
      if (block.visible === false) continue;
      const kind = kinds[block.type as keyof typeof kinds];
      const ids = block.data.ids;
      if (!kind || !Array.isArray(ids) || !ids.length) continue;
      const total = await tx.content.count({
        where: { id: { in: ids }, locale, kind, publishedRevisionId: { not: null }, archivedAt: null },
      });
      if (total !== ids.length) throw new BadRequestException("Hay referencias a contenido que aún no está publicado");
    }
  }

  private async snapshotMedia(
    tx: Prisma.TransactionClient, uses: (Media & { media: { alt: string | null } })[], blocks: EditorialBlock[], metadata: Prisma.JsonValue,
  ) {
    const lookup = new Map(uses.map((item) => [item.location, item]));
    // código nuevo edizon
    const required = blocks.flatMap((block) => blockMediaReferences(block).map(({ id, path }) => ({
      id, location: `block:${block.id}:${path}`, exposed: block.visible !== false,
    })));
    const socialImage = jsonObject(jsonObject(metadata).seo).imageId;
    if (typeof socialImage === "string") required.push({ id: socialImage, location: "seo:open-graph", exposed: true });
    const ids = [...new Set(required.map(({ id }) => id))].sort();
    for (const id of ids) await lockMedia(tx, id);
    if (ids.length !== await tx.media.count({ where: { id: { in: ids }, status: "READY", mime: { startsWith: "image/" } } })) {
      throw new BadRequestException("Una imagen del borrador no está lista para publicarse");
    }
    return required.map(({ id, location, exposed }) => {
      const item = lookup.get(location);
      if (!item || item.mediaId !== id) throw new BadRequestException("Guarda las referencias de imagen antes de publicar");
      return {
        mediaId: id, location, exposed, decorative: item.decorative,
        altOverride: item.decorative ? null : item.altOverride ?? item.media.alt,
      };
    });
  }
}
