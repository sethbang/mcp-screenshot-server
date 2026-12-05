import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { stat, unlink } from 'node:fs/promises';
import puppeteer, { type Browser } from 'puppeteer';
import { puppeteerSemaphore, defaultOutDir, ensureDefaultDirectory } from '../config/runtime.js';
import { ALLOWED_OUTPUT_DIRS, MAX_CONCURRENT_SCREENSHOTS, ALLOW_LOCAL, SCREENSHOT_DEADLINE_MS } from '../config/index.js';
import { validateUrl, isBlockedIp } from '../validators/url.js';
import { validateOutputPath } from '../validators/path.js';
import { okResult, err, timestamp, ensureDir, mimeTypeForPath } from '../utils/helpers.js';
import { tempPathFor, commitOutput } from '../utils/output-file.js';
import type { McpToolResponse } from '../types/index.js';
import { webOutputSchema } from './output-schemas.js';

/**
 * Result of the capture phase. Only `saved` is ever committed to the final path;
 * `error` carries the response to return as-is.
 */
type CaptureOutcome =
  | { kind: 'saved'; finalUrl: string }
  | { kind: 'error'; response: McpToolResponse };

/** How long a graceful browser.close() may take before the process is killed. */
const BROWSER_CLOSE_GRACE_MS = 5_000;

/**
 * Close the browser, falling back to SIGKILL if close() hangs or fails.
 * A wedged Chromium must never keep the caller (and its semaphore permit) waiting.
 */
async function shutdownBrowser(browser: Browser, force: boolean): Promise<void> {
  const proc = browser.process();
  if (!force) {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        browser.close(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('close timed out')), BROWSER_CLOSE_GRACE_MS); }),
      ]);
    } catch { /* browser may already be dead, or close() hung — kill below */ }
    finally { clearTimeout(timer); }
  }
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    try { proc.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

export function registerTakeScreenshot(server: McpServer): void {
  server.registerTool(
    'take_screenshot',
    {
      title: 'Web Page Screenshot',
      description: 'Capture web page or element via headless browser. Saves to ~/Documents/screenshots by default (configurable via SCREENSHOT_OUTPUT_DIR env var). Never overwrites: if the file exists, a numeric suffix is added.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: z.object({
        url: z.string().describe('URL to capture'),
        width: z.number().min(1).max(3840).optional().describe('Viewport width'),
        height: z.number().min(1).max(2160).optional().describe('Viewport height'),
        fullPage: z.boolean().optional().describe('Capture full page'),
        selector: z.string().optional().describe('CSS selector for element'),
        waitForSelector: z.string().optional().describe('Wait for selector'),
        waitForTimeout: z.number().min(0).max(30000).optional().describe('Delay in ms'),
        outputPath: z.string().optional().describe('Absolute path, or relative to home dir'),
      }),
      outputSchema: webOutputSchema,
    },
    async ({ url, width, height, fullPage, selector, waitForSelector, waitForTimeout, outputPath: custom }) => {
      ensureDefaultDirectory(); // Ensure the default directory exists

      // Security: Validate URL before making request (SSRF prevention)
      // Now async to support DNS resolution for DNS rebinding protection (SEC-001)
      const urlValidation = await validateUrl(url, { allowLocal: ALLOW_LOCAL });
      if (!urlValidation.valid) {
        return err(`URL validation failed: ${urlValidation.error}`);
      }

      // Security: Validate output path (path traversal prevention)
      // SEC-004: Now async to resolve symlinks before validation
      const pathValidation = await validateOutputPath(custom, `screenshot-${timestamp()}.png`, { allowedOutputDirs: ALLOWED_OUTPUT_DIRS, defaultOutDir });
      if (!pathValidation.valid) {
        return err(`Output path validation failed: ${pathValidation.error}`);
      }
      const dest = pathValidation.path!;
      // D6: the browser writes a temp file in the validated directory; only a
      // successful, unblocked capture is committed to `dest` (or a free variant).
      const tmp = tempPathFor(dest);

      // SEC-005: DoS Protection - Limit concurrent Puppeteer instances
      // Try to acquire a permit without waiting. If at capacity, reject immediately
      // rather than queuing (which would still allow memory exhaustion via queued requests).
      // Each browser instance consumes 100-500MB, so we limit to MAX_CONCURRENT_SCREENSHOTS.
      if (!puppeteerSemaphore.tryAcquire()) {
        return err(
          `Concurrent screenshot limit reached (max ${MAX_CONCURRENT_SCREENSHOTS}). ` +
          `Please wait for existing screenshots to complete.`
        );
      }

      // Declare browser outside try block to ensure cleanup in finally
      let browser: Browser | undefined;
      let timedOut = false;
      let deadlineTimer: NodeJS.Timeout | undefined;

      const capture = async (): Promise<CaptureOutcome> => {
        // SEC-001: IP pinning to protect against DNS rebinding attacks
        const browserArgs = [
          '--no-sandbox',
          '--disable-setuid-sandbox',
        ];
        if (urlValidation.resolvedIp && urlValidation.hostname) {
          // Chromium requires bracket notation for IPv6 addresses in host-resolver-rules
          const pinnedIp = urlValidation.resolvedIp.includes(':')
            ? `[${urlValidation.resolvedIp}]`
            : urlValidation.resolvedIp;
          browserArgs.push(`--host-resolver-rules=MAP ${urlValidation.hostname} ${pinnedIp}`);
        }
        const launched = await puppeteer.launch({
          headless: true,
          args: browserArgs,
          // SEC-006: Puppeteer disables Chromium's popup blocker by default. Keep it
          // on: a popup's navigation never passes through the page's request
          // interceptor (an unvalidated, SSRF-capable request), and popups can wedge
          // page.screenshot() indefinitely. Nothing here supplies a user gesture,
          // so the blocker stops every window.open() / target=_blank.
          ignoreDefaultArgs: ['--disable-popup-blocking'],
        });
        browser = launched;
        // The deadline may have fired while launch() was pending; finally{} has
        // already run, so this browser is ours to kill.
        if (timedOut) {
          await shutdownBrowser(launched, true);
          throw new Error('deadline exceeded during launch');
        }
        // SEC-006: Defense in depth — close any popup that slips past the blocker.
        launched.on('targetcreated', (target) => {
          if (target.opener()) {
            target.page().then(p => p?.close()).catch(() => { /* already gone */ });
          }
        });
        const page = await launched.newPage();
        if (width && height) await page.setViewport({ width, height });

        // SEC-001: Intercept requests to prevent SSRF via HTTP redirects.
        // page.goto() follows redirects by default; a 302 to an internal host
        // would bypass the initial URL validation and --host-resolver-rules pin.
        await page.setRequestInterception(true);
        page.on('request', async (req) => {
          try {
            // Only validate navigation requests (initial load + redirects).
            // Subresource requests (images, scripts, etc.) are allowed through
            // since blocking them would break most pages, and the primary SSRF
            // threat is navigation-level redirects to internal services.
            if (req.isNavigationRequest()) {
              const reqUrl = req.url();
              // Allow the original validated URL through without re-validation
              if (reqUrl === url) {
                req.continue();
                return;
              }
              // Validate redirect target against SSRF rules
              const redirectValidation = await validateUrl(reqUrl, { allowLocal: ALLOW_LOCAL });
              if (!redirectValidation.valid) {
                req.abort('blockedbyclient');
                return;
              }
              req.continue();
            } else {
              req.continue();
            }
          } catch {
            // If validation throws unexpectedly, abort the request rather than
            // leaving it dangling (which would hang page navigation until timeout).
            try { req.abort('failed'); } catch { /* request may already be handled */ }
          }
        });

        // SEC-001: --host-resolver-rules pins only the original hostname, so
        // Chromium re-resolves redirect and iframe hostnames itself after the
        // Node-side check above. A rebinding DNS server can answer that second
        // lookup with an internal address. Check the address Chromium actually
        // connected to for every navigation response (redirect hops included)
        // and refuse to return a screenshot if any of them is blocked.
        let blockedNavigation: string | undefined;
        page.on('response', (res) => {
          if (blockedNavigation || !res.request().isNavigationRequest()) return;
          const { ip } = res.remoteAddress();
          if (!ip) return; // no network connection (e.g. data:, about:blank)
          const ipCheck = isBlockedIp(ip, { allowLocal: ALLOW_LOCAL });
          if (ipCheck.blocked) {
            blockedNavigation = `navigation to ${res.url()} connected to ${ip}: ${ipCheck.reason}`;
          }
        });

        await page.goto(url, { waitUntil: 'networkidle0', timeout: 30000 });
        if (waitForSelector) await page.waitForSelector(waitForSelector, { timeout: 30000 });
        if (waitForTimeout) await new Promise(r => setTimeout(r, waitForTimeout));

        if (blockedNavigation) {
          return { kind: 'error', response: err(`URL validation failed: ${blockedNavigation}`) };
        }

        ensureDir(dest);

        if (selector) {
          const el = await page.$(selector);
          if (!el) { return { kind: 'error', response: err(`Element not found: ${selector}`) }; }
          await el.screenshot({ path: tmp });
        } else {
          await page.screenshot({ path: tmp, fullPage: fullPage || false });
        }
        // The deadline fired while the capture was writing; finally{} has already
        // run its cleanup, so remove the late temp file here.
        if (timedOut) {
          await unlink(tmp).catch(() => { /* not written */ });
          throw new Error('deadline exceeded during capture');
        }
        // A navigation may have completed while the capture was in progress.
        // Never commit: finally{} removes the temp file.
        if (blockedNavigation) {
          return { kind: 'error', response: err(`URL validation failed: ${blockedNavigation}`) };
        }
        return { kind: 'saved', finalUrl: page.url() };
      };

      try {
        const work = capture();
        // Once the deadline wins, work's eventual rejection has no listener
        work.catch(() => { /* handled via the race below */ });
        // SEC-005: Overall deadline. Individual Puppeteer calls (notably
        // screenshot()) have no timeout of their own and can hang forever.
        const deadline = new Promise<never>((_, reject) => {
          deadlineTimer = setTimeout(() => {
            timedOut = true;
            reject(new Error(`timed out after ${SCREENSHOT_DEADLINE_MS}ms`));
          }, SCREENSHOT_DEADLINE_MS);
        });
        const outcome = await Promise.race([work, deadline]);
        // The deadline covers capture only (D8a); it must not fire mid-commit.
        clearTimeout(deadlineTimer);
        if (outcome.kind === 'error') return outcome.response;
        // Commit only after the race resolved successfully, so a timeout never
        // leaves a final file. The commit never overwrites an existing file.
        // Size the temp file BEFORE committing: once the commit succeeds the file is
        // saved, and no later step may turn that into an error (a retry would leave
        // an orphaned duplicate via auto-rename). The copy is byte-identical.
        const { size } = await stat(tmp);
        const committed = await commitOutput(tmp, dest);
        const structured = {
          path: committed.path,
          ...(committed.renamed ? { requestedPath: dest } : {}),
          mimeType: mimeTypeForPath(committed.path),
          bytes: size,
          inline: { included: false, reason: 'disabled' },
          url,
          finalUrl: outcome.finalUrl,
        };
        return okResult({
          text: `Screenshot saved: ${committed.path}`,
          structured,
          notes: committed.renamed ? [`Requested path existed; saved as ${committed.path}`] : undefined,
        });
      } catch (e) {
        return err(`Screenshot error: ${e instanceof Error ? e.message : e}`);
      } finally {
        clearTimeout(deadlineTimer);
        // Ensure browser is always closed to prevent resource leaks
        // Close browser BEFORE releasing semaphore to avoid briefly exceeding concurrency limit.
        // On timeout, skip the graceful close (it would likely hang too) and kill outright.
        if (browser) {
          await shutdownBrowser(browser, timedOut);
        }
        // SEC-005: Always release permit to prevent deadlock, even on error
        puppeteerSemaphore.release();
        // D6: remove the temp file whatever happened (normally already gone after
        // a commit, so ENOENT is expected). Never let cleanup mask the result.
        await unlink(tmp).catch(() => { /* already gone */ });
      }
    }
  );
}
