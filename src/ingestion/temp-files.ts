import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Raw uploads live in one directory under the OS temp dir until their Ingestion job ends,
// so Flush can drop every pending file at once.

export async function writeTempFile(tempDir: string, bytes: Uint8Array): Promise<string> {
  await mkdir(tempDir, { recursive: true });
  // A random name, not the Document ID: two concurrent uploads of the same bytes must not clash.
  const path = join(tempDir, randomUUID());
  await writeFile(path, bytes);
  return path;
}

export async function deleteTempFile(path: string): Promise<void> {
  await rm(path, { force: true });
}

export async function deleteAllTempFiles(tempDir: string): Promise<void> {
  const names = await readdir(tempDir).catch(() => []);
  await Promise.all(names.map((name) => rm(join(tempDir, name), { force: true, recursive: true })));
}
