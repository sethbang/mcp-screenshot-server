/**
 * E2E tests for take_system_screenshot on macOS.
 *
 * These tests call the real `screencapture` binary and verify real image files
 * are produced. Skipped on non-macOS platforms.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { makeCtx } from '../helpers/ctx.js';
import { existsSync, readFileSync } from 'node:fs';
import { createTempTestDir, type TempTestDir } from '../helpers/temp-dir.js';
import { connectBuiltServer } from '../helpers/built-server.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let tmp: TempTestDir;

// Mock only config to point at test directories
vi.mock('../../src/config/runtime.js', async (importActual) => ({
  ...(await importActual<typeof import('../../src/config/runtime.js')>()),
  get defaultOutDir() { return tmp.allowed; },
  ensureDefaultDirectory: vi.fn(),
}));

vi.mock('../../src/config/index.js', async (importActual) => ({
  ...(await importActual<typeof import('../../src/config/index.js')>()),
  get ALLOWED_OUTPUT_DIRS() { return [tmp.allowed, '/tmp']; },
}));

// Capture the handler via McpServer mock
let capturedHandler: Function;

vi.mock('@modelcontextprotocol/server', () => ({
  McpServer: class {
    registerTool(_name: string, _schema: unknown, handler: Function) {
      capturedHandler = handler;
    }
  },
}));

import { registerTakeSystemScreenshot } from '../../src/tools/take-system-screenshot.js';
import { McpServer } from '@modelcontextprotocol/server';

const isMacOS = process.platform === 'darwin';

beforeAll(async () => {
  // createTempTestDir() makes symlinks, which Windows refuses without
  // Developer Mode; only the macOS in-process tests use it.
  if (isMacOS) tmp = await createTempTestDir();
  const mcpServer = new McpServer({ name: 'test', version: '1.0.0' } as any);
  registerTakeSystemScreenshot(mcpServer);
});

afterAll(async () => {
  await tmp?.cleanup();
});

describe.skipIf(!isMacOS)('take_system_screenshot — real screencapture', () => {
  it('captures fullscreen and produces a valid PNG', async () => {
    const dest = `${tmp.allowed}/fullscreen.png`;
    const result = await capturedHandler({
      mode: 'fullscreen',
      outputPath: dest,
    }, makeCtx().ctx);

    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain('System screenshot saved');
    expect(existsSync(dest)).toBe(true);

    // Verify PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    const header = readFileSync(dest).subarray(0, 8);
    expect(header[0]).toBe(0x89);
    expect(header[1]).toBe(0x50); // P
    expect(header[2]).toBe(0x4e); // N
    expect(header[3]).toBe(0x47); // G
  }, 15_000);

  it('captures a region and produces a file', async () => {
    const dest = `${tmp.allowed}/region.png`;
    const result = await capturedHandler({
      mode: 'region',
      region: { x: 0, y: 0, width: 100, height: 100 },
      outputPath: dest,
    }, makeCtx().ctx);

    expect(result.isError).toBeUndefined();
    expect(existsSync(dest)).toBe(true);
    expect(readFileSync(dest).length).toBeGreaterThan(0);
  }, 15_000);

  it('captures in JPG format with correct magic bytes', async () => {
    const dest = `${tmp.allowed}/screenshot.jpg`;
    const result = await capturedHandler({
      mode: 'fullscreen',
      format: 'jpg',
      outputPath: dest,
    }, makeCtx().ctx);

    expect(result.isError).toBeUndefined();
    expect(existsSync(dest)).toBe(true);

    // Verify JPEG magic bytes: FF D8 FF
    const header = readFileSync(dest).subarray(0, 3);
    expect(header[0]).toBe(0xff);
    expect(header[1]).toBe(0xd8);
    expect(header[2]).toBe(0xff);
  }, 15_000);

  it('rejects path traversal before screencapture runs', async () => {
    const result = await capturedHandler({
      mode: 'fullscreen',
      outputPath: `${tmp.allowed}/../../etc/test.png`,
    }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Output path validation failed');
  });
});

describe.skipIf(!isMacOS)('MacOSProvider.isAvailable — real check', () => {
  it('returns true when screencapture is present', async () => {
    // Import the provider directly to test isAvailable
    const { getScreenshotProvider } = await import('../../src/utils/screenshot-provider.js');
    const provider = await getScreenshotProvider();
    expect(provider.platform).toBe('macOS');
    expect(await provider.isAvailable()).toBe(true);
  });
});

// Runs wherever a real capture works: macOS, Windows (CI desktop session) and
// Linux with a display (the Docker job's Xvfb).
const canCapture = process.platform === 'darwin' || process.platform === 'win32'
  || (process.platform === 'linux' && !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY));

describe.skipIf(!canCapture)('take_system_screenshot inline policy — built server, real sharp', () => {
  type Block = { type: string; text?: string; data?: string; mimeType?: string };
  // Plain temp dir (no symlinks) so this also runs on Windows.
  let outDir: string;
  beforeAll(async () => { outDir = await mkdtemp(join(tmpdir(), 'mcp-inline-e2e-')); });
  afterAll(async () => { await rm(outDir, { recursive: true, force: true }); });

  async function capture(env: Record<string, string | undefined>, name: string) {
    const client = await connectBuiltServer(env);
    try {
      return await client.callTool({
        name: 'take_system_screenshot',
        arguments: { mode: 'region', region: { x: 0, y: 0, width: 400, height: 300 }, outputPath: join(outDir, `${name}.png`) },
      });
    } finally {
      await client.close();
    }
  }

  it('system screenshot with SCREENSHOT_INLINE=all returns an image; default does not', async () => {
    const all = await capture({ SCREENSHOT_INLINE: 'all' }, 'inline-all');
    expect(all.isError).toBeUndefined();
    const allContent = all.content as Block[];
    const allSc = all.structuredContent as Record<string, any>;
    expect(allContent[0].text).toBe(`System screenshot saved: ${allSc.path}`);
    expect(allContent[1].type).toBe('image');
    expect(allContent[1].mimeType).toBe('image/jpeg');
    expect([...Buffer.from(allContent[1].data!, 'base64').subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(allSc.inline).toMatchObject({ included: true });

    const def = await capture({ SCREENSHOT_INLINE: undefined }, 'inline-default');
    expect(def.isError).toBeUndefined();
    const defContent = def.content as Block[];
    expect(defContent.some(b => b.type === 'image')).toBe(false);
    expect((def.structuredContent as Record<string, any>).inline).toEqual({ included: false, reason: 'disabled' });
  }, 60_000);
});
