import { describe, it, expect, vi } from 'vitest';
import { buildInlineImage } from '../../src/utils/inline-image.js';
import { Semaphore } from '../../src/utils/semaphore.js';

type Call = [string, ...unknown[]];

interface FakeOpts {
  width?: number;
  height?: number;
  /** base64-char length produced per quality step */
  sizes?: Record<number, number>;
  gate?: Promise<void>;
  /** error thrown by metadata() */
  metadataError?: Error;
}

function makeFake(opts: FakeOpts = {}) {
  const calls: Call[] = [];
  const width = opts.width ?? 1280;
  const height = opts.height ?? 800;
  const sizes = opts.sizes ?? { 80: 100, 65: 100, 50: 100 };
  const sharpFn = vi.fn((_input: unknown, _options?: unknown) => {
    let quality = 0;
    const chain: Record<string, unknown> = {};
    chain.metadata = async () => {
      calls.push(['metadata']);
      if (opts.metadataError) throw opts.metadataError;
      return { width, height };
    };
    chain.clone = () => chain;
    chain.extract = (r: unknown) => { calls.push(['extract', r]); return chain; };
    chain.flatten = (o: unknown) => { calls.push(['flatten', o]); return chain; };
    chain.resize = (o: unknown) => { calls.push(['resize', o]); return chain; };
    chain.jpeg = (o: { quality: number }) => { calls.push(['jpeg', o]); quality = o.quality; return chain; };
    chain.toBuffer = async () => {
      calls.push(['toBuffer']);
      if (opts.gate) await opts.gate;
      const b64len = sizes[quality] ?? 100;
      const data = Buffer.alloc(Math.floor((b64len * 3) / 4));
      return { data, info: { width: Math.min(width, 1568), height: Math.min(height, 1568) } };
    };
    return chain;
  });
  return { sharpFn, calls };
}

function deps(fake: ReturnType<typeof makeFake>, extra: Record<string, unknown> = {}) {
  return {
    loadSharp: async () => fake.sharpFn as never,
    semaphore: new Semaphore(1),
    timeoutMs: 1000,
    ...extra,
  };
}

describe('buildInlineImage', () => {
  it('downsizes with fit inside and withoutEnlargement', async () => {
    const fake = makeFake();
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(r.ok).toBe(true);
    expect(fake.calls).toContainEqual(['resize', { width: 1568, height: 1568, fit: 'inside', withoutEnlargement: true }]);
  });

  it('flattens alpha before jpeg', async () => {
    const fake = makeFake();
    await buildInlineImage('/x.png', deps(fake));
    const names = fake.calls.map(c => c[0]);
    expect(names.indexOf('flatten')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('flatten')).toBeLessThan(names.indexOf('jpeg'));
    expect(fake.calls).toContainEqual(['flatten', { background: '#ffffff' }]);
  });

  it('returns a jpeg image block with dimensions', async () => {
    const fake = makeFake({ width: 800, height: 600 });
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(r).toMatchObject({ ok: true, width: 800, height: 600, cropped: false });
    if (r.ok) expect(r.image).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
  });

  it('crops the top when taller than max(1.5 × width, 1568) and reports cropped', async () => {
    const fake = makeFake({ width: 1280, height: 5000 });
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(fake.calls).toContainEqual(['extract', { left: 0, top: 0, width: 1280, height: 1920 }]);
    expect(r).toMatchObject({ ok: true, cropped: true });
  });

  it('does not crop a phone-sized page (390x844) and keeps its dimensions', async () => {
    const fake = makeFake({ width: 390, height: 844 });
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(fake.calls.some(c => c[0] === 'extract')).toBe(false);
    expect(r).toMatchObject({ ok: true, width: 390, height: 844, cropped: false });
  });

  it('crops 800x2000 to height 1200 (2000 > max(1200, 1568))', async () => {
    const fake = makeFake({ width: 800, height: 2000 });
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(fake.calls).toContainEqual(['extract', { left: 0, top: 0, width: 800, height: 1200 }]);
    expect(r).toMatchObject({ ok: true, cropped: true });
  });

  it('does not crop at aspect exactly 1.5', async () => {
    const fake = makeFake({ width: 1000, height: 1500 });
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(fake.calls.some(c => c[0] === 'extract')).toBe(false);
    expect(r).toMatchObject({ ok: true, cropped: false });
  });

  it('steps quality 80->65->50 until under budget', async () => {
    const fake = makeFake({ sizes: { 80: 2_000_000, 65: 1_500_000, 50: 900_000 } });
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(fake.calls.filter(c => c[0] === 'jpeg').map(c => (c[1] as { quality: number }).quality)).toEqual([80, 65, 50]);
    expect(r.ok).toBe(true);
  });

  it('stops at the first quality that fits', async () => {
    const fake = makeFake({ sizes: { 80: 2_000_000, 65: 500_000, 50: 100 } });
    await buildInlineImage('/x.png', deps(fake));
    expect(fake.calls.filter(c => c[0] === 'jpeg')).toHaveLength(2);
  });

  it('too large at q50 -> too large to inline', async () => {
    const fake = makeFake({ sizes: { 80: 2_000_000, 65: 2_000_000, 50: 2_000_000 } });
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(r).toEqual({ ok: false, reason: 'too large to inline' });
  });

  it('loadSharp rejects -> image library unavailable', async () => {
    const r = await buildInlineImage('/x.png', {
      loadSharp: async () => { throw new Error('missing binary'); },
      semaphore: new Semaphore(1),
      timeoutMs: 1000,
    });
    expect(r).toEqual({ ok: false, reason: 'image library unavailable' });
  });

  it('semaphore full -> busy', async () => {
    const fake = makeFake();
    const sem = new Semaphore(1);
    sem.tryAcquire();
    const r = await buildInlineImage('/x.png', deps(fake, { semaphore: sem }));
    expect(r).toEqual({ ok: false, reason: 'busy' });
  });

  it('unreadable file -> unreadable image, permit released', async () => {
    const fake = makeFake({ metadataError: new Error('ENOENT: no such file or directory') });
    const sem = new Semaphore(1);
    const r = await buildInlineImage('/x.png', deps(fake, { semaphore: sem }));
    expect(r).toEqual({ ok: false, reason: 'unreadable image' });
    expect(sem.available).toBe(1);
  });

  it('sharp throwing -> unreadable image', async () => {
    const fake = makeFake();
    fake.sharpFn.mockImplementation(() => { throw new Error('bad'); });
    const sem = new Semaphore(1);
    const r = await buildInlineImage('/x.png', deps(fake, { semaphore: sem }));
    expect(r).toEqual({ ok: false, reason: 'unreadable image' });
    expect(sem.available).toBe(1);
  });

  it('zero-dimension metadata -> unreadable image', async () => {
    const fake = makeFake({ width: 0, height: 600 });
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(r).toEqual({ ok: false, reason: 'unreadable image' });
  });

  it('does not crop 1200x1800 (exactly max(1800, 1568))', async () => {
    const fake = makeFake({ width: 1200, height: 1800 });
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(fake.calls.some(c => c[0] === 'extract')).toBe(false);
    expect(r).toMatchObject({ ok: true, cropped: false });
  });

  it('crops 1200x1801 to 1200x1800', async () => {
    const fake = makeFake({ width: 1200, height: 1801 });
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(fake.calls).toContainEqual(['extract', { left: 0, top: 0, width: 1200, height: 1800 }]);
    expect(r).toMatchObject({ ok: true, cropped: true });
  });

  it('extract runs before resize', async () => {
    const fake = makeFake({ width: 1280, height: 5000 });
    await buildInlineImage('/x.png', deps(fake));
    const names = fake.calls.map(c => c[0]);
    expect(names.indexOf('extract')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('extract')).toBeLessThan(names.indexOf('resize'));
  });

  it('accepts a result exactly at INLINE_MAX_BYTES', async () => {
    const fake = makeFake({ sizes: { 80: 1_000_000 } });
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(r.ok).toBe(true);
    expect(fake.calls.filter(c => c[0] === 'jpeg')).toHaveLength(1);
  });

  it('rejects a result one base64 quantum over at every quality', async () => {
    const fake = makeFake({ sizes: { 80: 1_000_004, 65: 1_000_004, 50: 1_000_004 } });
    const r = await buildInlineImage('/x.png', deps(fake));
    expect(r).toEqual({ ok: false, reason: 'too large to inline' });
  });

  it('clears its timer and abort listener after success', async () => {
    vi.useFakeTimers();
    try {
      const fake = makeFake();
      const ac = new AbortController();
      const removeSpy = vi.spyOn(ac.signal, 'removeEventListener');
      const r = await buildInlineImage('/x.png', deps(fake, { signal: ac.signal }));
      expect(r.ok).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    } finally {
      vi.useRealTimers();
    }
  });

  it('timeout -> timed out; permit released only when the work settles', async () => {
    let open!: () => void;
    const gate = new Promise<void>(res => { open = res; });
    const fake = makeFake({ gate });
    const sem = new Semaphore(1);
    const r = await buildInlineImage('/x.png', deps(fake, { semaphore: sem, timeoutMs: 20 }));
    expect(r).toEqual({ ok: false, reason: 'timed out' });
    expect(sem.available).toBe(0);
    open();
    await new Promise(res => setTimeout(res, 10));
    expect(sem.available).toBe(1);
  });

  it('abort -> cancelled; permit released when work settles', async () => {
    let open!: () => void;
    const gate = new Promise<void>(res => { open = res; });
    const fake = makeFake({ gate });
    const sem = new Semaphore(1);
    const ac = new AbortController();
    const p = buildInlineImage('/x.png', deps(fake, { semaphore: sem, signal: ac.signal }));
    setTimeout(() => ac.abort(), 10);
    expect(await p).toEqual({ ok: false, reason: 'cancelled' });
    expect(sem.available).toBe(0);
    open();
    await new Promise(res => setTimeout(res, 10));
    expect(sem.available).toBe(1);
  });

  it('already-aborted signal -> cancelled without taking a permit', async () => {
    const fake = makeFake();
    const sem = new Semaphore(1);
    const ac = new AbortController();
    ac.abort();
    const r = await buildInlineImage('/x.png', deps(fake, { semaphore: sem, signal: ac.signal }));
    expect(r).toEqual({ ok: false, reason: 'cancelled' });
    expect(sem.available).toBe(1);
  });

  it('abort while loadSharp is pending -> cancelled, no permit taken', async () => {
    const fake = makeFake();
    const sem = new Semaphore(1);
    const ac = new AbortController();
    const r = await buildInlineImage('/x.png', deps(fake, {
      semaphore: sem,
      signal: ac.signal,
      loadSharp: async () => {
        ac.abort();
        return fake.sharpFn as never;
      },
    }));
    expect(r).toEqual({ ok: false, reason: 'cancelled' });
    await vi.waitFor(() => expect(sem.available).toBe(1));
    expect(fake.sharpFn).not.toHaveBeenCalled();
  });

  it('passes the file path and limitInputPixels 268402689 to sharp', async () => {
    const fake = makeFake();
    await buildInlineImage('/x.png', deps(fake));
    expect(fake.sharpFn.mock.calls.length).toBeGreaterThanOrEqual(2);
    for (const args of fake.sharpFn.mock.calls) {
      expect(args).toEqual(['/x.png', { limitInputPixels: 268402689 }]);
    }
  });

  it('an over-limit image -> too large to inline', async () => {
    const fake = makeFake({ metadataError: new Error('Input image exceeds pixel limit') });
    const sem = new Semaphore(1);
    const r = await buildInlineImage('/x.png', deps(fake, { semaphore: sem }));
    expect(r).toEqual({ ok: false, reason: 'too large to inline' });
    expect(sem.available).toBe(1);
  });

  it('explicit undefined overrides keep the defaults', async () => {
    const fake = makeFake();
    // Work that takes ~20 ms: only the default timeout (10 s) lets it finish.
    const loadSharp = async () => {
      await new Promise(res => setTimeout(res, 20));
      return fake.sharpFn as never;
    };
    const r = await buildInlineImage('/x.png', { ...deps(fake), loadSharp, timeoutMs: undefined, semaphore: undefined });
    expect(r.ok).toBe(true);
  });

  it('loadSharp runs after the permit is taken', async () => {
    const fake = makeFake();
    const sem = new Semaphore(1);
    sem.tryAcquire();
    const loadSharp = vi.fn(async () => fake.sharpFn as never);
    const r = await buildInlineImage('/x.png', deps(fake, { semaphore: sem, loadSharp }));
    expect(r).toEqual({ ok: false, reason: 'busy' });
    expect(loadSharp).not.toHaveBeenCalled();
  });

  it('a hanging loadSharp times out', async () => {
    const fake = makeFake();
    const r = await buildInlineImage('/x.png', deps(fake, { loadSharp: () => new Promise(() => {}), timeoutMs: 20 }));
    expect(r).toEqual({ ok: false, reason: 'timed out' });
  });
});
