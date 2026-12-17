import type { Prisma } from "@prisma/client";
import type { EditorialBlock } from "../content/block-registry";

export function jsonObject(value: Prisma.JsonValue | undefined): Prisma.JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function seoDefaults(title: string, blocks: EditorialBlock[]) {
  const visible = blocks.filter(({ visible }) => visible !== false);
  const candidates = visible.flatMap(({ data }) => [data.intro, data.content, data.caption]);
  const excerpt = candidates.find((value): value is string => typeof value === "string" && !!value.trim());
  return { title, description: (excerpt ?? title).trim().replace(/\s+/g, " ").slice(0, 160) };
}

export function effectiveSeo(title: string, blocks: EditorialBlock[], metadata: Prisma.JsonValue): Prisma.JsonObject & { title: string; description: string } {
  const defaults = seoDefaults(title, blocks);
  const settings = jsonObject(jsonObject(metadata).seo);
  return {
    ...settings,
    title: typeof settings.title === "string" && settings.title.trim() ? settings.title : defaults.title,
    description: typeof settings.description === "string" && settings.description.trim() ? settings.description : defaults.description,
  };
}
