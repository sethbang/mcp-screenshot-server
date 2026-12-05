// ============================================================================
// macOS window utilities
// ============================================================================

import { SAFE_APP_NAME_PATTERN } from '../config/index.js';
import { execFileAsync } from './screenshot-provider.js';

/**
 * Interface for executing shell commands, enabling dependency injection for testing.
 */
export interface CommandExecutor {
  execFile(
    command: string,
    args: string[],
    opts?: { signal?: AbortSignal },
  ): Promise<{ stdout: string }>;
}

/** Default executor backed by Node's child_process.execFile. */
const defaultExecutor: CommandExecutor = {
  execFile: async (command: string, args: string[], opts?: { signal?: AbortSignal }) => {
    const { stdout } = await execFileAsync(command, args, { ...opts, encoding: 'utf8' });
    return { stdout };
  },
};

/**
 * Look up a macOS window ID by application name via CoreGraphics.
 *
 * @param appName - The display name of the application (e.g. "Safari").
 * @param executor - Optional command executor for testing / DI.
 * @param signal - Optional abort signal; the lookup stops and rethrows if it aborts.
 * @returns The window ID if found, or null.
 * @throws If the name contains unsupported characters, or the lookup was aborted.
 */
export async function getWindowId(
  appName: string,
  executor: CommandExecutor = defaultExecutor,
  signal?: AbortSignal,
): Promise<number | null> {
  // NFC-normalize the app name so composed/decomposed Unicode compares equal
  const normalized = appName.normalize('NFC');

  // Security: Reject app names with potentially dangerous characters
  if (!SAFE_APP_NAME_PATTERN.test(normalized)) {
    throw new Error(
      `Unsupported characters in windowName "${normalized}": lookup by name allows letters, digits, spaces, "-" and "_". Pass windowId instead.`,
    );
  }

  try {
    // Build Swift code to find window ID by app name
    const swift = `import CoreGraphics;if let l=CGWindowListCopyWindowInfo(.optionOnScreenOnly,0)as?[[String:Any]]{for w in l{if let n=w[kCGWindowOwnerName as String]as?String,let i=w[kCGWindowNumber as String]as?Int,n.lowercased()=="${normalized.toLowerCase()}"{print(i);exit(0)}}};print(-1)`;

    // Security: Use execFile to avoid shell interpretation (SEC-003)
    const { stdout } = await executor.execFile('swift', ['-e', swift], { signal });
    const id = parseInt(stdout.trim(), 10);
    return id > 0 ? id : null;
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}
