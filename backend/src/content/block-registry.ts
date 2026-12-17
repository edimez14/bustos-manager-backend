import { isEditorialLink } from "./editorial-link";
import { validArticleDocument } from "../posts/article-document";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BadRequestException } from "@nestjs/common";
import Ajv, { type AnySchema, type ValidateFunction } from "ajv";

type BlockRule = {
  label: string;
  variants: string[];
  position: "first" | "body";
  maxCount: number;
  data: AnySchema;
};

type BlockRegistry = {
  schemaVersion: number;
  documentLimit: number;
  blockIdPattern: string;
  anchorPattern: string;
  definitions: Record<string, BlockRule>;
  contentKinds: Record<string, { allowed: string[]; requiredFirst: string }>;
  knownAnchors: Record<string, string>;
};

// código nuevo edizon
export type FontFamilyKey =
  | "montserrat"
  | "playfair"
  | "editorial-serif"
  | "classic-serif"
  | "modern-sans"
  | "geometric-sans"
  | "humanist-sans"
  | "condensed"
  | "system"
  | "mono";

export const CMS_FONT_KEY_ENUM: FontFamilyKey[] = [
  "montserrat",
  "playfair",
  "editorial-serif",
  "classic-serif",
  "modern-sans",
  "geometric-sans",
  "humanist-sans",
  "condensed",
  "system",
  "mono",
];

export type BlockStyle = {
  background?: string;
  bgGradientEnabled?: boolean;
  bgGradientFrom?: string;
  bgGradientTo?: string;
  bgGradientAngle?: number;
  textColor?: string;
  accentColor?: string;
  align?: "left" | "center" | "right";
  spacing?: "compact" | "normal" | "spacious";
  fontFamily?: FontFamilyKey;
  fontSize?: number;
  headingSize?: number;
  buttonBg?: string;
  buttonColor?: string;
  backgroundImageId?: string;
  backgroundPosition?: string;
  backgroundFit?: "cover" | "contain";
  overlayColor?: string;
  overlayOpacity?: number;
  paddingTop?: number;
  paddingBottom?: number;
  paddingX?: number;
  maxWidthPx?: number;
  minHeightPx?: number;
  borderRadius?: number;
  borderColor?: string;
  borderWidth?: number;
  shadow?: "none" | "soft" | "strong";
  animation?: "none" | "fade-in" | "slide-up" | "slide-left" | "zoom-in" | "bounce";
  animationDurationMs?: number;
};

export type BlockElement = {
  id: string;
  type: "image" | "text" | "button" | "icon" | "carousel" | "card" | "shape" | "badge" | "video" | "divider" | "spacer" | "list" | "table" | "chart" | "frame" | "form";
  placement: "flow-top" | "flow-bottom" | "flow-left" | "flow-right" | "free";
  locked?: boolean;
  xPct?: number;
  yPct?: number;
  widthPct?: number;
  widthPx?: number;
  heightPx?: number;
  zIndex?: number;
  rotation?: number;
  opacity?: number;
  paddingPx?: number;
  borderRadius?: number;
  borderWidth?: number;
  borderStyle?: "solid" | "dashed" | "dotted";
  shadow?: "none" | "soft" | "strong" | "glow";
  animation?: "none" | "fade-in" | "slide-up" | "slide-left" | "slide-right" | "zoom-in" | "pop" | "float";
  animationDurationMs?: number;
  backdropBlur?: number;
  imageId?: string;
  // código nuevo edizon
  imageUrl?: string;
  imageFit?: "cover" | "contain";
  imagePosition?: string;
  imageZoom?: number;
  frameKind?: "circle" | "arch" | "rounded" | "pill" | "diamond" | "hexagon" | "polaroid";
  alt?: string;
  text?: string;
  title?: string;
  subtitle?: string;
  badge?: string;
  href?: string;
  openInNewTab?: boolean;
  buttonLabel?: string;
  buttonHref?: string;
  buttonBg?: string;
  buttonColor?: string;
  buttonVariant?: "solid" | "outline" | "ghost" | "glass";
  icon?: string;
  iconPosition?: "left" | "right";
  color?: string;
  bgColor?: string;
  bgGradientFrom?: string;
  bgGradientTo?: string;
  bgGradientAngle?: number;
  borderColor?: string;
  fontSize?: number;
  fontFamily?: FontFamilyKey;
  fontWeight?: "300" | "400" | "500" | "600" | "700" | "800" | "900";
  fontStyle?: "normal" | "italic";
  textTransform?: "none" | "uppercase" | "capitalize";
  letterSpacing?: number;
  lineHeight?: number;
  textDecoration?: "none" | "underline" | "line-through";
  textEffect?: "none" | "shadow" | "lift" | "hollow" | "highlight" | "neon";
  textEffectColor?: string;
  align?: "left" | "center" | "right";
  shapeKind?: "rect" | "circle" | "pill" | "ring" | "triangle" | "diamond" | "pentagon" | "hexagon" | "star" | "arrow-right" | "blob" | "line";
  sides?: number;
  dividerThickness?: number;
  videoUrl?: string;
  carousel?: Record<string, unknown>;
  listConfig?: Record<string, unknown>;
  tableConfig?: Record<string, unknown>;
  chartConfig?: Record<string, unknown>;
  formConfig?: Record<string, unknown>;
};

export type TextSlotStyle = {
  color?: string;
  bgColor?: string;
  bgGradientFrom?: string;
  bgGradientTo?: string;
  bgGradientAngle?: number;
  fontSize?: number;
  fontFamily?: FontFamilyKey;
  fontWeight?: "300" | "400" | "500" | "600" | "700" | "800" | "900";
  fontStyle?: "normal" | "italic";
  textTransform?: "none" | "uppercase" | "capitalize";
  letterSpacing?: number;
  lineHeight?: number;
  textDecoration?: "none" | "underline" | "line-through";
  textEffect?: "none" | "shadow" | "lift" | "hollow" | "highlight" | "neon";
  textEffectColor?: string;
  animation?: "none" | "fade-in" | "slide-up" | "zoom-in";
  opacity?: number;
  align?: "left" | "center" | "right";
  tx?: number;
  ty?: number;
  widthPx?: number;
  heightPx?: number;
  rotation?: number;
  zIndex?: number;
  borderRadius?: number;
  borderWidth?: number;
  borderColor?: string;
  borderStyle?: "solid" | "dashed" | "dotted";
  paddingPx?: number;
  href?: string;
  openInNewTab?: boolean;
  hidden?: boolean;
};

// código nuevo edizon
export type NativeImageOverride = {
  imageId?: string;
  tx?: number;
  ty?: number;
  widthPx?: number;
  heightPx?: number;
  rotation?: number;
  zIndex?: number;
  borderRadius?: number;
  borderWidth?: number;
  borderColor?: string;
  borderStyle?: "solid" | "dashed" | "dotted";
  opacity?: number;
  objectFit?: "cover" | "contain";
  objectPosition?: string;
  imageZoom?: number;
  animation?: "none" | "fade-in" | "slide-up" | "zoom-in" | "float";
  hidden?: boolean;
};

// código nuevo edizon
export type NativeBoxOverride = {
  tx?: number;
  ty?: number;
  widthPx?: number;
  heightPx?: number;
  rotation?: number;
  zIndex?: number;
  color?: string;
  bgColor?: string;
  bgGradientFrom?: string;
  bgGradientTo?: string;
  bgGradientAngle?: number;
  transparentBg?: boolean;
  borderRadius?: number;
  borderWidth?: number;
  borderColor?: string;
  borderStyle?: "solid" | "dashed" | "dotted" | "none";
  opacity?: number;
  paddingPx?: number;
  hidden?: boolean;
};

export type EditorialBlock = {
  id: string;
  type: string;
  variant: string;
  version: number;
  anchor?: string;
  visible?: boolean;
  sectionName?: string;
  notes?: string;
  locked?: boolean;
  style?: BlockStyle;
  // código nuevo edizon
  edits?: Record<string, string>;
  elements?: BlockElement[];
  textStyles?: Record<string, TextSlotStyle>;
  iconOverrides?: Record<string, string>;
  imageOverrides?: Record<string, NativeImageOverride>;
  boxOverrides?: Record<string, NativeBoxOverride>;
  data: Record<string, unknown>;
};

export const blockRegistry = JSON.parse(
  readFileSync(resolve(__dirname, "../../../contracts/blocks/registry.v1.json"), "utf8"),
) as BlockRegistry;

const validator = new Ajv({ allErrors: false });
validator.addFormat("editorial-link", isEditorialLink);
const shape = validator.compile<EditorialBlock>({
  type: "object",
  required: ["id", "type", "variant", "version", "data"],
  additionalProperties: false,
  properties: {
    id: { type: "string", pattern: blockRegistry.blockIdPattern },
    type: { type: "string", minLength: 1 },
    variant: { type: "string", minLength: 1 },
    version: { type: "integer", const: blockRegistry.schemaVersion },
    anchor: { type: "string", pattern: blockRegistry.anchorPattern },
    visible: { type: "boolean" },
    sectionName: { type: "string", maxLength: 80 },
    notes: { type: "string", maxLength: 2000 },
    locked: { type: "boolean" },
    // código nuevo edizon
    style: {
      type: "object",
      additionalProperties: false,
      properties: {
        background: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
        bgGradientEnabled: { type: "boolean" },
        bgGradientFrom: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
        bgGradientTo: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
        bgGradientAngle: { type: "number", minimum: 0, maximum: 360 },
        textColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
        accentColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
        align: { type: "string", enum: ["left", "center", "right"] },
        spacing: { type: "string", enum: ["compact", "normal", "spacious"] },
        fontFamily: { type: "string", enum: CMS_FONT_KEY_ENUM },
        fontSize: { type: "number", minimum: 12, maximum: 32 },
        headingSize: { type: "number", minimum: 20, maximum: 80 },
        buttonBg: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
        buttonColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
        backgroundImageId: { type: "string", pattern: "^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$" },
        backgroundPosition: { type: "string", maxLength: 40 },
        backgroundFit: { type: "string", enum: ["cover", "contain"] },
        overlayColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
        overlayOpacity: { type: "number", minimum: 0, maximum: 90 },
        paddingTop: { type: "number", minimum: 0, maximum: 200 },
        paddingBottom: { type: "number", minimum: 0, maximum: 200 },
        paddingX: { type: "number", minimum: 0, maximum: 160 },
        maxWidthPx: { type: "number", minimum: 480, maximum: 1920 },
        minHeightPx: { type: "number", minimum: 0, maximum: 1600 },
        borderRadius: { type: "number", minimum: 0, maximum: 40 },
        borderColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
        borderWidth: { type: "number", minimum: 0, maximum: 12 },
        shadow: { type: "string", enum: ["none", "soft", "strong"] },
        animation: { type: "string", enum: ["none", "fade-in", "slide-up", "slide-left", "zoom-in", "bounce"] },
        animationDurationMs: { type: "number", minimum: 200, maximum: 3000 },
      },
    },
    // código nuevo edizon
    edits: {
      type: "object",
      maxProperties: 80,
      additionalProperties: { type: "string", maxLength: 2000 },
    },
    // código nuevo edizon
    elements: {
      type: "array",
      maxItems: 60,
      items: {
        type: "object",
        required: ["id", "type", "placement"],
        additionalProperties: false,
        properties: {
          id: { type: "string", pattern: "^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$" },
          type: { type: "string", enum: ["image", "text", "button", "icon", "carousel", "card", "shape", "badge", "video", "divider", "spacer", "list", "table", "chart", "frame", "form"] },
          placement: { type: "string", enum: ["flow-top", "flow-bottom", "flow-left", "flow-right", "free"] },
          locked: { type: "boolean" },
          xPct: { type: "number", minimum: 0, maximum: 100 },
          yPct: { type: "number", minimum: 0, maximum: 100 },
          widthPct: { type: "number", minimum: 5, maximum: 100 },
          widthPx: { type: "number", minimum: 24, maximum: 1400 },
          // código nuevo edizon
          heightPx: { type: "number", minimum: 2, maximum: 1200 },
          zIndex: { type: "integer", minimum: 0, maximum: 30 },
          rotation: { type: "number", minimum: -180, maximum: 180 },
          opacity: { type: "number", minimum: 0, maximum: 100 },
          paddingPx: { type: "number", minimum: 0, maximum: 80 },
          borderRadius: { type: "number", minimum: 0, maximum: 999 },
          borderWidth: { type: "number", minimum: 0, maximum: 12 },
          borderStyle: { type: "string", enum: ["solid", "dashed", "dotted"] },
          shadow: { type: "string", enum: ["none", "soft", "strong", "glow"] },
          animation: { type: "string", enum: ["none", "fade-in", "slide-up", "slide-left", "slide-right", "zoom-in", "pop", "float"] },
          animationDurationMs: { type: "number", minimum: 200, maximum: 3000 },
          backdropBlur: { type: "number", minimum: 0, maximum: 24 },
          imageId: { type: "string", pattern: "^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$" },
          // código nuevo edizon
          imageUrl: { type: "string", maxLength: 1800, format: "editorial-link" },
          imageFit: { type: "string", enum: ["cover", "contain"] },
          imagePosition: { type: "string", maxLength: 40 },
          imageZoom: { type: "number", minimum: 100, maximum: 250 },
          frameKind: { type: "string", enum: ["circle", "arch", "rounded", "pill", "diamond", "hexagon", "polaroid"] },
          alt: { type: "string", maxLength: 250 },
          text: { type: "string", maxLength: 2000 },
          title: { type: "string", maxLength: 200 },
          subtitle: { type: "string", maxLength: 200 },
          badge: { type: "string", maxLength: 80 },
          href: { type: "string", maxLength: 1800, format: "editorial-link" },
          openInNewTab: { type: "boolean" },
          buttonLabel: { type: "string", maxLength: 120 },
          buttonHref: { type: "string", maxLength: 1800, format: "editorial-link" },
          buttonBg: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          buttonColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          buttonVariant: { type: "string", enum: ["solid", "outline", "ghost", "glass"] },
          icon: { type: "string", maxLength: 40 },
          iconPosition: { type: "string", enum: ["left", "right"] },
          color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          bgColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          bgGradientFrom: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          bgGradientTo: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          bgGradientAngle: { type: "number", minimum: 0, maximum: 360 },
          borderColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          fontSize: { type: "number", minimum: 10, maximum: 120 },
          fontFamily: { type: "string", enum: CMS_FONT_KEY_ENUM },
          fontWeight: { type: "string", enum: ["300", "400", "500", "600", "700", "800", "900"] },
          fontStyle: { type: "string", enum: ["normal", "italic"] },
          textTransform: { type: "string", enum: ["none", "uppercase", "capitalize"] },
          letterSpacing: { type: "number", minimum: -2, maximum: 16 },
          lineHeight: { type: "number", minimum: 0.9, maximum: 2.5 },
          textDecoration: { type: "string", enum: ["none", "underline", "line-through"] },
          textEffect: { type: "string", enum: ["none", "shadow", "lift", "hollow", "highlight", "neon"] },
          textEffectColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          align: { type: "string", enum: ["left", "center", "right"] },
          shapeKind: { type: "string", enum: ["rect", "circle", "pill", "ring", "triangle", "diamond", "pentagon", "hexagon", "star", "arrow-right", "blob", "line"] },
          sides: { type: "integer", minimum: 3, maximum: 12 },
          dividerThickness: { type: "number", minimum: 1, maximum: 16 },
          videoUrl: { type: "string", maxLength: 1800, format: "editorial-link" },
          carousel: {
            type: "object",
            additionalProperties: false,
            properties: {
              style: { type: "string", enum: ["cards", "images", "text-ticker", "split", "testimonials", "marquee", "coverflow"] },
              slidesPerView: { type: "integer", minimum: 1, maximum: 5 },
              mobileSlidesPerView: { type: "integer", minimum: 1, maximum: 2 },
              transition: { type: "string", enum: ["slide", "fade", "scale", "vertical", "marquee"] },
              autoplay: { type: "boolean" },
              draggable: { type: "boolean" },
              pauseOnHover: { type: "boolean" },
              loop: { type: "boolean" },
              showPause: { type: "boolean" },
              direction: { type: "string", enum: ["ltr", "rtl"] },
              intervalMs: { type: "integer", minimum: 1000, maximum: 20000 },
              showArrows: { type: "boolean" },
              arrowsPosition: { type: "string", enum: ["sides", "top-right", "bottom"] },
              showDots: { type: "boolean" },
              dotsStyle: { type: "string", enum: ["dots", "bars", "numbers", "progress"] },
              imageLayout: { type: "string", enum: ["top", "left", "right", "background"] },
              contentAlign: { type: "string", enum: ["left", "center", "right"] },
              heightPx: { type: "integer", minimum: 100, maximum: 860 },
              gapPx: { type: "integer", minimum: 0, maximum: 48 },
              borderRadius: { type: "integer", minimum: 0, maximum: 40 },
              shadow: { type: "string", enum: ["none", "soft", "strong"] },
              overlayOpacity: { type: "integer", minimum: 0, maximum: 90 },
              titleSizePx: { type: "integer", minimum: 14, maximum: 72 },
              textSizePx: { type: "integer", minimum: 12, maximum: 32 },
              fontFamily: { type: "string", enum: CMS_FONT_KEY_ENUM },
              arrowBg: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              arrowColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              dotColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              dotActiveColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              slides: {
                type: "array",
                minItems: 1,
                maxItems: 30,
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    title: { type: "string", maxLength: 180 },
                    subtitle: { type: "string", maxLength: 180 },
                    text: { type: "string", maxLength: 1500 },
                    badge: { type: "string", maxLength: 80 },
                    icon: { type: "string", maxLength: 40 },
                    rating: { type: "integer", minimum: 1, maximum: 5 },
                    imageId: { type: "string", pattern: "^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$" },
                    imageFit: { type: "string", enum: ["cover", "contain"] },
                    imagePosition: { type: "string", maxLength: 30 },
                    buttonLabel: { type: "string", maxLength: 120 },
                    buttonHref: { type: "string", maxLength: 1800, "format": "editorial-link" },
                    openInNewTab: { type: "boolean" },
                    buttonVariant: { type: "string", enum: ["solid", "outline", "ghost"] },
                    buttonBg: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
                    buttonColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
                    cardBg: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
                    cardText: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
                    borderColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
                    accentColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
                    overlayColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
                  },
                },
              },
            },
          },
          // código nuevo edizon
          listConfig: {
            type: "object",
            additionalProperties: false,
            properties: {
              style: { type: "string", enum: ["icons", "checks", "numbered", "pills", "cards", "timeline", "bullets"] },
              layout: { type: "string", enum: ["vertical", "horizontal", "grid-2", "grid-3"] },
              gapPx: { type: "integer", minimum: 0, maximum: 48 },
              iconSize: { type: "integer", minimum: 12, maximum: 44 },
              iconColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              iconBg: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              iconShape: { type: "string", enum: ["none", "circle", "rounded"] },
              itemBg: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              itemBorderColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              itemRadius: { type: "integer", minimum: 0, maximum: 32 },
              dividers: { type: "boolean" },
              fontSize: { type: "number", minimum: 12, maximum: 36 },
              fontFamily: { type: "string", enum: CMS_FONT_KEY_ENUM },
              textColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              align: { type: "string", enum: ["left", "center", "right"] },
              items: {
                type: "array",
                minItems: 1,
                maxItems: 30,
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["text"],
                  properties: {
                    id: { type: "string", maxLength: 60 },
                    text: { type: "string", minLength: 1, maxLength: 400 },
                    description: { type: "string", maxLength: 600 },
                    icon: { type: "string", maxLength: 40 },
                    badge: { type: "string", maxLength: 60 },
                    href: { type: "string", maxLength: 1800, format: "editorial-link" },
                    iconColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
                    textColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
                  },
                },
              },
            },
          },
          // código nuevo edizon
          tableConfig: {
            type: "object",
            additionalProperties: false,
            properties: {
              headers: { type: "array", minItems: 1, maxItems: 12, items: { type: "string", maxLength: 140 } },
              rows: {
                type: "array",
                maxItems: 30,
                items: { type: "array", maxItems: 12, items: { type: "string", maxLength: 400 } },
              },
              headerBg: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              headerColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              stripeBg: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              borderColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              borderRadius: { type: "integer", minimum: 0, maximum: 32 },
            },
          },
          chartConfig: {
            type: "object",
            additionalProperties: false,
            properties: {
              chartType: { type: "string", enum: ["bar", "horizontal-bar", "line", "donut", "kpi"] },
              title: { type: "string", maxLength: 160 },
              showValues: { type: "boolean" },
              showLegend: { type: "boolean" },
              accentColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              items: {
                type: "array",
                minItems: 1,
                maxItems: 20,
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["label", "value"],
                  properties: {
                    label: { type: "string", minLength: 1, maxLength: 80 },
                    value: { type: "number" },
                    color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
                  },
                },
              },
            },
          },
          formConfig: {
            type: "object",
            additionalProperties: false,
            properties: {
              title: { type: "string", maxLength: 160 },
              submitLabel: { type: "string", maxLength: 80 },
              buttonBg: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              buttonColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
              recipientEmail: { type: "string", maxLength: 180 },
              whatsappNumber: { type: "string", maxLength: 40 },
              fields: {
                type: "array",
                minItems: 1,
                maxItems: 12,
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["id", "label", "type"],
                  properties: {
                    id: { type: "string", maxLength: 60 },
                    label: { type: "string", minLength: 1, maxLength: 100 },
                    type: { type: "string", enum: ["text", "email", "tel", "textarea", "select"] },
                    placeholder: { type: "string", maxLength: 140 },
                    required: { type: "boolean" },
                    options: { type: "array", maxItems: 20, items: { type: "string", maxLength: 80 } },
                  },
                },
              },
            },
          },
        },
      },
    },
    // código nuevo edizon
    iconOverrides: {
      type: "object",
      maxProperties: 50,
      additionalProperties: { type: "string", maxLength: 40 },
    },
    // código nuevo edizon
    imageOverrides: {
      type: "object",
      maxProperties: 30,
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        properties: {
          imageId: { type: "string", pattern: "^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$" },
          tx: { type: "number", minimum: -1600, maximum: 1600 },
          ty: { type: "number", minimum: -1600, maximum: 1600 },
          widthPx: { type: "number", minimum: 32, maximum: 1600 },
          heightPx: { type: "number", minimum: 32, maximum: 1400 },
          rotation: { type: "number", minimum: -180, maximum: 180 },
          zIndex: { type: "integer", minimum: 0, maximum: 30 },
          borderRadius: { type: "number", minimum: 0, maximum: 999 },
          borderWidth: { type: "number", minimum: 0, maximum: 12 },
          borderColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          borderStyle: { type: "string", enum: ["solid", "dashed", "dotted"] },
          opacity: { type: "number", minimum: 0, maximum: 100 },
          objectFit: { type: "string", enum: ["cover", "contain"] },
          objectPosition: { type: "string", maxLength: 40 },
          imageZoom: { type: "number", minimum: 100, maximum: 250 },
          animation: { type: "string", enum: ["none", "fade-in", "slide-up", "zoom-in", "float"] },
          hidden: { type: "boolean" },
        },
      },
    },
    // código nuevo edizon
    boxOverrides: {
      type: "object",
      maxProperties: 80,
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        properties: {
          tx: { type: "number", minimum: -1600, maximum: 1600 },
          ty: { type: "number", minimum: -1600, maximum: 1600 },
          widthPx: { type: "number", minimum: 8, maximum: 2200 },
          heightPx: { type: "number", minimum: 8, maximum: 2200 },
          rotation: { type: "number", minimum: -360, maximum: 360 },
          zIndex: { type: "integer", minimum: 0, maximum: 60 },
          color: { type: "string", maxLength: 40 },
          bgColor: { type: "string", maxLength: 40 },
          bgGradientFrom: { type: "string", maxLength: 40 },
          bgGradientTo: { type: "string", maxLength: 40 },
          bgGradientAngle: { type: "number", minimum: 0, maximum: 360 },
          transparentBg: { type: "boolean" },
          borderRadius: { type: "number", minimum: 0, maximum: 240 },
          borderWidth: { type: "number", minimum: 0, maximum: 24 },
          borderColor: { type: "string", maxLength: 40 },
          borderStyle: { type: "string", enum: ["solid", "dashed", "dotted", "none"] },
          opacity: { type: "number", minimum: 0, maximum: 100 },
          paddingPx: { type: "number", minimum: 0, maximum: 160 },
          hidden: { type: "boolean" },
        },
      },
    },
    // código nuevo edizon
    textStyles: {
      type: "object",
      maxProperties: 80,
      additionalProperties: {
        type: "object",
        additionalProperties: false,
        properties: {
          color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          bgColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          bgGradientFrom: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          bgGradientTo: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          bgGradientAngle: { type: "number", minimum: 0, maximum: 360 },
          fontSize: { type: "number", minimum: 10, maximum: 120 },
          fontFamily: { type: "string", enum: CMS_FONT_KEY_ENUM },
          fontWeight: { type: "string", enum: ["300", "400", "500", "600", "700", "800", "900"] },
          fontStyle: { type: "string", enum: ["normal", "italic"] },
          textTransform: { type: "string", enum: ["none", "uppercase", "capitalize"] },
          letterSpacing: { type: "number", minimum: -2, maximum: 16 },
          lineHeight: { type: "number", minimum: 0.9, maximum: 2.5 },
          textDecoration: { type: "string", enum: ["none", "underline", "line-through"] },
          textEffect: { type: "string", enum: ["none", "shadow", "lift", "hollow", "highlight", "neon"] },
          textEffectColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          animation: { type: "string", enum: ["none", "fade-in", "slide-up", "zoom-in"] },
          opacity: { type: "number", minimum: 0, maximum: 100 },
          align: { type: "string", enum: ["left", "center", "right"] },
          tx: { type: "number", minimum: -1600, maximum: 1600 },
          ty: { type: "number", minimum: -1600, maximum: 1600 },
          widthPx: { type: "number", minimum: 32, maximum: 1600 },
          heightPx: { type: "number", minimum: 20, maximum: 1200 },
          rotation: { type: "number", minimum: -180, maximum: 180 },
          zIndex: { type: "integer", minimum: 0, maximum: 30 },
          borderRadius: { type: "number", minimum: 0, maximum: 999 },
          borderWidth: { type: "number", minimum: 0, maximum: 12 },
          borderColor: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
          borderStyle: { type: "string", enum: ["solid", "dashed", "dotted"] },
          paddingPx: { type: "number", minimum: 0, maximum: 80 },
          href: { type: "string", maxLength: 1800, format: "editorial-link" },
          openInNewTab: { type: "boolean" },
          hidden: { type: "boolean" },
        },
      },
    },
    data: { type: "object" },
  },
});
const fields = new Map<string, ValidateFunction>(
  Object.entries(blockRegistry.definitions).map(([type, rule]) => [type, validator.compile(rule.data)]),
);

function reject(index: number, reason: string): never {
  throw new BadRequestException({ message: `Bloque ${index + 1}: ${reason}`, blockIndex: index });
}

export function validateEditorialBlocks(kind: string, input: unknown): EditorialBlock[] {
  const template = Object.hasOwn(blockRegistry.contentKinds, kind) ? blockRegistry.contentKinds[kind] : undefined;
  if (!Array.isArray(input) || !template || !input.length || input.length > blockRegistry.documentLimit) {
    throw new BadRequestException("Introduce una lista de bloques válida para este tipo de contenido");
  }

  const ids = new Set<string>();
  const anchors = new Set<string>();
  const counts = new Map<string, number>();
  return input.map((block, index): EditorialBlock => {
    if (!shape(block)) return reject(index, "estructura inválida");
    if (!template.allowed.includes(block.type)) return reject(index, "tipo no permitido en este contenido");
    const rule = blockRegistry.definitions[block.type];
    if (!rule.variants.includes(block.variant)) return reject(index, "variante no permitida");
    if ((index === 0 && block.type !== template.requiredFirst) || (rule.position === "first" && index !== 0)) {
      return reject(index, "posición no permitida");
    }
    if (rule.position === "first" && block.visible === false) return reject(index, "el encabezado no puede ocultarse");
    if (ids.has(block.id)) return reject(index, "identificador repetido");
    ids.add(block.id);
    const count = (counts.get(block.type) ?? 0) + 1;
    if (count > rule.maxCount) return reject(index, "límite de instancias superado");
    counts.set(block.type, count);
    if (block.anchor) {
      const reservedFor = Object.hasOwn(blockRegistry.knownAnchors, block.anchor)
        ? blockRegistry.knownAnchors[block.anchor] : undefined;
      if (anchors.has(block.anchor) || (reservedFor && reservedFor !== block.type)) {
        return reject(index, "ancla repetida o reservada");
      }
      anchors.add(block.anchor);
    }
    if (!fields.get(block.type)?.(block.data)) return reject(index, "campos no permitidos o incompletos");
    if (block.type === "rich-text" && block.data.document !== undefined && !validArticleDocument(block.data.document)) {
      return reject(index, "el documento contiene formato no permitido");
    }
    return block;
  });
}

export function visibleEditorialBlocks(blocks: EditorialBlock[]) {
  return blocks.filter(({ visible }) => visible !== false);
}
