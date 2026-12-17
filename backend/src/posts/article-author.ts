import type { Prisma } from "@prisma/client";

export async function publishedAuthor(tx: Prisma.TransactionClient, id: string, locale: string) {
  await tx.$queryRaw`SELECT id FROM "Content" WHERE id = ${id}::uuid FOR SHARE`;
  return tx.content.findFirst({
    where: { id, locale, kind: "PROFILE", archivedAt: null, publishedRevisionId: { not: null }, routes: { some: { redirectSource: null } } },
    select: {
      id: true,
      publishedRevision: { select: { title: true, id: true } },
      routes: { where: { redirectSource: null }, orderBy: { path: "asc" }, take: 1, select: { path: true } },
    },
  });
}
