require("reflect-metadata");
const { importWordPress } = require("../dist/import/wordpress");

const assert = require("node:assert/strict");
const { randomUUID, createHash, createHmac } = require("node:crypto");
const { mkdtemp, mkdir, readFile, rm, utimes, writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { execFile, execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: pause } = require("node:timers/promises");
const { promisify } = require("node:util");
const { test } = require("node:test");
const { validateRuntimeConfig } = require("../dist/config");
const { createServer } = require("node:http");
const { Module } = require("@nestjs/common");
const { APP_GUARD, NestFactory } = require("@nestjs/core");
const { PrismaClient } = require("@prisma/client");
const { hash } = require("argon2");
const express = require("express");
const Ajv = require("ajv/dist/2020");
const { components: { schemas: publicSchemas } } = require("../../contracts/v1/openapi.json");
const { PublicSettingsController, SiteNavigationController } = require("../dist/settings/site-navigation.controller");
const { SiteNavigationService } = require("../dist/settings/site-navigation.service");
const { PublicTaxonomyController } = require("../dist/taxonomy/taxonomy.controller");
const { CrawlController } = require("../dist/seo/crawl.controller");
const { OperationsController } = require("../dist/operations/operations.controller");
const { PublicRedirectController } = require("../dist/redirects/redirects.controller");
const { PrismaService } = require("../dist/database/prisma.service");
const { AuthController } = require("../dist/auth/auth.controller");
const { AuthService } = require("../dist/auth/auth.service");
const { PermissionGuard } = require("../dist/access/permission.guard");
const { bootstrapFirstAdmin } = require("../dist/database/seed");
const { ContactsController } = require("../dist/contacts/contacts.controller");
const { SubmissionsController } = require("../dist/submissions/submissions.controller");
const { ContactExportsController } = require("../dist/exports/contact-exports.controller");
const { ContactRetentionController } = require("../dist/privacy/contact-retention.controller");
const { PreviewController } = require("../dist/preview/preview.controller");
const { PreviewService } = require("../dist/preview/preview.service");
const { createPreviewGrant } = require("../dist/preview/preview-grant");
const { MediaDeliveryController } = require("../dist/media/media-delivery.controller");
const { MediaDeliveryService } = require("../dist/media/media-delivery.service");
const { MediaService } = require("../dist/media/media.service");
const sharp = require("sharp");
const { CatalogService } = require("../dist/content/catalog.service");
const { DraftEditorService } = require("../dist/content/draft-editor.service");
const { DraftEditorController } = require("../dist/content/draft-editor.controller");
const { DraftRouteController } = require("../dist/routes/draft-route.controller");
const { RevisionRestoreService } = require("../dist/revisions/revision-restore.service");
const { PublicationService } = require("../dist/publication/publication.service");
const { PublicationWorker } = require("../dist/publication/publication.worker");
const { RevalidationWorker } = require("../dist/outbox/revalidation.worker");
const { SchedulingController } = require("../dist/publication/scheduling.controller");
const { PublishedDocumentController } = require("../dist/public/published-document");
const { PublishedArticlesController } = require("../dist/public/published-articles.controller");
const { stagingMiddleware } = require("../dist/common/staging.middleware");
const { publishedContactNotice } = require("../dist/submissions/contact-notice");

test("configuración exige orígenes HTTPS en producción y credencial en staging", () => {
  const base = { BUSTOS_DATABASE_URL: "postgresql://bustos_cms_app:ficticio-de-qa-largo@db/bustos_cms" };
  assert.doesNotThrow(() => validateRuntimeConfig(base));
  assert.throws(() => validateRuntimeConfig({ ...base, BUSTOS_SITE_ENV: "desconocido" }), /BUSTOS_SITE_ENV/);
  assert.throws(() => validateRuntimeConfig({ ...base, BUSTOS_SITE_ENV: "staging" }), /BUSTOS_STAGING_ACCESS_TOKEN/);
  assert.doesNotThrow(() => validateRuntimeConfig({ ...base, BUSTOS_SITE_ENV: "staging",
    BUSTOS_STAGING_ACCESS_TOKEN: "credencial-ficticia-exclusiva-de-prueba" }));
  const production = { ...base, BUSTOS_SITE_ENV: "production" };
  assert.throws(() => validateRuntimeConfig(production), /BUSTOS_PUBLIC_ORIGIN/);
  production.BUSTOS_PUBLIC_ORIGIN = "https://firma.example.test";
  assert.throws(() => validateRuntimeConfig({ ...production, BUSTOS_ADMIN_ORIGIN: "http://gestor.example.test" }), /BUSTOS_ADMIN_ORIGIN/);
  assert.doesNotThrow(() => validateRuntimeConfig({ ...production, BUSTOS_ADMIN_ORIGIN: "https://gestor.example.test" }));
});

test("CMS en PostgreSQL desechable", async (suite) => {
  const connection = new URL(process.env.BUSTOS_QA_DATABASE_URL);
  assert.match(connection.pathname, /^\/bustos_cms_qa_[a-z0-9]+$/);
  process.env.BUSTOS_SITE_ENV = "local";
  delete process.env.BUSTOS_CONTACT_PROXY_TOKEN;
  process.env.BUSTOS_CONTACT_FINGERPRINT_SECRET = "fixture-secreto-para-recepcion-qa-exclusiva";
  process.env.BUSTOS_CONTACT_NOTICE_VERSION = "aviso-qa";
  process.env.BUSTOS_PREVIEW_SECRET = "fixture-secreto-para-previsualizacion-qa";
  process.env.BUSTOS_ADMIN_ORIGIN = "http://127.0.0.1:3410";

  const db = new PrismaClient({ datasourceUrl: connection.href });
  const mediaRoot = await mkdtemp(join(tmpdir(), "bustos-qa-medios-"));
  process.env.BUSTOS_MEDIA_ROOT = mediaRoot;
  let app;
  try {
    const password = "clave-ficticia-solo-para-pruebas";
    const hashed = await hash(password);
    await db.$transaction((tx) => bootstrapFirstAdmin(tx, "qa-admin@example.test", hashed));
    const manager = await db.user.findUniqueOrThrow({ where: { email: "qa-admin@example.test" } });
    const readRole = await db.role.create({ data: { name: "CONSULTA_QA" } });
    await db.rolePermission.create({ data: { roleId: readRole.id, permissionKey: "contacts.read" } });
    await db.user.create({ data: { email: "qa-lector@example.test", displayName: "Lector ficticio", passwordHash: hashed, roleId: readRole.id } });
    class TestApp {}
    Module({
      controllers: [
        AuthController, ContactsController, SubmissionsController, ContactExportsController,
        ContactRetentionController, PreviewController, MediaDeliveryController, DraftEditorController,
        PublicSettingsController, PublicTaxonomyController, CrawlController, PublicRedirectController, OperationsController,
        PublishedDocumentController, PublishedArticlesController, SiteNavigationController,
      ],
      providers: [
        { provide: PrismaService, useValue: db }, AuthService, PreviewService, MediaDeliveryService, DraftEditorService,
        PublicationService, SiteNavigationService,
        { provide: APP_GUARD, useClass: PermissionGuard },
      ],
    })(TestApp);
    app = await NestFactory.create(TestApp, { logger: false, bodyParser: false });
    app.use(stagingMiddleware);
    app.use("/api/v1/public/submissions", express.json({ limit: "12kb" }));
    app.use(express.json({ limit: "100kb" }));
    await app.listen(0, "127.0.0.1");
    const base = "http://127.0.0.1:" + app.getHttpServer().address().port;

    function request(path, { method = "GET", body, cookie, headers = {}, redirect = "follow" } = {}) {
      return fetch(base + path, {
        method, redirect, headers: { ...headers, ...(body && { "Content-Type": "application/json" }), ...(cookie && { cookie }) },
        ...(body && { body: JSON.stringify(body) }),
      });
    }
    async function login(email) {
      const response = await request("/api/admin/auth/login", { method: "POST", body: { email, password } });
      assert.equal(response.status, 200);
      return response.headers.get("set-cookie").split(";")[0];
    }
    const cookie = await login("qa-admin@example.test");
    const readOnly = await login("qa-lector@example.test");
    const catalog = new CatalogService(db);
    const publisher = new PublicationService(db);

    if (process.env.BUSTOS_QA_EDITOR_BENCHMARK === "1") {
      await suite.test("medir guardado HTTP con tres sesiones editoriales", async () => {
        const writers = await Promise.all(Array.from({ length: 3 }, async (_, index) => {
          const email = "qa-editor-" + index + "@example.test";
          const user = await db.user.create({ data: {
            email, displayName: "Editor QA " + index, passwordHash: hashed, roleId: manager.roleId,
          } });
          const draft = await catalog.create("PAGE", "es", "Página de rendimiento " + index, user.id);
          const endpoint = "/api/admin/drafts/" + draft.id;
          const session = await login(email);
          const response = await request(endpoint + "/editor", { cookie: session });
          assert.equal(response.status, 200);
          return { endpoint, session, draft: await response.json() };
        }));
        const batches = await Promise.all(writers.map(async ({ endpoint, session, draft }) => {
          const block = draft.blocks[0];
          let version = draft.lockVersion;
          const timings = [];
          for (let index = 0; index < 22; index++) {
            const started = performance.now();
            const response = await request(endpoint + "/blocks/" + block.id, {
              method: "PATCH", cookie: session, body: {
                variant: block.variant, lockVersion: version, baseRevisionId: draft.baseRevisionId,
                data: { ...block.data, heading: "Cambio de prueba " + index },
              },
            });
            assert.equal(response.status, 200);
            const updated = await response.json();
            assert.equal(updated.lockVersion, version + 1);
            version = updated.lockVersion;
            if (index >= 2) timings.push(performance.now() - started);
          }
          return timings;
        }));
        const samples = batches.flat().sort((a, b) => a - b);
        const p95 = samples[Math.ceil(samples.length * 0.95) - 1];
        assert.equal(samples.length, 60);
        console.log(JSON.stringify({ escenario: "guardado HTTP local", sesiones: 3,
          muestras: samples.length, p95Ms: Math.round(p95 * 100) / 100, presupuestoMs: 1000,
          dentroDelPresupuesto: p95 <= 1000 }));
      });
    }

    await suite.test("monitor operativo alerta por worker y copia vencidos con la cola vacía", async () => {
      const savedToken = process.env.BUSTOS_OPS_TOKEN;
      const savedFile = process.env.BUSTOS_BACKUP_STATUS_FILE;
      const token = "fixture-monitor-operativo-solo-para-qa";
      const indicator = join(mediaRoot, "ultimo-respaldo");
      const url = "/health/operations";
      process.env.BUSTOS_OPS_TOKEN = token;
      process.env.BUSTOS_BACKUP_STATUS_FILE = indicator;
      try {
        await writeFile(indicator, new Date().toISOString());
        assert.equal((await request(url)).status, 401);
        const worker = new PublicationWorker(db);
        worker.onModuleInit();
        await worker.onModuleDestroy();
        const live = await request(url, { headers: { Authorization: "Bearer " + token } });
        assert.equal(live.status, 200);
        assert.match(live.headers.get("cache-control"), /no-store/);
        const healthy = await live.json();
        assert.equal(healthy.publications.overdue, 0);
        assert.ok(healthy.workerAgeSeconds >= 0 && healthy.workerAgeSeconds < 30);
        assert.ok(healthy.backupAgeSeconds >= 0 && healthy.backupAgeSeconds < 30);

        const stale = new Date(Date.now() - 48 * 3600 * 1000);
        await utimes(join(mediaRoot, ".publication-worker"), stale, stale);
        await writeFile(indicator, stale.toISOString());
        const checker = join(__dirname, "../../../ops/monitoring/check.py");
        await assert.rejects(promisify(execFile)("python3", [checker], { env: {
          ...process.env, BUSTOS_OPS_HEALTH_URL: base + url, BUSTOS_OPS_MIN_DISK_PERCENT: "0",
        } }), (error) => {
          assert.equal(error.code, 2);
          assert.deepEqual(JSON.parse(error.stdout).problems, ["edad_respaldo", "worker_publicacion_inactivo"]);
          return true;
        });
      } finally {
        if (savedToken === undefined) delete process.env.BUSTOS_OPS_TOKEN;
        else process.env.BUSTOS_OPS_TOKEN = savedToken;
        if (savedFile === undefined) delete process.env.BUSTOS_BACKUP_STATUS_FILE;
        else process.env.BUSTOS_BACKUP_STATUS_FILE = savedFile;
      }
    });

    await suite.test("ajustes y taxonomía públicos cumplen el contrato OpenAPI", async () => {
      const ajv = new Ajv({ strict: false, validateFormats: false });
      const assertSchema = (name, value) => {
        const validate = ajv.compile(publicSchemas[name]);
        assert.ok(validate(value), JSON.stringify(validate.errors));
      };
      const path = "/api/v1/public/settings/es";
      assert.equal((await request(path)).status, 404);
      const settings = await new SiteNavigationService(db).save("es", 0,
        [{ label: "Recursos", href: "/recursos" }], [{ label: "Privacidad", href: "/privacidad" }],
        manager.id, { palette: "grafito", logoId: null, alt: "" });
      await publisher.publish({ ...settings, path: "", settings: true, actorId: manager.id });
      const response = await request(path);
      assert.equal(response.status, 200);
      const published = await response.json();
      assertSchema("PublicSettings", published);
      assert.equal(published.brand.preset, "grafito");
      const editSettings = "/api/admin/settings/es/navigation";
      const next = {
        lockVersion: settings.lockVersion + 1, navigation: published.navigation, legalLinks: published.legalLinks,
        contactDetails: {
          contact: [{ label: "Teléfono", href: "tel:+12025550123" }, { label: "WhatsApp", href: "https://wa.me/12025550123" }],
          social: [{ label: "Perfil ficticio", href: "https://example.test/firma" }],
          locations: [{ label: "Oficina ficticia", address: "Dirección de pruebas" }],
        },
      };
      const rejected = await request(editSettings, { method: "PUT", cookie, body: {
        ...next, contactDetails: { ...next.contactDetails, contact: [{ label: "Enlace inválido", href: "http://example.test" }] },
      } });
      assert.equal(rejected.status, 400);
      const saved = await request(editSettings, { method: "PUT", cookie, body: next });
      assert.equal(saved.status, 200);
      assert.deepEqual(await (await request(path)).json(), published);
      const promoted = await request("/api/admin/settings/es/publish", {
        method: "POST", cookie, body: { confirm: true, lockVersion: (await saved.json()).lockVersion },
      });
      assert.equal(promoted.status, 201);
      const updated = await (await request(path)).json();
      assertSchema("PublicSettings", updated);
      assert.equal(updated.revision, published.revision + 1);
      assert.deepEqual(updated.contact, next.contactDetails.contact);
      assert.deepEqual(updated.social, next.contactDetails.social);
      assert.deepEqual(updated.locations, next.contactDetails.locations);
      assert.equal(updated.lockVersion, undefined);

      const secret = "solo-receptor-local-con-clave-de-prueba";
      const currentRevision = (await promoted.json()).revisionId;
      const deliveries = [];
      const receiver = createServer(async (incoming, reply) => {
        try {
          const chunks = [];
          for await (const chunk of incoming) chunks.push(chunk);
          const raw = Buffer.concat(chunks);
          const signature = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(incoming.headers["x-bustos-signature"] ?? "");
          if (!signature || createHmac("sha256", secret).update(signature[1] + ".").update(raw).digest("hex") !== signature[2]) {
            reply.writeHead(401).end();
            return;
          }
          const event = JSON.parse(raw);
          if (event.revisionId === currentRevision) {
            const snapshot = await (await request(path)).json();
            deliveries.push({ event, snapshot });
            if (deliveries.length === 1) {
              reply.writeHead(503).end();
              return;
            }
          }
          reply.writeHead(204).end();
        } catch {
          reply.writeHead(500).end();
        }
      });
      await new Promise((resolve) => receiver.listen(0, "127.0.0.1", resolve));
      const previousEndpoint = process.env.BUSTOS_REVALIDATION_URL;
      const previousSecret = process.env.BUSTOS_REVALIDATION_SECRET;
      process.env.BUSTOS_REVALIDATION_URL = "http://127.0.0.1:" + receiver.address().port + "/revalidar";
      process.env.BUSTOS_REVALIDATION_SECRET = secret;
      try {
        const worker = new RevalidationWorker(db);
        await worker.runBatch();
        assert.equal(deliveries.length, 1);
        assert.equal(deliveries[0].event.kind, "settings.published");
        assert.deepEqual(deliveries[0].event.routes, []);
        const id = deliveries[0].event.id;
        const waiting = await db.outbox.findUniqueOrThrow({ where: { id } });
        assert.equal(waiting.deliveredAt, null);
        assert.ok(waiting.availableAt > new Date());
        await db.outbox.update({ where: { id }, data: { availableAt: new Date(0) } });
        await worker.runBatch();
        assert.equal(deliveries.length, 2);
        assert.deepEqual(deliveries[1].event, deliveries[0].event);
        assert.deepEqual(deliveries[1].snapshot, updated);
        assert.equal((await db.outbox.findUniqueOrThrow({ where: { id } })).attempts, 2);
        assert.ok((await db.outbox.findUniqueOrThrow({ where: { id } })).deliveredAt);
      } finally {
        if (previousEndpoint === undefined) delete process.env.BUSTOS_REVALIDATION_URL;
        else process.env.BUSTOS_REVALIDATION_URL = previousEndpoint;
        if (previousSecret === undefined) delete process.env.BUSTOS_REVALIDATION_SECRET;
        else process.env.BUSTOS_REVALIDATION_SECRET = previousSecret;
        await new Promise((resolve, reject) => receiver.close((error) => error ? reject(error) : resolve()));
      }

      const article = await catalog.create("ARTICLE", "es", "Artículo de contrato", manager.id);
      const taxonomy = await db.taxonomy.create({ data: { kind: "CATEGORY", locale: "es", name: "Contrato", slug: "contrato" } });
      await db.draftTaxonomy.create({ data: { draftId: article.id, taxonomyId: taxonomy.id } });
      await publisher.publish({ id: article.id, path: "/recursos/articulo-de-contrato", lockVersion: 1, baseRevisionId: null, actorId: manager.id });
      const terms = await request("/api/v1/public/taxonomy?locale=es");
      assert.equal(terms.status, 200);
      const catalogResponse = await terms.json();
      assertSchema("PublicTaxonomy", catalogResponse);
      assert.equal(catalogResponse.items[0].slug, "contrato");
      const pending = await catalog.create("ARTICLE", "es", "Artículo aún privado", manager.id);
      await db.draftTaxonomy.create({ data: { draftId: pending.id, taxonomyId: taxonomy.id } });
      await new DraftRouteController(db).save(pending.id, { path: "/recursos/pendiente-qa", lockVersion: 1 }, { operator: { id: manager.id } });
      await db.draftTaxonomy.deleteMany({ where: { draftId: article.id } });
      await db.taxonomy.update({ where: { id: taxonomy.id }, data: { slug: "contrato-nuevo" } });
      const list = "/api/v1/public/articles?";
      const filter = await request(list + "category=contrato&locale=es");
      assert.equal(filter.status, 200);
      const result = await filter.json();
      assert.equal(result.total, 1);
      assert.deepEqual(result.items.map(({ path }) => path), ["/recursos/articulo-de-contrato"]);
      assert.deepEqual((await (await request(list + "category=contrato&page=2")).json()).items, []);
      assert.equal((await (await request(list + "category=contrato-nuevo")).json()).total, 0);
      assert.equal((await (await request(list + "locale=en")).json()).total, 0);
      assert.equal((await request("/api/v1/public/document?path=/recursos/pendiente-qa")).status, 404);
      const robots = await request("/robots.txt");
      assert.match(robots.headers.get("content-type"), /^text\/plain/);
      assert.equal(await robots.text(), "User-agent: *\nDisallow: /\n");
      const savedEnvironment = process.env.BUSTOS_SITE_ENV;
      const savedOrigin = process.env.BUSTOS_PUBLIC_ORIGIN;
      try {
        process.env.BUSTOS_SITE_ENV = "production";
        process.env.BUSTOS_PUBLIC_ORIGIN = "https://qa.example.test";
        const live = await request("/robots.txt");
        assert.equal(live.status, 200);
        assert.equal(await live.text(), "User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /preview\nSitemap: https://qa.example.test/sitemap.xml\n");
      } finally {
        if (savedEnvironment === undefined) delete process.env.BUSTOS_SITE_ENV;
        else process.env.BUSTOS_SITE_ENV = savedEnvironment;
        if (savedOrigin === undefined) delete process.env.BUSTOS_PUBLIC_ORIGIN;
        else process.env.BUSTOS_PUBLIC_ORIGIN = savedOrigin;
      }
    });

    await suite.test("vista previa privada congela el borrador de artículo sin cambiar el público", async () => {
      const path = "/recursos/vista-previa-qa";
      const article = await catalog.create("ARTICLE", "es", "Título público QA", manager.id);
      const published = await publisher.publish({
        id: article.id, actorId: manager.id, path, lockVersion: 1, baseRevisionId: null,
      });
      const editor = new DraftEditorService(db);
      const draft = await editor.read(article.id);
      const hero = draft.blocks[0];
      const saved = await editor.edit(article.id, hero.id, draft.lockVersion, draft.baseRevisionId,
        { ...hero.data, heading: "Edición privada QA" }, hero.variant, [], manager.id, true);
      const grantResponse = await request("/api/admin/v1/preview?source=draft&revisionId=" + article.id, {
        method: "POST", cookie,
      });
      assert.equal(grantResponse.status, 201);
      const grant = await grantResponse.json();
      await editor.edit(article.id, hero.id, saved.lockVersion, published.revisionId,
        { ...hero.data, heading: "Edición posterior QA" }, hero.variant, [], manager.id, true);
      const previewUrl = "/api/v1/preview/document";
      const previewHeaders = { Authorization: "Bearer " + grant.token, "X-Bustos-Preview-Origin": process.env.BUSTOS_ADMIN_ORIGIN };
      const privateResponse = await request(previewUrl, { headers: previewHeaders });
      assert.equal(privateResponse.status, 200);
      assert.match(privateResponse.headers.get("cache-control"), /no-store/);
      assert.match(privateResponse.headers.get("x-robots-tag"), /noindex/);
      assert.equal((await privateResponse.json()).revision.blocks[0].data.heading, "Edición privada QA");
      const publicResponse = await request("/api/v1/public/document?path=" + path);
      assert.equal(publicResponse.status, 200);
      const live = await publicResponse.json();
      assert.equal(live.revision.id, published.revisionId);
      assert.equal(live.revision.blocks[0].data.heading, "Título público QA");
      assert.equal((await request(previewUrl, { headers: {
        ...previewHeaders, "X-Bustos-Preview-Origin": "https://otro-render.example.test",
      } })).status, 404);
    });

    await suite.test("formulario, permisos, seguimiento, exportación y retención", async () => {
      const path = "/api/v1/public/submissions";
      const body = { name: "=Nombre ficticio", email: "consulta-qa@example.test", message: "Mensaje ficticio reservado", noticeVersion: "aviso-qa" };
      const submit = (data, key = randomUUID()) => request(path, { method: "POST", headers: { "Idempotency-Key": key }, body: data });
      assert.equal((await submit({ ...body, website: "ficticio" })).status, 422);
      assert.equal((await submit({ ...body, noticeVersion: "antiguo" })).status, 422);
      const key = randomUUID();
      const created = await submit(body, key);
      assert.equal(created.status, 201);
      const receipt = await created.json();
      assert.deepEqual(await (await submit(body, key)).json(), receipt);
      assert.equal((await submit({ ...body, message: "Cambio" }, key)).status, 409);
      await submit(body);
      await submit(body);
      assert.equal((await submit(body)).status, 429);
      assert.equal((await request("/api/admin/contacts")).status, 401);
      const list = await (await request("/api/admin/contacts", { cookie: readOnly })).json();
      assert.ok(list.items.every((item) => !("message" in item) && !("email" in item)));
      const detail = await (await request(`/api/admin/contacts/${receipt.id}`, { cookie: readOnly })).json();
      assert.equal(detail.message, body.message);
      const updated = await request(`/api/admin/contacts/${receipt.id}/status`, {
        cookie, method: "PATCH", body: { status: "IN_PROGRESS", version: detail.version },
      });
      assert.equal(updated.status, 200);
      const stale = await request(`/api/admin/contacts/${receipt.id}/status`, {
        cookie, method: "PATCH", body: { status: "CLOSED", version: detail.version },
      });
      assert.equal(stale.status, 409);
      const exportPath = "/api/admin/exports/contacts";
      assert.equal((await request(exportPath, { method: "POST", cookie: readOnly, body: { ids: [receipt.id] } })).status, 403);
      const exported = await request(exportPath, { method: "POST", cookie, body: { ids: [receipt.id] } });
      assert.match(exported.headers.get("content-type"), /text\/csv/);
      const csv = await exported.text();
      assert.match(csv, /'=Nombre ficticio/);
      assert.doesNotMatch(csv, /Mensaje ficticio reservado/);
      const policy = await request(`/api/admin/contacts/${receipt.id}/retention`, { method: "PUT", cookie, body: { confirm: true, hold: true } });
      assert.equal(policy.status, 200);
      assert.equal((await request(`/api/admin/contacts/${receipt.id}`, { method: "DELETE", cookie, body: { confirm: true } })).status, 409);
    });

    await suite.test("medios privados y vista previa restringida por origen y caducidad", async () => {
      await mkdir(join(mediaRoot, "originals"), { recursive: true });
      const key = randomUUID();
      const bytes = Buffer.from("archivo ficticio");
      await writeFile(join(mediaRoot, "originals", key), bytes);
      const medium = await db.media.create({ data: { status: "READY", name: "QA.pdf", mime: "application/pdf",
        storageKey: key, sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") } });
      assert.equal((await request(`/api/v1/public/media/${medium.id}`)).status, 404);
      assert.equal((await request(`/api/admin/media/${medium.id}/file`, { cookie: readOnly })).status, 403);
      const page = await catalog.create("PAGE", "es", "Borrador ficticio privado", manager.id);
      const issued = await request(`/api/admin/v1/preview?source=draft&revisionId=${page.id}`, { method: "POST", cookie });
      assert.equal(issued.status, 201);
      const grant = await issued.json();
      const preview = "/api/v1/preview/document";
      const headers = { Authorization: `Bearer ${grant.token}`, "X-Bustos-Preview-Origin": process.env.BUSTOS_ADMIN_ORIGIN };
      const valid = await request(preview, { headers });
      assert.equal(valid.status, 200);
      assert.equal((await valid.json()).metadata.title, "Borrador ficticio privado");
      assert.equal((await request(preview, { headers: { ...headers, "X-Bustos-Preview-Origin": "https://ajeno.example.test" } })).status, 404);
      const expired = createPreviewGrant({ kind: "snapshot", id: grant.revisionId, origin: process.env.BUSTOS_ADMIN_ORIGIN }, Date.now() - 301000);
      assert.equal((await request(preview, { headers: { ...headers, Authorization: `Bearer ${expired.token}` } })).status, 404);
    });

    await suite.test("el formulario exige un aviso publicado en el idioma seleccionado", async () => {
      const savedEnv = { ...process.env };
      try {
        process.env.BUSTOS_SITE_ENV = "production";
        process.env.BUSTOS_CONTACT_NOTICE_PATH_EN = "/en/privacy-qa";
        delete process.env.BUSTOS_CONTACT_NOTICE_PATH;
        process.env.BUSTOS_CONTACT_FORM_ORIGIN = "https://qa.example.test";
        process.env.BUSTOS_CONTACT_PROXY_TOKEN = "fixture-proxy-para-formulario-de-contacto";
        const target = "/api/v1/public/submissions";
        const options = {
          method: "POST",
          headers: { "Idempotency-Key": randomUUID(), "X-Bustos-Contact-Source": "https://qa.example.test",
            "X-Bustos-Contact-Proxy": process.env.BUSTOS_CONTACT_PROXY_TOKEN, "X-Bustos-Contact-Client-IP": "192.0.2.42" },
          body: { name: "Consulta ficticia", email: "privacy@example.test", message: "Consulta QA", noticeVersion: "aviso-qa" },
        };
        assert.equal((await request(target + "?locale=it", options)).status, 422);
        const page = await catalog.create("PAGE", "en", "Aviso ficticio", manager.id);
        const settings = await new SiteNavigationService(db).save("en", 0, [], [], manager.id);
        await publisher.publish({ ...settings, path: "", settings: true, actorId: manager.id });
        assert.equal(await publishedContactNotice(db, "en"), null);
        assert.equal((await (await request("/api/v1/public/settings/en")).json()).contactForm, undefined);
        assert.equal((await request(target + "?locale=en", options)).status, 503);
        process.env.BUSTOS_SITE_ENV = "staging";
        process.env.BUSTOS_STAGING_ACCESS_TOKEN = "fixture-token-api-staging-privado-solo-qa";
        assert.equal((await request(target + "?locale=en", options)).status, 401);
        const staged = { ...options, headers: { ...options.headers, Authorization: "Bearer " + process.env.BUSTOS_STAGING_ACCESS_TOKEN } };
        assert.equal((await request(target + "?locale=en", staged)).status, 503);
        await publisher.publish({ id: page.id, actorId: manager.id, path: "/en/privacy-qa", lockVersion: 1, baseRevisionId: null });
        assert.deepEqual(await publishedContactNotice(db, "en"), { path: "/en/privacy-qa", noticeVersion: "aviso-qa" });
        assert.deepEqual((await (await request("/api/v1/public/settings/en", { headers: staged.headers })).json()).contactForm,
          { path: "/en/privacy-qa", noticeVersion: "aviso-qa" });
        assert.equal((await request(target, staged)).status, 503);
        assert.equal((await request(target + "?locale=en", staged)).status, 201);
        if (process.env.BUSTOS_QA_LANDING_STAGING === "1") {
          const landing = "http://127.0.0.1:3432";
          const password = "fixture-clave-landing-staging-local-exclusiva";
          const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "3432"], {
            cwd: join(__dirname, "../../../bustos-abogados-website-redesign"), stdio: "ignore",
            env: {
              ...process.env, VERCEL: "1", BUSTOS_CMS_ENV: "staging", BUSTOS_CMS_REQUIRED: "1",
              BUSTOS_CMS_API_ORIGIN: base, BUSTOS_CMS_STAGING_ACCESS_PASSWORD: password,
              BUSTOS_CMS_STAGING_TOKEN: process.env.BUSTOS_STAGING_ACCESS_TOKEN,
              BUSTOS_CMS_CONTACT_TOKEN: process.env.BUSTOS_CONTACT_PROXY_TOKEN,
              BUSTOS_CMS_CONTACT_SOURCE: process.env.BUSTOS_CONTACT_FORM_ORIGIN,
              BUSTOS_CMS_CONTACT_PUBLIC_ORIGIN: landing,
            },
          });
          try {
            const robots = landing + "/robots.txt";
            for (let attempt = 0; attempt < 30; attempt++) {
              assert.equal(child.exitCode, null, "La landing de staging no inició");
              if (await fetch(robots).then(response => response.ok).catch(() => false)) break;
              await pause(200);
            }
            const email = "proxy-staging@example.test";
            const payload = { ...options.body, email, locale: "en" };
            const key = randomUUID();
            const stageHeaders = {
              Authorization: "Basic " + Buffer.from("bustos:" + password).toString("base64"),
              Origin: landing, "Content-Type": "application/json", "Idempotency-Key": key,
              // Inyección de la cabecera en el ensayo local del ingreso de Vercel.
              "x-vercel-forwarded-for": "192.0.2.80",
            };
            const send = (data, headers = stageHeaders) => fetch(landing + "/api/contacto", {
              method: "POST", headers, body: JSON.stringify(data),
            });
            assert.equal((await send(payload, { ...stageHeaders, Authorization: "" })).status, 401);
            assert.equal((await send(payload, { ...stageHeaders, Origin: "https://other.example.test" })).status, 403);
            assert.equal((await send(payload, { ...stageHeaders, "x-vercel-forwarded-for": "" })).status, 503);
            assert.equal((await send({ ...payload, message: "" })).status, 422);
            const accepted = await send(payload);
            assert.equal(accepted.status, 201);
            assert.match(accepted.headers.get("cache-control"), /no-store/);
            const receipt = await accepted.json();
            const repeated = await send(payload);
            assert.equal(repeated.status, 201);
            assert.deepEqual(await repeated.json(), receipt);
            const conflict = await send({ ...payload, message: "Una consulta diferente" });
            assert.equal(conflict.status, 409);
            const stored = await db.submission.findMany({ where: { email } });
            assert.equal(stored.length, 1);
            assert.equal(stored[0].id, receipt.id);
          } finally {
            if (child.exitCode === null) {
              const exited = once(child, "exit");
              child.kill();
              await exited;
            }
          }
        }
      } finally {
        for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
        Object.assign(process.env, savedEnv);
      }
    });

    await suite.test("reversión del render conserva las consultas y sus recibos", async () => {
      let active = "anterior";
      const proxyToken = "fixture-proxy-exclusivo-para-reversion";
      const previousToken = process.env.BUSTOS_CONTACT_PROXY_TOKEN;
      const previousOrigin = process.env.BUSTOS_CONTACT_FORM_ORIGIN;
      process.env.BUSTOS_CONTACT_PROXY_TOKEN = proxyToken;
      process.env.BUSTOS_CONTACT_FORM_ORIGIN = "https://rollback.example.test";
      const server = createServer(async (incoming, response) => {
        if (incoming.method === "GET" && incoming.url === "/") {
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.end(active === "anterior"
            ? '<main><h1>Sitio anterior</h1></main>'
            : '<main><h1>Candidato ficticio</h1><link rel="canonical" href="https://incorrecto.example.test/"></main>');
          return;
        }
        if (incoming.method !== "POST" || incoming.url !== "/contacto") {
          response.writeHead(404).end();
          return;
        }
        try {
          const chunks = [];
          for await (const chunk of incoming) chunks.push(chunk);
          const result = await request("/api/v1/public/submissions", {
            method: "POST",
            headers: {
              "Idempotency-Key": incoming.headers["idempotency-key"],
              "X-Bustos-Contact-Source": "https://rollback.example.test",
              "X-Bustos-Contact-Client-IP": "192.0.2.17",
              "X-Bustos-Contact-Proxy": proxyToken,
            },
            body: JSON.parse(Buffer.concat(chunks).toString()),
          });
          response.writeHead(result.status, { "Content-Type": "application/json" }).end(await result.text());
        } catch {
          response.writeHead(502).end();
        }
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      try {
        const origin = "http://127.0.0.1:" + server.address().port;
        const send = async (key, name) => {
          const response = await fetch(origin + "/contacto", {
            method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key },
            body: JSON.stringify({ name, email: "rollback@example.test", message: "Consulta de ensayo", noticeVersion: "aviso-qa" }),
          });
          assert.equal(response.status, 201);
          return (await response.json()).id;
        };
        const first = await send(randomUUID(), "Antes del corte");
        const candidateKey = randomUUID();
        active = "candidato";
        const second = await send(candidateKey, "Durante el corte");
        const candidateHtml = await (await fetch(origin)).text();
        assert.match(candidateHtml, /canonical.*incorrecto/);
        active = "anterior";
        assert.match(await (await fetch(origin)).text(), /Sitio anterior/);
        assert.equal(await send(candidateKey, "Durante el corte"), second);
        assert.notEqual(first, second);
        assert.equal(await db.submission.count({ where: { email: "rollback@example.test" } }), 2);
      } finally {
        if (previousToken === undefined) delete process.env.BUSTOS_CONTACT_PROXY_TOKEN;
        else process.env.BUSTOS_CONTACT_PROXY_TOKEN = previousToken;
        if (previousOrigin === undefined) delete process.env.BUSTOS_CONTACT_FORM_ORIGIN;
        else process.env.BUSTOS_CONTACT_FORM_ORIGIN = previousOrigin;
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
    });

    await suite.test("editar, publicar, cambiar de ruta y restaurar un borrador sin alterar la revisión vigente", async () => {
      const editor = new DraftEditorService(db);
      const routes = new DraftRouteController(db);
      const restoration = new RevisionRestoreService(db);
      const reader = new PublishedDocumentController(db);
      const content = await catalog.create("PAGE", "es", "Página ficticia", manager.id);
      const draft = await editor.read(content.id);
      const hero = draft.blocks[0];
      const first = await publisher.publish({ id: content.id, actorId: manager.id,
        lockVersion: draft.lockVersion, baseRevisionId: draft.baseRevisionId, path: "/pagina-qa" });
      const edited = await editor.edit(content.id, hero.id, first.lockVersion, first.revisionId,
        { ...hero.data, heading: "Versión siguiente" }, hero.variant, [], manager.id, true);
      assert.equal((await reader.document("/pagina-qa")).metadata.title, "Página ficticia");
      const reserved = await routes.save(content.id, { path: "/pagina-qa-movida", lockVersion: edited.lockVersion }, { operator: { id: manager.id } });
      await assert.rejects(reader.document("/pagina-qa-movida"), { status: 404 });
      const next = await publisher.publish({ id: content.id, actorId: manager.id,
        lockVersion: reserved.lockVersion, baseRevisionId: first.revisionId, path: reserved.path });
      assert.equal((await reader.document(reserved.path)).revision.id, next.revisionId);
      await restoration.restore(content.id, first.revisionId, next.lockVersion, manager.id);
      assert.equal((await editor.read(content.id)).title, "Página ficticia");
      assert.equal((await reader.document(reserved.path)).metadata.title, "Versión siguiente");
      const redirect = await db.redirect.findFirst({ where: { source: { path: "/pagina-qa" } }, select: { target: true } });
      assert.equal(redirect.target.path, reserved.path);
      const redirectEndpoint = "/api/v1/public/redirect?path=";
      const historical = await request(redirectEndpoint + "/pagina-qa", { redirect: "manual" });
      assert.equal(historical.status, 301);
      assert.equal(historical.headers.get("location"), reserved.path);
      assert.equal((await request(redirectEndpoint + reserved.path, { redirect: "manual" })).status, 404);
      const document = await request("/api/v1/public/document?path=" + reserved.path);
      assert.equal(document.status, 200);
      assert.equal((await document.json()).revision.id, next.revisionId);
    });

    await suite.test("el formulario expone los títulos publicados de áreas del mismo idioma", async () => {
      const editor = new DraftEditorService(db);
      const actorId = manager.id;
      const page = await catalog.create("PAGE", "es", "Temas QA", actorId);
      const form = await editor.add(page.id, "contact-form", 1, null, { heading: "Consulta QA" }, "inline", [], actorId, true);
      const path = "/temas-consulta-qa";
      await publisher.publish({ id: page.id, actorId, path, lockVersion: form.lockVersion, baseRevisionId: null });
      const topics = async () => {
        const response = await request("/api/v1/public/document?path=" + path);
        assert.equal(response.status, 200);
        return (await response.json()).metadata.related[form.block.id];
      };
      const english = await catalog.create("PRACTICE_AREA", "en", "English subject", actorId);
      await publisher.publish({ id: english.id, actorId, path: "/en/areas-de-practica/english-topic-qa", lockVersion: 1, baseRevisionId: null });
      const spanish = await catalog.create("PRACTICE_AREA", "es", "Tema original QA", actorId);
      const areaPath = "/areas-de-practica/tema-original-qa";
      assert.ok(!(await topics()).some(topic => [spanish.id, english.id].includes(topic.id)));
      const first = await publisher.publish({ id: spanish.id, actorId, path: areaPath, lockVersion: 1, baseRevisionId: null });
      const draft = await editor.read(spanish.id);
      const hero = draft.blocks[0];
      const changed = await editor.edit(spanish.id, hero.id, first.lockVersion, first.revisionId,
        { ...hero.data, heading: "Tema actualizado QA" }, hero.variant, [], actorId, true);
      assert.equal((await topics()).find(topic => topic.id === spanish.id)?.title, "Tema original QA");
      await publisher.publish({ id: spanish.id, actorId, path: areaPath,
        lockVersion: changed.lockVersion, baseRevisionId: first.revisionId });
      const result = await topics();
      assert.equal(result.find(topic => topic.id === spanish.id)?.title, "Tema actualizado QA");
      assert.ok(!result.some(topic => topic.id === english.id));
    });

    await suite.test("sitemap, metadatos y Schema.org respetan la visibilidad y canonical", async () => {
      const previousOrigin = process.env.BUSTOS_PUBLIC_ORIGIN;
      process.env.BUSTOS_PUBLIC_ORIGIN = "https://qa.example.test";
      try {
        const hidden = await catalog.create("PAGE", "es", "Excluir del sitemap", manager.id);
        await db.draft.update({ where: { contentId: hidden.id }, data: { metadata: {
          seo: { indexable: false, title: "Título SEO aprobado" },
          editorNotes: "Nota interna ficticia", structuredData: { unexpected: true },
        } } });
        await publisher.publish({ id: hidden.id, path: "/no-indexable-qa", lockVersion: 1, baseRevisionId: null, actorId: manager.id });
        const draft = await catalog.create("PAGE", "es", "Borrador para sitemap", manager.id);
        await new DraftRouteController(db).save(draft.id, { path: "/solo-borrador-qa", lockVersion: 1 }, { operator: { id: manager.id } });
        const response = await request("/sitemap.xml");
        assert.equal(response.status, 200);
        assert.match(response.headers.get("content-type"), /^application\/xml/);
        const xml = await response.text();
        assert.match(xml, /<loc>https:\/\/qa\.example\.test\/pagina-qa-movida<\/loc>/);
        assert.doesNotMatch(xml, /\/pagina-qa<\/loc>|\/no-indexable-qa<\/loc>|\/solo-borrador-qa<\/loc>/);
        const publicHidden = await (await request("/api/v1/public/document?path=/no-indexable-qa")).json();
        assert.equal(publicHidden.metadata.seo.indexable, false);
        assert.equal(publicHidden.metadata.seo.title, "Título SEO aprobado");
        assert.equal(publicHidden.metadata.editorNotes, undefined);
        assert.equal(publicHidden.metadata.structuredData, undefined);

        const index = await catalog.create("PAGE", "es", "Recursos de ensayo", manager.id);
        await db.draft.update({ where: { contentId: index.id }, data: { metadata: {
          seo: { canonical: "https://qa.example.test/pagina-qa-movida" },
        } } });
        await publisher.publish({ id: index.id, path: "/recursos", lockVersion: 1, baseRevisionId: null, actorId: manager.id });
        const articlePath = "/recursos/articulo-de-contrato";
        const article = await request("/api/v1/public/document?path=" + articlePath);
        assert.equal(article.status, 200);
        const { metadata } = await article.json();
        const canonical = process.env.BUSTOS_PUBLIC_ORIGIN + articlePath;
        assert.equal(metadata.seo.canonical, canonical);
        assert.equal(metadata.seo.openGraph.title, metadata.seo.title);
        assert.ok(metadata.seo.openGraph.description);
        const graph = metadata.structuredData;
        assert.equal(graph["@context"], "https://schema.org");
        assert.equal(graph["@graph"].some((entry) => entry["@type"] === "BreadcrumbList"), false);
        const markup = graph["@graph"].find((entry) => entry["@type"] === "Article");
        assert.equal(markup.mainEntityOfPage, canonical);
        assert.equal(markup.headline, "Artículo de contrato");
        assert.ok(Number.isFinite(Date.parse(markup.datePublished)));
        const draftIndex = await db.draft.update({
          where: { contentId: index.id }, data: { metadata: {} },
        });
        await publisher.publish({ id: index.id, path: "/recursos", lockVersion: draftIndex.lockVersion,
          baseRevisionId: draftIndex.baseRevisionId, actorId: manager.id });
        const canonicalArticle = await (await request("/api/v1/public/document?path=" + articlePath)).json();
        const trail = canonicalArticle.metadata.structuredData["@graph"].find((entry) => entry["@type"] === "BreadcrumbList");
        assert.deepEqual(trail.itemListElement.map(({ item }) => item),
          ["https://qa.example.test/recursos", canonical]);
      } finally {
        if (previousOrigin === undefined) delete process.env.BUSTOS_PUBLIC_ORIGIN;
        else process.env.BUSTOS_PUBLIC_ORIGIN = previousOrigin;
      }
    });

    await suite.test("dos workers publican una sola revisión y respetan cancelaciones", async () => {
      const article = await catalog.create("ARTICLE", "es", "Artículo de programación ficticio", manager.id);
      const path = "/recursos/articulo-qa";
      const first = await publisher.publish({ id: article.id, actorId: manager.id, path, lockVersion: 1, baseRevisionId: null, dueAt: new Date(Date.now() + 60000) });
      const scheduler = new SchedulingController(db, publisher);
      await scheduler.cancel(article.id, first.jobId, { confirm: true }, { operator: { id: manager.id } });
      const draft = await db.draft.findUniqueOrThrow({ where: { contentId: article.id } });
      const proposed = { id: article.id, actorId: manager.id, path, lockVersion: draft.lockVersion, baseRevisionId: null };
      const firstDate = Date.now() + 1300;
      const results = await Promise.allSettled([firstDate, firstDate + 250].map((date) =>
        publisher.publish({ ...proposed, dueAt: new Date(date) })));
      const winners = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
      const losers = results.filter(({ status }) => status === "rejected");
      assert.equal(winners.length, 1);
      assert.equal(losers[0].reason.status, 409);
      const scheduled = winners[0];
      await db.draft.update({ where: { contentId: article.id }, data: { title: "Edición posterior" } });
      const publicReader = new PublishedDocumentController(db);
      await assert.rejects(publicReader.document(path), { status: 404 });
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, scheduled.dueAt.getTime() - Date.now() + 100)));
      const other = new PrismaClient({ datasourceUrl: connection.href });
      try {
        await Promise.all([new PublicationWorker(db).runBatch(), new PublicationWorker(other).runBatch()]);
      } finally { await other.$disconnect(); }
      const published = await publicReader.document(path);
      assert.equal(published.revision.id, scheduled.revisionId);
      assert.equal(published.metadata.title, "Artículo de programación ficticio");
      assert.equal((await db.publicationJob.findUniqueOrThrow({ where: { id: first.jobId } })).status, "CANCELLED");
      assert.equal(await db.outbox.count({ where: { eventKey: `scheduled-publication:${scheduled.jobId}` } }), 1);
      assert.equal((await db.draft.findUniqueOrThrow({ where: { contentId: article.id } })).title, "Edición posterior");
    });
    await suite.test("reservar rutas de la landing sin publicar los borradores importados", async () => {
      const manifest = { version: 1, source: "bustos-landing", entries: [
        { id: "88101", locale: "es", kind: "PAGE", title: "Página importada QA", content: "Texto QA", landingPath: "/importacion-landing-qa",
          landingVideos: [
            { label: "Entrevista QA", href: "https://www.youtube.com/watch?v=x-TgI4plwl0" },
            { label: "No permitido", href: "https://www.youtube.com.ejemplo.test/watch?v=x-TgI4plwl0" },
          ] },
        { id: "88102", locale: "es", kind: "PAGE", title: "Colisión QA", content: "Texto QA", landingPath: "/importacion-landing-qa" },
        { id: "88103", locale: "es", kind: "PAGE", title: "Recursos QA", content: "Texto QA", landingPath: "/recursos",
          document: { type: "doc", content: [
            { type: "paragraph", content: [{ type: "text", text: "Presentación" }] },
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Archivo AutorIA" }] },
            { type: "paragraph", content: [{ type: "text", text: "Tarjeta histórica" }] },
          ] } },
        { id: "88104", locale: "en", kind: "PAGE", title: "Homepage QA", content: "Home", landingPath: "/en",
          landingBrandGrids: [{ anchor: "client-logos-title", heading: "Trusted by",
            items: [{ name: "Example organization", url: "https://example.test/" }] }],
          landingTestimonials: { heading: "What our clients say",
            items: [{ author: "Fictional reviewer", quote: "Testimonial source text.", rating: 4 }] },
          document: { type: "doc", content: [
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Trusted by" }] },
            { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph" }] }] },
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Our services" }] },
            { type: "paragraph", content: [{ type: "text", text: "Published services" }] },
            { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Historical card" }] },
            { type: "paragraph", content: [{ type: "text", text: "Explore practice area" }] },
            { type: "paragraph", content: [{ type: "text", text: "See all practice areas" }] },
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Why choose us?" }] },
            { type: "bulletList", content: [{ type: "listItem", content: [
              { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Supporting context" }] },
              { type: "paragraph", content: [{ type: "text", text: "Text kept in the list." }] },
            ] }] },
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "What our clients say" }] },
            { type: "paragraph", content: [{ type: "text", text: "Testimonial source text." }] },
            { type: "paragraph", content: [{ type: "text", text: "Fictional reviewer" }] },
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Resources to help you decide with confidence." }] },
            { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Historical featured article",
              marks: [{ type: "link", attrs: { href: "/en/recursos/featured-qa" } }] }] },
          ] } },
        { id: "88105", locale: "en", kind: "ARTICLE", title: "Published title of the featured article", content: "Body",
          landingPath: "/en/recursos/featured-qa" },
      ] };
      const [first, collision, archive, home, featuredArticle] = await importWordPress(db, manifest, {}, manager.id);
      const draft = await db.draft.findUniqueOrThrow({ where: { contentId: first.contentId }, include: { pendingRoute: true } });
      assert.equal(draft.pendingRoute.path, "/importacion-landing-qa");
      assert.equal(draft.pendingRoute.contentId, null);
      const videos = draft.blocks.find(block => block.type === "videos");
      assert.equal(videos.variant, "featured");
      assert.deepEqual(videos.data.items, [{ label: "Entrevista QA", href: "https://www.youtube.com/watch?v=x-TgI4plwl0" }]);
      assert.ok(collision.review.includes("verificar la reserva de la ruta de la landing"));
      assert.equal((await request("/api/v1/public/document?path=/importacion-landing-qa")).status, 404);
      const archiveDraft = await db.draft.findUniqueOrThrow({ where: { contentId: archive.contentId } });
      const index = archiveDraft.blocks.find(block => block.anchor === "archive-title");
      assert.equal(index.type, "articles");
      assert.equal(index.variant, "archive");
      assert.equal(index.data.heading, "Archivo AutorIA");
      assert.ok(!JSON.stringify(archiveDraft.blocks).includes("Tarjeta histórica"));
      const homeDraft = await db.draft.findUniqueOrThrow({ where: { contentId: home.contentId } });
      const services = homeDraft.blocks.find(block => block.anchor === "servicios");
      assert.equal(services.type, "areas");
      assert.equal(services.variant, "grid");
      assert.deepEqual(services.data, { heading: "Our services", intro: "Published services" });
      assert.ok(JSON.stringify(homeDraft.blocks).includes("See all practice areas"));
      assert.ok(JSON.stringify(homeDraft.blocks).includes("Text kept in the list."));
      assert.ok(!JSON.stringify(homeDraft.blocks).includes("Historical card"));
      const brands = homeDraft.blocks.find(block => block.anchor === "client-logos-title");
      assert.equal(brands.type, "brand-grid");
      assert.deepEqual(brands.data.items, [{ name: "Example organization", url: "https://example.test/" }]);
      const testimonial = homeDraft.blocks.find(block => block.anchor === "testimonios");
      assert.equal(testimonial.type, "testimonials");
      assert.deepEqual(testimonial.data.items, [{ author: "Fictional reviewer", quote: "Testimonial source text.", rating: 4 }]);
      const featured = homeDraft.blocks.find(block => block.anchor === "recursos-destacados");
      assert.equal(featured.variant, "featured");
      assert.deepEqual(featured.data.ids, [featuredArticle.contentId]);
      const articleDraft = await db.draft.findUniqueOrThrow({ where: { contentId: featuredArticle.contentId } });
      await publisher.publish({ id: featuredArticle.contentId, actorId: manager.id, path: "/en/recursos/featured-qa",
        lockVersion: articleDraft.lockVersion, baseRevisionId: articleDraft.baseRevisionId });
      await publisher.publish({ id: home.contentId, actorId: manager.id, path: "/en",
        lockVersion: homeDraft.lockVersion, baseRevisionId: homeDraft.baseRevisionId });
      const publishedHome = await (await request("/api/v1/public/document?path=/en")).json();
      assert.deepEqual(publishedHome.metadata.related[featured.id].map(card => card.title), ["Published title of the featured article"]);
      const repeat = await importWordPress(db, manifest, {}, manager.id);
      assert.deepEqual(repeat.map(({ status }) => status), ["unchanged", "unchanged", "unchanged", "unchanged", "unchanged"]);
    });

    await suite.test("importar preguntas de la landing como acordeones editables", async () => {
      const paragraph = (...texts) => ({ type: "paragraph", content: texts.map(text => ({ type: "text", text })) });
      for (const [locale, prefix, question, answer] of [
        ["es", "", "¿Qué es una marca?", "Un signo que distingue productos o servicios."],
        ["en", "/en", "What is a trademark?", "A sign that distinguishes goods or services."],
      ]) {
        const path = prefix + "/preguntas-frecuentes";
        const manifest = { version: 1, source: "bustos-landing", entries: [{
          id: locale === "es" ? "88201" : "88202", locale, kind: "PAGE", title: "FAQ", content: answer, landingPath: path,
          document: { type: "doc", content: [paragraph("Introducción"),
            { ...paragraph("Marcas"), type: "heading", attrs: { level: 2 } },
            paragraph("01", question, "+"), paragraph(answer), paragraph("Texto posterior")] },
        }] };
        const [imported] = await importWordPress(db, manifest, {}, manager.id);
        const draft = await db.draft.findUniqueOrThrow({ where: { contentId: imported.contentId } });
        const faq = draft.blocks.find(block => block.type === "faq");
        assert.equal(faq.variant, "accordion");
        assert.deepEqual(faq.data, { heading: "Marcas", items: [{ question, answer }] });
        assert.ok(draft.blocks.some(block => block.data.document?.content[0]?.content[0]?.text === "Texto posterior"));
        await new PublicationService(db).publish({
          id: imported.contentId, path, lockVersion: draft.lockVersion, baseRevisionId: draft.baseRevisionId, actorId: manager.id,
        });
        const response = await request("/api/v1/public/document?path=" + encodeURIComponent(path));
        assert.equal(response.status, 200);
        const published = await response.json();
        assert.deepEqual(published.revision.blocks.find(block => block.type === "faq").data, faq.data);
      }
    });

    await suite.test("extraer WXR y reimportar por ID sin duplicar ni publicar", async () => {
      const workspace = join(__dirname, "../../..");
      const manifestPath = join(mediaRoot, "importacion.json");
      execFileSync("python3", [
        join(workspace, "ops/migracion/extract-wxr.py"),
        join(workspace, "ops/qa/fixtures/wordpress.xml"),
        manifestPath,
        "--source", "bustos-qa-wxr",
      ]);
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      assert.equal(manifest.entries.length, 2);
      assert.equal(manifest.attachments.length, 2);
      assert.deepEqual(manifest.exclusions.map(({ id, kind }) => ({ id, kind })), [{ id: "104", kind: "practice_area" }]);
      assert.ok(manifest.entries[0].review.includes("enlace que requiere revisión"));
      assert.ok(manifest.entries[1].review.includes("tabla con celdas combinadas que requiere revisión"));
      const first = await importWordPress(db, manifest, {}, manager.id);
      const repeat = await importWordPress(db, manifest, {}, manager.id);
      assert.deepEqual(first.map((row) => row.status), ["created", "created"]);
      assert.deepEqual(repeat.map((row) => row.status), ["unchanged", "unchanged"]);
      assert.deepEqual(first.map((row) => row.contentId), repeat.map((row) => row.contentId));
      const article = await db.content.findUniqueOrThrow({ where: { id: first[0].contentId }, include: { draft: { include: { taxonomies: true } }, routes: true } });
      assert.equal(article.publishedRevisionId, null);
      assert.equal(article.routes.length, 0);
      assert.equal(article.draft.taxonomies.length, 1);
      assert.equal(article.draft.metadata.seo.title, "Título SEO de prueba");
      assert.match(article.draft.blocks[1].data.content, /Párrafo conservado/);
      const rich = article.draft.blocks[1].data.document;
      assert.equal(rich.content[1].content[1].marks[0].attrs.href, "/contacto");
      assert.equal(rich.content[2].type, "orderedList");
      assert.equal(rich.content[2].attrs.start, 3);
      assert.equal(rich.content[2].content.length, 2);
      assert.equal(rich.content[3].content[0].text, "Vínculo para revisar");
      assert.equal(rich.content[3].content[0].marks, undefined);
      const table = rich.content[4];
      assert.equal(table.type, "table");
      assert.deepEqual(table.content.map(({ content }) => content.map(({ type }) => type)),
        [["tableHeader", "tableHeader"], ["tableCell", "tableCell"]]);
      assert.equal(table.content[1].content[1].content[0].content[0].text, "Revisión");
      const page = await db.draft.findUniqueOrThrow({ where: { contentId: first[1].contentId } });
      const complexCell = page.blocks[1].data.document.content[1].content[0].content[0];
      assert.equal(complexCell.content[0].content[0].text, "Nota conjunta");
      assert.equal(complexCell.attrs, undefined);
      assert.ok(first[0].review.includes("verificar imagen destacada"));
      manifest.entries[0].title = "Título modificado en exportación";
      const changed = await importWordPress(db, manifest, {}, manager.id);
      assert.equal(changed[0].status, "source_changed");
      assert.equal((await db.draft.findUniqueOrThrow({ where: { contentId: first[0].contentId } })).title, article.draft.title);
      const uploadPath = join(mediaRoot, "area.png");
      await sharp({ create: { width: 80, height: 60, channels: 3, background: "#234567" } }).png().toFile(uploadPath);
      const media = await new MediaService(db).upload({ path: uploadPath, originalname: "area.png" }, manager.id);
      const mapping = { kinds: { 104: "PRACTICE_AREA" }, media: { 105: media.id } };
      const mapPath = join(mediaRoot, "mapeo.json");
      const mappedPath = join(mediaRoot, "importacion-mapeada.json");
      await writeFile(mapPath, JSON.stringify(mapping));
      execFileSync("python3", [
        join(workspace, "ops/migracion/extract-wxr.py"), join(workspace, "ops/qa/fixtures/wordpress.xml"),
        mappedPath, "--source", "bustos-qa-wxr", "--mapping", mapPath,
      ]);
      const mapped = JSON.parse(await readFile(mappedPath, "utf8"));
      assert.deepEqual(mapped.exclusions, []);
      const results = await importWordPress(db, mapped, mapping, manager.id);
      assert.deepEqual(results.map(({ status }) => status), ["unchanged", "unchanged", "created"]);
      const area = await db.content.findUniqueOrThrow({
        where: { id: results[2].contentId }, include: { routes: true, draft: { include: { mediaUses: true } } },
      });
      assert.equal(area.kind, "PRACTICE_AREA");
      assert.equal(area.publishedRevisionId, null);
      assert.equal(area.routes.length, 0);
      const block = area.draft.blocks[1];
      const inline = block.data.document.content.find(({ type }) => type === "libraryImage");
      assert.equal(inline.attrs.imageId, media.id);
      assert.equal(area.draft.mediaUses[0].location, `block:${block.id}:document.media.${inline.attrs.usageId}`);
      assert.equal(area.draft.mediaUses[0].altOverride, "Imagen del área");
      assert.equal((await request("/api/v1/public/media/" + media.id)).status, 404);
      const remapped = await importWordPress(db, mapped, { ...mapping, media: {} }, manager.id);
      assert.equal(remapped[2].status, "source_changed");
      const publicPath = "/areas-de-practica/area-qa";
      await publisher.publish({ id: area.id, path: publicPath, lockVersion: area.draft.lockVersion,
        baseRevisionId: area.draft.baseRevisionId, actorId: manager.id });
      const publicArea = await request("/api/v1/public/document?path=" + publicPath);
      assert.equal(publicArea.status, 200);
      const { metadata } = await publicArea.json();
      const image = metadata.media[area.draft.mediaUses[0].location];
      assert.deepEqual(image, { id: media.id, width: 80, height: 60, alt: "Imagen del área",
        url: "/api/v1/public/media/" + media.id });
      assert.ok(media.variants.length);
      const imageResponse = await request(image.url + "?variant=" + media.variants[0].name);
      assert.equal(imageResponse.status, 200);
      assert.match(imageResponse.headers.get("content-type"), /^image\/webp/);
      const decoded = await sharp(Buffer.from(await imageResponse.arrayBuffer())).metadata();
      assert.equal(decoded.width, media.variants[0].width);
      assert.equal(decoded.height, media.variants[0].height);
      const articlePath = "/recursos/articulo-migrado-qa";
      await publisher.publish({ id: article.id, path: articlePath, lockVersion: article.draft.lockVersion,
        baseRevisionId: article.draft.baseRevisionId, actorId: manager.id });
      const historicalOrigin = process.env.BUSTOS_PUBLIC_ORIGIN;
      process.env.BUSTOS_PUBLIC_ORIGIN = "https://qa.example.test";
      try {
        const response = await request("/api/v1/public/document?path=" + articlePath);
        assert.equal(response.status, 200);
        const { metadata } = await response.json();
        assert.equal(metadata.originalPublishedAt, "2025-06-07T12:00:00.000Z");
        assert.ok(Date.parse(metadata.publishedAt) > Date.parse(metadata.originalPublishedAt));
        const graph = metadata.structuredData["@graph"].find((item) => item["@type"] === "Article");
        assert.equal(graph.datePublished, metadata.originalPublishedAt);
        assert.equal(graph.dateModified, metadata.publishedAt);
        assert.equal(metadata.sourceUrl, undefined);
      } finally {
        if (historicalOrigin === undefined) delete process.env.BUSTOS_PUBLIC_ORIGIN;
        else process.env.BUSTOS_PUBLIC_ORIGIN = historicalOrigin;
      }
    });
  } finally {
    await app?.close();
    await db.$disconnect();
    await rm(mediaRoot, { recursive: true, force: true });
  }
});
