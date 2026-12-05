import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeCtx } from '../helpers/ctx.js';

// ── Mock dependencies ──────────────────────────────────────────────────────

// Inline policy is a module constant; the getter lets each test pick one.
const { inlineState, mockBuildInlineImage } = vi.hoisted(() => ({
  inlineState: { policy: 'web' as 'web' | 'all' | 'none' },
  mockBuildInlineImage: vi.fn(),
}));

vi.mock('../../src/config/runtime.js', () => ({
  defaultOutDir: '/home/user/Desktop/Screenshots',
  ensureDefaultDirectory: vi.fn(),
  inlineSemaphore: {},
}));

vi.mock('../../src/config/index.js', async (importActual) => ({
  ...(await importActual<typeof import('../../src/config/index.js')>()),
  get INLINE_POLICY() { return inlineState.policy; },
}));

// Unit tests never load real sharp: buildInlineImage is replaced, the pure
// inlineEnabledFor is the real one.
vi.mock('../../src/utils/inline-image.js', async (importActual) => ({
  ...(await importActual<typeof import('../../src/utils/inline-image.js')>()),
  buildInlineImage: (...args: unknown[]) => mockBuildInlineImage(...args),
}));

vi.mock('../../src/validators/path.js', () => ({
  validateOutputPath: vi.fn(),
}));

vi.mock('../../src/utils/helpers.js', async (importActual) => ({
  ok: (text: string) => ({ content: [{ type: 'text', text }] }),
  err: (text: string) => ({ content: [{ type: 'text', text }], isError: true }),
  timestamp: () => '2024-01-01T00-00-00-000Z',
  ensureDir: vi.fn(),
  mimeTypeForPath: (await importActual<typeof import('../../src/utils/helpers.js')>()).mimeTypeForPath,
  okResult: (await importActual<typeof import('../../src/utils/helpers.js')>()).okResult,
}));

vi.mock('fs', () => ({
  existsSync: vi.fn(),
  mkdirSync: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  stat: vi.fn(),
}));

vi.mock('../../src/utils/output-file.js', () => ({
  // Like the real one: same directory, the given extension or the destination's.
  tempPathFor: (p: string, o: { ext?: string } = {}) =>
    p.replace(/[^/]+?(\.[A-Za-z]+)?$/, (_m, e?: string) => '_shot-tmp' + (o.ext ?? e ?? '')),
  commitOutput: vi.fn(),
  discardTemp: vi.fn(),
}));

const DEST = '/home/user/Desktop/Screenshots/screenshot.png';
const TMP = '/home/user/Desktop/Screenshots/_shot-tmp.png';

// Mock the screenshot provider module
// NOTE: vi.mock is hoisted, so we use vi.hoisted() to define the mock provider
const { mockProvider } = vi.hoisted(() => {
  const mockProvider = {
    platform: 'MockOS',
    isAvailable: vi.fn().mockResolvedValue(true),
    captureFullscreen: vi.fn().mockResolvedValue(undefined),
    captureWindow: vi.fn().mockResolvedValue(undefined),
    captureRegion: vi.fn().mockResolvedValue(undefined),
  };
  return { mockProvider };
});

vi.mock('../../src/utils/screenshot-provider.js', () => ({
  getScreenshotProvider: vi.fn().mockResolvedValue(mockProvider),
}));

import { validateOutputPath } from '../../src/validators/path.js';
import { commitOutput, discardTemp } from '../../src/utils/output-file.js';
import { stat } from 'node:fs/promises';
import { systemOutputSchema } from '../../src/tools/output-schemas.js';
import { existsSync } from 'fs';

const mockValidateOutputPath = vi.mocked(validateOutputPath);
const mockCommitOutput = vi.mocked(commitOutput);
const mockDiscardTemp = vi.mocked(discardTemp);
const mockStat = vi.mocked(stat);
const mockExistsSync = vi.mocked(existsSync);

// Capture the handler by mocking McpServer
let capturedHandler: Function;
let capturedSchema: { inputSchema: ZodType };

vi.mock('@modelcontextprotocol/server', () => ({
  McpServer: class {
    registerTool(_name: string, schema: { inputSchema: ZodType }, handler: Function) {
      capturedHandler = handler;
      capturedSchema = schema;
    }
  },
}));

import { registerTakeSystemScreenshot } from '../../src/tools/take-system-screenshot.js';
import { McpServer } from '@modelcontextprotocol/server';
import { type ZodType } from 'zod';

const server = new McpServer({ name: 'test', version: '1.0.0' } as any);
registerTakeSystemScreenshot(server);

describe('take-system-screenshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps once-queues; reset so a test that queues a value it
    // never consumes cannot leak into whichever test runs next.
    for (const m of [
      mockValidateOutputPath, mockExistsSync, mockStat, mockDiscardTemp, mockCommitOutput,
      mockBuildInlineImage,
      mockProvider.isAvailable, mockProvider.captureFullscreen,
      mockProvider.captureWindow, mockProvider.captureRegion,
    ]) m.mockReset();
    inlineState.policy = 'web';
    mockProvider.captureFullscreen.mockResolvedValue(undefined);
    mockProvider.captureWindow.mockResolvedValue(undefined);
    mockProvider.captureRegion.mockResolvedValue(undefined);
    mockProvider.isAvailable.mockResolvedValue(true);
    mockDiscardTemp.mockResolvedValue(undefined);
    mockStat.mockResolvedValue({ size: 777 } as Awaited<ReturnType<typeof stat>>);
    mockCommitOutput.mockImplementation(async (_tmp, finalPath) => ({ path: finalPath, renamed: false }));
  });

  it('returns error when path validation fails', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: false,
      error: 'Path outside allowed directories',
    });

    const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Output path validation failed');
  });

  it('calls captureFullscreen for fullscreen mode and returns ok on success', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });

    const { existsSync } = await import('fs');
    vi.mocked(existsSync).mockReturnValueOnce(true);

    const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

    // The provider writes the temp file, never the final name
    expect(mockProvider.captureFullscreen).toHaveBeenCalledWith(
      expect.objectContaining({ outputPath: TMP })
    );
    expect(mockExistsSync).toHaveBeenCalledWith(TMP);
    expect(mockCommitOutput).toHaveBeenCalledWith(TMP, DEST);
    expect(result.content[0].text).toBe(`System screenshot saved: ${DEST}`);
    expect(result.isError).toBeUndefined();
    expect(mockDiscardTemp).toHaveBeenCalledWith(TMP, { aborted: false });
  });

  it('system: returns renamed path when target exists', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
    mockExistsSync.mockReturnValueOnce(true);
    mockCommitOutput.mockResolvedValueOnce({ path: '/home/user/Desktop/Screenshots/screenshot-1.png', renamed: true });

    const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toBe('System screenshot saved: /home/user/Desktop/Screenshots/screenshot-1.png');
  });

  it('does not commit when the provider throws, and removes the temp file', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
    mockProvider.captureFullscreen.mockRejectedValueOnce(new Error('screencapture failed'));

    const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(mockCommitOutput).not.toHaveBeenCalled();
    expect(mockDiscardTemp).toHaveBeenCalledWith(TMP, { aborted: false });
  });

  it('reports a commit failure as a system screenshot error', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
    mockExistsSync.mockReturnValueOnce(true);
    mockCommitOutput.mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));

    const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('System screenshot error: EACCES: permission denied');
    expect(mockDiscardTemp).toHaveBeenCalledWith(TMP, { aborted: false });
  });

  it('passes format, delay, display, and includeCursor to provider', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.jpg',
    });

    const { existsSync } = await import('fs');
    vi.mocked(existsSync).mockReturnValueOnce(true);

    await capturedHandler({
      mode: 'fullscreen',
      format: 'jpg',
      delay: 2,
      display: 2,
      includeCursor: true,
    }, makeCtx().ctx);

    expect(mockProvider.captureFullscreen).toHaveBeenCalledWith(
      expect.objectContaining({
        format: 'jpg',
        delay: 2,
        display: 2,
        includeCursor: true,
      })
    );
  });

  it('returns error when screenshot file not found after capture', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });

    const { existsSync } = await import('fs');
    vi.mocked(existsSync).mockReturnValueOnce(false);

    const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Screenshot failed');
    expect(mockCommitOutput).not.toHaveBeenCalled();
  });

  it('calls captureWindow with windowId in window mode', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });

    const { existsSync } = await import('fs');
    vi.mocked(existsSync).mockReturnValueOnce(true);

    const result = await capturedHandler({ mode: 'window', windowId: 42 }, makeCtx().ctx);

    expect(mockProvider.captureWindow).toHaveBeenCalledWith(
      expect.objectContaining({ windowId: 42 })
    );
    expect(result.content[0].text).toContain('System screenshot saved');
  });

  it('calls captureWindow with windowName in window mode', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });

    const { existsSync } = await import('fs');
    vi.mocked(existsSync).mockReturnValueOnce(true);

    const result = await capturedHandler({ mode: 'window', windowName: 'Safari' }, makeCtx().ctx);

    expect(mockProvider.captureWindow).toHaveBeenCalledWith(
      expect.objectContaining({ windowName: 'Safari' })
    );
    expect(result.content[0].text).toContain('System screenshot saved');
  });

  it('returns error when provider throws for window not found', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });

    mockProvider.captureWindow.mockRejectedValueOnce(new Error('Window not found: NonExistentApp'));

    const result = await capturedHandler({ mode: 'window', windowName: 'NonExistentApp' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Window not found: NonExistentApp');
  });

  it('returns error in region mode without region coordinates', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });

    const result = await capturedHandler({ mode: 'region' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Region mode requires region coordinates');
  });

  it('calls captureRegion with valid coordinates', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });

    const { existsSync } = await import('fs');
    vi.mocked(existsSync).mockReturnValueOnce(true);

    const result = await capturedHandler({
      mode: 'region',
      region: { x: 0, y: 0, width: 800, height: 600 },
    }, makeCtx().ctx);

    expect(mockProvider.captureRegion).toHaveBeenCalledWith(
      expect.objectContaining({ x: 0, y: 0, width: 800, height: 600 })
    );
    expect(result.content[0].text).toContain('System screenshot saved');
  });

  describe('input schema validation', () => {
    it('rejects non-integer display values', () => {
      const schema = capturedSchema.inputSchema;
      const result = schema.safeParse({ mode: 'fullscreen', display: 1.5 });
      expect(result.success).toBe(false);
    });

    it('accepts integer display values', () => {
      const schema = capturedSchema.inputSchema;
      const result = schema.safeParse({ mode: 'fullscreen', display: 2 });
      expect(result.success).toBe(true);
    });
  });

  it('returns error when provider is unavailable', async () => {
    const { getScreenshotProvider } = await import('../../src/utils/screenshot-provider.js');
    vi.mocked(getScreenshotProvider).mockRejectedValueOnce(
      new Error('No screenshot tools found for Linux. See README for required system dependencies.')
    );

    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });

    const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('No screenshot tools found');
  });
  describe('structured output', () => {
    it('first text block is byte-identical: \'System screenshot saved: \' + path', async () => {
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);
      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);
      expect(result.content[0]).toEqual({ type: 'text', text: 'System screenshot saved: ' + DEST });
    });

    it('success carries structuredContent with path, mimeType, bytes, inline.included === false, reason \'disabled\'', async () => {
      const jpg = '/home/user/Desktop/Screenshots/shot.jpg';
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: jpg });
      mockExistsSync.mockReturnValueOnce(true);

      const result = await capturedHandler({ mode: 'region', format: 'jpg', region: { x: 0, y: 0, width: 10, height: 10 } }, makeCtx().ctx);

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toEqual({
        path: jpg,
        mimeType: 'image/jpeg',
        bytes: 777,
        inline: { included: false, reason: 'disabled' },
        mode: 'region',
      });
      expect('requestedPath' in result.structuredContent).toBe(false);
      // Sized from the temp file, before the commit
      expect(mockStat).toHaveBeenCalledWith('/home/user/Desktop/Screenshots/_shot-tmp.jpg');
      expect(mockStat.mock.invocationCallOrder[0]).toBeLessThan(mockCommitOutput.mock.invocationCallOrder[0]);
      expect(result.content).toHaveLength(2);
      expect(JSON.parse(result.content[1].text)).toEqual(result.structuredContent);
      expect(() => systemOutputSchema.strict().parse(result.structuredContent)).not.toThrow();
    });

    it('renamed capture sets requestedPath and a note', async () => {
      const renamed = '/home/user/Desktop/Screenshots/screenshot-1.png';
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);
      mockCommitOutput.mockResolvedValueOnce({ path: renamed, renamed: true });

      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

      expect(result.structuredContent.path).toBe(renamed);
      expect(result.structuredContent.requestedPath).toBe(DEST);
      expect(result.structuredContent.mode).toBe('fullscreen');
      expect(result.content).toEqual([
        { type: 'text', text: `System screenshot saved: ${renamed}` },
        { type: 'text', text: `Requested path existed; saved as ${renamed}` },
        { type: 'text', text: JSON.stringify(result.structuredContent) },
      ]);
      expect(() => systemOutputSchema.strict().parse(result.structuredContent)).not.toThrow();
    });

    it('err results have no structuredContent', async () => {
      mockValidateOutputPath.mockResolvedValueOnce({ valid: false, error: 'nope' });
      const r1 = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      const r2 = await capturedHandler({ mode: 'region' }, makeCtx().ctx);
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(false);
      const r3 = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockProvider.captureFullscreen.mockRejectedValueOnce(new Error('boom'));
      const r4 = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

      for (const r of [r1, r2, r3, r4]) {
        expect(r.isError).toBe(true);
        expect(r.structuredContent).toBeUndefined();
      }
    });
    it('a pre-commit stat failure returns err and never commits', async () => {
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);
      mockStat.mockRejectedValueOnce(new Error('ENOENT: temp gone'));

      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(mockCommitOutput).not.toHaveBeenCalled();
      expect(mockDiscardTemp).toHaveBeenCalledWith(TMP, { aborted: false });
    });

    it('once the commit succeeds, no filesystem call follows that could turn it into an error', async () => {
      const renamed = '/home/user/Desktop/Screenshots/screenshot-1.png';
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);
      mockCommitOutput.mockResolvedValueOnce({ path: renamed, renamed: true });

      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

      expect(result.isError).toBeUndefined();
      expect(mockStat).toHaveBeenCalledWith(TMP);
      const commitAt = mockCommitOutput.mock.invocationCallOrder[0];
      for (const at of mockStat.mock.invocationCallOrder) expect(at).toBeLessThan(commitAt);
    });
  });

  // #6: the bytes written, the temp file's extension (Linux backends infer the
  // format from it) and the reported mimeType all follow one effective format.
  describe('effective image format', () => {
    const DIR = '/home/user/Desktop/Screenshots';

    it.each([
      ['no format, .png path', undefined, 'shot.png', 'png', '.png', 'image/png'],
      ['no format, .jpg path', undefined, 'shot.jpg', 'jpg', '.jpg', 'image/jpeg'],
      ['no format, .JPEG path', undefined, 'shot.JPEG', 'jpg', '.jpg', 'image/jpeg'],
      ['no format, .webp path (PNG bytes)', undefined, 'shot.webp', 'png', '.png', 'image/png'],
      ['no format, no extension', undefined, 'shot', 'png', '.png', 'image/png'],
      ['format jpg, .jpg path', 'jpg', 'shot.jpg', 'jpg', '.jpg', 'image/jpeg'],
      ['format jpg, .webp path', 'jpg', 'shot.webp', 'jpg', '.jpg', 'image/jpeg'],
      ['format png, .PNG path', 'png', 'shot.PNG', 'png', '.png', 'image/png'],
    ])('%s', async (_label, format, name, effective, tmpExt, mime) => {
      const dest = `${DIR}/${name}`;
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: dest });
      mockExistsSync.mockReturnValueOnce(true);

      const result = await capturedHandler({ mode: 'fullscreen', ...(format ? { format } : {}) }, makeCtx().ctx);

      const tmp = `${DIR}/_shot-tmp${tmpExt}`;
      expect(result.isError).toBeUndefined();
      expect(mockProvider.captureFullscreen).toHaveBeenCalledWith(
        expect.objectContaining({ outputPath: tmp, format: effective }));
      expect(mockCommitOutput).toHaveBeenCalledWith(tmp, dest);
      expect(result.structuredContent.mimeType).toBe(mime);
      expect(result.structuredContent.path).toBe(dest);
    });

    it('defaults the generated file name to .png when no format is given', async () => {
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: `${DIR}/system-screenshot-x.png` });
      mockExistsSync.mockReturnValueOnce(true);
      await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);
      expect(mockValidateOutputPath.mock.calls[0][1]).toBe('system-screenshot-2024-01-01T00-00-00-000Z.png');
    });

    it.each([
      ['jpg', 'shot.png'],
      ['jpg', 'shot.PNG'],
      ['png', 'shot.jpg'],
      ['png', 'shot.jpeg'],
    ])('format %s with %s is a validation error, before any capture', async (format, name) => {
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: `${DIR}/${name}` });
      mockExistsSync.mockReturnValueOnce(true);

      const result = await capturedHandler({ mode: 'fullscreen', format }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/^format "(png|jpg)" does not match the outputPath extension/);
      expect(result.structuredContent).toBeUndefined();
      expect(mockProvider.captureFullscreen).not.toHaveBeenCalled();
      expect(mockCommitOutput).not.toHaveBeenCalled();
    });
  });

  describe('cancellation', () => {
    it('system: abort during delay rejects and removes tmp', async () => {
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      const ac = new AbortController();
      // Behaves like the provider's sleep(delay, signal): rejects when the signal aborts
      mockProvider.captureFullscreen.mockImplementationOnce((opts: { signal?: AbortSignal }) =>
        new Promise<void>((_, reject) => {
          if (!opts.signal) { reject(new Error('no signal passed')); return; }
          opts.signal.addEventListener('abort', () => reject(opts.signal!.reason), { once: true });
          setTimeout(() => ac.abort(), 0);
        }));

      const result = await capturedHandler({ mode: 'fullscreen', delay: 5 }, makeCtx({ signal: ac.signal }).ctx);

      expect(mockProvider.captureFullscreen).toHaveBeenCalledWith(
        expect.objectContaining({ outputPath: TMP, delay: 5, signal: ac.signal }));
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('System screenshot cancelled');
      expect(result.structuredContent).toBeUndefined();
      expect(mockCommitOutput).not.toHaveBeenCalled();
      expect(mockDiscardTemp).toHaveBeenCalledWith(TMP, { aborted: true });
    });

    it('system: abort after capture but before commit never commits and removes tmp', async () => {
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);
      const ac = new AbortController();
      mockStat.mockImplementationOnce(async () => {
        ac.abort();
        return { size: 777 } as Awaited<ReturnType<typeof stat>>;
      });

      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx({ signal: ac.signal }).ctx);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('System screenshot cancelled');
      expect(mockCommitOutput).not.toHaveBeenCalled();
      expect(mockDiscardTemp).toHaveBeenCalledWith(TMP, { aborted: true });
    });
  });
  describe('temp cleanup flag', () => {
    it('finally passes aborted: true to discardTemp after a cancel', async () => {
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);
      const ac = new AbortController();
      mockStat.mockImplementationOnce(async () => {
        ac.abort();
        return { size: 777 } as Awaited<ReturnType<typeof stat>>;
      });

      await capturedHandler({ mode: 'fullscreen' }, makeCtx({ signal: ac.signal }).ctx);

      expect(mockDiscardTemp).toHaveBeenCalledWith(TMP, { aborted: true });
    });

    it('finally passes aborted: false on success', async () => {
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);

      await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

      expect(mockDiscardTemp).toHaveBeenCalledWith(TMP, { aborted: false });
    });
  });

  // D8a / #3: once the commit succeeds the file is saved; a cancel that lands
  // after that point must not turn the call into an error or delete it.
  describe('cancel after commit', () => {
    it('system: a cancel during the commit keeps the saved file and returns success', async () => {
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);
      const ac = new AbortController();
      mockCommitOutput.mockImplementationOnce(async (_tmp, finalPath) => {
        ac.abort();
        return { path: finalPath, renamed: false };
      });

      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx({ signal: ac.signal }).ctx);

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent.path).toBe(DEST);
      expect(result.content[0].text).toBe('System screenshot saved: ' + DEST);
      expect(mockDiscardTemp).not.toHaveBeenCalledWith(DEST, expect.anything());
    });

    it('system, policy all: a cancel during inlining keeps the file, success with inline.reason cancelled', async () => {
      inlineState.policy = 'all';
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);
      const ac = new AbortController();
      mockBuildInlineImage.mockImplementationOnce(async () => {
        ac.abort();
        return { ok: false, reason: 'cancelled' };
      });

      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx({ signal: ac.signal }).ctx);

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent.path).toBe(DEST);
      expect(result.structuredContent.inline).toEqual({ included: false, reason: 'cancelled' });
      expect(mockDiscardTemp).not.toHaveBeenCalledWith(DEST, expect.anything());
    });
  });

  describe('inline images', () => {
    const IMAGE = { type: 'image' as const, data: 'BBBB', mimeType: 'image/jpeg' };

    it('system, policy web: no image block, reason \'disabled\'', async () => {
      inlineState.policy = 'web';
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);

      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

      expect(result.isError).toBeUndefined();
      expect(mockBuildInlineImage).not.toHaveBeenCalled();
      expect(result.structuredContent.inline).toEqual({ included: false, reason: 'disabled' });
      expect(result.content.some((b: { type: string }) => b.type === 'image')).toBe(false);
      expect(result.content).toHaveLength(2);
    });

    it('system, policy all: image present', async () => {
      inlineState.policy = 'all';
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);
      mockBuildInlineImage.mockResolvedValueOnce({ ok: true, image: IMAGE, width: 1568, height: 980, cropped: false });
      const ac = new AbortController();

      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx({ signal: ac.signal }).ctx);

      expect(result.isError).toBeUndefined();
      expect(mockBuildInlineImage).toHaveBeenCalledWith(DEST, expect.objectContaining({ signal: ac.signal }));
      expect(mockCommitOutput.mock.invocationCallOrder[0]).toBeLessThan(mockBuildInlineImage.mock.invocationCallOrder[0]);
      expect(result.structuredContent.inline).toEqual({ included: true, width: 1568, height: 980, cropped: false });
      expect(result.content).toEqual([
        { type: 'text', text: 'System screenshot saved: ' + DEST },
        IMAGE,
        { type: 'text', text: JSON.stringify(result.structuredContent) },
      ]);
      expect(() => systemOutputSchema.strict().parse(result.structuredContent)).not.toThrow();
    });

    it('system, policy all: inlines the committed (renamed) path', async () => {
      const RENAMED = '/home/user/Desktop/Screenshots/screenshot-1.png';
      inlineState.policy = 'all';
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);
      mockCommitOutput.mockResolvedValueOnce({ path: RENAMED, renamed: true });
      mockBuildInlineImage.mockResolvedValueOnce({ ok: true, image: IMAGE, width: 1568, height: 980, cropped: false });

      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

      expect(mockBuildInlineImage.mock.calls[0][0]).toBe(RENAMED);
      expect(result.structuredContent.path).toBe(RENAMED);
    });

    it('system, policy none: never inlines', async () => {
      inlineState.policy = 'none';
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);

      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

      expect(mockBuildInlineImage).not.toHaveBeenCalled();
      expect(result.structuredContent.inline).toEqual({ included: false, reason: 'disabled' });
    });

    it('system: inline failure still returns success with the reason in structuredContent', async () => {
      inlineState.policy = 'all';
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockExistsSync.mockReturnValueOnce(true);
      mockBuildInlineImage.mockResolvedValueOnce({ ok: false, reason: 'busy' });

      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent.inline).toEqual({ included: false, reason: 'busy' });
      expect(result.content).toEqual([
        { type: 'text', text: 'System screenshot saved: ' + DEST },
        { type: 'text', text: 'Image not inlined: busy.' },
        { type: 'text', text: JSON.stringify(result.structuredContent) },
      ]);
      expect(mockDiscardTemp).not.toHaveBeenCalledWith(DEST, expect.anything());
    });

    it('system: err results never inline', async () => {
      inlineState.policy = 'all';
      mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
      mockProvider.captureFullscreen.mockRejectedValueOnce(new Error('boom'));

      const result = await capturedHandler({ mode: 'fullscreen' }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(mockBuildInlineImage).not.toHaveBeenCalled();
    });
  });
});
