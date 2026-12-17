import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import type { OnModuleDestroy } from "@nestjs/common";
import { Pool } from "pg";
import { validateRuntimeConfig } from "../config";

@Controller("health")
export class HealthController implements OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: validateRuntimeConfig().databaseUrl,
    max: 1,
    connectionTimeoutMillis: 1500,
    query_timeout: 1500,
  });

  constructor() {
    this.pool.on("error", () => {
      // Idle connections can be lost during a database restart.
    });
  }

  @Get("live")
  live() {
    return { status: "ok" };
  }

  @Get("ready")
  async ready() {
    try {
      await this.pool.query("SELECT 1");
      const expectedMigration = process.env.BUSTOS_EXPECTED_MIGRATION;
      if (expectedMigration) {
        const result = await this.pool.query(
          "SELECT 1 FROM public._prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL",
          [expectedMigration],
        );
        if (!result.rowCount) throw new Error("Migration unavailable");
      }
    } catch {
      throw new ServiceUnavailableException("Base de datos no disponible para operar");
    }
    return { status: "ready" };
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
