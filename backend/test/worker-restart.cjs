require("reflect-metadata");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { PrismaClient } = require("@prisma/client");
const { hash } = require("argon2");
const { CatalogService } = require("../dist/content/catalog.service");
const { PublicationService } = require("../dist/publication/publication.service");
const { bootstrapFirstAdmin } = require("../dist/database/seed");
const { publicationWorkerAge } = require("../dist/operations/worker-heartbeat");
const { HealthController } = require("../dist/health/health.controller");

async function waitFor(predicate, message) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(100);
  }
  throw new Error(message);
}

async function start() {
  const child = spawn(process.execPath, [require.resolve("../dist/worker")], { stdio: "ignore" });
  await once(child, "spawn");
  return child;
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit", { signal: AbortSignal.timeout(4000) });
  child.kill("SIGTERM");
  try {
    const [code] = await exited;
    assert.equal(code, 0);
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
}

async function main() {
  const connection = new URL(process.env.BUSTOS_DATABASE_URL);
  assert.equal(connection.hostname, "127.0.0.1");
  assert.equal(connection.pathname, "/bustos_cms");
  assert.match(process.env.BUSTOS_MEDIA_ROOT, /\/bustos-worker-ci\.[A-Za-z0-9]+$/);
  const db = new PrismaClient({ datasourceUrl: connection.href });
  const health = new HealthController();
  let worker;
  try {
    const expected = process.env.BUSTOS_EXPECTED_MIGRATION;
    assert.ok(expected);
    assert.deepEqual(await health.ready(), { status: "ready" });
    process.env.BUSTOS_EXPECTED_MIGRATION = "99999999999999_no_aplicada";
    await assert.rejects(health.ready(), { status: 503 });
    assert.deepEqual(health.live(), { status: "ok" });
    process.env.BUSTOS_EXPECTED_MIGRATION = expected;
    assert.equal(await db.user.count(), 0, "El ensayo necesita una base temporal sin cuentas");
    const password = await hash("secreto-ficticio-del-worker");
    await db.$transaction((tx) => bootstrapFirstAdmin(tx, "worker-qa@example.test", password));
    const admin = await db.user.findUniqueOrThrow({ where: { email: "worker-qa@example.test" } });
    const article = await new CatalogService(db).create("ARTICLE", "es", "Artículo de reinicio QA", admin.id);
    worker = await start();
    await waitFor(async () => await publicationWorkerAge(new Date()) !== null, "El primer proceso no consultó la cola");
    const dueAt = new Date(Date.now() + 1500);
    const planned = await new PublicationService(db).publish({
      id: article.id, path: "/recursos/reinicio-qa", actorId: admin.id, lockVersion: 1, baseRevisionId: null, dueAt,
    });
    await stop(worker);
    worker = undefined;
    await delay(Math.max(0, dueAt.getTime() - Date.now()) + 120);
    const status = () => db.publicationJob.findUniqueOrThrow({ where: { id: planned.jobId } });
    assert.equal((await status()).status, "PENDING");
    assert.equal((await db.content.findUniqueOrThrow({ where: { id: article.id } })).publishedRevisionId, null);
    worker = await start();
    await waitFor(async () => (await status()).status === "PUBLISHED", "El reinicio no recuperó la publicación");
    await stop(worker);
    worker = undefined;
    assert.equal((await status()).attempts, 1);
    assert.equal((await db.content.findUniqueOrThrow({ where: { id: article.id } })).publishedRevisionId, planned.revisionId);
    assert.equal(await db.outbox.count({ where: { eventKey: "scheduled-publication:" + planned.jobId } }), 1);
    console.log("Reinicio real del worker verificado. Una revisión publicada y un evento.");
  } finally {
    await stop(worker);
    await health.onModuleDestroy();
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
