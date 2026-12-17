import { BadRequestException, Controller, Get, Header, Headers, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { requireSnapshotGrant } from "./preview-access";
import { PreviewService } from "./preview.service";

@Controller()
export class PreviewController {
  constructor(private readonly preview: PreviewService) {}

  @Post("api/admin/v1/preview")
  @RequirePermissions("content.read")
  @Header("Cache-Control", "private, no-store")
  issue(
    @Query("revisionId", ParseUUIDPipe) id: string,
    @Query("source") source: string | undefined,
    @Query("origin") origin: string | undefined,
    @Req() request: { operator: { permissions: string[] } },
  ) {
    if (source !== undefined && source !== "draft" && source !== "revision") {
      throw new BadRequestException("Origen de contenido inválido");
    }
    return this.preview.issue(id, source ?? "revision", origin, request.operator.permissions.includes("media.read"));
  }

  @Get("api/v1/preview/document")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Robots-Tag", "noindex, nofollow")
  document(
    @Headers("authorization") authorization?: string,
    @Headers("x-bustos-preview-origin") origin?: string,
  ) {
    const grant = requireSnapshotGrant(authorization, origin);
    return this.preview.document(grant.id, grant.origin);
  }
}
