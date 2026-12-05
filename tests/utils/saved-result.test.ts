import { describe, it, expect } from 'vitest';
import { savedResult } from '../../src/utils/saved-result.js';
import type { WebOutput, SystemOutput } from '../../src/tools/output-schemas.js';

const IMG = { ok: true as const, image: { type: 'image' as const, data: 'AAAA', mimeType: 'image/jpeg' }, width: 10, height: 20, cropped: true };

describe('savedResult', () => {
  it('web, not renamed, inline disabled: exact first line and JSON key order', () => {
    const r = savedResult<WebOutput>({ label: 'Screenshot saved', path: '/d/a.png', requestedPath: '/d/a.png', renamed: false,
      mimeType: 'image/png', bytes: 10, inlineOutcome: undefined, extra: { url: 'https://x/', finalUrl: 'https://x/y' } });
    expect(r.content[0]).toEqual({ type: 'text', text: 'Screenshot saved: /d/a.png' });
    expect(r.content).toHaveLength(2);
    expect((r.content[1] as { text: string }).text).toBe(
      '{"path":"/d/a.png","mimeType":"image/png","bytes":10,"inline":{"included":false,"reason":"disabled"},"url":"https://x/","finalUrl":"https://x/y"}');
  });

  it('system, renamed: requestedPath follows path and the rename note comes first', () => {
    const r = savedResult<SystemOutput>({ label: 'System screenshot saved', path: '/d/a-1.jpg', requestedPath: '/d/a.jpg', renamed: true,
      mimeType: 'image/jpeg', bytes: 5, inlineOutcome: { ok: false, reason: 'busy' }, extra: { mode: 'fullscreen' } });
    expect(r.content.map(c => (c as { text?: string }).text)).toEqual([
      'System screenshot saved: /d/a-1.jpg',
      'Requested path existed; saved as /d/a-1.jpg',
      'Image not inlined: busy.',
      '{"path":"/d/a-1.jpg","requestedPath":"/d/a.jpg","mimeType":"image/jpeg","bytes":5,"inline":{"included":false,"reason":"busy"},"mode":"fullscreen"}',
    ]);
  });

  it('renamed with an inline image: text, image, rename note, crop note, JSON', () => {
    const r = savedResult<WebOutput>({ label: 'Screenshot saved', path: '/d/a-1.png', requestedPath: '/d/a.png', renamed: true,
      mimeType: 'image/png', bytes: 1, inlineOutcome: IMG, extra: { url: 'u', finalUrl: 'f' } });
    expect(r.content.map(c => c.type)).toEqual(['text', 'image', 'text', 'text', 'text']);
    expect((r.content[2] as { text: string }).text).toBe('Requested path existed; saved as /d/a-1.png');
    expect(r.structuredContent).toMatchObject({ inline: { included: true, width: 10, height: 20, cropped: true } });
  });
});
