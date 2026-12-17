import { BadRequestException, Body, Controller, Param, ParseUUIDPipe, Post, Req } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { PublicationService } from "./publication.service";

@Controller("api/admin/drafts")
export class PublicationController {
  constructor(private readonly publication: PublicationService) {}

  @Post(":id/publish")
  @RequirePermissions("content.publish")
  publish(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { path?: unknown; lockVersion?: unknown; baseRevisionId?: unknown; confirm?: unknown } | undefined,
    @Req() request: { operator: { id: string } },
  ) {
    if (!body || body.confirm !== true || typeof body.path !== "string" ||
      typeof body.lockVersion !== "number" || !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 1 ||
      (body.baseRevisionId !== null && (typeof body.baseRevisionId !== "string" ||
        !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(body.baseRevisionId)))) {
      throw new BadRequestException("Confirma la publicación con una ruta y revisión válidas");
    }
    return this.publication.publish({
      id, path: body.path, lockVersion: body.lockVersion,
      baseRevisionId: body.baseRevisionId, actorId: request.operator.id,
    });
  }
}
