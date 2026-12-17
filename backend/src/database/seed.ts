import { readFile } from "node:fs/promises";
import { argon2id, hash } from "argon2";
import { Prisma, PrismaClient } from "@prisma/client";
import { permissions } from "../access/permissions";
import { validateRuntimeConfig } from "../config";

const FIXTURE_CONTENT_ID = "b0570300-4d5e-4b82-bbbe-793703000001";
const FIXTURE_ROUTE_ID = "b0570300-4d5e-4b82-bbbe-793703000002";

export async function seedFixtures(db: Prisma.TransactionClient, profile: string | undefined) {
  if (profile !== "development" && profile !== "test") {
    throw new Error("Los datos ficticios se permiten solo en desarrollo o pruebas");
  }

  await db.content.upsert({
    where: { id: FIXTURE_CONTENT_ID },
    create: {
      id: FIXTURE_CONTENT_ID,
      kind: "PAGE",
      locale: "es",
      draft: {
        create: {
          title: "Página ficticia para pruebas",
          blocks: [],
        },
      },
    },
    update: {},
  });

  await db.route.upsert({
    where: { id: FIXTURE_ROUTE_ID },
    create: {
      id: FIXTURE_ROUTE_ID,
      locale: "es",
      path: "/prueba-bustos-fixture",
      contentId: FIXTURE_CONTENT_ID,
    },
    update: {},
  });
}

export async function bootstrapFirstAdmin(
  db: Prisma.TransactionClient,
  email: string,
  passwordHash: string,
) {
  await db.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(7324126)`;
  if (await db.user.count()) {
    throw new Error("El aprovisionamiento inicial ya fue utilizado");
  }

  const role = await db.role.upsert({
    where: { name: "ADMIN" },
    create: { name: "ADMIN" },
    update: {},
  });
  await db.permission.createMany({ data: permissions.map((key) => ({ key })), skipDuplicates: true });
  await db.rolePermission.createMany({
    data: permissions.map((permissionKey) => ({ roleId: role.id, permissionKey })),
    skipDuplicates: true,
  });
  await db.user.create({
    data: { email, passwordHash, displayName: "Administrador", roleId: role.id },
  });
}

async function run() {
  const operation = process.argv[2];
  if (operation !== "fixtures" && operation !== "bootstrap-admin") {
    throw new Error("Indica fixtures o bootstrap-admin");
  }
  if (operation === "fixtures" && !["development", "test"].includes(process.env.NODE_ENV ?? "")) {
    throw new Error("Los datos ficticios se permiten solo en desarrollo o pruebas");
  }

  const prisma = new PrismaClient({ datasourceUrl: validateRuntimeConfig().databaseUrl });
  try {
    if (operation === "fixtures") {
      await prisma.$transaction((db) => seedFixtures(db, process.env.NODE_ENV));
      return;
    }

    const email = process.env.BUSTOS_BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
    const file = process.env.BUSTOS_BOOTSTRAP_PASSWORD_FILE;
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !file) {
      throw new Error("Falta el correo de administrador o el archivo de credencial inicial");
    }

    let password: string;
    try {
      password = (await readFile(file, "utf8")).replace(/\r?\n$/, "");
    } catch {
      throw new Error("No se pudo leer el archivo de credencial inicial");
    }
    if (password.length < 20 || password.length > 256) {
      throw new Error("La credencial inicial debe tener entre 20 y 256 caracteres");
    }

    const passwordHash = await hash(password, { type: argon2id });
    await prisma.$transaction((db) => bootstrapFirstAdmin(db, email, passwordHash));
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  void run().catch((error: unknown) => {
    const message = error instanceof Prisma.PrismaClientKnownRequestError
      ? "No se pudo completar la operación de base de datos"
      : error instanceof Error ? error.message : "No se pudo preparar el entorno";
    console.error(message);
    process.exitCode = 1;
  });
}
