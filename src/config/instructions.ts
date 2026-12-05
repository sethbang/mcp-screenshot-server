import { configuredOutDir, ALLOWED_OUTPUT_DIRS } from './index.js';

/** Server-level instructions sent to clients at connection time. */
export const SERVER_INSTRUCTIONS: string = [
  'Screenshot tools: take_screenshot (web pages) and take_system_screenshot (desktop, window, region).',
  `Files are saved to ${configuredOutDir} by default (~/Documents/screenshots unless SCREENSHOT_OUTPUT_DIR is set). outputPath must name a file (not a directory) inside one of: ${ALLOWED_OUTPUT_DIRS.join(', ')}.`,
  'Existing files are never overwritten: if the target exists, a numeric suffix is added to the file name.',
  'localhost and loopback URLs are blocked unless the server runs with ALLOW_LOCAL=true.',
  'SCREENSHOT_INLINE controls inline images in results: "web" (default) returns web captures inline, "all" also inlines system captures, "none" returns file paths only.',
  'take_system_screenshot mode "window" needs windowName (app name, e.g. "Safari") or windowId.',
].join('\n');
