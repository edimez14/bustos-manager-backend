import { SetMetadata } from "@nestjs/common";

export const permissions = [
  "users.manage", "audit.read", "content.read", "content.write", "content.publish",
  "content.schedule", "content.restore", "settings.manage", "media.read", "media.write",
  "media.purge", "seo.manage", "contacts.read", "contacts.write", "contacts.export",
  "contacts.remove",
] as const;

export type Permission = typeof permissions[number];
export const REQUIRED_PERMISSIONS = Symbol("requiredPermissions");
export const ANONYMOUS = Symbol("anonymous");
export const RequirePermissions = (...values: Permission[]) => SetMetadata(REQUIRED_PERMISSIONS, values);
export const AllowAnonymous = () => SetMetadata(ANONYMOUS, true);
