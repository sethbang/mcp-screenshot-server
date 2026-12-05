// ============================================================================
// Capture-to-temp and exclusive commit (D6)
//
// Backends never write to the final name. They write a temp file in the same
// (already validated) directory, and commitOutput() copies it to the first free
// name with COPYFILE_EXCL, so an existing file is never overwritten.
// ============================================================================

import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';

/** The filesystem calls commitOutput needs; injectable for tests. */
export interface OutputFs {
  copyFile(src: string, dest: string, mode: number): Promise<void>;
  unlink(p: string): Promise<void>;
}

const MAX_RENAME_ATTEMPTS = 1000;
const TEMP_PREFIX = '_shot-';

/**
 * Temp path next to `finalPath`, keeping its extension (Puppeteer and the native
 * tools infer the image format from it): `<dir>/_shot-<random><ext>`.
 *
 * The name must not start with a dot: macOS `screencapture` refuses to write
 * hidden files ("cannot write file to intended destination") and exits 0.
 */
export function tempPathFor(
  finalPath: string,
  rand: () => string = () => randomBytes(6).toString('hex'),
): string {
  return join(dirname(finalPath), TEMP_PREFIX + rand() + extname(finalPath));
}

/**
 * Copy `tmp` to `finalPath`, or to `name-1.ext` … `name-1000.ext` if taken.
 * COPYFILE_EXCL makes the claim atomic: it fails with EEXIST if the destination
 * exists, and does not follow a symlink there. Any other error is rethrown.
 * `tmp` is always removed afterwards.
 */
export async function commitOutput(
  tmp: string,
  finalPath: string,
  fs: OutputFs = fsPromises,
): Promise<{ path: string; renamed: boolean }> {
  const dir = dirname(finalPath);
  const ext = extname(finalPath);
  const stem = basename(finalPath, ext);
  try {
    for (let n = 0; n <= MAX_RENAME_ATTEMPTS; n++) {
      const candidate = n === 0 ? finalPath : join(dir, `${stem}-${n}${ext}`);
      try {
        await fs.copyFile(tmp, candidate, constants.COPYFILE_EXCL);
        return { path: candidate, renamed: n > 0 };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
    throw new Error(`no free file name after ${MAX_RENAME_ATTEMPTS} attempts`);
  } finally {
    await fs.unlink(tmp).catch(() => { /* already gone */ });
  }
}
