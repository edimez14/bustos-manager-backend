import { isEditorialLink } from "../content/editorial-link";

const inline = ["text", "hardBreak"];
const blocks = ["paragraph", "heading", "blockquote", "bulletList", "orderedList"];
// código nuevo edizon
const children: Record<string, string[]> = {
  doc: [...blocks, "callout", "table", "libraryImage", "horizontalRule", "youtubeVideo"],
  callout: ["paragraph", "bulletList", "orderedList"],
  table: ["tableRow"],
  tableRow: ["tableCell", "tableHeader"],
  tableCell: ["paragraph"],
  tableHeader: ["paragraph"],
  paragraph: inline,
  heading: inline,
  blockquote: blocks,
  bulletList: ["listItem"],
  orderedList: ["listItem"],
  listItem: blocks,
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function keys(value: Record<string, unknown>, allowed: string[]) {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function validMark(mark: unknown) {
  if (!record(mark)) return false;
  // código nuevo edizon
  if (mark.type === "bold" || mark.type === "italic" || mark.type === "underline" || mark.type === "strike") return keys(mark, ["type"]);
  if (mark.type === "textColor") {
    const attrs = mark.attrs;
    return keys(mark, ["type", "attrs"]) && record(attrs) && keys(attrs, ["color"]) &&
      typeof attrs.color === "string" && /^#[0-9a-fA-F]{6}$/.test(attrs.color);
  }
  const attrs = mark.attrs;
  return mark.type === "link" && keys(mark, ["type", "attrs"]) && record(attrs) &&
    keys(attrs, ["href", "target", "rel", "class", "title"]) &&
    typeof attrs.href === "string" && attrs.href.length <= 1800 && isEditorialLink(attrs.href) &&
    (attrs.target === undefined || attrs.target === null) && (attrs.rel === undefined || attrs.rel === null) &&
    (attrs.class === undefined || attrs.class === null) && (attrs.title === undefined || attrs.title === null);
}

export function validArticleDocument(value: unknown): boolean {
  let remaining = 1500;
  let characters = 30000;
  let videos = 0;
  const images = new Set<string>();

  function visit(node: unknown, allowed: string[], depth: number): boolean {
    if (!record(node) || typeof node.type !== "string" || !allowed.includes(node.type) || depth > 12 || --remaining < 0) return false;
    const type = node.type;
    if (type === "text") {
      if (!keys(node, ["type", "text", "marks"]) || typeof node.text !== "string" || !node.text.length) return false;
      characters -= node.text.length;
      return characters >= 0 && (node.marks === undefined || (Array.isArray(node.marks) && node.marks.length <= 3 &&
        node.marks.every(validMark)));
    }
    if (type === "hardBreak") return keys(node, ["type"]);
    // código nuevo edizon
    if (type === "horizontalRule") return keys(node, ["type"]);
    const attrs = node.attrs;
    if (type === "youtubeVideo") {
      if (!keys(node, ["type", "attrs"]) || !record(attrs) || !keys(attrs, ["videoId", "title"])) return false;
      if (typeof attrs.videoId !== "string" || !/^[A-Za-z0-9_-]{11}$/.test(attrs.videoId)) return false;
      if (attrs.title !== undefined && attrs.title !== null && (typeof attrs.title !== "string" || attrs.title.length > 160)) return false;
      return ++videos <= 10;
    }
    if (type === "libraryImage") {
      const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
      // código nuevo edizon
      if (!keys(node, ["type", "attrs"]) || !record(attrs) ||
        !keys(attrs, ["imageId", "usageId", "widthPct", "heightPx", "align", "fit", "radius", "caption"]) ||
        typeof attrs.imageId !== "string" || !uuid.test(attrs.imageId) || typeof attrs.usageId !== "string" ||
        !uuid.test(attrs.usageId) || images.has(attrs.usageId) || images.size >= 30) return false;
      if (attrs.widthPct !== undefined && attrs.widthPct !== null &&
        (typeof attrs.widthPct !== "number" || !Number.isSafeInteger(attrs.widthPct) || attrs.widthPct < 20 || attrs.widthPct > 100)) return false;
      if (attrs.heightPx !== undefined && attrs.heightPx !== null &&
        (typeof attrs.heightPx !== "number" || !Number.isSafeInteger(attrs.heightPx) || attrs.heightPx < 120 || attrs.heightPx > 900)) return false;
      if (attrs.align !== undefined && attrs.align !== null &&
        (typeof attrs.align !== "string" || !["left", "center", "right", "full", "float-left", "float-right"].includes(attrs.align))) return false;
      if (attrs.fit !== undefined && attrs.fit !== null &&
        (typeof attrs.fit !== "string" || !["cover", "contain"].includes(attrs.fit))) return false;
      if (attrs.radius !== undefined && attrs.radius !== null &&
        (typeof attrs.radius !== "number" || !Number.isSafeInteger(attrs.radius) || attrs.radius < 0 || attrs.radius > 32)) return false;
      if (attrs.caption !== undefined && attrs.caption !== null &&
        (typeof attrs.caption !== "string" || attrs.caption.length > 240)) return false;
      images.add(attrs.usageId);
      return true;
    }
    if (!keys(node, ["type", "content", "attrs"])) return false;
    if (type === "heading") {
      // código nuevo edizon
      if (!record(attrs) || !keys(attrs, ["level", "textAlign"]) ||
        (attrs.level !== 2 && attrs.level !== 3 && attrs.level !== 4) ||
        (attrs.textAlign !== undefined && attrs.textAlign !== null &&
          (typeof attrs.textAlign !== "string" || !["left", "center", "right", "justify"].includes(attrs.textAlign)))) return false;
    } else if (type === "paragraph") {
      // código nuevo edizon
      if (attrs !== undefined && (!record(attrs) || !keys(attrs, ["textAlign"]) ||
        (attrs.textAlign !== undefined && attrs.textAlign !== null &&
          (typeof attrs.textAlign !== "string" || !["left", "center", "right", "justify"].includes(attrs.textAlign))))) return false;
    } else if (type === "callout") {
      // código nuevo edizon
      if (attrs !== undefined && (!record(attrs) || !keys(attrs, ["tone"]) ||
        (attrs.tone !== undefined && attrs.tone !== null &&
          (typeof attrs.tone !== "string" || !["gold", "burgundy", "neutral"].includes(attrs.tone))))) return false;
    } else if (type === "orderedList") {
      if (attrs !== undefined && (!record(attrs) || !keys(attrs, ["start", "type"]) ||
        (attrs.type !== undefined && attrs.type !== null) || typeof attrs.start !== "number" ||
        !Number.isSafeInteger(attrs.start) || attrs.start < 1 || attrs.start > 100000)) return false;
    } else if (type === "tableCell" || type === "tableHeader") {
      if (attrs !== undefined && (!record(attrs) || !keys(attrs, ["colspan", "rowspan", "colwidth", "align"]) ||
        (attrs.colspan ?? 1) !== 1 || (attrs.rowspan ?? 1) !== 1 || (attrs.colwidth ?? null) !== null || (attrs.align ?? null) !== null)) return false;
    } else if (attrs !== undefined) return false;
    const items = node.content;
    if (items === undefined) return type === "paragraph" || type === "heading";
    if (!Array.isArray(items) || items.length > remaining ||
      (!items.length && type !== "paragraph" && type !== "heading")) return false;
    if (type === "table" && (items.length > 20 || items.some((row) => !record(row) || !Array.isArray(row.content) ||
      !record(items[0]) || !Array.isArray(items[0].content) || row.content.length !== items[0].content.length))) return false;
    if (type === "tableRow" && items.length > 8) return false;
    if (type === "listItem" && (!record(items[0]) || items[0].type !== "paragraph")) return false;
    return items.every((child) => visit(child, children[type], depth + 1));
  }

  return visit(value, ["doc"], 0);
}
