import { describe, it, expect } from 'vitest';
import { constants } from 'node:fs';
import { basename } from 'node:path';
import { commitOutput, tempPathFor, type OutputFs } from '../../src/utils/output-file.js';
import { mimeTypeForPath } from '../../src/utils/helpers.js';

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

/**
 * In-memory OutputFs. copyFile checks and claims the destination synchronously
 * (no await in between), mirroring O_EXCL's atomic create.
 */
function fakeFs(existing: string[] = []) {
  const files = new Set<string>(existing);
  const calls = { copy: [] as Array<[string, string, number]>, unlink: [] as string[] };
  let copyError: ((dest: string) => NodeJS.ErrnoException | undefined) | undefined;
  const fs: OutputFs = {
    async copyFile(src, dest, mode) {
      calls.copy.push([src, dest, mode]);
      const forced = copyError?.(dest);
      if (forced) throw forced;
      if (mode & constants.COPYFILE_EXCL && files.has(dest)) throw errno('EEXIST');
      files.add(dest);
      await Promise.resolve(); // yield so concurrent commits interleave
    },
    async unlink(p) {
      calls.unlink.push(p);
      files.delete(p);
    },
  };
  return {
    fs,
    files,
    calls,
    failCopy(fn: (dest: string) => NodeJS.ErrnoException | undefined) { copyError = fn; },
  };
}

describe('commitOutput', () => {
  it('commits to the requested path when free', async () => {
    const f = fakeFs(['/d/_shot-ab.png']);
    const result = await commitOutput('/d/_shot-ab.png', '/d/a.png', f.fs);
    expect(result).toEqual({ path: '/d/a.png', renamed: false });
    expect(f.calls.copy[0]).toEqual(['/d/_shot-ab.png', '/d/a.png', constants.COPYFILE_EXCL]);
    expect(f.calls.unlink).toEqual(['/d/_shot-ab.png']);
    expect(f.files.has('/d/a.png')).toBe(true);
  });

  it('steps to a-1.png, a-2.png on EEXIST', async () => {
    const f = fakeFs(['/d/a.png', '/d/a-1.png']);
    const result = await commitOutput('/d/_shot-ab.png', '/d/a.png', f.fs);
    expect(result).toEqual({ path: '/d/a-2.png', renamed: true });
    expect(f.calls.copy.map(c => c[1])).toEqual(['/d/a.png', '/d/a-1.png', '/d/a-2.png']);
    expect(f.calls.unlink).toEqual(['/d/_shot-ab.png']);
  });

  it('rethrows non-EEXIST errors and still unlinks tmp', async () => {
    const f = fakeFs();
    f.failCopy(() => errno('EACCES'));
    await expect(commitOutput('/d/_shot-ab.png', '/d/a.png', f.fs)).rejects.toMatchObject({ code: 'EACCES' });
    expect(f.calls.copy).toHaveLength(1);
    expect(f.calls.unlink).toEqual(['/d/_shot-ab.png']);
  });

  it('swallows unlink errors after a successful commit', async () => {
    const f = fakeFs();
    f.fs.unlink = async () => { throw errno('ENOENT'); };
    await expect(commitOutput('/d/_shot-ab.png', '/d/a.png', f.fs)).resolves.toEqual({ path: '/d/a.png', renamed: false });
  });

  it('throws after 1000 attempts', async () => {
    const f = fakeFs();
    f.failCopy(() => errno('EEXIST'));
    await expect(commitOutput('/d/_shot-ab.png', '/d/a.png', f.fs)).rejects.toThrow('no free file name after 1000 attempts');
    const dests = f.calls.copy.map(c => c[1]);
    expect(dests[0]).toBe('/d/a.png');
    expect(dests.at(-1)).toBe('/d/a-1000.png');
    expect(f.calls.unlink).toEqual(['/d/_shot-ab.png']);
  });

  it('concurrent commits to the same path get distinct names', async () => {
    const f = fakeFs();
    const [a, b] = await Promise.all([
      commitOutput('/d/_shot-1.png', '/d/a.png', f.fs),
      commitOutput('/d/_shot-2.png', '/d/a.png', f.fs),
    ]);
    expect(new Set([a.path, b.path])).toEqual(new Set(['/d/a.png', '/d/a-1.png']));
    expect([a.renamed, b.renamed].sort()).toEqual([false, true]);
  });

  it('keeps names without an extension and dotted directories intact', async () => {
    const f = fakeFs(['/d.v2/shot']);
    const result = await commitOutput('/d.v2/_shot-ab', '/d.v2/shot', f.fs);
    expect(result).toEqual({ path: '/d.v2/shot-1', renamed: true });
  });
});

describe('tempPathFor', () => {
  it('tempPathFor keeps dir and extension', () => {
    expect(tempPathFor('/d/x.jpg', () => 'ab')).toBe('/d/_shot-ab.jpg');
  });

  it('never produces a hidden (dot) file name', () => {
    // macOS screencapture silently refuses to write hidden files
    expect(basename(tempPathFor('/d/.x.png'))).not.toMatch(/^\./);
    expect(basename(tempPathFor('/d/x.png'))).not.toMatch(/^\./);
  });

  it('defaults to 12 random hex chars', () => {
    expect(tempPathFor('/d/x.png')).toMatch(/^\/d\/_shot-[0-9a-f]{12}\.png$/);
    expect(tempPathFor('/d/x.png')).not.toBe(tempPathFor('/d/x.png'));
  });
});

describe('mimeTypeForPath', () => {
  it.each([
    ['/d/a.png', 'image/png'],
    ['/d/a.PNG', 'image/png'],
    ['/d/a.jpg', 'image/jpeg'],
    ['/d/a.JPEG', 'image/jpeg'],
    ['/d/a.jpeg', 'image/jpeg'],
    ['/d/a.webp', 'image/webp'],
    ['shot', 'application/octet-stream'],
    ['a.GIF', 'application/octet-stream'],
  ])('%s → %s', (p, expected) => {
    expect(mimeTypeForPath(p)).toBe(expected);
  });
});
