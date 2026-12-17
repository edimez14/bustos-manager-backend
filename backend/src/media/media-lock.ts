import type { Prisma } from "@prisma/client";

export function lockMedia(db: Prisma.TransactionClient, id: string) {
  return db.$queryRaw`SELECT id FROM "Media" WHERE id = ${id}::uuid FOR UPDATE`;
}
