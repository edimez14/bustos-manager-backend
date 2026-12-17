import type { Prisma } from "@prisma/client";
import { references } from "../content/block-media";
import type { EditorialBlock } from "../content/block-registry";
import { isEditorialLink } from "../content/editorial-link";
import { effectiveSeo, jsonObject } from "./seo-metadata";

type Severity = "suggestion" | "warning" | "error";
type Finding = { severity: Severity; location: string; target: string; action: string };
type ImageUse = { location: string; decorative: boolean; altOverride: string | null; media: { alt: string | null; status: string } };

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function inspect(value: unknown, visit: (node: Record<string, unknown>) => void) {
  if (Array.isArray(value)) {
    value.forEach((child) => inspect(child, visit));
  } else if (object(value)) {
    visit(value);
    Object.values(value).forEach((child) => inspect(child, visit));
  }
}

export function editorialReview(title: string, blocks: EditorialBlock[], metadata: Prisma.JsonValue, uses: ImageUse[]) {
  const findings: Finding[] = [];
  const add = (severity: Severity, location: string, target: string, action: string) => findings.push({ severity, location, target, action });
  const structure = blocks.filter(({ visible }) => visible !== false);
  const effective = effectiveSeo(title, structure, metadata);
  const explicit = jsonObject(jsonObject(metadata).seo);
  if (!explicit.title) add("suggestion", "Título SEO", "seo-title", "Revisa el título heredado y personalízalo si necesita más contexto.");
  if (!explicit.description) add("warning", "Descripción SEO", "seo-description", "Escribe una descripción específica que resuma el contenido.");
  if (effective.title.length > 65) add("suggestion", "Título SEO", "seo-title", "Acorta el título y coloca su información principal al comienzo.");
  if (effective.description.length > 170) add("suggestion", "Descripción SEO", "seo-description", "Acorta la descripción y conserva la información principal.");
  if (structure.filter(({ type, data }) => type === "hero" && typeof data.heading === "string" && data.heading.trim()).length !== 1) {
    add("error", "Encabezado principal", "editor-heading", "Configura un único encabezado principal descriptivo.");
  }

  const media = new Map(uses.map((use) => [use.location, use]));
  let previousHeading = 1;
  for (const block of structure) {
    const location = typeof block.data.heading === "string" && block.data.heading.trim() ? block.data.heading : `Bloque ${block.type}`;
    const target = `draft-block-${block.id}`;
    for (const ref of references(block.data)) {
      const use = media.get(`block:${block.id}:${ref.path}`);
      if (!use || use.media.status !== "READY") add("error", location, target, "Reemplaza la imagen que ya no está disponible.");
      else if (!use.decorative && !(use.altOverride ?? use.media.alt)?.trim()) {
        add("warning", location, target, "Escribe un texto alternativo que describa la imagen o márcala como decorativa.");
      }
    }
    if (block.type !== "hero" && typeof block.data.heading === "string" && block.data.heading.trim()) previousHeading = 2;
    const links = new Set<string>();
    inspect(block.data, (node) => {
      if (node.type === "heading" && object(node.attrs) && typeof node.attrs.level === "number") {
        if (node.attrs.level > previousHeading + 1) add("warning", location, target, "Inserta un encabezado del nivel anterior antes de este subtítulo.");
        previousHeading = node.attrs.level;
      }
      const href = node.href;
      if (typeof href !== "string" || links.has(href)) return;
      links.add(href);
      if (!isEditorialLink(href)) add("error", location, target, "Sustituye el destino del enlace por una ruta o URL válida.");
      if (typeof node.label === "string" && /^(?:clic aquí|aquí|ver más|click here)$/i.test(node.label.trim())) {
        add("suggestion", location, target, "Describe el destino en el texto del enlace.");
      }
    });
  }
  return findings;
}
