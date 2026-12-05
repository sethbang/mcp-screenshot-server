import { describe, it, expect, vi, afterEach } from 'vitest';
import { constants } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { commitOutput, discardTemp, tempPathFor, TEMP_DELAYED_UNLINK_MS, type OutputFs } from '../../src/utils/output-file.js';
import { mimeTypeForPath } from '../../src/utils/helpers.js';

// Every path is built with the host's join(), as the code under test does, so
// the expectations hold on Windows (backslashes) as well as POSIX.
const D = join('/d');
const at = (...parts: string[]): string => join(D, ...parts);
const TMP = at('_shot-ab.png');
const A = at('a.png');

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
    const f = fakeFs([TMP]);
    const result = await commitOutput(TMP, A, f.fs);
    expect(result).toEqual({ path: A, renamed: false });
    expect(f.calls.copy[0]).toEqual([TMP, A, constants.COPYFILE_EXCL]);
    expect(f.calls.unlink).toEqual([TMP]);
    expect(f.files.has(A)).toBe(true);
  });

  it('steps to a-1.png, a-2.png on EEXIST', async () => {
    const f = fakeFs([A, at('a-1.png')]);
    const result = await commitOutput(TMP, A, f.fs);
    expect(result).toEqual({ path: at('a-2.png'), renamed: true });
    expect(f.calls.copy.map(c => c[1])).toEqual([A, at('a-1.png'), at('a-2.png')]);
    expect(f.calls.unlink).toEqual([TMP]);
  });

  it('rethrows non-EEXIST errors and still unlinks tmp', async () => {
    const f = fakeFs();
    f.failCopy(() => errno('EACCES'));
    await expect(commitOutput(TMP, A, f.fs)).rejects.toMatchObject({ code: 'EACCES' });
    expect(f.calls.copy).toHaveLength(1);
    expect(f.calls.unlink).toEqual([TMP]);
  });

  it('swallows unlink errors after a successful commit', async () => {
    const f = fakeFs();
    f.fs.unlink = async () => { throw errno('ENOENT'); };
    await expect(commitOutput(TMP, A, f.fs)).resolves.toEqual({ path: A, renamed: false });
  });

  it('throws after 1000 attempts', async () => {
    const f = fakeFs();
    f.failCopy(() => errno('EEXIST'));
    await expect(commitOutput(TMP, A, f.fs)).rejects.toThrow('no free file name after 1000 attempts');
    const dests = f.calls.copy.map(c => c[1]);
    expect(dests[0]).toBe(A);
    expect(dests.at(-1)).toBe(at('a-1000.png'));
    expect(f.calls.unlink).toEqual([TMP]);
  });

  it('concurrent commits to the same path get distinct names', async () => {
    const f = fakeFs();
    const [a, b] = await Promise.all([
      commitOutput(at('_shot-1.png'), A, f.fs),
      commitOutput(at('_shot-2.png'), A, f.fs),
    ]);
    expect(new Set([a.path, b.path])).toEqual(new Set([A, at('a-1.png')]));
    expect([a.renamed, b.renamed].sort()).toEqual([false, true]);
  });

  it('keeps names without an extension and dotted directories intact', async () => {
    const dir = join('/d.v2');
    const f = fakeFs([join(dir, 'shot')]);
    const result = await commitOutput(join(dir, '_shot-ab'), join(dir, 'shot'), f.fs);
    expect(result).toEqual({ path: join(dir, 'shot-1'), renamed: true });
  });

  it('refuses a destination that ends in a separator (a directory), and unlinks tmp', async () => {
    const f = fakeFs([TMP]);
    await expect(commitOutput(TMP, at('sub') + sep, f.fs)).rejects.toThrow(/not a file name/);
    expect(f.calls.copy).toEqual([]);
    expect(f.calls.unlink).toEqual([TMP]);
  });
});

describe('tempPathFor', () => {
  it('tempPathFor keeps dir and extension', () => {
    expect(tempPathFor(at('x.jpg'), { rand: () => 'ab' })).toBe(at('_shot-ab.jpg'));
  });

  it('uses an explicit extension instead of the destination\'s', () => {
    expect(tempPathFor(at('x.JPG'), { rand: () => 'ab', ext: '.jpg' })).toBe(at('_shot-ab.jpg'));
    expect(tempPathFor(at('x.webp'), { rand: () => 'ab', ext: '.png' })).toBe(at('_shot-ab.png'));
    expect(tempPathFor(at('x'), { rand: () => 'ab', ext: '.png' })).toBe(at('_shot-ab.png'));
  });

  it('never produces a hidden (dot) file name', () => {
    // macOS screencapture silently refuses to write hidden files
    expect(basename(tempPathFor(at('.x.png')))).not.toMatch(/^\./);
    expect(basename(tempPathFor(at('x.png')))).not.toMatch(/^\./);
  });

  it('defaults to 12 random hex chars', () => {
    expect(tempPathFor(at('x.png'))).toMatch(/^.*[\\/]d[\\/]_shot-[0-9a-f]{12}\.png$/);
    expect(tempPathFor(at('x.png'))).not.toBe(tempPathFor(at('x.png')));
  });

  it('refuses a temp name that would leave the destination\'s directory', () => {
    expect(() => tempPathFor(at('x.png'), { rand: () => 'x/../../../escape' })).toThrow(/outside/);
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

describe('discardTemp', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('unlinks once when not aborted, with no timer left', async () => {
    vi.useFakeTimers();
    const unlink = vi.fn().mockResolvedValue(undefined);
    await discardTemp(TMP, { aborted: false, unlink });
    expect(unlink).toHaveBeenCalledTimes(1);
    expect(unlink).toHaveBeenCalledWith(TMP);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(TEMP_DELAYED_UNLINK_MS * 2);
    expect(unlink).toHaveBeenCalledTimes(1);
  });

  it('unlinks again after 3 s when aborted', async () => {
    vi.useFakeTimers();
    const unlink = vi.fn().mockResolvedValue(undefined);
    await discardTemp(TMP, { aborted: true, unlink });
    expect(unlink).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(unlink).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(unlink).toHaveBeenCalledTimes(2);
    expect(unlink).toHaveBeenLastCalledWith(TMP);
  });

  it('swallows unlink errors on both attempts', async () => {
    vi.useFakeTimers();
    const unlink = vi.fn().mockRejectedValue(errno('ENOENT'));
    await expect(discardTemp(TMP, { aborted: true, unlink })).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(TEMP_DELAYED_UNLINK_MS);
    expect(unlink).toHaveBeenCalledTimes(2);
  });

  it('the delayed timer is unref\'d', async () => {
    vi.useFakeTimers();
    const unrefs: Array<ReturnType<typeof vi.fn>> = [];
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      const t = realSetTimeout(fn, ms);
      const spy = vi.fn(() => t);
      (t as unknown as { unref: unknown }).unref = spy;
      unrefs.push(spy);
      return t;
    }) as unknown as typeof setTimeout);
    await discardTemp(TMP, { aborted: true, unlink: vi.fn().mockResolvedValue(undefined) });
    expect(unrefs).toHaveLength(1);
    expect(unrefs[0]).toHaveBeenCalledTimes(1);
  });
});
