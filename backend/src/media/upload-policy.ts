import { BadRequestException, PayloadTooLargeException, UnsupportedMediaTypeException } from "@nestjs/common";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 25_000_000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const formats = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
} as const;

export async function validateUpload(buffer: Buffer) {
  if (buffer.length === 0) throw new BadRequestException("El archivo está vacío");
  if (buffer.length > MAX_UPLOAD_BYTES) throw new PayloadTooLargeException("El PDF supera los 20 MiB");

  if (buffer.subarray(0, 5).toString("ascii") === "%PDF-") {
    try {
      const document = await PDFDocument.load(buffer, { throwOnInvalidObject: true });
      if (!document.getPageCount()) throw new Error("PDF sin páginas");
      return "application/pdf";
    } catch {
      throw new BadRequestException("El PDF no tiene una estructura válida o está protegido");
    }
  }

  const image = sharp(buffer, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "warning" });
  const metadata = await image.metadata().catch(() => undefined);
  const format = metadata?.format;
  if (format !== "jpeg" && format !== "png" && format !== "webp") {
    throw new UnsupportedMediaTypeException("Selecciona un archivo JPEG, PNG, WebP o PDF válido");
  }
  if (buffer.length > MAX_IMAGE_BYTES) throw new PayloadTooLargeException("La imagen supera los 10 MiB");
  if (!metadata?.width || !metadata.height || (metadata.pages ?? 1) > 1) {
    throw new BadRequestException("La imagen no es válida o es animada");
  }

  try {
    await image.stats();
  } catch {
    throw new BadRequestException("No se pudo decodificar la imagen completa");
  }
  return formats[format];
}
