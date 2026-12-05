import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { buildInlineImage } from '../../src/utils/inline-image.js';
import { createTempTestDir, type TempTestDir } from '../helpers/temp-dir.js';

describe('buildInlineImage default loader (real sharp)', () => {
  let dir: TempTestDir;

  beforeAll(async () => {
    dir = await createTempTestDir();
  });
  afterAll(async () => {
    await dir.cleanup();
  });

  it('turns off the libvips file cache so input files are not held open', async () => {
    const file = join(dir.allowed, 'in.png');
    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#fff' },
    })
      .png()
      .toBuffer();
    await writeFile(file, png);

    const outcome = await buildInlineImage(file);

    expect(outcome.ok).toBe(true);
    expect(sharp.cache().files.max).toBe(0);
  });
});
