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
import { basename, dirname, extname, join, resolve } from 'node:path';

/** The filesystem calls commitOutput needs; injectable for tests. */
export interface OutputFs {
  copyFile(src: string, dest: string, mode: number): Promise<void>;
  unlink(p: string): Promise<void>;
}

const MAX_RENAME_ATTEMPTS = 1000;
const TEMP_PREFIX = '_shot-';

/**
 * Defence in depth (SEC-004): every file this module writes must sit in the
 * destination's own directory, which validateOutputPath already checked.
 * validateOutputPath rejecting directories is the real guard; this only
 * catches a future change that builds a name outside that directory.
 */
function assertSameDir(candidate: string, finalPath: string): void {
  if (resolve(dirname(candidate)) !== resolve(dirname(finalPath))) {
    throw new Error(`refusing to write ${candidate}: outside the directory of ${finalPath}`);
  }
}

/**
 * Temp path next to `finalPath`: `<dir>/_shot-<random><ext>`. `ext` defaults to
 * `finalPath`'s extension (Puppeteer and the Linux tools infer the image format
 * from it); pass one to force the format a backend writes.
 *
 * The name must not start with a dot: macOS `screencapture` refuses to write
 * hidden files ("cannot write file to intended destination") and exits 0.
 */
export function tempPathFor(
  finalPath: string,
  { ext = extname(finalPath), rand = () => randomBytes(6).toString('hex') }:
    { ext?: string; rand?: () => string } = {},
): string {
  const tmp = join(dirname(finalPath), TEMP_PREFIX + rand() + ext);
  assertSameDir(tmp, finalPath);
  return tmp;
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
    // A trailing separator names a directory; basename() would drop it and
    // the candidates below would land in the directory's parent.
    if (/[\\/]$/.test(finalPath)) throw new Error(`${finalPath} is not a file name`);
    for (let n = 0; n <= MAX_RENAME_ATTEMPTS; n++) {
      const candidate = n === 0 ? finalPath : join(dir, `${stem}-${n}${ext}`);
      assertSameDir(candidate, finalPath);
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

/**
 * How long after a cancelled capture the temp file is removed a second time.
 * A killed native tool, or one still finishing its write, can create the file
 * just after the first unlink.
 */
export const TEMP_DELAYED_UNLINK_MS = 3_000;

/**
 * Remove a capture's temp file; never throws. When `aborted`, remove it once
 * more after `delayMs` on an unref'd timer, so a writer that was still
 * finishing cannot leave an orphan (and the timer never holds the process open).
 */
export async function discardTemp(
  tmp: string,
  { aborted, unlink = fsPromises.unlink, delayMs = TEMP_DELAYED_UNLINK_MS }:
    { aborted: boolean; unlink?: (p: string) => Promise<void>; delayMs?: number },
): Promise<void> {
  const attempt = (): Promise<void> => unlink(tmp).catch(() => { /* already gone */ });
  await attempt();
  if (aborted) setTimeout(() => { void attempt(); }, delayMs).unref();
}
