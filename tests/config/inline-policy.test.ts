import { describe, it, expect, vi } from 'vitest';
import { parseInlinePolicy } from '../../src/config/index.js';
import { inlineEnabledFor } from '../../src/utils/inline-image.js';
import type { InlinePolicy } from '../../src/config/index.js';

describe('parseInlinePolicy', () => {
  it('defaults to web when unset', () => {
    const warn = vi.fn();
    expect(parseInlinePolicy(undefined, warn)).toBe('web');
    expect(warn).not.toHaveBeenCalled();
  });
  it('treats empty and whitespace-only values as unset (web, no warning)', () => {
    const warn = vi.fn();
    expect(parseInlinePolicy('', warn)).toBe('web');
    expect(parseInlinePolicy('   ', warn)).toBe('web');
    expect(warn).not.toHaveBeenCalled();
  });
  it('trims and lowercases', () => {
    const warn = vi.fn();
    expect(parseInlinePolicy(' Web ', warn)).toBe('web');
    expect(parseInlinePolicy('ALL', warn)).toBe('all');
    expect(parseInlinePolicy('none', warn)).toBe('none');
    expect(warn).not.toHaveBeenCalled();
  });
  it('treats unrecognised values as none with one warning', () => {
    const warn = vi.fn();
    expect(parseInlinePolicy('bogus', warn)).toBe('none');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('inlineEnabledFor', () => {
  const table: [('web' | 'system'), InlinePolicy, boolean][] = [
    ['web', 'web', true],
    ['web', 'all', true],
    ['web', 'none', false],
    ['system', 'web', false],
    ['system', 'all', true],
    ['system', 'none', false],
  ];
  for (const [tool, policy, expected] of table) {
    it(`${tool} + ${policy} -> ${expected}`, () => {
      expect(inlineEnabledFor(tool, policy)).toBe(expected);
    });
  }
});
