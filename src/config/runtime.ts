
import { Semaphore } from '../utils/semaphore.js';
import { MAX_CONCURRENT_SCREENSHOTS, MAX_CONCURRENT_INLINE, homeDir, configuredOutDir } from './index.js';
import { mkdirSync } from 'fs';

export { homeDir };

/**
 * Default output directory for screenshots.
 * Configurable via SCREENSHOT_OUTPUT_DIR environment variable; otherwise
 * ~/Documents/screenshots. (There is no further fallback.)
 */
export const defaultOutDir = configuredOutDir;

// SINGLETONS — the only Semaphore instances in the entire codebase
export const puppeteerSemaphore = new Semaphore(MAX_CONCURRENT_SCREENSHOTS);
export const inlineSemaphore = new Semaphore(MAX_CONCURRENT_INLINE);

// Lazy directory creation — called by tools on first use, not at import
let _defaultDirCreated = false;
export function ensureDefaultDirectory(): void {
  if (!_defaultDirCreated) {
    mkdirSync(defaultOutDir, { recursive: true });
    _defaultDirCreated = true;
  }
}
