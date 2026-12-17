import { mkdir } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

export function mediaStorage() {
  const configured = process.env.BUSTOS_MEDIA_ROOT;
  if (configured && !isAbsolute(configured)) {
    throw new Error("Configuración inválida: BUSTOS_MEDIA_ROOT");
  }

  const root = configured ?? resolve(__dirname, "../../var/media");
  return { originals: resolve(root, "originals"), quarantine: resolve(root, "quarantine") };
}

export async function prepareMediaStorage() {
  const storage = mediaStorage();
  await Promise.all([
    mkdir(storage.originals, { recursive: true, mode: 0o700 }),
    mkdir(storage.quarantine, { recursive: true, mode: 0o700 }),
  ]);
  return storage;
}
