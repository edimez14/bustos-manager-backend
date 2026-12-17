import type { Prisma } from "@prisma/client";
import type { EditorialBlock } from "../content/block-registry";
import { effectiveSeo } from "../seo/seo-metadata";

const relatedKinds = { areas: "PRACTICE_AREA", team: "PROFILE", faq: "FAQ", articles: "ARTICLE" } as const;
// código nuevo edizon
const canonicalPracticeSlugs = [
  "marcas",
  "patentes-y-secretos",
  "derechos-de-autor",
  "litigios",
  "tributario",
  "civil-comercial",
];
type RelatedKind = typeof relatedKinds[keyof typeof relatedKinds];

const cardFields = {
  id: true,
  routes: { where: { redirectSource: null }, orderBy: { path: "asc" }, take: 1, select: { path: true } },
  publishedRevision: { select: { id: true, sequence: true, title: true, blocks: true, metadata: true, mediaUses: {
    where: { exposed: true, location: { endsWith: ":imageId" } },
    select: { location: true, mediaId: true, altOverride: true, decorative: true,
      media: { select: { width: true, height: true, variants: { orderBy: { width: "asc" }, select: { width: true } } } } },
  } } },
} as const satisfies Prisma.ContentSelect;

export async function publishedRelated(tx: Prisma.TransactionClient, locale: string, blocks: EditorialBlock[]) {
  const sections = blocks.flatMap((block) => {
    if (!Object.hasOwn(relatedKinds, block.type)) return [];
    const kind = relatedKinds[block.type as keyof typeof relatedKinds];
    const ids = Array.isArray(block.data.ids) ? block.data.ids.flatMap((id) => typeof id === "string" ? [id.toLowerCase()] : []) : undefined;
    const all = !ids && (block.variant === "grid" || block.variant === "cards");
    return ids || all ? [{ block, kind, ids, all }] : [];
  });
  const contactForm = blocks.find(block => block.type === "contact-form");
  if (!sections.length && !contactForm) return undefined;

  const visible = { locale, archivedAt: null, publishedRevisionId: { not: null }, routes: { some: { redirectSource: null } } };
  const requested = [...new Set(sections.flatMap(({ ids }) => ids ?? []))];
  const rows = requested.length ? await tx.content.findMany({
    where: { ...visible, id: { in: requested }, kind: { in: Object.values(relatedKinds) } },
    select: { ...cardFields, kind: true },
  }) : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const catalog = new Map<RelatedKind, (typeof rows)[number][]>();
  for (const kind of new Set(sections.filter(({ all }) => all).map(({ kind }) => kind))) {
    const all = await tx.content.findMany({
      where: { ...visible, kind }, orderBy: { id: "asc" }, ...(kind !== "PRACTICE_AREA" && { take: 30 }),
      select: { ...cardFields, kind: true },
    });
    catalog.set(kind, all);
  }

  const related = Object.fromEntries(sections.map(({ block, kind, all, ids }) => {
    const selected = all ? catalog.get(kind) ?? [] : (ids ?? []).map((id) => byId.get(id));
    const cards = selected.flatMap((row) => {
      if (row?.kind !== kind || !row.publishedRevision || !row.routes[0]) return [];
      const revision = row.publishedRevision;
      const blocks = revision.blocks as unknown as EditorialBlock[];
      const hero = blocks.find((item) => item.type === "hero" && item.visible !== false);
      const summary = typeof hero?.data.intro === "string" ? hero.data.intro :
        kind === "PRACTICE_AREA" || kind === "ARTICLE" ? effectiveSeo(revision.title, blocks, revision.metadata).description : undefined;
      const image = (kind === "PROFILE" || kind === "ARTICLE") && revision.mediaUses.find(use => use.location === `block:${hero?.id}:imageId`);
      const questions = kind === "FAQ" ? blocks.flatMap((item) =>
        item.type === "faq" && item.visible !== false && Array.isArray(item.data.items)
          ? item.data.items.map(({ question, answer }) => ({ question, answer }))
          : []) : undefined;
      return [{
        id: row.id, path: row.routes[0].path, title: revision.title,
        revision: revision.sequence, ...(summary && summary !== revision.title && { summary }), ...(questions && { questions }),
        ...(image && { [kind === "ARTICLE" ? "featuredImage" : "portrait"]: { id: image.mediaId, url: `/api/v1/public/media/${image.mediaId}`,
          alt: image.decorative ? "" : image.altOverride ?? "", width: image.media.width, height: image.media.height,
          widths: image.media.variants.map(({ width }) => width) } }),
      }];
    });
    // código nuevo edizon
    if (all && kind === "PRACTICE_AREA") {
      cards.sort((a, b) => {
        const slugA = a.path.split("/").filter(Boolean).at(-1) ?? "";
        const slugB = b.path.split("/").filter(Boolean).at(-1) ?? "";
        const idxA = canonicalPracticeSlugs.indexOf(slugA);
        const idxB = canonicalPracticeSlugs.indexOf(slugB);
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return a.title.localeCompare(b.title, locale) || a.path.localeCompare(b.path);
      });
    }
    return [block.id, cards];
  }));
  if (!contactForm) return related;

  const topics = await tx.content.findMany({
    where: { ...visible, kind: "PRACTICE_AREA" },
    select: { id: true, routes: cardFields.routes,
      publishedRevision: { select: { title: true, sequence: true } } },
  });
  return {
    ...related,
    [contactForm.id]: topics.flatMap(({ id, routes, publishedRevision }) => publishedRevision && routes[0]
      ? [{ id, path: routes[0].path, title: publishedRevision.title, revision: publishedRevision.sequence }] : [])
      .sort((first, second) => first.title.localeCompare(second.title, locale) || first.path.localeCompare(second.path)),
  };
}
