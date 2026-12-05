/**
 * Integration tests for the take_screenshot tool with real Puppeteer.
 *
 * Unlike unit tests which mock everything, these tests launch a real Chromium
 * browser against a local HTTP test server and write real files to disk.
 *
 * We mock only:
 * - config/runtime.js: to point at a temp output directory and provide a test semaphore
 * - config/index.js: to set allowed output dirs to our temp directory
 * - validators/url.js: to allow our local 127.0.0.1 test server (URL validation
 *   has its own integration tests in url.integration.test.ts)
 *
 * Everything else runs for real: Puppeteer, path validation, filesystem I/O.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { makeCtx } from '../helpers/ctx.js';
import { existsSync, statSync, readFileSync, readdirSync } from 'node:fs';
import puppeteer, { type Browser } from 'puppeteer';
import { tmpdir } from 'node:os';
import { createTempTestDir, type TempTestDir } from '../helpers/temp-dir.js';
import { createTestServer, type TestServer } from '../helpers/test-server.js';
import { Semaphore } from '../../src/utils/semaphore.js';
import sharp from 'sharp';

let tmp: TempTestDir;
let server: TestServer;

// Mock config to use test-specific directories
const testSemaphore = new Semaphore(3);

vi.mock('../../src/config/runtime.js', async (importActual) => ({
  ...(await importActual<typeof import('../../src/config/runtime.js')>()),
  get defaultOutDir() { return tmp.allowed; },
  ensureDefaultDirectory: vi.fn(),
  puppeteerSemaphore: {
    tryAcquire: () => testSemaphore.tryAcquire(),
    release: () => testSemaphore.release(),
  },
}));

vi.mock('../../src/config/index.js', async (importActual) => ({
  ...(await importActual<typeof import('../../src/config/index.js')>()),
  get ALLOWED_OUTPUT_DIRS() { return [tmp.allowed, tmpdir()]; },
  MAX_CONCURRENT_SCREENSHOTS: 3,
  ALLOW_LOCAL: false,
  SCREENSHOT_DEADLINE_MS: 20_000,
  INLINE_POLICY: 'web',
}));

// Mock URL validator to allow our local test server.
// URL validation is covered by its own integration tests.
vi.mock('../../src/validators/url.js', () => ({
  validateUrl: vi.fn().mockImplementation(async (url: string) => {
    try {
      const parsed = new URL(url);
      // Allow our test server and block everything else
      if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
        return { valid: true, resolvedIp: '127.0.0.1', hostname: parsed.hostname };
      }
      // Block cloud metadata / private IPs (for redirect tests)
      if (parsed.hostname === '169.254.169.254' || parsed.hostname === '10.0.0.1') {
        return { valid: false, error: 'Access to blocked IP' };
      }
      return { valid: false, error: `Blocked in test: ${url}` };
    } catch {
      return { valid: false, error: 'Invalid URL format' };
    }
  }),
  // The test server lives on loopback; treat every connected IP as allowed.
  isBlockedIp: vi.fn().mockReturnValue({ blocked: false }),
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

import { registerTakeScreenshot } from '../../src/tools/take-screenshot.js';
import { McpServer } from '@modelcontextprotocol/server';

beforeAll(async () => {
  tmp = await createTempTestDir();
  server = await createTestServer();

  const mcpServer = new McpServer({ name: 'test', version: '1.0.0' } as any);
  registerTakeScreenshot(mcpServer);
}, 15_000);

afterAll(async () => {
  await server?.close();
  await tmp?.cleanup();
});

describe('take_screenshot — real Puppeteer', () => {
  it('captures a basic screenshot and writes a PNG to disk', async () => {
    const result = await capturedHandler({
      url: `${server.url}/simple.html`,
      outputPath: `${tmp.allowed}/basic.png`,
    }, makeCtx().ctx);

    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain('Screenshot saved');

    // Verify real file was created
    const filePath = `${tmp.allowed}/basic.png`;
    expect(existsSync(filePath)).toBe(true);
    expect(statSync(filePath).size).toBeGreaterThan(0);

    // Verify PNG magic bytes
    const header = readFileSync(filePath).subarray(0, 8);
    expect(header[0]).toBe(0x89);
    expect(header[1]).toBe(0x50); // P
    expect(header[2]).toBe(0x4e); // N
    expect(header[3]).toBe(0x47); // G
  }, 30_000);

  it('captures with custom viewport dimensions', async () => {
    const result = await capturedHandler({
      url: `${server.url}/simple.html`,
      width: 800,
      height: 600,
      outputPath: `${tmp.allowed}/viewport.png`,
    }, makeCtx().ctx);

    expect(result.isError).toBeUndefined();
    expect(existsSync(`${tmp.allowed}/viewport.png`)).toBe(true);
  }, 30_000);

  it('captures a specific element by CSS selector', async () => {
    const result = await capturedHandler({
      url: `${server.url}/simple.html`,
      selector: '#target',
      outputPath: `${tmp.allowed}/element.png`,
    }, makeCtx().ctx);

    expect(result.isError).toBeUndefined();
    expect(existsSync(`${tmp.allowed}/element.png`)).toBe(true);
  }, 30_000);

  it('returns error when selector does not exist', async () => {
    const result = await capturedHandler({
      url: `${server.url}/simple.html`,
      selector: '#nonexistent',
      outputPath: `${tmp.allowed}/missing.png`,
    }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Element not found');
  }, 30_000);

  it('captures full page content', async () => {
    const result = await capturedHandler({
      url: `${server.url}/tall-page.html`,
      fullPage: true,
      outputPath: `${tmp.allowed}/fullpage.png`,
    }, makeCtx().ctx);

    expect(result.isError).toBeUndefined();
    expect(existsSync(`${tmp.allowed}/fullpage.png`)).toBe(true);

    // Full page screenshot should be larger than a viewport-only screenshot
    const fullPageSize = statSync(`${tmp.allowed}/fullpage.png`).size;
    expect(fullPageSize).toBeGreaterThan(1000);
  }, 30_000);

  it('take_screenshot of a 1280-wide, 4000px-tall local page returns a cropped JPEG ≤ 1,000,000 base64 chars, height 1568 and width ≥ 1000', async () => {
    const out = `${tmp.allowed}/tall-inline.png`;
    const result = await capturedHandler({
      url: `${server.url}/tall-4000.html`,
      width: 1280,
      height: 800,
      fullPage: true,
      outputPath: out,
    }, makeCtx().ctx);

    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toBe(`Screenshot saved: ${result.structuredContent.path}`);
    // The saved file is the full capture, untouched
    const saved = await sharp(readFileSync(out)).metadata();
    expect(saved).toMatchObject({ format: 'png', width: 1280, height: 4000 });

    const image = result.content[1];
    expect(image.type).toBe('image');
    expect(image.mimeType).toBe('image/jpeg');
    expect(image.data.length).toBeLessThanOrEqual(1_000_000);
    // Real sharp produced a real JPEG of the top region
    const inline = await sharp(Buffer.from(image.data, 'base64')).metadata();
    expect(inline.format).toBe('jpeg');
    expect(inline.height).toBe(1568);
    expect(inline.width).toBeGreaterThanOrEqual(1000);
    expect(result.structuredContent.inline).toEqual({
      included: true, width: inline.width, height: 1568, cropped: true,
    });
    expect(result.content[2]).toEqual({
      type: 'text', text: 'Inline copy shows the top of the capture; the full image is in the file.',
    });
    expect(JSON.parse(result.content[3].text)).toEqual(result.structuredContent);
  }, 30_000);

  it('waits for a dynamically added element before capture', async () => {
    const result = await capturedHandler({
      url: `${server.url}/delayed-element.html`,
      waitForSelector: '#delayed',
      outputPath: `${tmp.allowed}/delayed.png`,
    }, makeCtx().ctx);

    expect(result.isError).toBeUndefined();
    expect(existsSync(`${tmp.allowed}/delayed.png`)).toBe(true);
  }, 30_000);

  it('blocks a redirect to a cloud metadata IP', async () => {
    const result = await capturedHandler({
      url: `${server.url}/redirect-evil`,
      outputPath: `${tmp.allowed}/evil.png`,
    }, makeCtx().ctx);

    // The redirect to 169.254.169.254 should be blocked by the request interceptor.
    // This results in a navigation error since the redirect target is aborted.
    expect(result.isError).toBe(true);
  }, 30_000);

  // #8: the interceptor aborts a client-side navigation to a blocked address;
  // the call must fail instead of saving Chrome's error page as a success.
  it.each(['/js-nav-private', '/js-nav-private-late'])(
    'a JS navigation to a blocked address (%s) returns err and saves nothing',
    async (route) => {
      const name = `js-nav${route.endsWith('late') ? '-late' : ''}.png`;
      const result = await capturedHandler({
        url: `${server.url}${route}`,
        outputPath: `${tmp.allowed}/${name}`,
      }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('10.0.0.1');
      expect(existsSync(`${tmp.allowed}/${name}`)).toBe(false);
      expect(readdirSync(tmp.allowed).filter(f => f.startsWith('_shot-'))).toEqual([]);
    },
    30_000,
  );

  it('follows a redirect to a safe local endpoint', async () => {
    const result = await capturedHandler({
      url: `${server.url}/redirect-ok`,
      outputPath: `${tmp.allowed}/redirect-ok.png`,
    }, makeCtx().ctx);

    expect(result.isError).toBeUndefined();
    expect(existsSync(`${tmp.allowed}/redirect-ok.png`)).toBe(true);
  }, 30_000);

  it('blocks window.open() popups without hanging or leaking a permit', async () => {
    const before = testSemaphore.available;
    const started = Date.now();
    const result = await capturedHandler({
      url: `${server.url}/popup.html`,
      outputPath: `${tmp.allowed}/popup.png`,
    }, makeCtx().ctx);

    // Must return well inside the deadline (the bug: screenshot() never resolved)
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(result.isError).toBeUndefined();
    expect(existsSync(`${tmp.allowed}/popup.png`)).toBe(true);
    // The popup's URL must never reach the network (SSRF bypass)
    expect(server.requests.filter(r => r.startsWith('/popup-target'))).toEqual([]);
    // Permit returned to the pool
    expect(testSemaphore.available).toBe(before);
  }, 30_000);

  it('rejects path traversal in outputPath', async () => {
    const result = await capturedHandler({
      url: `${server.url}/simple.html`,
      outputPath: `${tmp.allowed}/../../etc/test.png`,
    }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Output path validation failed');
  }, 30_000);

  // SEC-004: outputPath naming an allowed root (the "~/Downloads" case) used to
  // write <root>-1 and a _shot-* temp file into the root's parent.
  it.each([
    ['an allowed root', () => tmp.allowed],
    ['an existing subdirectory', () => `${tmp.allowed}/sub`],
  ])('outputPath set to %s errors and writes nothing anywhere', async (_label, input) => {
    const parentBefore = readdirSync(tmp.root).sort();
    const allowedBefore = readdirSync(tmp.allowed).sort();
    const subBefore = readdirSync(`${tmp.allowed}/sub`).sort();

    const result = await capturedHandler({
      url: `${server.url}/simple.html`,
      outputPath: input(),
    }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('outputPath is a directory');
    expect(readdirSync(tmp.root).sort()).toEqual(parentBefore);
    expect(readdirSync(tmp.allowed).sort()).toEqual(allowedBefore);
    expect(readdirSync(`${tmp.allowed}/sub`).sort()).toEqual(subBefore);
  }, 30_000);

  it('rejects when semaphore permits are exhausted', async () => {
    // Drain the semaphore manually, then verify the handler rejects
    const acquired: boolean[] = [];
    while (testSemaphore.tryAcquire()) {
      acquired.push(true);
    }

    try {
      const result = await capturedHandler({
        url: `${server.url}/simple.html`,
        outputPath: `${tmp.allowed}/sem-blocked.png`,
      }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('Concurrent screenshot limit reached');
    } finally {
      // Restore all permits
      for (const _ of acquired) {
        testSemaphore.release();
      }
    }
  }, 10_000);

  it('abort mid-navigation frees the slot', async () => {
    const launchSpy = vi.spyOn(puppeteer, 'launch');
    try {
      const before = testSemaphore.available;
      expect(before).toBe(3);
      const slowHits = () => server.requests.filter(r => r.startsWith('/slow-abort')).length;
      const controllers = [0, 1, 2].map(() => new AbortController());
      const calls = controllers.map((ac, i) => capturedHandler({
        url: `${server.url}/slow-abort?i=${i}`,
        outputPath: `${tmp.allowed}/aborted-${i}.png`,
      }, makeCtx({ signal: ac.signal }).ctx));

      // All three browsers are mid-navigation (the server has seen each request)
      await vi.waitFor(() => expect(slowHits()).toBe(3), { timeout: 30_000, interval: 50 });

      // Positive control: every slot is taken
      const blocked = await capturedHandler({
        url: `${server.url}/simple.html`,
        outputPath: `${tmp.allowed}/abort-blocked.png`,
      }, makeCtx().ctx);
      expect(blocked.content[0].text).toContain('Concurrent screenshot limit reached');

      const abortedAt = Date.now();
      for (const ac of controllers) ac.abort();
      const results = await Promise.all(calls);
      // Immediately, not at the 20 s capture deadline
      expect(Date.now() - abortedAt).toBeLessThan(3_000);
      for (const r of results) {
        expect(r.isError).toBe(true);
        expect(r.content[0].text).toBe('Screenshot cancelled');
      }
      expect(testSemaphore.available).toBe(before);

      // Every aborted Chromium has exited (force-killed)
      const browsers = await Promise.all(
        launchSpy.mock.results.slice(0, 3).map(r => r.value as Promise<Browser>));
      expect(browsers).toHaveLength(3);
      for (const b of browsers) {
        const proc = b.process()!;
        await vi.waitFor(() => expect(proc.exitCode !== null || proc.signalCode !== null).toBe(true),
          { timeout: 5_000, interval: 50 });
      }

      // A 4th call gets a slot straight away and succeeds
      const fourth = await capturedHandler({
        url: `${server.url}/simple.html`,
        outputPath: `${tmp.allowed}/after-abort.png`,
      }, makeCtx().ctx);
      expect(fourth.isError).toBeUndefined();
      expect(existsSync(`${tmp.allowed}/after-abort.png`)).toBe(true);
      expect(testSemaphore.available).toBe(before);

      // Cancelled calls leave neither a final file nor a temp file
      const files = readdirSync(tmp.allowed);
      expect(files.filter(f => f.startsWith('aborted-'))).toEqual([]);
      expect(files.filter(f => f.startsWith('_shot-'))).toEqual([]);
    } finally {
      launchSpy.mockRestore();
    }
  }, 90_000);
});
