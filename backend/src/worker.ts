import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { validateRuntimeConfig } from "./config";
import { WorkerModule } from "./worker.module";

async function bootstrap() {
  validateRuntimeConfig();
  const worker = await NestFactory.createApplicationContext(WorkerModule);
  async function shutdown() {
    await worker.close();
  }
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

void bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
