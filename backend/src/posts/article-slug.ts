import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { recordActivity } from "../audit/audit.service";
import type { PrismaService } from "../database/prisma.service";

export function normalizeArticleSlug(input: unknown) {
  if (typeof input !== "string" || input.length > 180) throw new BadRequestException("Introduce una URL corta válida");
  const slug = input.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/\s+/g, "-");
  if (slug.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new BadRequestException("Usa letras, números y guiones. Escribe solo la URL corta del artículo.");
  }
  return slug;
}

export async function saveArticleSlug(db: PrismaService, id: string, rawSlug: unknown, lockVersion: number, actorId: string) {
  const slug = normalizeArticleSlug(rawSlug);
  try {
    return await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Content" WHERE id = ${id}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "contentId" FROM "Draft" WHERE "contentId" = ${id}::uuid FOR NO KEY UPDATE`;
      const draft = await tx.draft.findFirst({
        where: { contentId: id, content: { kind: "ARTICLE", archivedAt: null } },
        select: { lockVersion: true, content: {
          select: { locale: true, publishedRevisionId: true,
            routes: { where: { redirectSource: null }, take: 2, select: { id: true, path: true } } },
        } },
      });
      if (!draft) throw new NotFoundException("No se encontró el artículo");
      if (draft.lockVersion !== lockVersion) throw new ConflictException("El artículo cambió. Recarga antes de guardar su URL.");
      const { locale, routes, publishedRevisionId } = draft.content;
      const path = `${locale === "en" ? "/en" : ""}/recursos/${slug}`;
      const [route] = routes;
      if (route?.path === path && routes.length === 1) return { path, slug, lockVersion };
      if (await tx.publicationJob.count({ where: { contentId: id, status: "PENDING" } })) {
        throw new ConflictException("Cancela la programación antes de cambiar la URL.");
      }
      if (publishedRevisionId || routes.length > 1) {
        throw new ConflictException("El artículo ya tiene una URL pública. Cambia la ruta con su redirección.");
      }
      const occupied = await tx.route.findUnique({ where: { locale_path: { locale, path } }, select: { id: true } });
      if (occupied) throw new ConflictException("La URL corta ya está reservada. Elige otra.");
      if (route) await tx.route.update({ where: { id: route.id }, data: { path } });
      else await tx.route.create({ data: { contentId: id, locale, path } });
      const updated = await tx.draft.update({ where: { contentId: id },
        data: { lockVersion: { increment: 1 } }, select: { lockVersion: true } });
      await recordActivity(tx, { actorId, action: "content.article.slug", entityType: "Content", entityId: id, result: "success" });
      return { path, slug, ...updated };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ConflictException("La URL corta ya está reservada. Elige otra.");
    }
    throw error;
  }
}
