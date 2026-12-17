/*
Por qué te di este código: expone los endpoints públicos y administrativos para recibir eventos de la landing y entregar estadísticas al panel CMS.
Qué lógica usé: deja libre la ruta /api/v1/public/analytics/event para la web pública y protege las rutas administrativas con permisos de lectura y escritura editorial.
Por qué este enfoque: reutiliza el guard de permisos existente de NestJS y evita que usuarios sin sesión consulten métricas privadas.
Qué hace paso a paso: recibe peticiones POST de analítica pública, consulta el resumen por rango (7d, 30d o 90d) y permite cargar o limpiar datos de demostración.
*/
import { Body, Controller, Delete, Get, Post, Query } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { AnalyticsService } from "./analytics.service";

@Controller()
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Post("api/v1/public/analytics/event")
  ingest(@Body() body: Record<string, unknown> | undefined) {
    return this.analytics.record(body);
  }

  @Get("api/admin/analytics/summary")
  @RequirePermissions("content.read")
  summary(@Query("range") range?: string) {
    return this.analytics.summary(range);
  }

  @Post("api/admin/analytics/demo")
  @RequirePermissions("content.write")
  seedDemo() {
    return this.analytics.seedDemo();
  }

  @Delete("api/admin/analytics/demo")
  @RequirePermissions("content.write")
  clearDemo() {
    return this.analytics.clearDemo();
  }
}
