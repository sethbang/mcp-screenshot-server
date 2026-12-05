// ============================================================================
// Configuration Constants
// ============================================================================

import { join } from 'path';
import { homedir, tmpdir } from 'os';

/**
 * Maximum number of concurrent Puppeteer browser instances.
 * Each instance spawns a Chromium process consuming 100-500MB of memory.
 * SEC-005: Prevents resource exhaustion / DoS attacks.
 */
export const MAX_CONCURRENT_SCREENSHOTS = 3;

/**
 * Hard ceiling on a single take_screenshot call, covering launch, navigation,
 * waits and capture. When it fires the browser is force-killed so the
 * semaphore permit is always returned. SEC-005: a page that wedges Chromium
 * (e.g. via window.open()) must not hold a permit forever.
 *
 * Must stay above the sum of the per-step budgets in take-screenshot.ts —
 * goto (30s) + waitForSelector (30s) + waitForTimeout (schema max 30s) — plus
 * launch and capture time, or a legitimate slow page is killed mid-capture.
 */
export const SCREENSHOT_DEADLINE_MS = 120_000;

/**
 * Explicit Chromium launch timeout. The finally{} wait for a still-pending
 * launch in the web tool is bounded by this.
 */
export const BROWSER_LAUNCH_TIMEOUT_MS = 30_000;

/**
 * When true, allows loopback addresses (127.x.x.x, ::1, localhost) in URL validation.
 * All other private/reserved ranges remain blocked regardless of this setting.
 * Useful for screenshotting local dev servers. Off by default for SSRF safety.
 */
export const ALLOW_LOCAL: boolean = process.env.ALLOW_LOCAL === 'true';

/**
 * Resolved allowed output directories for screenshots.
 * Only these directories (and their subdirectories) are permitted for file output.
 * os.homedir() works cross-platform (USERPROFILE on Windows, HOME on Unix).
 */
export const homeDir = process.env.HOME || homedir();

/**
 * Resolved default output directory for screenshots.
 * SCREENSHOT_OUTPUT_DIR (relative to the home directory) if set, otherwise ~/Documents/screenshots.
 */
export const configuredOutDir = process.env.SCREENSHOT_OUTPUT_DIR
  ? join(homeDir, process.env.SCREENSHOT_OUTPUT_DIR.replace(/^~\/?/, ''))
  : join(homeDir, 'Documents', 'screenshots');

export const ALLOWED_OUTPUT_DIRS: readonly string[] = [
  join(homeDir, 'Desktop', 'Screenshots'), // ~/Desktop/Screenshots (original default)
  configuredOutDir,                         // Configured default output directory
  tmpdir(),                                  // System temp directory (cross-platform)
  join(homeDir, 'Downloads'),               // ~/Downloads
  join(homeDir, 'Documents'),               // ~/Documents
];

/**
 * Regex for validating macOS application names used in window-capture mode.
 * Only allows alphanumeric characters, spaces, hyphens, and underscores
 * to prevent command injection in Swift code execution.
 */
export const SAFE_APP_NAME_PATTERN = /^[a-zA-Z0-9 \-_]+$/;

/** On abort, how long a capture child gets after SIGTERM before it is sent SIGKILL. */
export const CHILD_KILL_ESCALATE_MS = 1_000;

/** On abort, how long to wait for a capture child to exit before rejecting anyway. */
export const CHILD_EXIT_WAIT_MS = 5_000;

// ============================================================================
// Inline image policy (SCREENSHOT_INLINE)
// ============================================================================

export type InlinePolicy = 'web' | 'all' | 'none';

/**
 * Parse the SCREENSHOT_INLINE value. Unset, empty or whitespace-only -> 'web'. Case/whitespace are
 * ignored. Any unrecognised value -> 'none', with one warning.
 */
export function parseInlinePolicy(raw: string | undefined, warn: (m: string) => void): InlinePolicy {
  if (raw === undefined) return 'web';
  const v = raw.trim().toLowerCase();
  if (v === '') return 'web';
  if (v === 'web' || v === 'all' || v === 'none') return v;
  warn(`Unrecognised SCREENSHOT_INLINE value "${raw}"; expected web, all or none. Inline images disabled.`);
  return 'none';
}

/** Which screenshots are returned inline as images. Environment only. */
export const INLINE_POLICY: InlinePolicy = parseInlinePolicy(process.env.SCREENSHOT_INLINE, console.error);

/** Longest edge of the inline copy, in pixels. */
export const INLINE_MAX_EDGE_PX = 1568;
/** Maximum base64 length (characters) of the inline copy. */
export const INLINE_MAX_BYTES = 1_000_000;
export const INLINE_FORMAT = 'jpeg' as const;
/** JPEG qualities tried in order until the result fits INLINE_MAX_BYTES. */
export const INLINE_QUALITY_STEPS: readonly number[] = [80, 65, 50];
/**
 * Height/width ratio of the top region kept when the inline copy is cropped.
 * Any capture (not only full-page ones) is cropped to its top
 * round(width * INLINE_MAX_ASPECT) pixels when its height exceeds
 * max(round(width * INLINE_MAX_ASPECT), INLINE_MAX_EDGE_PX).
 */
export const INLINE_MAX_ASPECT = 1.5;
export const INLINE_TIMEOUT_MS = 10_000;
/** Max input pixels sharp will decode for an inline copy (sharp's own default limit, made explicit). */
export const INLINE_MAX_INPUT_PIXELS = 268_402_689;
/** Maximum concurrent inline-image (sharp) jobs. */
export const MAX_CONCURRENT_INLINE = 2;
