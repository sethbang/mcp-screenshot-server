import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock dependencies ──────────────────────────────────────────────────────

vi.mock('../../src/config/runtime.js', () => ({
  defaultOutDir: '/home/user/Desktop/Screenshots',
  ensureDefaultDirectory: vi.fn(),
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
}));

vi.mock('fs', () => ({
  existsSync: vi.fn(),
  mkdirSync: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  unlink: vi.fn(),
}));

vi.mock('../../src/utils/output-file.js', () => ({
  tempPathFor: (p: string) => p.replace(/[^/]+(\.[a-z]+)$/, '_shot-tmp$1'),
  commitOutput: vi.fn(),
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
import { commitOutput } from '../../src/utils/output-file.js';
import { unlink } from 'node:fs/promises';
import { existsSync } from 'fs';

const mockValidateOutputPath = vi.mocked(validateOutputPath);
const mockCommitOutput = vi.mocked(commitOutput);
const mockUnlink = vi.mocked(unlink);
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
    mockProvider.captureFullscreen.mockResolvedValue(undefined);
    mockProvider.captureWindow.mockResolvedValue(undefined);
    mockProvider.captureRegion.mockResolvedValue(undefined);
    mockProvider.isAvailable.mockResolvedValue(true);
    mockUnlink.mockResolvedValue(undefined);
    mockCommitOutput.mockImplementation(async (_tmp, finalPath) => ({ path: finalPath, renamed: false }));
  });

  it('returns error when path validation fails', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: false,
      error: 'Path outside allowed directories',
    });

    const result = await capturedHandler({ mode: 'fullscreen' });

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

    const result = await capturedHandler({ mode: 'fullscreen' });

    // The provider writes the temp file, never the final name
    expect(mockProvider.captureFullscreen).toHaveBeenCalledWith(
      expect.objectContaining({ outputPath: TMP })
    );
    expect(mockExistsSync).toHaveBeenCalledWith(TMP);
    expect(mockCommitOutput).toHaveBeenCalledWith(TMP, DEST);
    expect(result.content[0].text).toBe(`System screenshot saved: ${DEST}`);
    expect(result.isError).toBeUndefined();
    expect(mockUnlink).toHaveBeenCalledWith(TMP);
  });

  it('system: returns renamed path when target exists', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
    mockExistsSync.mockReturnValueOnce(true);
    mockCommitOutput.mockResolvedValueOnce({ path: '/home/user/Desktop/Screenshots/screenshot-1.png', renamed: true });

    const result = await capturedHandler({ mode: 'fullscreen' });

    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toBe('System screenshot saved: /home/user/Desktop/Screenshots/screenshot-1.png');
  });

  it('does not commit when the provider throws, and removes the temp file', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
    mockProvider.captureFullscreen.mockRejectedValueOnce(new Error('screencapture failed'));

    const result = await capturedHandler({ mode: 'fullscreen' });

    expect(result.isError).toBe(true);
    expect(mockCommitOutput).not.toHaveBeenCalled();
    expect(mockUnlink).toHaveBeenCalledWith(TMP);
  });

  it('reports a commit failure as a system screenshot error', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: DEST });
    mockExistsSync.mockReturnValueOnce(true);
    mockCommitOutput.mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));

    const result = await capturedHandler({ mode: 'fullscreen' });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('System screenshot error: EACCES: permission denied');
    expect(mockUnlink).toHaveBeenCalledWith(TMP);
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
    });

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

    const result = await capturedHandler({ mode: 'fullscreen' });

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

    const result = await capturedHandler({ mode: 'window', windowId: 42 });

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

    const result = await capturedHandler({ mode: 'window', windowName: 'Safari' });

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

    const result = await capturedHandler({ mode: 'window', windowName: 'NonExistentApp' });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Window not found: NonExistentApp');
  });

  it('returns error in region mode without region coordinates', async () => {
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });

    const result = await capturedHandler({ mode: 'region' });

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
    });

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

    const result = await capturedHandler({ mode: 'fullscreen' });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('No screenshot tools found');
  });
});
