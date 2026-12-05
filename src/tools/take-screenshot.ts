import { McpServer, type ServerContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { stat, unlink } from 'node:fs/promises';
import puppeteer, { type Browser } from 'puppeteer';
import { puppeteerSemaphore, defaultOutDir, ensureDefaultDirectory } from '../config/runtime.js';
import { ALLOWED_OUTPUT_DIRS, MAX_CONCURRENT_SCREENSHOTS, ALLOW_LOCAL, SCREENSHOT_DEADLINE_MS, BROWSER_LAUNCH_TIMEOUT_MS, INLINE_POLICY } from '../config/index.js';
import { validateUrl, isBlockedIp } from '../validators/url.js';
import { validateOutputPath } from '../validators/path.js';
import { err, timestamp, ensureDir, mimeTypeForPath } from '../utils/helpers.js';
import { tempPathFor, commitOutput } from '../utils/output-file.js';
import { makeProgress } from '../utils/progress.js';
import { buildInlineImage, inlineEnabledFor } from '../utils/inline-image.js';
import { savedResult } from '../utils/saved-result.js';
import type { McpToolResponse } from '../types/index.js';
import { webOutputSchema } from './output-schemas.js';

/**
 * Result of the capture phase. Only `saved` is ever committed to the final path;
 * `error` carries the response to return as-is.
 */
type CaptureOutcome =
  | { kind: 'saved'; finalUrl: string }
  | { kind: 'error'; response: McpToolResponse };

/**
 * What Puppeteer wrote: it takes the type from the path's extension (png,
 * jpg/jpeg, webp) and writes PNG for any other extension or none.
 */
function webMimeType(p: string): string {
  const mime = mimeTypeForPath(p);
  return mime === 'application/octet-stream' ? 'image/png' : mime;
}

/** Progress stages (D9); stage 5, preparing image, is only sent when inlining. */
const PROGRESS_TOTAL = 5;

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
        outputPath: z
          .string()
          .optional()
          .describe(
            'File path, absolute or relative to the default output directory (~/Documents/screenshots, or SCREENSHOT_OUTPUT_DIR). ' +
            'Must name a file (e.g. page.png), not a directory. Extension sets the format: .jpg/.jpeg, .webp, otherwise PNG.'
          ),
      }),
      outputSchema: webOutputSchema,
    },
    async ({ url, width, height, fullPage, selector, waitForSelector, waitForTimeout, outputPath: custom }, ctx: ServerContext) => {
      // D8: client cancellation. Every abort decision keys off signal.aborted,
      // never off error identity (an aborted call can reject with anything).
      const signal = ctx.mcpReq.signal;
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
      // It can throw (it refuses a path outside `dest`'s directory), so it gets its
      // own try/catch: that returns a tool error before any permit is taken.
      let tmp: string;
      try {
        tmp = tempPathFor(dest);
      } catch (e) {
        return err(`Screenshot error: ${e instanceof Error ? e.message : e}`);
      }

      // SEC-005: DoS Protection - Limit concurrent Puppeteer instances
      // Try to acquire a permit without waiting. If at capacity, reject immediately
      // rather than queuing (which would still allow memory exhaustion via queued requests).
      // Each browser instance consumes 100-500MB, so we limit to MAX_CONCURRENT_SCREENSHOTS.
      // D8: a call cancelled before this point never touches the semaphore. The
      // check, tryAcquire() and the abort listener below run in one synchronous
      // stretch, so no abort can land unobserved between them.
      if (signal.aborted) return err('Screenshot cancelled');
      if (!puppeteerSemaphore.tryAcquire()) {
        return err(
          `Concurrent screenshot limit reached (max ${MAX_CONCURRENT_SCREENSHOTS}). ` +
          `Please wait for existing screenshots to complete.`
        );
      }

      // Kept outside the try block so finally{} can always reach the browser,
      // including one whose launch() is still pending when the race is lost.
      let launching: Promise<Browser> | undefined;
      // Set when the deadline fires or the client cancels: the capture is
      // abandoned and the browser must be killed, not closed gracefully.
      let killed = false;
      let deadlineTimer: NodeJS.Timeout | undefined;
      // Set once the file is committed; the result is built after finally{},
      // when the browser is dead and the Puppeteer permit is back (D8a).
      let saved: { path: string; renamed: boolean; size: number; finalUrl: string } | undefined;
      // Set when a navigation fails the SSRF checks: the request interceptor
      // aborted a main-frame navigation, or a navigation response connected to
      // a blocked address. Any capture is then discarded, never committed.
      let blockedNavigation: string | undefined;
      let stopRace!: (reason: Error) => void;
      const stopped = new Promise<never>((_, reject) => { stopRace = reject; });
      // Once the race has lost, stopped's rejection has no other listener
      stopped.catch(() => { /* handled via the race below */ });
      const onAbort = (): void => {
        killed = true;
        stopRace(new Error('cancelled'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const reportProgress = makeProgress(ctx, PROGRESS_TOTAL);
      // An abandoned capture may keep running briefly; it must not report progress.
      const progress = (step: number, message: string): void => {
        if (!killed) reportProgress(step, message);
      };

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
        progress(1, 'Launching browser');
        launching = puppeteer.launch({
          headless: true,
          args: browserArgs,
          timeout: BROWSER_LAUNCH_TIMEOUT_MS,
          // SEC-006: Puppeteer disables Chromium's popup blocker by default. Keep it
          // on: a popup's navigation never passes through the page's request
          // interceptor (an unvalidated, SSRF-capable request), and popups can wedge
          // page.screenshot() indefinitely. Nothing here supplies a user gesture,
          // so the blocker stops every window.open() / target=_blank.
          ignoreDefaultArgs: ['--disable-popup-blocking'],
        });
        const launched = await launching;
        // The deadline or a cancel fired while launch() was pending. finally{}
        // is waiting on the same launch and kills this browser before releasing
        // the permit; just make sure nothing here uses it.
        if (killed) throw new Error('capture abandoned during launch');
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
          // A main-frame navigation the checks refuse leaves Chrome on its error
          // page; record it so the call fails rather than saving that page.
          // (A blocked iframe is just left empty, as before.)
          const block = (reason: string): void => {
            if (!blockedNavigation && req.frame() === page.mainFrame()) {
              blockedNavigation = `navigation to ${req.url()} blocked: ${reason}`;
            }
          };
          try {
            // Only validate navigation requests (initial load, redirects, and
            // client-side navigations such as a script setting location).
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
                block(redirectValidation.error ?? 'failed URL validation');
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
            if (req.isNavigationRequest()) block('could not be validated');
            try { req.abort('failed'); } catch { /* request may already be handled */ }
          }
        });

        // SEC-001: --host-resolver-rules pins only the original hostname, so
        // Chromium re-resolves redirect and iframe hostnames itself after the
        // Node-side check above. A rebinding DNS server can answer that second
        // lookup with an internal address. Check the address Chromium actually
        // connected to for every navigation response (redirect hops included)
        // and refuse to return a screenshot if any of them is blocked.
        page.on('response', (res) => {
          if (blockedNavigation || !res.request().isNavigationRequest()) return;
          const { ip } = res.remoteAddress();
          if (!ip) return; // no network connection (e.g. data:, about:blank)
          const ipCheck = isBlockedIp(ip, { allowLocal: ALLOW_LOCAL });
          if (ipCheck.blocked) {
            blockedNavigation = `navigation to ${res.url()} connected to ${ip}: ${ipCheck.reason}`;
          }
        });

        let mainStatus: number | undefined;

        // Why this capture must not be committed, if anything: a blocked
        // navigation, or a page left on Chrome's error page.
        const navigationFailure = (): string | undefined => {
          if (blockedNavigation) return `URL validation failed: ${blockedNavigation}`;
          const current = page.url();
          if (current.startsWith('chrome-error://')) {
            const detail = mainStatus !== undefined && mainStatus >= 400
              ? `HTTP ${mainStatus} with an empty body`
              : current;
            return `Navigation failed: the page ended on Chrome's error page (${detail})`;
          }
          return undefined;
        };

        progress(2, 'Navigating');
        const mainResponse = await page.goto(url, { waitUntil: 'networkidle0', timeout: 30000 });
        mainStatus = mainResponse?.status();
        progress(3, 'Waiting for page');
        if (waitForSelector) await page.waitForSelector(waitForSelector, { timeout: 30000 });
        if (waitForTimeout) await new Promise(r => setTimeout(r, waitForTimeout));

        const beforeCapture = navigationFailure();
        if (beforeCapture) return { kind: 'error', response: err(beforeCapture) };

        // Killed during navigation: never create the output directory.
        if (killed) throw new Error('capture abandoned');
        ensureDir(dest);

        progress(4, 'Capturing');
        if (selector) {
          const el = await page.$(selector);
          if (!el) { return { kind: 'error', response: err(`Element not found: ${selector}`) }; }
          await el.screenshot({ path: tmp });
        } else {
          await page.screenshot({ path: tmp, fullPage: fullPage || false });
        }
        // The deadline or a cancel fired while the capture was writing; finally{}
        // has already run its cleanup, so remove the late temp file here.
        if (killed) {
          await unlink(tmp).catch(() => { /* not written */ });
          throw new Error('capture abandoned during capture');
        }
        // A navigation may have completed while the capture was in progress.
        // Never commit: finally{} removes the temp file.
        const afterCapture = navigationFailure();
        if (afterCapture) return { kind: 'error', response: err(afterCapture) };
        return { kind: 'saved', finalUrl: page.url() };
      };

      try {
        const work = capture();
        // Once the deadline wins, work's eventual rejection has no listener
        work.catch(() => { /* handled via the race below */ });
        // SEC-005: Overall deadline. Individual Puppeteer calls (notably
        // screenshot()) have no timeout of their own and can hang forever.
        deadlineTimer = setTimeout(() => {
          killed = true;
          stopRace(new Error(`timed out after ${SCREENSHOT_DEADLINE_MS}ms`));
        }, SCREENSHOT_DEADLINE_MS);
        // D8: an abort rejects the same race as the deadline (see onAbort).
        const outcome = await Promise.race([work, stopped]);
        // The deadline covers capture only (D8a); it must not fire mid-commit.
        clearTimeout(deadlineTimer);
        if (outcome.kind === 'error') return outcome.response;
        // Commit only after the race resolved successfully, so a timeout never
        // leaves a final file. The commit never overwrites an existing file.
        // Size the temp file BEFORE committing: once the commit succeeds the file is
        // saved, and no later step may turn that into an error (a retry would leave
        // an orphaned duplicate via auto-rename). The copy is byte-identical.
        const { size } = await stat(tmp);
        // D8a: a cancel before the commit leaves no final file; finally{} removes
        // the temp file. (The client never sees this result.)
        if (signal.aborted) return err('Screenshot cancelled');
        const committed = await commitOutput(tmp, dest);
        saved = { ...committed, size, finalUrl: outcome.finalUrl };
      } catch (e) {
        // After an abort, which promise rejects first is not guaranteed.
        if (signal.aborted) return err('Screenshot cancelled');
        // goto() usually rejects (ERR_BLOCKED_BY_CLIENT) when the interceptor
        // aborts the navigation; report the reason, not the symptom.
        if (blockedNavigation) return err(`URL validation failed: ${blockedNavigation}`);
        return err(`Screenshot error: ${e instanceof Error ? e.message : e}`);
      } finally {
        clearTimeout(deadlineTimer);
        signal.removeEventListener('abort', onAbort);
        // Ensure browser is always closed to prevent resource leaks
        // Close browser BEFORE releasing semaphore to avoid briefly exceeding concurrency limit.
        // SEC-005: if the race was lost while launch() is still pending, wait for
        // it to settle and kill the result first; releasing earlier would let a
        // tight cancel loop start Chromium processes beyond the limit.
        // On timeout or cancel, skip the graceful close (it would likely hang too)
        // and kill outright.
        const browser = launching && await launching.catch(() => undefined);
        if (browser) {
          await shutdownBrowser(browser, killed);
        }
        // SEC-005: Always release permit to prevent deadlock, even on error
        puppeteerSemaphore.release();
        // D6: remove the temp file whatever happened (normally already gone after
        // a commit, so ENOENT is expected). Never let cleanup mask the result.
        await unlink(tmp).catch(() => { /* already gone */ });
      }

      // D8a: the file is saved; from here nothing may turn the result into an
      // error. Inlining runs only now, so a slow sharp step never holds a
      // Chromium slot, and its failures are reported in inline.reason.
      let inlineOutcome;
      if (inlineEnabledFor('web', INLINE_POLICY)) {
        // The abort listener is gone by now, so check the signal itself: a
        // cancel that landed during the commit gets no further progress.
        if (!signal.aborted) reportProgress(5, 'Preparing image');
        inlineOutcome = await buildInlineImage(saved.path, { signal });
      }
      return savedResult({
        label: 'Screenshot saved',
        path: saved.path,
        requestedPath: dest,
        renamed: saved.renamed,
        mimeType: webMimeType(saved.path),
        bytes: saved.size,
        inlineOutcome,
        extra: { url, finalUrl: saved.finalUrl },
      });
    }
  );
}
