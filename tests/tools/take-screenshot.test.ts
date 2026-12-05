import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeCtx } from '../helpers/ctx.js';

// Mock config/runtime before imports
const mockSemaphore = {
  tryAcquire: vi.fn().mockReturnValue(true),
  release: vi.fn(),
};

// Inline policy is a module constant; the getter lets each test pick one.
const { inlineState, mockBuildInlineImage } = vi.hoisted(() => ({
  inlineState: { policy: 'none' as 'web' | 'all' | 'none' },
  mockBuildInlineImage: vi.fn(),
}));

vi.mock('../../src/config/runtime.js', () => ({
  defaultOutDir: '/home/user/Desktop/Screenshots',
  ensureDefaultDirectory: vi.fn(),
  inlineSemaphore: {},
  puppeteerSemaphore: {
    tryAcquire: (...args: unknown[]) => mockSemaphore.tryAcquire(...args),
    release: (...args: unknown[]) => mockSemaphore.release(...args),
  },
}));

vi.mock('../../src/config/index.js', async (importActual) => ({
  ...(await importActual<typeof import('../../src/config/index.js')>()),
  ALLOWED_OUTPUT_DIRS: ['/home/user/Desktop/Screenshots', '/tmp'],
  MAX_CONCURRENT_SCREENSHOTS: 3,
  ALLOW_LOCAL: false,
  SCREENSHOT_DEADLINE_MS: 1000,
  get INLINE_POLICY() { return inlineState.policy; },
}));

// Unit tests never load real sharp: buildInlineImage is replaced, the pure
// inlineEnabledFor is the real one.
vi.mock('../../src/utils/inline-image.js', async (importActual) => ({
  ...(await importActual<typeof import('../../src/utils/inline-image.js')>()),
  buildInlineImage: (...args: unknown[]) => mockBuildInlineImage(...args),
}));

vi.mock('../../src/validators/url.js', () => ({
  validateUrl: vi.fn(),
  isBlockedIp: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  unlink: vi.fn(),
  stat: vi.fn(),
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

vi.mock('../../src/utils/output-file.js', () => ({
  // Like the real one: same directory, the given extension or the destination's.
  tempPathFor: vi.fn((p: string, o: { ext?: string } = {}) =>
    p.replace(/[^/]+?(\.[A-Za-z]+)?$/, (_m, e?: string) => '_shot-tmp' + (o.ext ?? e ?? ''))),
  commitOutput: vi.fn(),
}));

const DEST = '/home/user/Desktop/Screenshots/screenshot.png';
const TMP = '/home/user/Desktop/Screenshots/_shot-tmp.png';

// Create mock page and browser
const mockPage = {
  setViewport: vi.fn(),
  setRequestInterception: vi.fn(),
  on: vi.fn(),
  goto: vi.fn(),
  waitForSelector: vi.fn(),
  $: vi.fn(),
  screenshot: vi.fn(),
  url: vi.fn(),
  mainFrame: vi.fn(),
};
const MAIN_FRAME = { name: 'main' };
const CHILD_FRAME = { name: 'iframe' };

const mockProcess = {
  exitCode: null as number | null,
  signalCode: null as string | null,
  kill: vi.fn(),
};

const mockBrowser = {
  newPage: vi.fn().mockResolvedValue(mockPage),
  close: vi.fn(),
  on: vi.fn(),
};

vi.mock('puppeteer', () => ({
  default: {
    launch: vi.fn().mockResolvedValue({
      newPage: () => mockBrowser.newPage(),
      close: () => mockBrowser.close(),
      on: (...args: unknown[]) => mockBrowser.on(...args),
      process: () => mockProcess,
    }),
  },
}));

import puppeteer from 'puppeteer';
import { unlink, stat } from 'node:fs/promises';
import { webOutputSchema } from '../../src/tools/output-schemas.js';
import { validateUrl, isBlockedIp } from '../../src/validators/url.js';
import { validateOutputPath } from '../../src/validators/path.js';
import { commitOutput, tempPathFor } from '../../src/utils/output-file.js';
import { ensureDir } from '../../src/utils/helpers.js';

const mockCommitOutput = vi.mocked(commitOutput);
const mockEnsureDir = vi.mocked(ensureDir);
const mockLaunch = vi.mocked(puppeteer.launch);
const mockValidateUrl = vi.mocked(validateUrl);
const mockIsBlockedIp = vi.mocked(isBlockedIp);
const mockUnlink = vi.mocked(unlink);
const mockStat = vi.mocked(stat);
const mockValidateOutputPath = vi.mocked(validateOutputPath);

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

const server = new McpServer({ name: 'test', version: '1.0.0' } as any);
registerTakeScreenshot(server);

describe('take-screenshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inlineState.policy = 'none';
    mockSemaphore.tryAcquire.mockReturnValue(true);
    mockBrowser.newPage.mockResolvedValue(mockPage);
    mockBrowser.close.mockResolvedValue(undefined);
    mockPage.setViewport.mockResolvedValue(undefined);
    mockPage.setRequestInterception.mockResolvedValue(undefined);
    mockPage.on.mockReturnValue(undefined);
    mockPage.goto.mockResolvedValue(undefined);
    mockPage.screenshot.mockResolvedValue(undefined);
    mockPage.url.mockReturnValue('https://example.com/');
    mockPage.mainFrame.mockReturnValue(MAIN_FRAME);
    mockUnlink.mockResolvedValue(undefined);
    mockStat.mockResolvedValue({ size: 1234 } as Awaited<ReturnType<typeof stat>>);
    mockCommitOutput.mockImplementation(async (_tmp, finalPath) => ({ path: finalPath, renamed: false }));
    mockIsBlockedIp.mockImplementation((ip: string) =>
      ip === '10.0.0.5' ? { blocked: true, reason: 'private network' } : { blocked: false });
    mockProcess.exitCode = null;
    mockProcess.signalCode = null;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function validInputs() {
    mockValidateUrl.mockResolvedValueOnce({
      valid: true,
      resolvedIp: '93.184.216.34',
      hostname: 'example.com',
    });
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });
  }

  it('returns error when URL validation fails', async () => {
    mockValidateUrl.mockResolvedValueOnce({
      valid: false,
      error: 'Invalid URL format',
    });

    const result = await capturedHandler({ url: 'not-a-url' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('URL validation failed');
    // Should not have tried to acquire semaphore
    expect(mockSemaphore.tryAcquire).not.toHaveBeenCalled();
  });

  it('a tempPathFor failure returns a tool error and never takes a permit', async () => {
    validInputs();
    vi.mocked(tempPathFor).mockImplementationOnce(() => { throw new Error('refusing to write /x/_shot-1.png: outside the directory of /y/a.png'); });
    const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Screenshot error: refusing to write /x/_shot-1.png: outside the directory of /y/a.png');
    expect(mockSemaphore.tryAcquire).not.toHaveBeenCalled();
  });

  it('returns error when path validation fails', async () => {
    mockValidateUrl.mockResolvedValueOnce({
      valid: true,
      resolvedIp: '93.184.216.34',
      hostname: 'example.com',
    });
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: false,
      error: 'Path outside allowed directories',
    });

    const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Output path validation failed');
    // Should not have tried to acquire semaphore
    expect(mockSemaphore.tryAcquire).not.toHaveBeenCalled();
  });

  it('returns error when semaphore is exhausted', async () => {
    mockValidateUrl.mockResolvedValueOnce({
      valid: true,
      resolvedIp: '93.184.216.34',
      hostname: 'example.com',
    });
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });
    mockSemaphore.tryAcquire.mockReturnValueOnce(false);

    const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Concurrent screenshot limit reached');
  });

  it('returns ok on successful screenshot', async () => {
    mockValidateUrl.mockResolvedValueOnce({
      valid: true,
      resolvedIp: '93.184.216.34',
      hostname: 'example.com',
    });
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });

    const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

    expect(result.content[0].text).toContain('Screenshot saved');
    expect(result.isError).toBeUndefined();
    // Semaphore should be released
    expect(mockSemaphore.release).toHaveBeenCalled();
  });

  it('releases semaphore even when browser operation fails', async () => {
    mockValidateUrl.mockResolvedValueOnce({
      valid: true,
      resolvedIp: '93.184.216.34',
      hostname: 'example.com',
    });
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });
    mockPage.goto.mockRejectedValueOnce(new Error('Navigation timeout'));

    const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Screenshot error');
    // Semaphore must still be released
    expect(mockSemaphore.release).toHaveBeenCalled();
  });

  it('does not crash if browser.close() throws', async () => {
    mockValidateUrl.mockResolvedValueOnce({
      valid: true,
      resolvedIp: '93.184.216.34',
      hostname: 'example.com',
    });
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });
    mockBrowser.close.mockRejectedValueOnce(new Error('browser already closed'));

    const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

    // Should still return ok (browser close error is swallowed)
    expect(result.content[0].text).toContain('Screenshot saved');
    expect(mockSemaphore.release).toHaveBeenCalled();
  });

  it('pins IPv4 address in host-resolver-rules without brackets', async () => {
    mockValidateUrl.mockResolvedValueOnce({
      valid: true,
      resolvedIp: '93.184.216.34',
      hostname: 'example.com',
    });
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });

    await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

    expect(mockLaunch).toHaveBeenCalledWith(expect.objectContaining({
      args: expect.arrayContaining([
        '--host-resolver-rules=MAP example.com 93.184.216.34',
      ]),
    }));
  });

  it('wraps IPv6 address in brackets for host-resolver-rules', async () => {
    mockValidateUrl.mockResolvedValueOnce({
      valid: true,
      resolvedIp: '2001:db8::1',
      hostname: 'ipv6host.example',
    });
    mockValidateOutputPath.mockResolvedValueOnce({
      valid: true,
      path: '/home/user/Desktop/Screenshots/screenshot.png',
    });

    await capturedHandler({ url: 'https://ipv6host.example' }, makeCtx().ctx);

    expect(mockLaunch).toHaveBeenCalledWith(expect.objectContaining({
      args: expect.arrayContaining([
        '--host-resolver-rules=MAP ipv6host.example [2001:db8::1]',
      ]),
    }));
  });

  describe('navigation response IP check (DNS rebinding on redirects/iframes)', () => {
    function fakeResponse(url: string, ip: string | undefined, isNavigation = true) {
      return {
        url: () => url,
        remoteAddress: () => ({ ip, port: 443 }),
        request: () => ({ isNavigationRequest: () => isNavigation }),
      };
    }

    /** Emit the given responses through the page's 'response' listener. */
    function emitResponses(...responses: ReturnType<typeof fakeResponse>[]) {
      const call = mockPage.on.mock.calls.find(([event]) => event === 'response');
      expect(call).toBeDefined();
      for (const res of responses) (call![1] as (r: unknown) => void)(res);
    }

    beforeEach(() => {
      mockValidateUrl.mockResolvedValueOnce({
        valid: true,
        resolvedIp: '93.184.216.34',
        hostname: 'example.com',
      });
      mockValidateOutputPath.mockResolvedValueOnce({
        valid: true,
        path: '/home/user/Desktop/Screenshots/screenshot.png',
      });
    });

    it('fails when a redirect hop connected to a blocked IP', async () => {
      mockPage.goto.mockImplementationOnce(async () => {
        emitResponses(
          fakeResponse('https://example.com/', '93.184.216.34'),
          fakeResponse('https://rebind.example/', '10.0.0.5'),
        );
      });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('rebind.example');
      expect(result.content[0].text).toContain('10.0.0.5');
      expect(mockPage.screenshot).not.toHaveBeenCalled();
      expect(mockSemaphore.release).toHaveBeenCalled();
    });

    it('web: blocked navigation never commits', async () => {
      mockPage.screenshot.mockImplementationOnce(async () => {
        emitResponses(fakeResponse('https://iframe.example/', '10.0.0.5'));
      });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('iframe.example');
      expect(mockCommitOutput).not.toHaveBeenCalled();
      // The file that gets discarded is the one the screenshot was written to
      expect(mockPage.screenshot).toHaveBeenCalledWith(expect.objectContaining({ path: TMP }));
      expect(mockUnlink).toHaveBeenCalledWith(TMP);
      expect(mockUnlink.mock.invocationCallOrder[0]).toBeGreaterThan(mockPage.screenshot.mock.invocationCallOrder[0]);
      expect(mockUnlink).not.toHaveBeenCalledWith(DEST);
    });

    it('ignores subresource responses and responses without a remote address', async () => {
      mockPage.goto.mockImplementationOnce(async () => {
        emitResponses(
          fakeResponse('https://example.com/', '93.184.216.34'),
          fakeResponse('https://cdn.example/img.png', '10.0.0.5', false),
          fakeResponse('about:blank', undefined),
        );
      });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.content[0].text).toContain('Screenshot saved');
      expect(mockIsBlockedIp).toHaveBeenCalledTimes(1);
      expect(mockIsBlockedIp).toHaveBeenCalledWith('93.184.216.34', { allowLocal: false });
    });
  });

  it('keeps Chromium\'s popup blocker enabled', async () => {
    validInputs();

    await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

    expect(mockLaunch).toHaveBeenCalledWith(expect.objectContaining({
      ignoreDefaultArgs: expect.arrayContaining(['--disable-popup-blocking']),
    }));
  });

  it('closes any popup target that slips past the blocker', async () => {
    validInputs();

    await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

    const handler = mockBrowser.on.mock.calls.find(([event]) => event === 'targetcreated')?.[1];
    expect(handler).toBeTypeOf('function');

    const popupPage = { close: vi.fn().mockResolvedValue(undefined) };
    handler({ opener: () => ({}), page: () => Promise.resolve(popupPage) });
    const ownPage = { close: vi.fn() };
    handler({ opener: () => undefined, page: () => Promise.resolve(ownPage) });
    await Promise.resolve(); await Promise.resolve();

    expect(popupPage.close).toHaveBeenCalled();
    expect(ownPage.close).not.toHaveBeenCalled();
  });

  it('web: commits after capture and reports the committed path', async () => {
    validInputs();
    mockCommitOutput.mockResolvedValueOnce({ path: '/home/user/Desktop/Screenshots/screenshot-1.png', renamed: true });

    const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

    // The browser writes the temp file, never the final name
    expect(mockPage.screenshot).toHaveBeenCalledWith(expect.objectContaining({ path: TMP }));
    expect(mockCommitOutput).toHaveBeenCalledWith(TMP, DEST);
    // Commit happens after capture has finished, while the permit is still held
    expect(mockCommitOutput.mock.invocationCallOrder[0])
      .toBeGreaterThan(mockPage.screenshot.mock.invocationCallOrder[0]);
    expect(mockCommitOutput.mock.invocationCallOrder[0])
      .toBeLessThan(mockSemaphore.release.mock.invocationCallOrder[0]);
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toBe('Screenshot saved: /home/user/Desktop/Screenshots/screenshot-1.png');
    // finally{} removes any leftover temp
    expect(mockUnlink).toHaveBeenCalledWith(TMP);
  });

  it('writes an element capture to the temp file', async () => {
    validInputs();
    const el = { screenshot: vi.fn().mockResolvedValue(undefined) };
    mockPage.$.mockResolvedValueOnce(el);

    const result = await capturedHandler({ url: 'https://example.com', selector: '#hero' }, makeCtx().ctx);

    expect(el.screenshot).toHaveBeenCalledWith({ path: TMP });
    expect(mockCommitOutput).toHaveBeenCalledWith(TMP, DEST);
    expect(result.content[0].text).toBe(`Screenshot saved: ${DEST}`);
  });

  it('does not commit when the selector matches nothing', async () => {
    validInputs();
    mockPage.$.mockResolvedValueOnce(null);

    const result = await capturedHandler({ url: 'https://example.com', selector: '#missing' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Element not found: #missing');
    expect(mockCommitOutput).not.toHaveBeenCalled();
  });

  it('reports a commit failure as a screenshot error and still cleans up', async () => {
    validInputs();
    mockCommitOutput.mockRejectedValueOnce(new Error('no free file name after 1000 attempts'));

    const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Screenshot error: no free file name after 1000 attempts');
    expect(mockSemaphore.release).toHaveBeenCalledTimes(1);
    expect(mockUnlink).toHaveBeenCalledWith(TMP);
  });

  it('a slow commit is not cut off by the capture deadline', async () => {
    vi.useFakeTimers();
    validInputs();
    mockCommitOutput.mockImplementationOnce((_tmp, finalPath) =>
      new Promise(r => setTimeout(() => r({ path: finalPath, renamed: false }), 2000)));

    const pending = capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);
    await vi.advanceTimersByTimeAsync(2000);
    const result = await pending;

    expect(result.content[0].text).toBe(`Screenshot saved: ${DEST}`);
    // Graceful shutdown, not the timeout path's SIGKILL-only shutdown
    expect(mockBrowser.close).toHaveBeenCalled();
  });

  it('web: timeout never commits and removes tmp', async () => {
    vi.useFakeTimers();
    validInputs();
    let finishScreenshot!: () => void;
    mockPage.screenshot.mockReturnValueOnce(new Promise<void>(r => { finishScreenshot = r; }));

    const pending = capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;

    expect(result.content[0].text).toContain('timed out after 1000ms');
    expect(mockUnlink).toHaveBeenCalledWith(TMP);

    // The abandoned capture finishes writing the temp file after the handler returned
    mockUnlink.mockClear();
    finishScreenshot();
    await vi.advanceTimersByTimeAsync(0);
    expect(mockCommitOutput).not.toHaveBeenCalled();
    expect(mockUnlink).toHaveBeenCalledWith(TMP);
  });

  it('kills the browser and releases the permit when the deadline passes', async () => {
    vi.useFakeTimers();
    validInputs();
    // Simulates the popup wedge: screenshot() never settles
    mockPage.screenshot.mockReturnValueOnce(new Promise(() => {}));

    const pending = capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('timed out after 1000ms');
    // Graceful close is skipped on timeout — it would likely hang too
    expect(mockBrowser.close).not.toHaveBeenCalled();
    expect(mockProcess.kill).toHaveBeenCalledWith('SIGKILL');
    expect(mockSemaphore.release).toHaveBeenCalledTimes(1);
  });

  /** launch() stays pending until the returned finish/fail is called. */
  function deferLaunch() {
    const ctl = { finish: () => {}, fail: (_e: Error) => {} };
    mockLaunch.mockImplementationOnce(() => new Promise((resolve, reject) => {
      ctl.finish = () => resolve({
        newPage: () => mockBrowser.newPage(),
        close: () => mockBrowser.close(),
        on: (...args: unknown[]) => mockBrowser.on(...args),
        process: () => mockProcess,
      } as any);
      ctl.fail = reject;
    }));
    return ctl;
  }

  it('kills the browser when the deadline passes during launch, before releasing the permit', async () => {
    vi.useFakeTimers();
    validInputs();
    const launch = deferLaunch();

    const pending = capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);
    await vi.advanceTimersByTimeAsync(1000);
    // SEC-005: the Chromium being started still counts against the limit
    expect(mockSemaphore.release).not.toHaveBeenCalled();

    launch.finish();
    const result = await pending;
    expect(result.content[0].text).toContain('timed out');
    expect(mockProcess.kill).toHaveBeenCalledWith('SIGKILL');
    expect(mockProcess.kill.mock.invocationCallOrder[0])
      .toBeLessThan(mockSemaphore.release.mock.invocationCallOrder[0]);
    expect(mockSemaphore.release).toHaveBeenCalledTimes(1);
    expect(mockBrowser.newPage).not.toHaveBeenCalled();
  });

  it('falls back to SIGKILL when browser.close() hangs', async () => {
    vi.useFakeTimers();
    validInputs();
    mockBrowser.close.mockReturnValueOnce(new Promise(() => {}));

    const pending = capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;

    expect(result.content[0].text).toContain('Screenshot saved');
    expect(mockProcess.kill).toHaveBeenCalledWith('SIGKILL');
    expect(mockSemaphore.release).toHaveBeenCalledTimes(1);
  });

  it('does not signal a browser process that already exited', async () => {
    validInputs();
    mockBrowser.close.mockImplementationOnce(async () => { mockProcess.exitCode = 0; });

    await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

    expect(mockProcess.kill).not.toHaveBeenCalled();
  });
  // #8: a navigation the request interceptor aborts (a JS location change, a
  // meta refresh, a form post to a blocked host) must fail the call, not save
  // Chrome's error page as a success.
  describe('blocked navigation requests (interceptor)', () => {
    function fakeRequest(url: string, frame: object = MAIN_FRAME) {
      return {
        url: () => url,
        isNavigationRequest: () => true,
        frame: () => frame,
        continue: vi.fn(),
        abort: vi.fn(),
      };
    }

    /** Emit a request through the page's 'request' listener and let it settle. */
    async function emitRequest(req: ReturnType<typeof fakeRequest>) {
      const call = mockPage.on.mock.calls.find(([event]) => event === 'request');
      expect(call).toBeDefined();
      await (call![1] as (r: unknown) => Promise<void>)(req);
    }

    it('a main-frame navigation that fails validation returns err and never captures', async () => {
      validInputs();
      mockValidateUrl.mockResolvedValueOnce({ valid: false, error: 'private network' });
      const req = fakeRequest('http://10.0.0.1/');
      mockPage.goto.mockImplementationOnce(async () => { await emitRequest(req); });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(req.abort).toHaveBeenCalledWith('blockedbyclient');
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('URL validation failed: navigation to http://10.0.0.1/ blocked: private network');
      expect(mockPage.screenshot).not.toHaveBeenCalled();
      expect(mockCommitOutput).not.toHaveBeenCalled();
      expect(mockUnlink).toHaveBeenCalledWith(TMP);
    });

    it('reports the block even when goto() rejects because of the abort', async () => {
      validInputs();
      mockValidateUrl.mockResolvedValueOnce({ valid: false, error: 'private network' });
      mockPage.goto.mockImplementationOnce(async () => {
        await emitRequest(fakeRequest('http://10.0.0.1/'));
        throw new Error('net::ERR_BLOCKED_BY_CLIENT at https://example.com');
      });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('URL validation failed: navigation to http://10.0.0.1/ blocked: private network');
    });

    it('a block that lands during the capture never commits', async () => {
      validInputs();
      mockValidateUrl.mockResolvedValueOnce({ valid: false, error: 'private network' });
      mockPage.screenshot.mockImplementationOnce(async () => { await emitRequest(fakeRequest('http://10.0.0.1/')); });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(mockCommitOutput).not.toHaveBeenCalled();
      expect(mockUnlink).toHaveBeenCalledWith(TMP);
    });

    it('a validation error thrown for a main-frame navigation also blocks', async () => {
      validInputs();
      mockValidateUrl.mockRejectedValueOnce(new Error('resolver exploded'));
      const req = fakeRequest('https://odd.example/');
      mockPage.goto.mockImplementationOnce(async () => { await emitRequest(req); });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(req.abort).toHaveBeenCalledWith('failed');
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('https://odd.example/');
      expect(mockCommitOutput).not.toHaveBeenCalled();
    });

    it('an iframe navigation that fails validation is aborted but the capture succeeds', async () => {
      validInputs();
      mockValidateUrl.mockResolvedValueOnce({ valid: false, error: 'private network' });
      const req = fakeRequest('http://10.0.0.1/', CHILD_FRAME);
      mockPage.goto.mockImplementationOnce(async () => { await emitRequest(req); });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(req.abort).toHaveBeenCalledWith('blockedbyclient');
      expect(result.isError).toBeUndefined();
      expect(mockCommitOutput).toHaveBeenCalled();
    });

    it('a page that ends on Chrome\'s error page is a failure, not a capture', async () => {
      validInputs();
      mockPage.url.mockReturnValue('chrome-error://chromewebdata/');

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('chrome-error://');
      expect(result.structuredContent).toBeUndefined();
      expect(mockCommitOutput).not.toHaveBeenCalled();
      expect(mockUnlink).toHaveBeenCalledWith(TMP);
    });
    it('includes the main-frame HTTP status when the page ends on Chrome\'s error page', async () => {
      validInputs();
      mockPage.goto.mockResolvedValueOnce({ status: () => 500 });
      mockPage.url.mockReturnValue('chrome-error://chromewebdata/');

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(
        "Navigation failed: the page ended on Chrome's error page (HTTP 500 with an empty body)",
      );
      expect(mockCommitOutput).not.toHaveBeenCalled();
    });
  });

  describe('structured output', () => {
    it('first text block is byte-identical: \'Screenshot saved: \' + path', async () => {
      validInputs();
      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);
      expect(result.content[0]).toEqual({ type: 'text', text: 'Screenshot saved: ' + DEST });
    });

    it('success carries structuredContent with path, mimeType, bytes, inline.included === false, reason \'disabled\'', async () => {
      validInputs();
      mockPage.url.mockReturnValue('https://example.com/landing');

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toEqual({
        path: DEST,
        mimeType: 'image/png',
        bytes: 1234,
        inline: { included: false, reason: 'disabled' },
        url: 'https://example.com',
        finalUrl: 'https://example.com/landing',
      });
      expect('requestedPath' in result.structuredContent).toBe(false);
      // Sized from the temp file, before the commit
      expect(mockStat).toHaveBeenCalledWith(TMP);
      expect(mockStat.mock.invocationCallOrder[0]).toBeLessThan(mockCommitOutput.mock.invocationCallOrder[0]);
      // text + JSON only
      expect(result.content).toHaveLength(2);
      expect(JSON.parse(result.content[1].text)).toEqual(result.structuredContent);
      expect(() => webOutputSchema.strict().parse(result.structuredContent)).not.toThrow();
    });

    it('renamed capture sets requestedPath and a note', async () => {
      const renamed = '/home/user/Desktop/Screenshots/screenshot-1.png';
      validInputs();
      mockCommitOutput.mockResolvedValueOnce({ path: renamed, renamed: true });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.structuredContent.path).toBe(renamed);
      expect(result.structuredContent.requestedPath).toBe(DEST);
      expect(mockStat).toHaveBeenCalledWith(TMP);
      expect(mockStat).not.toHaveBeenCalledWith(renamed);
      expect(result.content).toEqual([
        { type: 'text', text: `Screenshot saved: ${renamed}` },
        { type: 'text', text: `Requested path existed; saved as ${renamed}` },
        { type: 'text', text: JSON.stringify(result.structuredContent) },
      ]);
      expect(() => webOutputSchema.strict().parse(result.structuredContent)).not.toThrow();
    });

    it('err results have no structuredContent', async () => {
      // URL validation failure
      mockValidateUrl.mockResolvedValueOnce({ valid: false, error: 'blocked' });
      const r1 = await capturedHandler({ url: 'http://10.0.0.1' }, makeCtx().ctx);
      // Element not found
      validInputs();
      mockPage.$.mockResolvedValueOnce(null);
      const r2 = await capturedHandler({ url: 'https://example.com', selector: '#nope' }, makeCtx().ctx);
      // Browser failure
      validInputs();
      mockPage.goto.mockRejectedValueOnce(new Error('net::ERR'));
      const r3 = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      for (const r of [r1, r2, r3]) {
        expect(r.isError).toBe(true);
        expect(r.structuredContent).toBeUndefined();
      }
    });
      it('a pre-commit stat failure returns err and never commits', async () => {
      validInputs();
      mockStat.mockRejectedValueOnce(new Error('ENOENT: temp gone'));

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(mockCommitOutput).not.toHaveBeenCalled();
      expect(mockUnlink).toHaveBeenCalledWith(TMP);
    });

    it('once the commit succeeds, no filesystem call follows that could turn it into an error', async () => {
      validInputs();
      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.isError).toBeUndefined();
      const commitAt = mockCommitOutput.mock.invocationCallOrder[0];
      for (const at of mockStat.mock.invocationCallOrder) expect(at).toBeLessThan(commitAt);
    });
  });

  // #7: Puppeteer picks the type from the path's extension (png, jpg/jpeg,
  // webp) and falls back to PNG for anything else, so mimeType must too.
  it.each([
    ['shot.gif', 'image/png'],
    ['shot', 'image/png'],
    ['shot.PNG', 'image/png'],
    ['shot.jpeg', 'image/jpeg'],
    ['shot.JPG', 'image/jpeg'],
    ['shot.webp', 'image/webp'],
  ])('web: outputPath %s reports mimeType %s', async (name, mime) => {
    const dest = `/home/user/Desktop/Screenshots/${name}`;
    mockValidateUrl.mockResolvedValueOnce({ valid: true, resolvedIp: '93.184.216.34', hostname: 'example.com' });
    mockValidateOutputPath.mockResolvedValueOnce({ valid: true, path: dest });

    const result = await capturedHandler({ url: 'https://example.com', outputPath: dest }, makeCtx().ctx);

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.mimeType).toBe(mime);
  });

  describe('cancellation and progress', () => {
    it('web: already-aborted signal returns err before acquiring the semaphore', async () => {
      validInputs();
      const ac = new AbortController();
      ac.abort();

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx({ signal: ac.signal }).ctx);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('Screenshot cancelled');
      expect(result.structuredContent).toBeUndefined();
      expect(mockSemaphore.tryAcquire).not.toHaveBeenCalled();
      expect(mockSemaphore.release).not.toHaveBeenCalled();
      expect(mockLaunch).not.toHaveBeenCalled();
    });

    it('web: abort mid-capture force-kills the browser and releases the permit', async () => {
      validInputs();
      const ac = new AbortController();
      // Navigation hangs; the client cancels while it is pending
      mockPage.goto.mockImplementationOnce(() => {
        setTimeout(() => ac.abort(), 0);
        return new Promise(() => {});
      });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx({ signal: ac.signal }).ctx);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('Screenshot cancelled');
      expect(result.structuredContent).toBeUndefined();
      // Force path: no graceful close, straight to SIGKILL
      expect(mockBrowser.close).not.toHaveBeenCalled();
      expect(mockProcess.kill).toHaveBeenCalledWith('SIGKILL');
      expect(mockSemaphore.release).toHaveBeenCalledTimes(1);
      expect(mockCommitOutput).not.toHaveBeenCalled();
      expect(mockUnlink).toHaveBeenCalledWith(TMP);
    });

    it('web: abort after capture but before commit never commits and removes tmp', async () => {
      validInputs();
      const ac = new AbortController();
      // The cancel lands in the last await before the commit
      mockStat.mockImplementationOnce(async () => {
        ac.abort();
        return { size: 1234 } as Awaited<ReturnType<typeof stat>>;
      });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx({ signal: ac.signal }).ctx);

      expect(mockPage.screenshot).toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('Screenshot cancelled');
      expect(result.structuredContent).toBeUndefined();
      expect(mockCommitOutput).not.toHaveBeenCalled();
      expect(mockUnlink).toHaveBeenCalledWith(TMP);
      expect(mockUnlink).not.toHaveBeenCalledWith(DEST);
      expect(mockSemaphore.release).toHaveBeenCalledTimes(1);
    });

    it('web: abort during launch holds the permit until the launched browser is force-killed', async () => {
      validInputs();
      const ac = new AbortController();
      const launch = deferLaunch();

      const pending = capturedHandler({ url: 'https://example.com' }, makeCtx({ signal: ac.signal }).ctx);
      await vi.waitFor(() => expect(mockLaunch).toHaveBeenCalled());
      ac.abort();
      await new Promise(r => setTimeout(r, 10));
      // SEC-005: no permit is returned while a Chromium may still be starting
      expect(mockSemaphore.release).not.toHaveBeenCalled();

      launch.finish();
      const result = await pending;

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('Screenshot cancelled');
      expect(mockBrowser.close).not.toHaveBeenCalled();
      expect(mockProcess.kill).toHaveBeenCalledWith('SIGKILL');
      expect(mockProcess.kill.mock.invocationCallOrder[0])
        .toBeLessThan(mockSemaphore.release.mock.invocationCallOrder[0]);
      expect(mockSemaphore.release).toHaveBeenCalledTimes(1);
      expect(mockBrowser.newPage).not.toHaveBeenCalled();
    });

    it('web: launch rejecting after an abort releases the permit exactly once', async () => {
      validInputs();
      const ac = new AbortController();
      const launch = deferLaunch();

      const pending = capturedHandler({ url: 'https://example.com' }, makeCtx({ signal: ac.signal }).ctx);
      await vi.waitFor(() => expect(mockLaunch).toHaveBeenCalled());
      ac.abort();
      await new Promise(r => setTimeout(r, 10));
      expect(mockSemaphore.release).not.toHaveBeenCalled();

      launch.fail(new Error('Failed to launch the browser process'));
      const result = await pending;

      expect(result.content[0].text).toBe('Screenshot cancelled');
      expect(mockProcess.kill).not.toHaveBeenCalled();
      expect(mockSemaphore.release).toHaveBeenCalledTimes(1);
    });

    // D8a / #3: once the commit succeeds the file is saved; a cancel that
    // lands after that point must not turn the call into an error or delete it.
    it('web: a cancel during the commit keeps the saved file and returns success', async () => {
      validInputs();
      const ac = new AbortController();
      mockCommitOutput.mockImplementationOnce(async (_tmp, finalPath) => {
        ac.abort();
        return { path: finalPath, renamed: false };
      });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx({ signal: ac.signal }).ctx);

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent.path).toBe(DEST);
      expect(result.content[0].text).toBe('Screenshot saved: ' + DEST);
      expect(mockUnlink).not.toHaveBeenCalledWith(DEST);
    });

    it('web: a cancel during inlining keeps the saved file, success with inline.reason cancelled', async () => {
      inlineState.policy = 'web';
      validInputs();
      const ac = new AbortController();
      mockBuildInlineImage.mockImplementationOnce(async () => {
        ac.abort();
        return { ok: false, reason: 'cancelled' };
      });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx({ signal: ac.signal }).ctx);

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent.path).toBe(DEST);
      expect(result.structuredContent.inline).toEqual({ included: false, reason: 'cancelled' });
      expect(mockUnlink).not.toHaveBeenCalledWith(DEST);
    });

    // #11: progress step 5 must not be sent after the client cancelled.
    it('web: no "Preparing image" progress after a cancel that lands during the commit', async () => {
      inlineState.policy = 'web';
      validInputs();
      const ac = new AbortController();
      mockCommitOutput.mockImplementationOnce(async (_tmp, finalPath) => {
        ac.abort();
        return { path: finalPath, renamed: false };
      });
      mockBuildInlineImage.mockResolvedValueOnce({ ok: false, reason: 'cancelled' });
      const { ctx, notify } = makeCtx({ progressToken: 'tok-c', signal: ac.signal });

      const result = await capturedHandler({ url: 'https://example.com' }, ctx);

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent.inline).toEqual({ included: false, reason: 'cancelled' });
      expect(notify.mock.calls.map(([n]) => n.params.progress)).toEqual([1, 2, 3, 4]);
    });

    it('launches Chromium with an explicit 30 s timeout', async () => {
      validInputs();

      await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(mockLaunch).toHaveBeenCalledWith(expect.objectContaining({ timeout: 30_000 }));
    });

    it('a cancel during navigation never creates the output directory', async () => {
      validInputs();
      const ac = new AbortController();
      mockPage.goto.mockImplementationOnce(async () => {
        ac.abort();
        return undefined;
      });
      const { ctx } = makeCtx({ signal: ac.signal });

      const result = await capturedHandler({ url: 'https://example.com' }, ctx);
      await new Promise(r => setTimeout(r, 20));

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('Screenshot cancelled');
      expect(mockEnsureDir).not.toHaveBeenCalled();
    });

    it('no progress notification after the capture is killed (stages 2-4)', async () => {
      validInputs();
      const ac = new AbortController();
      const { ctx, notify } = makeCtx({ progressToken: 'tok-k', signal: ac.signal });
      let before = -1;
      mockPage.goto.mockImplementationOnce(async () => {
        before = notify.mock.calls.length;
        ac.abort();
        return undefined;
      });

      await capturedHandler({ url: 'https://example.com' }, ctx);
      await new Promise(r => setTimeout(r, 20));

      expect(before).toBeGreaterThan(0);
      expect(notify.mock.calls.length).toBe(before);
    });

    it('web: emits 4 capture-stage progress notifications with total 5 when a progressToken is set', async () => {
      validInputs();
      const { ctx, notify } = makeCtx({ progressToken: 'tok-1' });

      const result = await capturedHandler({ url: 'https://example.com' }, ctx);

      expect(result.isError).toBeUndefined();
      expect(notify).toHaveBeenCalledTimes(4);
      notify.mock.calls.forEach(([n], i) => {
        expect(n).toEqual({
          method: 'notifications/progress',
          params: { progressToken: 'tok-1', progress: i + 1, total: 5, message: expect.any(String) },
        });
      });
      expect(notify.mock.calls.map(([n]) => n.params.message)).toEqual([
        'Launching browser',
        'Navigating',
        'Waiting for page',
        'Capturing',
      ]);
      // "launching" precedes launch(); "capturing" precedes the screenshot
      expect(notify.mock.invocationCallOrder[0]).toBeLessThan(mockLaunch.mock.invocationCallOrder[0]);
      expect(notify.mock.invocationCallOrder[3]).toBeLessThan(mockPage.screenshot.mock.invocationCallOrder[0]);
    });

    it('web: no notifications without a token', async () => {
      validInputs();
      const { ctx, notify } = makeCtx();

      const result = await capturedHandler({ url: 'https://example.com' }, ctx);

      expect(result.isError).toBeUndefined();
      expect(notify).not.toHaveBeenCalled();
    });
  });
  describe('inline images', () => {
    const IMAGE = { type: 'image' as const, data: 'AAAA', mimeType: 'image/jpeg' };

    it('web, policy web: image block present, inline.included true, width/height set', async () => {
      inlineState.policy = 'web';
      validInputs();
      mockBuildInlineImage.mockResolvedValueOnce({ ok: true, image: IMAGE, width: 1568, height: 900, cropped: false });
      const ac = new AbortController();

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx({ signal: ac.signal }).ctx);

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent.inline).toEqual({ included: true, width: 1568, height: 900, cropped: false });
      expect(result.content).toEqual([
        { type: 'text', text: 'Screenshot saved: ' + DEST },
        IMAGE,
        { type: 'text', text: JSON.stringify(result.structuredContent) },
      ]);
      expect(() => webOutputSchema.strict().parse(result.structuredContent)).not.toThrow();
      // Inlines the committed file, with the request's signal
      expect(mockBuildInlineImage).toHaveBeenCalledTimes(1);
      expect(mockBuildInlineImage).toHaveBeenCalledWith(DEST, expect.objectContaining({ signal: ac.signal }));
      // After the try/finally: browser closed and Puppeteer permit released first
      const inlineAt = mockBuildInlineImage.mock.invocationCallOrder[0];
      expect(mockBrowser.close.mock.invocationCallOrder[0]).toBeLessThan(inlineAt);
      expect(mockSemaphore.release.mock.invocationCallOrder[0]).toBeLessThan(inlineAt);
      expect(mockCommitOutput.mock.invocationCallOrder[0]).toBeLessThan(inlineAt);
    });

    it('web: inlines the renamed file when the requested path existed', async () => {
      const renamed = '/home/user/Desktop/Screenshots/screenshot-1.png';
      inlineState.policy = 'web';
      validInputs();
      mockCommitOutput.mockResolvedValueOnce({ path: renamed, renamed: true });
      mockBuildInlineImage.mockResolvedValueOnce({ ok: true, image: IMAGE, width: 10, height: 10, cropped: false });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(mockBuildInlineImage).toHaveBeenCalledWith(renamed, expect.anything());
      expect(result.content).toEqual([
        { type: 'text', text: `Screenshot saved: ${renamed}` },
        IMAGE,
        { type: 'text', text: `Requested path existed; saved as ${renamed}` },
        { type: 'text', text: JSON.stringify(result.structuredContent) },
      ]);
    });

    it('web: a cropped inline copy adds the crop note', async () => {
      inlineState.policy = 'web';
      validInputs();
      mockBuildInlineImage.mockResolvedValueOnce({ ok: true, image: IMAGE, width: 1045, height: 1568, cropped: true });

      const result = await capturedHandler({ url: 'https://example.com', fullPage: true }, makeCtx().ctx);

      expect(result.structuredContent.inline).toEqual({ included: true, width: 1045, height: 1568, cropped: true });
      expect(result.content).toEqual([
        { type: 'text', text: 'Screenshot saved: ' + DEST },
        IMAGE,
        { type: 'text', text: 'Inline copy shows the top of the capture; the full image is in the file.' },
        { type: 'text', text: JSON.stringify(result.structuredContent) },
      ]);
    });

    it('inline failure still returns success with the reason in structuredContent', async () => {
      inlineState.policy = 'web';
      validInputs();
      mockBuildInlineImage.mockResolvedValueOnce({ ok: false, reason: 'timed out' });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent.path).toBe(DEST);
      expect(result.structuredContent.inline).toEqual({ included: false, reason: 'timed out' });
      expect(result.content).toEqual([
        { type: 'text', text: 'Screenshot saved: ' + DEST },
        { type: 'text', text: 'Image not inlined: timed out.' },
        { type: 'text', text: JSON.stringify(result.structuredContent) },
      ]);
      expect(() => webOutputSchema.strict().parse(result.structuredContent)).not.toThrow();
      expect(mockUnlink).not.toHaveBeenCalledWith(DEST);
    });

    it('web, policy none: never inlines, reason disabled, no note', async () => {
      inlineState.policy = 'none';
      validInputs();

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(mockBuildInlineImage).not.toHaveBeenCalled();
      expect(result.structuredContent.inline).toEqual({ included: false, reason: 'disabled' });
      expect(result.content).toHaveLength(2);
    });

    it('web: progress step 5 \'preparing image\' emitted only when inlining', async () => {
      inlineState.policy = 'web';
      validInputs();
      mockBuildInlineImage.mockResolvedValueOnce({ ok: true, image: IMAGE, width: 10, height: 10, cropped: false });
      const on = makeCtx({ progressToken: 'tok-5' });

      await capturedHandler({ url: 'https://example.com' }, on.ctx);

      expect(on.notify).toHaveBeenCalledTimes(5);
      expect(on.notify.mock.calls[4][0]).toEqual({
        method: 'notifications/progress',
        params: { progressToken: 'tok-5', progress: 5, total: 5, message: 'Preparing image' },
      });
      expect(on.notify.mock.invocationCallOrder[4]).toBeLessThan(mockBuildInlineImage.mock.invocationCallOrder[0]);

      inlineState.policy = 'none';
      validInputs();
      const off = makeCtx({ progressToken: 'tok-4' });

      await capturedHandler({ url: 'https://example.com' }, off.ctx);

      expect(off.notify).toHaveBeenCalledTimes(4);
      expect(off.notify.mock.calls.map(([n]) => n.params.message)).not.toContain('Preparing image');
    });

    it('web: blocked navigation returns err with no image block', async () => {
      inlineState.policy = 'web';
      validInputs();
      mockPage.screenshot.mockImplementationOnce(async () => {
        const call = mockPage.on.mock.calls.find(([event]) => event === 'response');
        (call![1] as (r: unknown) => void)({
          url: () => 'https://iframe.example/',
          remoteAddress: () => ({ ip: '10.0.0.5', port: 443 }),
          request: () => ({ isNavigationRequest: () => true }),
        });
      });

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(result.content.some((b: { type: string }) => b.type === 'image')).toBe(false);
      expect(mockBuildInlineImage).not.toHaveBeenCalled();
      expect(mockCommitOutput).not.toHaveBeenCalled();
    });

    it('web: err results never inline', async () => {
      inlineState.policy = 'web';
      validInputs();
      mockPage.goto.mockRejectedValueOnce(new Error('net::ERR'));

      const result = await capturedHandler({ url: 'https://example.com' }, makeCtx().ctx);

      expect(result.isError).toBe(true);
      expect(mockBuildInlineImage).not.toHaveBeenCalled();
    });
  });
});
