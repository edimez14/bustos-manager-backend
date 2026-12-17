import "reflect-metadata";
import { json, urlencoded } from "express";
import { NestFactory } from "@nestjs/core";
import { validateRuntimeConfig } from "./config";
import { AppModule } from "./app.module";
import { httpMetrics } from "./operations/http-metrics";
import { stagingMiddleware } from "./common/staging.middleware";
import { adminOriginMiddleware } from "./common/admin-origin.middleware";

async function bootstrap() {
  validateRuntimeConfig();
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  // código nuevo edizon
  (app.getHttpAdapter().getInstance() as { disable?: (setting: string) => void }).disable?.("x-powered-by");
  app.enableShutdownHooks();
  app.use(httpMetrics);
  app.use(stagingMiddleware);
  app.use(adminOriginMiddleware);
  app.use("/api/v1/public/submissions", json({ limit: "12kb" }));
  app.use(json({ limit: "100kb" }));
  app.use(urlencoded({ limit: "100kb", extended: true }));
  await app.listen(3411, process.env.BUSTOS_API_BIND ?? "127.0.0.1");
}

void bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
