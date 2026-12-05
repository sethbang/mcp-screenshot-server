/**
 * Integration tests for commitOutput against the real filesystem.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFile, writeFile, symlink, lstat, readdir, readlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createTempTestDir, type TempTestDir } from '../helpers/temp-dir.js';
import { commitOutput, tempPathFor } from '../../src/utils/output-file.js';

let tmp: TempTestDir;

beforeEach(async () => { tmp = await createTempTestDir(); });
afterEach(async () => { await tmp.cleanup(); });

async function writeTemp(finalPath: string, content: string): Promise<string> {
  const t = tempPathFor(finalPath);
  await writeFile(t, content);
  return t;
}

describe('commitOutput (real filesystem)', () => {
  it('existing file is left byte-identical and the new one goes to x-1.png', async () => {
    const dest = join(tmp.allowed, 'x.png');
    await writeFile(dest, 'ORIGINAL');
    const t = await writeTemp(dest, 'NEW');

    const result = await commitOutput(t, dest);

    expect(result).toEqual({ path: join(tmp.allowed, 'x-1.png'), renamed: true });
    expect(await readFile(dest, 'utf8')).toBe('ORIGINAL');
    expect(await readFile(result.path, 'utf8')).toBe('NEW');
    expect(existsSync(t)).toBe(false);
  });

  it('two parallel commits produce two intact files with distinct names', async () => {
    const dest = join(tmp.allowed, 'x.png');
    const a = 'A'.repeat(1 << 20);
    const b = 'B'.repeat(1 << 20);
    const [ta, tb] = await Promise.all([writeTemp(dest, a), writeTemp(dest, b)]);

    const [ra, rb] = await Promise.all([commitOutput(ta, dest), commitOutput(tb, dest)]);

    expect(new Set([ra.path, rb.path])).toEqual(new Set([dest, join(tmp.allowed, 'x-1.png')]));
    expect(await readFile(ra.path, 'utf8')).toBe(a);
    expect(await readFile(rb.path, 'utf8')).toBe(b);
    // No temp files left behind
    expect((await readdir(tmp.allowed)).filter(n => n.startsWith('_shot-'))).toEqual([]);
  });

  it('a symlink at the destination is not followed', async () => {
    const target = join(tmp.allowed, 'target.png');
    await writeFile(target, 'TARGET');
    const dest = join(tmp.allowed, 'x.png');
    await symlink(target, dest);
    const t = await writeTemp(dest, 'NEW');

    const result = await commitOutput(t, dest);

    expect(result.path).toBe(join(tmp.allowed, 'x-1.png'));
    expect(await readFile(target, 'utf8')).toBe('TARGET');
    expect((await lstat(dest)).isSymbolicLink()).toBe(true);
    expect(await readlink(dest)).toBe(target);
    expect(await readFile(result.path, 'utf8')).toBe('NEW');
  });

  it('a dangling symlink at the destination does not create a file outside the directory', async () => {
    const outside = join(tmp.forbidden, 'escaped.png');
    const dest = join(tmp.allowed, 'x.png');
    await symlink(outside, dest);
    const t = await writeTemp(dest, 'NEW');

    const result = await commitOutput(t, dest);

    expect(result.path).toBe(join(tmp.allowed, 'x-1.png'));
    expect(existsSync(outside)).toBe(false);
    expect(await readFile(result.path, 'utf8')).toBe('NEW');
  });
});
