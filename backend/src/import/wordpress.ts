import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Prisma, PrismaClient, type ContentKind } from "@prisma/client";
import { recordActivity } from "../audit/audit.service";
import { blockRegistry, validateEditorialBlocks, type EditorialBlock } from "../content/block-registry";
import { isEditorialLink } from "../content/editorial-link";
import { lockMedia } from "../media/media-lock";
import { publishedAuthor } from "../posts/article-author";
import { validArticleDocument } from "../posts/article-document";
import { publicationPath } from "../publication/publication-path";

const kinds = ["PAGE", "ARTICLE", "PRACTICE_AREA", "PROFILE", "FAQ"] as const;
type Kind = typeof kinds[number];
type ObjectValue = Record<string, unknown>;
type Result = { id: string; status: "created" | "unchanged" | "source_changed"; contentId: string; review: string[] };
const identifier = /^[1-9]\d{0,17}$/;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function object(value: unknown): ObjectValue {
  return value && typeof value === "object" && !Array.isArray(value) ? value as ObjectValue : {};
}

function shortText(value: unknown, length: number) {
  return typeof value === "string" && value.trim() && value.length <= length ? value.trim() : undefined;
}

export function landingArchiveHeading(nodes: ObjectValue[]) {
  const first = nodes[0];
  if (first?.type !== "heading" || !Array.isArray(first.content)) return;
  const title = first.content.map(run => object(run).text ?? "").join("").trim();
  if (["Archivo AutorIA", "AutorIA archive"].includes(title)) return title;
}

export function landingTeamHeading(nodes: ObjectValue[]) {
  const first = nodes[0];
  if (first?.type !== "heading" || !Array.isArray(first.content)) return;
  const title = first.content.map(run => object(run).text ?? "").join("").trim();
  if (["Conozca al equipo", "Meet the team"].includes(title)) return title;
}

function plainParagraph(node: ObjectValue | undefined) {
  if (node?.type !== "paragraph" || !Array.isArray(node.content)) return [];
  const runs = node.content.map(object);
  return runs.every(run => run.type === "text" && typeof run.text === "string" && !run.marks)
    ? runs.map(run => String(run.text).trim()).filter(Boolean) : [];
}

export function landingContactSection(nodes: ObjectValue[]) {
  const first = nodes[0];
  if (first?.type !== "heading" || !Array.isArray(first.content)) return;
  const heading = first.content.map(run => object(run).text ?? "").join("").trim();
  if (!["Elija cómo desea contactarnos.", "Choose how to reach us."].includes(heading)) return;
  const intro = shortText(plainParagraph(nodes[1]).join(" "), 800);
  return { heading, ...(intro && { intro }) };
}

function nodesText(node: ObjectValue) {
  return Array.isArray(node.content) ? node.content.map(run => object(run).text ?? "").join("").trim() : "";
}

type BrandGrid = { anchor: string; heading: string; items: { name: string; imageId?: string; url?: string }[] };
type ImportedMedia = { mediaId: string; location: string; altOverride?: string | null; decorative?: boolean };

function landingArticleLink(node: ObjectValue) {
  const content = Array.isArray(node.content) ? node.content.map(object) : [];
  for (const run of content) {
    for (const mark of Array.isArray(run.marks) ? run.marks.map(object) : []) {
      const href = object(mark.attrs).href;
      if (mark.type === "link" && typeof href === "string" && /^\/(?:en\/)?recursos\/[a-z0-9-]+$/.test(href)) return href;
    }
  }
}

export function restoreLandingFeaturedArticles(blocks: EditorialBlock[], articles: Map<string, string>, mediaUses: ImportedMedia[]) {
  if (blocks.some(block => block.anchor === "recursos-destacados")) return;
  for (const [index, block] of blocks.entries()) {
    const doc = object(block.data.document);
    if (block.type !== "rich-text" || !Array.isArray(doc.content)) continue;
    const nodes = doc.content.map(object);
    const start = nodes.findIndex(node => node.type === "heading" &&
      ["Recursos para decidir con más información.", "Resources to help you decide with confidence."].includes(nodesText(node)));
    if (start < 0) continue;
    const candidates = nodes.slice(start + 1);
    const endOfSection = candidates.findIndex(node => node.type === "heading" && object(node.attrs).level === 2);
    const section = endOfSection < 0 ? candidates : candidates.slice(0, endOfSection);
    const paths = [...new Set(section.flatMap(node =>
      node.type === "heading" && object(node.attrs).level === 3 ? landingArticleLink(node) ?? [] : []))];
    if (!paths.length || paths.some(path => !articles.has(path))) return;
    const end = section.reduce((position, node, offset) =>
      paths.includes(landingArticleLink(node) ?? "") ? start + offset + 1 : position, start);
    const links = section.filter(node => ["Ver todos los recursos", "View all resources"].includes(nodesText(node)));
    const before = nodes.slice(0, start), after = [...links, ...nodes.slice(end + 1)];
    const removed = new Set(nodes.slice(start, end + 1).filter(node => node.type === "libraryImage")
      .map(node => `block:${block.id}:document.media.${object(node.attrs).usageId}`));
    for (let offset = mediaUses.length - 1; offset >= 0; offset--) {
      if (removed.has(mediaUses[offset].location)) mediaUses.splice(offset, 1);
    }
    const nextId = before.length ? randomUUID() : block.id;
    for (const node of after) {
      if (node.type !== "libraryImage") continue;
      const use = mediaUses.find(item => item.location === `block:${block.id}:document.media.${object(node.attrs).usageId}`);
      if (use) use.location = use.location.replace(block.id, nextId);
    }
    const rich = (id: string, content: ObjectValue[], anchor = block.anchor) =>
      ({ ...block, id, anchor, data: { ...block.data, document: { type: "doc", content } } });
    blocks.splice(index, 1, ...(before.length ? [rich(block.id, before)] : []), {
      id: randomUUID(), anchor: "recursos-destacados", type: "articles", variant: "featured", version: block.version,
      data: { heading: nodesText(nodes[start]), ids: paths.map(path => articles.get(path)) },
    }, ...(after.length ? [rich(nextId, after, before.length ? "recursos-continuacion" : block.anchor)] : []));
    return;
  }
}

export function landingTestimonials(value: unknown, media: ObjectValue) {
  const { heading, items } = object(value);
  const title = shortText(heading, 180);
  if (!title || !Array.isArray(items)) return;
  const stories = items.slice(0, 20).flatMap(item => {
    const { author, quote, role, rating, attachmentId } = object(item);
    const name = shortText(author, 140), text = shortText(quote, 1200), job = shortText(role, 160);
    if (!name || !text) return [];
    const imageId = typeof attachmentId === "string" ? media[attachmentId] : undefined;
    return [{ author: name, quote: text, ...(job && { role: job }),
      ...(typeof imageId === "string" && uuid.test(imageId) && { imageId }),
      ...(typeof rating === "number" && Number.isInteger(rating) && rating >= 1 && rating <= 5 && { rating }) }];
  });
  if (stories.length) return { heading: title, items: stories };
}

export function restoreLandingTestimonials(blocks: EditorialBlock[], stories: ReturnType<typeof landingTestimonials>,
  mediaUses: ImportedMedia[], available: ReadonlySet<string>) {
  if (!stories || blocks.some(block => block.anchor === "testimonios")) return blocks;
  for (const [index, block] of blocks.entries()) {
    const doc = object(block.data.document);
    if (block.type !== "rich-text" || !Array.isArray(doc.content)) continue;
    const nodes = doc.content.map(object);
    const start = nodes.findIndex(node => node.type === "heading" && nodesText(node) === stories.heading);
    if (start < 0) continue;
    let end = start;
    for (const story of stories.items) {
      const quote = nodes.findIndex((node, position) => position > end && nodesText(node) === story.quote);
      if (quote < 0 || !nodesText(nodes[quote + 1] ?? {}).startsWith(story.author)) return blocks;
      end = quote + 1;
    }
    const replaced = new Set(nodes.slice(start, end + 1).filter(node => node.type === "libraryImage")
      .map(node => `block:${block.id}:document.media.${object(node.attrs).usageId}`));
    for (let offset = mediaUses.length - 1; offset >= 0; offset--) {
      if (replaced.has(mediaUses[offset].location)) mediaUses.splice(offset, 1);
    }
    const id = randomUUID();
    const items = stories.items.map(({ imageId, ...story }, position) => {
      if (!imageId || !available.has(imageId)) return story;
      mediaUses.push({ mediaId: imageId, location: `block:${id}:items.${position}.imageId`, decorative: true });
      return { ...story, imageId };
    });
    const testimonial: EditorialBlock = { id, anchor: "testimonios", type: "testimonials", variant: "cards",
      version: block.version, data: { heading: stories.heading, items } };
    const before = nodes.slice(0, start), after = nodes.slice(end + 1);
    const rich = (id: string, content: ObjectValue[], anchor = block.anchor) =>
      ({ ...block, id, anchor, data: { ...block.data, document: { type: "doc", content } } });
    const followingId = before.length ? randomUUID() : block.id;
    for (const node of after) {
      if (node.type !== "libraryImage") continue;
      const usage = mediaUses.find(use => use.location === `block:${block.id}:document.media.${object(node.attrs).usageId}`);
      if (usage) usage.location = usage.location.replace(block.id, followingId);
    }
    blocks.splice(index, 1, ...(before.length ? [rich(block.id, before)] : []), testimonial,
      ...(after.length ? [rich(followingId, after, before.length ? "testimonios-continuacion" : block.anchor)] : []));
    return blocks;
  }
  return blocks;
}

export function landingBrandGrids(value: unknown, media: ObjectValue) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 2).flatMap((entry): BrandGrid[] => {
    const { anchor, heading, items } = object(entry);
    const title = shortText(heading, 180);
    if (!title || (anchor !== "client-logos-title" && anchor !== "press-title") || !Array.isArray(items)) return [];
    const logos = items.slice(0, 30).flatMap(item => {
      const fields = object(item), name = shortText(fields.name, 140);
      if (!name) return [];
      const imageId = typeof fields.attachmentId === "string" ? media[fields.attachmentId] : undefined;
      return [{ name, ...(typeof imageId === "string" && uuid.test(imageId) && { imageId }),
        ...(typeof fields.url === "string" && isEditorialLink(fields.url) && { url: fields.url }) }];
    });
    return logos.length ? [{ anchor, heading: title, items: logos }] : [];
  });
}

export function restoreLandingBrandGrids(
  blocks: EditorialBlock[], grids: BrandGrid[], mediaUses: ImportedMedia[], available: ReadonlySet<string>,
) {
  for (const grid of grids) {
    const matches = blocks.find(block => block.type === "rich-text" &&
      Array.isArray(object(block.data.document).content) &&
      (object(block.data.document).content as unknown[]).some(node => object(node).type === "heading" && nodesText(object(node)) === grid.heading));
    if (!matches || blocks.some(block => block.anchor === grid.anchor)) continue;
    const nodes = (object(matches.data.document).content as unknown[]).map(object);
    const position = nodes.findIndex(node => node.type === "heading" && nodesText(node) === grid.heading);
    const next = nodes[position + 1];
    const placeholder = next?.type === "bulletList" && Array.isArray(next.content) && next.content.every(item => {
      const li = object(item);
      return li.type === "listItem" && Array.isArray(li.content) &&
        li.content.every(node => object(node).type === "paragraph" && !nodesText(object(node)));
    });
    const before = nodes.slice(0, position);
    const after = nodes.slice(position + (placeholder ? 2 : 1));
    const gridId = randomUUID();
    const items = grid.items.map(({ imageId, name, ...item }, index) => {
      if (!imageId || !available.has(imageId)) return { name, ...item };
      mediaUses.push({ mediaId: imageId, location: `block:${gridId}:items.${index}.imageId`, altOverride: name });
      return { name, ...item, imageId };
    });
    const replacement: EditorialBlock[] = [{
      id: gridId, type: "brand-grid", variant: grid.anchor === "press-title" ? "press" : "logos",
      version: matches.version, anchor: grid.anchor, data: { heading: grid.heading, items },
    }];
    const rich = (id: string, nodes: ObjectValue[], anchor = matches.anchor) =>
      ({ ...matches, id, anchor, data: { ...matches.data, document: { type: "doc", content: nodes } } });
    if (before.length) replacement.unshift(rich(matches.id, before));
    if (after.length) {
      const remainderId = before.length ? randomUUID() : matches.id;
      for (const node of after) {
        if (node.type !== "libraryImage") continue;
        const usage = mediaUses.find(use => use.location === `block:${matches.id}:document.media.${object(node.attrs).usageId}`);
        if (usage) usage.location = usage.location.replace(matches.id, remainderId);
      }
      replacement.push(rich(remainderId, after, before.length ? `${grid.anchor}-continuacion` : matches.anchor));
    }
    blocks.splice(blocks.indexOf(matches), 1, ...replacement);
  }
  return blocks;
}

function normalizeLandingLists(node: ObjectValue): ObjectValue {
  if (!Array.isArray(node.content)) return node;
  const content = node.content.map(child => normalizeLandingLists(object(child)));
  const first = content[0];
  if (node.type === "listItem" && first?.type === "heading") {
    const runs = Array.isArray(first.content) ? first.content.map(object).map(run => {
      const marks = Array.isArray(run.marks) ? run.marks : [];
      return run.type === "text" && marks.length < 3 && !marks.some(mark => object(mark).type === "bold")
        ? { ...run, marks: [...marks, { type: "bold" }] } : run;
    }) : first.content;
    content[0] = { type: "paragraph", content: runs };
  }
  return { ...node, content };
}

export function landingAreasDirectory(nodes: ObjectValue[], home = false) {
  const headings = home ? ["Nuestros servicios", "Our services"] : ["EXPLORAR POR NECESIDAD", "EXPLORE BY NEED"];
  const start = nodes.findIndex(node => home
    ? node.type === "heading" && object(node.attrs).level === 2 && headings.includes(nodesText(node))
    : headings.includes(plainParagraph(node).join(" ")));
  if (start < 0) return;
  const end = nodes.reduce((last, node, index) => {
    return ["Explorar área", "Explore practice area"].includes(nodesText(node)) ? index : last;
  }, -1);
  if (end <= start || nodes.slice(start, end + 1).some(node => node.type === "libraryImage")) return;
  const intro = shortText(plainParagraph(nodes[start + 1]).join(" "), 400);
  const heading = home
    ? nodesText(nodes[start])
    : plainParagraph(nodes[start])[0] === "EXPLORE BY NEED" ? "Explore by need" : "Explorar por necesidad";
  return { before: nodes.slice(0, start), after: nodes.slice(end + 1), data: { heading, ...(intro && { intro }) } };
}

type ImportedFaqItem = { question: string; answer: string };

export function landingFaqSection(nodes: ObjectValue[]) {
  const items: ImportedFaqItem[] = [];
  const editorial: ObjectValue[] = [];
  for (let index = 0; index < nodes.length; index++) {
    const labels = plainParagraph(nodes[index]);
    if (/^\d{2}$/.test(labels[0] ?? "")) labels.shift();
    const question = labels.length === 2 && labels[1] === "+" ? shortText(labels[0], 280) : undefined;
    const answer = question ? shortText(plainParagraph(nodes[index + 1]).join(" "), 2800) : undefined;
    if (!question || !answer || items.length === 30) {
      editorial.push(nodes[index]);
      continue;
    }
    items.push({ question, answer });
    index++;
  }
  return { items, editorial };
}

function entry(raw: unknown) {
  const record = object(raw);
  const id = record.id;
  const kind = record.kind;
  const title = shortText(record.title, 180);
  const content = record.content;
  const locale = record.locale;
  if (typeof id !== "string" || !identifier.test(id) || typeof kind !== "string" ||
    !kinds.includes(kind as Kind) || !title || typeof content !== "string" || content.length > 30000 ||
    (locale !== "es" && locale !== "en")) throw new Error("Registro de origen inválido");
  const review = Array.isArray(record.review) ? record.review.flatMap((value) => shortText(value, 100) ?? []) : [];
  return { id, kind: kind as Kind, title, content, locale, review, record };
}

function kindFor(value: unknown, fallback: Kind): ContentKind {
  if (typeof value === "string" && kinds.includes(value as Kind)) return value as Kind;
  if (value === undefined) return fallback;
  throw new Error("Tipo de contenido no permitido en el mapeo");
}

function termsFor(raw: unknown) {
  if (!Array.isArray(raw) || raw.length > 30) return [];
  return raw.flatMap((term) => {
    const entry = object(term);
    const name = shortText(entry.name, 100);
    const slug = shortText(entry.slug, 100);
    const kind = entry.kind === "category" ? "CATEGORY" as const : entry.kind === "post_tag" ? "TAG" as const : undefined;
    return name && slug && kind && slugPattern.test(slug) ? [{ name, slug, kind }] : [];
  });
}

function seoFor(raw: unknown) {
  const fields = object(raw);
  const title = shortText(fields.title, 180);
  const description = shortText(fields.description, 400);
  return {
    ...(title && !title.includes("%%") ? { title } : {}),
    ...(description && !description.includes("%%") ? { description } : {}),
  };
}

export async function importWordPress(db: PrismaClient, input: unknown, rawMapping: unknown, actorId: string) {
  const document = object(input);
  const source = document.source;
  if (document.version !== 1 || typeof source !== "string" || source.length > 50 || !slugPattern.test(source) ||
    !Array.isArray(document.entries) || document.entries.length > 1000) throw new Error("Lote de importación inválido");
  if (!uuid.test(actorId)) throw new Error("Indica un ID de operador válido");
  const actor = await db.user.findFirst({
    where: { id: actorId, disabledAt: null, role: { permissions: { some: { permissionKey: "content.write" } } } },
    select: { id: true, role: { select: { permissions: { where: { permissionKey: "seo.manage" }, select: { permissionKey: true } } } } },
  });
  if (!actor) throw new Error("El operador no tiene permiso de edición");
  const records = document.entries.map(entry);
  if (new Set(records.map(({ id }) => id)).size !== records.length) throw new Error("El lote contiene IDs de origen duplicados");
  const mapping = object(rawMapping);
  const kindsById = object(mapping.kinds);
  const profilesByLogin = object(mapping.profiles);
  const mediaById = object(mapping.media);
  const results = new Map<string, Result>();
  const importedArticles = new Map<string, string>();
  const ordered = source === "bustos-landing"
    ? [...records.filter(item => item.kind === "ARTICLE"), ...records.filter(item => item.kind !== "ARTICLE")] : records;

  for (const item of ordered) {
    const kind = kindFor(kindsById[item.id], item.kind);
    const sourceAuthor = shortText(item.record.author, 180);
    const sourceCover = shortText(item.record.featuredAttachmentId, 40);
    const rawDocument = source === "bustos-landing"
      ? normalizeLandingLists(object(item.record.document)) : object(item.record.document);
    const inlineNodes = rawDocument.type === "doc" && Array.isArray(rawDocument.content) ? rawDocument.content.map(object) : [];
    const inline = inlineNodes.flatMap((node) => node.type === "wordpressImage" && typeof node.attachmentId === "string" &&
      identifier.test(node.attachmentId) ? [[node.attachmentId, mediaById[node.attachmentId]] as const] : []);
    const sourceVideos = source === "bustos-landing" && kind === "PAGE" && Array.isArray(item.record.landingVideos)
      ? item.record.landingVideos.slice(0, 20).flatMap(value => {
        const { label: rawLabel, href, posterAttachmentId } = object(value);
        const label = shortText(rawLabel, 140);
        if (!label || typeof href !== "string" || !/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(href)) return [];
        return [{ label, href, poster: typeof posterAttachmentId === "string" ? mediaById[posterAttachmentId] : undefined }];
      }) : [];
    const brands = source === "bustos-landing" && kind === "PAGE" ? landingBrandGrids(item.record.landingBrandGrids, mediaById) : [];
    const stories = source === "bustos-landing" && kind === "PAGE" ? landingTestimonials(item.record.landingTestimonials, mediaById) : undefined;
    const selection = { kind, profile: sourceAuthor ? profilesByLogin[sourceAuthor] : undefined,
      cover: sourceCover ? mediaById[sourceCover] : undefined, ...(inline.length && { inline }),
      ...(sourceVideos.length && { videos: sourceVideos }), ...(brands.length && { brands }), ...(stories && { stories }) };
    const fingerprint = createHash("sha256").update(JSON.stringify({ entry: item.record, selection })).digest("hex");
    const result = await db.$transaction(async (tx): Promise<Result> => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${source}), hashtext(${item.id}))`;
      const existing = await tx.contentImport.findUnique({
        where: { source_originId: { source, originId: item.id } }, select: { fingerprint: true, contentId: true, manifest: true },
      });
      if (existing) {
        const review = object(existing.manifest).review;
        return { id: item.id, contentId: existing.contentId, status: existing.fingerprint === fingerprint ? "unchanged" : "source_changed",
          review: Array.isArray(review) ? review.filter((value): value is string => typeof value === "string") : [] };
      }
      const version = blockRegistry.schemaVersion;
      const anchor = "hero-title";
      const hero = {
        id: randomUUID(), version, anchor, type: "hero", variant: kind === "PAGE" ? "centered" : kind === "PROFILE" ? "split" : "compact",
        data: { heading: item.title } as Record<string, unknown>,
      };
      const blocks = [hero];
      const review = [...item.review];
      const selectedMedia = [selection.cover, ...inline.map(([, mediaId]) => mediaId), ...sourceVideos.map(video => video.poster),
        ...brands.flatMap(grid => grid.items.map(item => item.imageId)), ...(stories?.items.map(item => item.imageId) ?? [])].filter(
        (mediaId): mediaId is string => typeof mediaId === "string" && uuid.test(mediaId));
      const available = new Map<string, { id: string; alt: string | null }>();
      for (const mediaId of [...new Set(selectedMedia)].sort()) {
        await lockMedia(tx, mediaId);
        const file = await tx.media.findFirst({ where: { id: mediaId, status: "READY", mime: { startsWith: "image/" } },
          select: { id: true, alt: true } });
        if (file) available.set(mediaId, file);
      }
      const blockId = randomUUID();
      const inlineUses: { mediaId: string; location: string; altOverride: string | null; decorative: boolean }[] = [];
      const document = !inline.length ? (item.record.document === undefined ? undefined : rawDocument) : {
        type: "doc", content: inlineNodes.flatMap((node): ObjectValue[] => {
          if (node.type !== "wordpressImage") return [node];
          const mediaId = typeof node.attachmentId === "string" ? mediaById[node.attachmentId] : undefined;
          const media = typeof mediaId === "string" ? available.get(mediaId) : undefined;
          if (!media || inlineUses.length >= 30) {
            review.push("verificar imagen insertada");
            return [];
          }
          const usageId = randomUUID();
          const altOverride = shortText(node.alt, 250) ?? media.alt;
          const decorative = source === "bustos-landing" && node.alt === "" && !altOverride;
          if (!altOverride && !decorative) review.push("añadir texto alternativo a la imagen insertada");
          inlineUses.push({ mediaId: media.id, location: `block:${blockId}:document.media.${usageId}`, altOverride, decorative });
          return [{ type: "libraryImage", attrs: { imageId: media.id, usageId } }];
        }),
      };
      const richDocument = document !== undefined && validArticleDocument(document);
      if (document !== undefined && !richDocument) review.push("revisar formato enriquecido del documento");
      if (item.content.trim() || richDocument) blocks.push({
        id: blockId, version, anchor: "contenido-importado", type: "rich-text", variant: "prose",
        data: { ...(item.content.trim() && { content: item.content }), ...(richDocument && { document }) },
      });
      if (source === "bustos-landing" && richDocument && Array.isArray(object(document).content)) {
        const sections: ObjectValue[][] = [[]];
        for (const node of (object(document).content as unknown[]).map(object)) {
          if (node.type === "heading" && object(node.attrs).level === 2 &&
              sections.at(-1)!.length > 0 && sections.length < 8) sections.push([]);
          sections.at(-1)!.push(node);
        }
        const isFaqPage = kind === "PAGE" && ["/preguntas-frecuentes", "/en/preguntas-frecuentes"].includes(String(item.record.landingPath));
        const isArchive = kind === "PAGE" && ["/recursos", "/en/recursos"].includes(String(item.record.landingPath));
        const isFirm = kind === "PAGE" && ["/firma", "/en/firma"].includes(String(item.record.landingPath));
        const isContact = kind === "PAGE" && ["/contacto", "/en/contacto"].includes(String(item.record.landingPath));
        const isAreasDirectory = kind === "PAGE" && ["/areas-de-practica", "/en/areas-de-practica"].includes(String(item.record.landingPath));
        const isHome = kind === "PAGE" && ["/", "/en"].includes(String(item.record.landingPath));
        if (sections.length > 1 || isFaqPage || isContact || isAreasDirectory || isHome) {
          blocks.splice(1, 1, ...sections.flatMap((nodes, index) => {
            const directory = (isAreasDirectory || isHome) && landingAreasDirectory(nodes, isHome);
            if (directory) {
              const id = index === 0 ? blockId : randomUUID();
              const afterId = randomUUID();
              for (const [part, partId] of [[directory.before, id], [directory.after, afterId]] as const) {
                for (const node of part) {
                  if (node.type !== "libraryImage") continue;
                  const use = inlineUses.find(entry => entry.location.endsWith(`.media.${object(node.attrs).usageId}`));
                  if (use) use.location = use.location.replace(blockId, partId);
                }
              }
              const kept: typeof blocks = [];
              if (directory.before.length) kept.push({ id, version, anchor: `seccion-importada-${index + 1}`,
                type: "rich-text", variant: "prose", data: { document: { type: "doc", content: directory.before } } });
              kept.push({ id: randomUUID(), version, anchor: "servicios", type: "areas",
                variant: "grid", data: directory.data });
              if (directory.after.length) kept.push({ id: afterId, version, anchor: "nota-directorio",
                type: "rich-text", variant: "prose", data: { document: { type: "doc", content: directory.after } } });
              return kept;
            }
            const archiveHeading = isArchive && landingArchiveHeading(nodes);
            const teamHeading = isFirm && landingTeamHeading(nodes);
            const contactSection = isContact && landingContactSection(nodes);
            if (archiveHeading || teamHeading || contactSection) {
              const locations = new Set(nodes.filter(node => node.type === "libraryImage")
                .map(node => `block:${blockId}:document.media.${object(node.attrs).usageId}`));
              for (let index = inlineUses.length - 1; index >= 0; index--) {
                if (locations.has(inlineUses[index].location)) inlineUses.splice(index, 1);
              }
              if (contactSection) return [{ id: randomUUID(), version, anchor: "canales",
                type: "contact", variant: "site", data: contactSection }];
              return [{ id: randomUUID(), version, anchor: archiveHeading ? "archive-title" : "equipo",
                type: archiveHeading ? "articles" : "team", variant: archiveHeading ? "archive" : "cards",
                data: { heading: archiveHeading || teamHeading } }];
            }
            const { items, editorial: content } = isFaqPage ? landingFaqSection(nodes) : { items: [], editorial: nodes };
            const first = content[0];
            const heading = items.length && first?.type === "heading" && Array.isArray(first.content)
              ? shortText(first.content.map(run => object(run).text ?? "").join(""), 180) : undefined;
            if (heading) content.shift();
            const id = index === 0 ? blockId : randomUUID();
            for (const node of content) {
              if (node.type !== "libraryImage") continue;
              const use = inlineUses.find((entry) => entry.location.endsWith(`.media.${object(node.attrs).usageId}`));
              if (use) use.location = use.location.replace(blockId, id);
            }
            const sectionBlocks: typeof blocks = [];
            if (content.length) sectionBlocks.push({ id, version, anchor: `seccion-importada-${index + 1}`,
              type: "rich-text", variant: "prose", data: { document: { type: "doc", content } } });
            if (items.length) sectionBlocks.push({ id: randomUUID(), version, anchor: `preguntas-${index + 1}`,
              type: "faq", variant: "accordion", data: {
                heading: heading ?? (item.locale === "en" ? "Frequently asked questions" : "Preguntas frecuentes"), items,
              } });
            return sectionBlocks;
          }));
        }
      }
      let authorId: string | undefined;
      if (kind === "ARTICLE" && sourceAuthor) {
        if (typeof selection.profile === "string" && uuid.test(selection.profile) &&
          await publishedAuthor(tx, selection.profile, item.locale)) authorId = selection.profile;
        else review.push("verificar autor publicado");
      }

      const mediaUses: ImportedMedia[] = richDocument ? inlineUses : [];
      if (sourceVideos.length) {
        const id = randomUUID();
        const items = sourceVideos.map(({ label, href, poster }, index) => {
          const media = typeof poster === "string" ? available.get(poster) : undefined;
          if (media) mediaUses.push({ mediaId: media.id, location: `block:${id}:items.${index}.posterId` });
          return { label, href, ...(media && { posterId: media.id }) };
        });
        blocks.push({
          id, version, anchor: "videos", type: "videos", variant: items.length > 1 ? "grid" : "featured",
          data: { heading: item.locale === "en" ? "Videos and interviews" : "Videos y entrevistas", items },
        });
      }
      if (sourceCover) {
        const cover = typeof selection.cover === "string" ? available.get(selection.cover) : undefined;
        if (cover) {
          hero.data.imageId = cover.id;
          mediaUses.push({ mediaId: cover.id, location: `block:${hero.id}:imageId`,
            ...(source === "bustos-landing" && kind === "ARTICLE" && { decorative: true }),
            ...(source === "bustos-landing" && kind === "PROFILE" && { altOverride: item.title }) });
        } else review.push("verificar imagen destacada");
      }
      if (source === "bustos-landing" && item.record.landingHasForm === true && ["PAGE", "PRACTICE_AREA"].includes(kind)) {
        blocks.push({
          id: randomUUID(), version, anchor: "consulta", type: "contact-form", variant: "inline",
          data: { heading: item.locale === "en" ? "Contact us" : "Cuéntenos su caso" },
        });
      }
      if (source === "bustos-landing" && kind === "PROFILE" && Array.isArray(item.record.landingProfileLinks)) {
        const links = item.record.landingProfileLinks.slice(0, 12).flatMap(value => {
          const { label: rawLabel, href } = object(value);
          const label = shortText(rawLabel, 120);
          return label && typeof href === "string" && isEditorialLink(href) ? [{ label, href }] : [];
        });
        if (links.length) blocks.push({
          id: randomUUID(), version, anchor: "canales", type: "contact", variant: "channels",
          data: { heading: item.locale === "en" ? "Contact" : "Contacto", links },
        });
      }
      const availableMedia = new Set(available.keys());
      restoreLandingBrandGrids(blocks, brands, mediaUses, availableMedia);
      if (source === "bustos-landing" && ["/", "/en"].includes(String(item.record.landingPath))) {
        restoreLandingFeaturedArticles(blocks, importedArticles, mediaUses);
      }
      const normalized = validateEditorialBlocks(kind, restoreLandingTestimonials(blocks, stories, mediaUses, availableMedia));
      let pendingRouteId: string | undefined;
      if (source === "bustos-landing" && item.record.landingPath !== undefined) {
        const path = publicationPath(item.record.landingPath, item.locale);
        if (actor.role.permissions.length) {
          const route = await tx.route.createMany({ data: { path, locale: item.locale }, skipDuplicates: true });
          if (route.count) {
            pendingRouteId = (await tx.route.findUniqueOrThrow({
              where: { locale_path: { locale: item.locale, path } }, select: { id: true },
            })).id;
          }
        }
        if (!pendingRouteId) review.push("verificar la reserva de la ruta de la landing");
      }
      const taxonomies: { taxonomyId: string }[] = [];
      if (kind === "ARTICLE") {
        const importedTerms = termsFor(item.record.categories);
        if (Array.isArray(item.record.categories) && importedTerms.length !== item.record.categories.length) review.push("verificar categorías y etiquetas");
        for (const term of importedTerms) {
          const { id } = await tx.taxonomy.upsert({
            where: { kind_locale_slug: { kind: term.kind, locale: item.locale, slug: term.slug } },
            create: { ...term, locale: item.locale }, update: {}, select: { id: true },
          });
          if (!taxonomies.some(({ taxonomyId }) => taxonomyId === id)) taxonomies.push({ taxonomyId: id });
        }
      }
      const created = await tx.content.create({
        data: { id: randomUUID(), kind, locale: item.locale, draft: { create: {
          title: item.title, schemaVersion: version, blocks: normalized as unknown as Prisma.InputJsonArray,
          metadata: { seo: seoFor(item.record.seo) },
          ...(pendingRouteId && { pendingRouteId }),
          ...(authorId && { authorId }), ...(mediaUses.length && { mediaUses: { create: mediaUses } }),
          ...(taxonomies.length && { taxonomies: { createMany: { data: taxonomies } } }),
        } } }, select: { id: true },
      });
      const { content: _body, title: _title, ...provenance } = item.record;
      await tx.contentImport.create({ data: {
        source, originId: item.id, contentId: created.id, fingerprint,
        manifest: { ...provenance, review } as Prisma.InputJsonObject,
      } });
      await recordActivity(tx, { actorId, action: "content.import.wordpress", entityType: "Content", entityId: created.id, result: "success" });
      return { id: item.id, contentId: created.id, status: "created", review };
    });
    results.set(item.id, result);
    if (source === "bustos-landing" && kind === "ARTICLE" && typeof item.record.landingPath === "string") {
      importedArticles.set(item.record.landingPath, result.contentId);
    }
  }
  return records.map(item => results.get(item.id)!);
}

async function main() {
  const [manifestFile, mapFile] = process.argv.slice(2);
  if (process.env.BUSTOS_SITE_ENV !== "staging" || !manifestFile) {
    throw new Error("La importación de borradores requiere staging y un manifiesto WXR");
  }
  const db = new PrismaClient();
  try {
    const input = JSON.parse(await readFile(manifestFile, "utf8")) as unknown;
    const map = mapFile ? JSON.parse(await readFile(mapFile, "utf8")) as unknown : {};
    const results = await importWordPress(db, input, map, process.env.BUSTOS_IMPORT_ACTOR_ID ?? "");
    process.stdout.write(JSON.stringify(results, null, 2) + "\n");
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Falló la importación");
    process.exitCode = 1;
  });
}
