import { NotFoundException } from "@nestjs/common";
import { verifyPreviewGrant, type PreviewScope } from "./preview-grant";

export function requireSnapshotGrant(authorization: string | undefined, origin: string | undefined): Extract<PreviewScope, { kind: "snapshot" }> {
  const bearer = /^Bearer (.+)$/i.exec(authorization ?? "")?.[1];
  const scope = bearer && verifyPreviewGrant(bearer);
  if (!scope || scope.kind !== "snapshot" || scope.origin !== origin) throw new NotFoundException();
  return scope;
}
