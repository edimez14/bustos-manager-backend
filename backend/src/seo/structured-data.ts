import type { Prisma } from "@prisma/client";
import type { toPublicDocument } from "../public/published-document";
import type { EditorialBlock } from "../content/block-registry";
import { jsonObject } from "./seo-metadata";

type Document = Awaited<ReturnType<typeof toPublicDocument>>;

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function links(value: unknown) {
  return Array.isArray(value) ? value.flatMap((item) => {
    const href = item && typeof item === "object" ? text(item.href) : undefined;
    return href ? [href] : [];
  }) : [];
}

export async function structuredData(tx: Prisma.TransactionClient, doc: Document, origin: string) {
  const { id, path, locale, metadata } = doc;
  if (!metadata.seo.indexable) return undefined;
  const absolute = (relative: string) => new URL(relative, origin).href;
  const url = absolute(path);
  if (metadata.seo.canonical !== url) return undefined;
  const home = locale === "en" ? "/en" : "/";
  const graph: Record<string, unknown>[] = [];
  const site = await tx.content.findFirst({
    where: { kind: "SITE_SETTINGS", locale, archivedAt: null, publishedRevisionId: { not: null } },
    select: { publishedRevision: { select: { blocks: true } } },
  });
  const settings = (site?.publishedRevision?.blocks as unknown as EditorialBlock[] | undefined)
    ?.find((block) => block.type === "site-settings")?.data;
  const name = text(settings?.siteName);
  const firmId = absolute("/#firma");

  if (name && [home, "/firma", "/contacto", "/en/firma", "/en/contacto", "/en/contact", "/en/firm"].includes(path)) {
    const contacts = links(settings?.contact);
    const phone = contacts.find((href) => href.startsWith("tel:"))?.slice(4);
    const email = contacts.find((href) => href.startsWith("mailto:"))?.slice(7);
    const locations = Array.isArray(settings?.locations) ? settings.locations.flatMap((location) => {
      const address = text(location?.address);
      return address ? [address] : [];
    }) : [];
    const sameAs = links(settings?.social).filter((href) => href.startsWith("https://"));
    graph.push({
      "@type": "LegalService", "@id": firmId, name, url: absolute(home),
      ...(phone && { telephone: phone }), ...(email && { email }), ...(locations.length && { address: locations }),
      ...(sameAs.length && { sameAs }),
    });
  }

  if (metadata.kind === "ARTICLE") {
    const first = metadata.originalPublishedAt ?? (await tx.outbox.findFirst({
      where: { eventType: "content.published", payload: { path: ["id"], equals: id } },
      orderBy: { createdAt: "asc" }, select: { createdAt: true },
    }))?.createdAt;
    const authors = (metadata.authors ?? []).flatMap((entry) => {
      const author = jsonObject(entry);
      const authorName = text(author.name);
      const profile = text(author.path);
      return authorName ? [{ "@type": "Person", name: authorName,
        ...(profile?.startsWith("/") && !profile.startsWith("//") && { url: absolute(profile) }),
      }] : [];
    });
    const image = metadata.featuredImage ?? metadata.seo.openGraph.image;
    const imageUrl = image && /^\/api\/v1\/public\/media\/[a-f0-9-]{36}$/i.test(image.url)
      ? absolute(image.url.replace("/api/v1/public/media/", "/cms-media/")) : undefined;
    const headline = text(doc.revision.blocks.find(({ type }) => type === "hero")?.data.heading) ?? metadata.title;
    graph.push({
      "@type": "Article", "@id": `${url}#articulo`, mainEntityOfPage: url, headline, inLanguage: locale,
      ...(imageUrl && { image: imageUrl }), ...(authors.length && { author: authors }),
      ...(first && { datePublished: first.toISOString() }),
      ...(metadata.publishedAt && { dateModified: metadata.publishedAt.toISOString() }),
      ...(name && { publisher: { "@type": "Organization", "@id": firmId, name } }),
    });
  }

  if (path !== home) {
    const segments = path.split("/").filter(Boolean);
    const parentPaths = [...new Set([home, ...segments.slice(0, -1).map((_, index) => "/" + segments.slice(0, index + 1).join("/"))])];
    const parents = await tx.route.findMany({
      where: { locale, path: { in: parentPaths }, redirectSource: null,
        content: { archivedAt: null, publishedRevisionId: { not: null } } },
      select: { path: true, content: { select: { publishedRevision: { select: { title: true, metadata: true } } } } },
    });
    const titles = new Map(parents.flatMap((row) => {
      const revision = row.content?.publishedRevision;
      if (!revision) return [];
      const seo = jsonObject(jsonObject(revision.metadata).seo);
      if (seo.indexable === false || (typeof seo.canonical === "string" && seo.canonical !== absolute(row.path))) return [];
      return [[row.path, revision.title] as const];
    }));
    const trail = parentPaths.flatMap((parent) => titles.has(parent) ? [{ name: titles.get(parent), item: absolute(parent) }] : []);
    if (trail.length) graph.push({ "@type": "BreadcrumbList", itemListElement: [...trail, { name: metadata.title, item: url }]
      .map((item, index) => ({ "@type": "ListItem", position: index + 1, ...item })) });
  }
  return graph.length ? { "@context": "https://schema.org", "@graph": graph } : undefined;
}
