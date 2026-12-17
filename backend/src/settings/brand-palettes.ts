export const brandPalettes = {
  marino: { background: "#FFFFFF", foreground: "#152943", action: "#17395C", onAction: "#FFFFFF" },
  grafito: { background: "#FAFAFA", foreground: "#20262D", action: "#374151", onAction: "#FFFFFF" },
} as const;

export type BrandPalette = keyof typeof brandPalettes;

export function isBrandPalette(value: unknown): value is BrandPalette {
  return typeof value === "string" && Object.hasOwn(brandPalettes, value);
}
