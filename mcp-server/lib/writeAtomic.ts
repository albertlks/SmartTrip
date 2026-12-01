import { randomBytes } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";

/**
 * Writes text to a file so a reader sees either the old content or the new, never a mix: the text goes to a uniquely
 * named temporary file in the same folder, which is then renamed over the target (atomic on one filesystem). Two
 * writes at once each get their own temporary file, and the last rename wins.
 */
export async function writeFileAtomic(file: string, text: string): Promise<void> {
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, text);
    await rename(temp, file);
  } catch (err) {
    await rm(temp, { force: true }).catch(() => {});
    throw err;
  }
}
