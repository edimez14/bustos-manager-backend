import { BadRequestException, Body, Controller, Param, ParseUUIDPipe, Post, Req } from "@nestjs/common";
import { RequirePermissions } from "../access/permissions";
import { RevisionRestoreService } from "./revision-restore.service";

@Controller("api/admin/drafts")
export class RevisionRestoreController {
  constructor(private readonly revisions: RevisionRestoreService) {}

  @Post(":id/revisions/:revisionId/restore")
  @RequirePermissions("content.read", "content.write", "content.restore")
  restore(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("revisionId", ParseUUIDPipe) revisionId: string,
    @Body() body: { confirm?: unknown; lockVersion?: unknown } | undefined,
    @Req() request: { operator: { id: string;permissions:string[] } },
  ) {
    if (body?.confirm !== true || typeof body.lockVersion !== "number" ||
      !Number.isSafeInteger(body.lockVersion) || body.lockVersion < 1) {
      throw new BadRequestException("Confirma la restauración del borrador actual");
    }
    return this.revisions.restore(id, revisionId, body.lockVersion, request.operator.id, request.operator.permissions.includes("settings.manage"));
  }
}
