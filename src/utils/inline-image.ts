// ============================================================================
// Inline image — downscaled JPEG copy of a screenshot for MCP image blocks
// ============================================================================

import { readFile as fsReadFile } from 'fs/promises';
import {
  INLINE_MAX_ASPECT,
  INLINE_MAX_BYTES,
  INLINE_MAX_EDGE_PX,
  INLINE_QUALITY_STEPS,
  INLINE_TIMEOUT_MS,
  type InlinePolicy,
} from '../config/index.js';
import { inlineSemaphore } from '../config/runtime.js';
import type { Semaphore } from './semaphore.js';
import type { ImageBlock } from '../types/index.js';

export type InlineOutcome =
  | { ok: true; image: ImageBlock; width: number; height: number; cropped: boolean }
  | { ok: false; reason: string };

export interface InlineDeps {
  readFile(p: string): Promise<Buffer>;
  loadSharp(): Promise<typeof import('sharp').default>;
  semaphore: Semaphore;
  timeoutMs: number;
  signal?: AbortSignal;
}

type Work = { ok: true; image: ImageBlock; width: number; height: number; cropped: boolean } | { ok: false; reason: string };

export function inlineEnabledFor(tool: 'web' | 'system', policy: InlinePolicy): boolean {
  if (policy === 'none') return false;
  if (policy === 'all') return true;
  return tool === 'web';
}

const defaultDeps: InlineDeps = {
  readFile: p => fsReadFile(p),
  loadSharp: async () => (await import('sharp')).default,
  semaphore: inlineSemaphore,
  timeoutMs: INLINE_TIMEOUT_MS,
};

async function runSharp(
  sharp: typeof import('sharp').default,
  input: Buffer,
): Promise<Work> {
  const meta = await sharp(input).metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  if (w <= 0 || h <= 0) return { ok: false, reason: 'unreadable image' };

  let cropped = false;
  let pipeline = sharp(input);
  const cropHeight = Math.round(w * INLINE_MAX_ASPECT);
  // Crop only when the page is taller than both the aspect cap and the edge
  // limit; otherwise resizing alone keeps the whole page (e.g. a 390x844 phone).
  if (h > Math.max(cropHeight, INLINE_MAX_EDGE_PX)) {
    pipeline = pipeline.extract({ left: 0, top: 0, width: w, height: cropHeight });
    cropped = true;
  }
  pipeline = pipeline
    .flatten({ background: '#ffffff' })
    .resize({ width: INLINE_MAX_EDGE_PX, height: INLINE_MAX_EDGE_PX, fit: 'inside', withoutEnlargement: true });

  for (const quality of INLINE_QUALITY_STEPS) {
    const { data, info } = await pipeline.clone().jpeg({ quality }).toBuffer({ resolveWithObject: true });
    const b64 = data.toString('base64');
    if (b64.length <= INLINE_MAX_BYTES) {
      return {
        ok: true,
        image: { type: 'image', data: b64, mimeType: 'image/jpeg' },
        width: info.width,
        height: info.height,
        cropped,
      };
    }
  }
  return { ok: false, reason: 'too large to inline' };
}

/**
 * Build a downscaled JPEG inline copy of the image at filePath.
 * Never throws; failures are reported as { ok: false, reason }.
 */
export async function buildInlineImage(
  filePath: string,
  overrides: Partial<InlineDeps> = {},
): Promise<InlineOutcome> {
  const deps: InlineDeps = { ...defaultDeps, ...overrides };
  const { signal } = deps;

  if (signal?.aborted) return { ok: false, reason: 'cancelled' };

  let sharp: typeof import('sharp').default;
  try {
    sharp = await deps.loadSharp();
  } catch {
    return { ok: false, reason: 'image library unavailable' };
  }

  // An abort during the loadSharp await would otherwise be lost (no replay to late listeners).
  if (signal?.aborted) return { ok: false, reason: 'cancelled' };

  if (!deps.semaphore.tryAcquire()) return { ok: false, reason: 'busy' };

  // The permit is released when the work settles, NOT when the race is lost
  // to the timeout/abort, so a wedged native job keeps counting against the limit.
  const work: Promise<Work> = (async (): Promise<Work> => {
    try {
      const input = await deps.readFile(filePath);
      return await runSharp(sharp, input);
    } catch {
      return { ok: false, reason: 'unreadable image' };
    }
  })().finally(() => deps.semaphore.release());

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const guard = new Promise<Work>(resolve => {
    if (signal?.aborted) {
      resolve({ ok: false, reason: 'cancelled' });
      return;
    }
    timer = setTimeout(() => resolve({ ok: false, reason: 'timed out' }), deps.timeoutMs);
    if (signal) {
      onAbort = () => resolve({ ok: false, reason: 'cancelled' });
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });

  try {
    return await Promise.race([work, guard]);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** Note added when a tall capture's inline copy is only its top region (D3). */
export const CROPPED_NOTE = 'Inline copy shows the top of the capture; the full image is in the file.';

/**
 * Turn an inline outcome (or `undefined` when the policy disabled inlining)
 * into the result parts okResult() needs (D4): the `inline` structured field,
 * the image block, and any note. The reason always lands in `inline.reason`,
 * since some clients drop text blocks when structuredContent is present.
 */
export function inlineResultParts(outcome: InlineOutcome | undefined): {
  inline: { included: boolean; reason?: string; width?: number; height?: number; cropped?: boolean };
  image?: ImageBlock;
  notes: string[];
} {
  if (!outcome) return { inline: { included: false, reason: 'disabled' }, notes: [] };
  if (!outcome.ok) {
    return { inline: { included: false, reason: outcome.reason }, notes: [`Image not inlined: ${outcome.reason}.`] };
  }
  return {
    inline: { included: true, width: outcome.width, height: outcome.height, cropped: outcome.cropped },
    image: outcome.image,
    notes: outcome.cropped ? [CROPPED_NOTE] : [],
  };
}
