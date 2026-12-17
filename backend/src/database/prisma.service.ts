import { Injectable } from "@nestjs/common";
import type { OnModuleDestroy } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { validateRuntimeConfig } from "../config";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    super({ datasourceUrl: validateRuntimeConfig().databaseUrl });
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
