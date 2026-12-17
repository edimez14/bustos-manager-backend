import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { MediaArchiveService } from "./media-archive.service";

type RequestWithOperator = { operator: { id: string; permissions: string[] } };

@Controller("api/admin/media")
export class MediaArchiveController {
  constructor(private readonly media: MediaArchiveService) {}

  @Get("trash")
  @RequirePermissions("media.read")
  trash(@Query("page") rawPage?: string) {
    if (rawPage !== undefined && (typeof rawPage !== "string" || !/^[1-9]\d{0,7}$/.test(rawPage))) {
      throw new BadRequestException("Número de página inválido");
    }
    return this.media.trash(rawPage ? Number(rawPage) : 1);
  }

  @Post(":id/restore")
  @RequirePermissions("media.write")
  restore(@Param("id", ParseUUIDPipe) id: string, @Req() request: RequestWithOperator) {
    return this.media.restore(id, request.operator.id);
  }

  @Post(":id/purge")
  @HttpCode(202)
  @RequirePermissions("media.purge")
  purge(@Param("id", ParseUUIDPipe) id: string, @Req() request: RequestWithOperator, @Body() body?: { confirm?: unknown }) {
    if (body?.confirm !== true) throw new BadRequestException("Confirma la eliminación definitiva");
    return this.media.queuePurge(id, request.operator.id);
  }

  @Get(":id/uses")
  @RequirePermissions("media.read")
  uses(@Param("id", ParseUUIDPipe) id: string, @Req() request: RequestWithOperator) {
    return this.media.uses(id, request.operator.permissions.includes("content.read"));
  }

  @Post(":id/archive")
  @RequirePermissions("media.write")
  archive(@Param("id", ParseUUIDPipe) id: string, @Req() request: RequestWithOperator) {
    return this.media.archive(id, request.operator.id);
  }
}
