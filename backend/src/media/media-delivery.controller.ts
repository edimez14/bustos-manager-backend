import { Controller, Get, Header, Headers, Param, ParseUUIDPipe, Query, Res } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { requireSnapshotGrant } from "../preview/preview-access";
import { MediaDeliveryService } from "./media-delivery.service";

@Controller()
export class MediaDeliveryController {
  constructor(private readonly delivery: MediaDeliveryService) {}

  @Get("api/admin/media/:id/file")
  @RequirePermissions("media.read")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  editor(@Param("id", ParseUUIDPipe) id: string, @Query("variant") variant?: string) {
    return this.delivery.open(id, "editor", variant);
  }

  @Get("api/v1/public/media/:id")
  @Header("X-Content-Type-Options", "nosniff")
  publicFile(@Param("id", ParseUUIDPipe) id: string, @Query("variant") variant?: string,
    @Res({ passthrough: true }) response?: { setHeader(name: string, value: string): void },
  ) {
    response?.setHeader("Cache-Control", process.env.BUSTOS_SITE_ENV === "staging" ? "private, no-store" : "public, max-age=60, must-revalidate");
    return this.delivery.open(id, "public", variant);
  }

  @Get("api/v1/preview/media/:id")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @Header("X-Robots-Tag", "noindex, nofollow")
  preview(@Param("id", ParseUUIDPipe) id: string, @Headers("authorization") authorization?: string, @Headers("x-bustos-preview-origin") origin?: string, @Query("variant") variant?: string) {
    const scope = requireSnapshotGrant(authorization, origin);
    return this.delivery.open(id, scope, variant);
  }
}
