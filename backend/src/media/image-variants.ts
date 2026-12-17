import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { MAX_IMAGE_PIXELS } from "./upload-policy";

const steps = [480, 960, 1440];

export async function createImageVariants(buffer: Buffer, directory: string, originalKey: string) {
  const source = sharp(buffer, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "warning" });
  const metadata = await source.metadata();
  if (!metadata.width || !metadata.height) throw new Error("La imagen no tiene dimensiones");
  const rotated = (metadata.orientation ?? 1) >= 5 && (metadata.orientation ?? 1) <= 8;
  const width = rotated ? metadata.height : metadata.width;
  const height = rotated ? metadata.width : metadata.height;
  const targets = new Set(steps.map((step) => Math.min(step, width)));
  const variants = [];

  for (const target of targets) {
    const { data, info } = await source.clone().autoOrient()
      .resize({ width: target, withoutEnlargement: true })
      .webp({ quality: 82 }).toBuffer({ resolveWithObject: true });
    const name = `w${info.width}`;
    const storageKey = `${originalKey}-${name}.webp`;
    await writeFile(join(directory, storageKey), data, { flag: "wx", mode: 0o600 });
    variants.push({ name, storageKey, width: info.width, height: info.height, sizeBytes: info.size });
  }

  return { width, height, variants };
}
