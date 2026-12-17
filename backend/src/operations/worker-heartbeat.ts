import { mkdir, open, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { mediaStorage } from "../media/media-storage";

function heartbeatPath() {
  return join(dirname(mediaStorage().originals), ".publication-worker");
}

export async function markPublicationWorker() {
  const path = heartbeatPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const file = await open(path, "a", 0o600);
  try {
    const now = new Date();
    await file.utimes(now, now);
  } finally {
    await file.close();
  }
}

export async function publicationWorkerAge(now: Date) {
  try {
    const { mtimeMs } = await stat(heartbeatPath());
    return mtimeMs <= now.getTime() ? Math.floor((now.getTime() - mtimeMs) / 1000) : 0;
  } catch {
    return null;
  }
}
