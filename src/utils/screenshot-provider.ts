// ============================================================================
// Cross-platform screenshot provider interface + factory
// ============================================================================

import { execFile } from 'child_process';
import { CHILD_EXIT_WAIT_MS, CHILD_KILL_ESCALATE_MS } from '../config/index.js';

// ── Child process execution ────────────────────────────────────────────────

export interface ExecFileOptions {
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

/** Build the AbortError a cancelled run rejects with, carrying the signal's reason. */
function abortError(signal: AbortSignal): Error {
  return Object.assign(new Error('The operation was aborted', { cause: signal.reason }), {
    name: 'AbortError',
    code: 'ABORT_ERR',
  });
}

/**
 * Build an `execFile` wrapper that resolves `{ stdout, stderr }` as strings.
 *
 * Without a signal it behaves like `promisify(execFile)`: a failure rejects
 * with the Error execFile gives, carrying `code`, `stdout` and `stderr`.
 *
 * With a signal, the wrapper owns the kill (the signal is not passed to
 * execFile). On abort it sends SIGTERM, then SIGKILL after `escalateMs` if the
 * child has not closed, and rejects with an AbortError (`cause` is the signal's
 * reason) once the child closes or `exitWaitMs` after the abort, whichever is
 * first. Abort wins over any callback error that follows it. An already
 * aborted signal rejects without spawning.
 */
export function createExecFileAsync(
  spawn: typeof execFile = execFile,
  timing: { escalateMs: number; exitWaitMs: number } = {
    escalateMs: CHILD_KILL_ESCALATE_MS,
    exitWaitMs: CHILD_EXIT_WAIT_MS,
  },
): (cmd: string, args: string[], opts?: ExecFileOptions) => Promise<{ stdout: string; stderr: string }> {
  return (cmd, args, opts = {}) => new Promise((resolve, reject) => {
    const { signal, env } = opts;
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }

    let settled = false;
    let aborted = false;
    let escalateTimer: ReturnType<typeof setTimeout> | undefined;
    let exitWaitTimer: ReturnType<typeof setTimeout> | undefined;
    let onClose: (() => void) | undefined;

    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(escalateTimer);
      clearTimeout(exitWaitTimer);
      signal?.removeEventListener('abort', onAbort);
      if (onClose) child.off('close', onClose);
      finish();
    };

    const child = spawn(cmd, args, env ? { env } : {}, (error, stdout, stderr) => {
      if (aborted) return;
      if (error) {
        settle(() => reject(Object.assign(error, { stdout, stderr })));
      } else {
        settle(() => resolve({ stdout, stderr }));
      }
    });

    function onAbort(): void {
      aborted = true;
      const err = abortError(signal!);
      onClose = (): void => settle(() => reject(err));
      child.once('close', onClose);
      child.kill('SIGTERM');
      escalateTimer = setTimeout(() => child.kill('SIGKILL'), timing.escalateMs);
      exitWaitTimer = setTimeout(onClose, timing.exitWaitMs);
    }

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export const execFileAsync = createExecFileAsync();

// ── Types ──────────────────────────────────────────────────────────────────

export interface CaptureOptions {
  outputPath: string;
  /** Image format to write. The system tool always sets it; absent means PNG. */
  format?: 'png' | 'jpg';
  includeCursor?: boolean;
  delay?: number;
  display?: number;
  /**
   * Aborts the capture: kills the capture child process and any pending delay
   * (and, on Linux, the xdotool lookups). The kill escalates from SIGTERM to
   * SIGKILL, and the capture waits up to 5 s for the child to exit before it
   * rejects.
   *
   * On abort, a provider method rejects with whatever aborted it: the signal's
   * reason (from sleep) or a Node AbortError (from execFile). Callers must check
   * signal.aborted, never the error's type or message.
   */
  signal?: AbortSignal;
}

export interface WindowTarget {
  windowId?: number;
  windowName?: string;
}

export interface RegionTarget {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ── Provider interface ─────────────────────────────────────────────────────

export interface ScreenshotProvider {
  /** Human-readable platform name for error messages */
  readonly platform: string;

  /** Check whether the required capture tools are available on this system */
  isAvailable(): Promise<boolean>;

  /** Capture the entire screen (or a specific display) */
  captureFullscreen(opts: CaptureOptions): Promise<void>;

  /** Capture a specific window by name or ID */
  captureWindow(opts: CaptureOptions & WindowTarget): Promise<void>;

  /** Capture a rectangular region of the screen */
  captureRegion(opts: CaptureOptions & RegionTarget): Promise<void>;
}

// ── Factory ────────────────────────────────────────────────────────────────

let _cachedProvider: ScreenshotProvider | null = null;

/**
 * Return the appropriate ScreenshotProvider for the current OS.
 * The provider is cached after first call.
 */
export async function getScreenshotProvider(): Promise<ScreenshotProvider> {
  if (_cachedProvider) return _cachedProvider;

  let provider: ScreenshotProvider;

  switch (process.platform) {
    case 'darwin': {
      const { MacOSProvider } = await import('./macos-provider.js');
      provider = new MacOSProvider();
      break;
    }
    case 'linux': {
      const { LinuxProvider } = await import('./linux-provider.js');
      provider = new LinuxProvider();
      break;
    }
    case 'win32': {
      const { WindowsProvider } = await import('./windows-provider.js');
      provider = new WindowsProvider();
      break;
    }
    default:
      throw new Error(`Unsupported platform: ${process.platform}`);
  }

  const available = await provider.isAvailable();
  if (!available) {
    throw new Error(
      `No screenshot tools found for ${provider.platform}. ` +
      `See README for required system dependencies.`
    );
  }

  _cachedProvider = provider;
  return provider;
}

/** Reset the cached provider (for testing) */
export function resetProviderCache(): void {
  _cachedProvider = null;
}

// ── Helpers shared across providers ────────────────────────────────────────

/**
 * Check if a command exists on the system PATH.
 */
export async function commandExists(cmd: string): Promise<boolean> {
  try {
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    await execFileAsync(whichCmd, [cmd]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Sleep for a given number of seconds (for delay support). Rejects with the
 * signal's reason if the signal aborts (or is already aborted), clearing the timer.
 * See CaptureOptions.signal for the abort contract.
 */
export function sleep(seconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, seconds * 1000);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
