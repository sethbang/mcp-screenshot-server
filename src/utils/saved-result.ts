import type { McpToolResponse } from '../types/index.js';
import type { WebOutput, SystemOutput } from '../tools/output-schemas.js';
import { okResult } from './helpers.js';
import { inlineResultParts, type InlineOutcome } from './inline-image.js';

/**
 * Build the success result shared by both screenshot tools: the first text
 * block, the optional inline image, notes, and the structured JSON, whose key
 * order is part of the contract (path, requestedPath, mimeType, bytes, inline,
 * then the tool-specific fields).
 */
export function savedResult<T extends WebOutput | SystemOutput>(o: {
  label: 'Screenshot saved' | 'System screenshot saved';
  /** Where the file was actually saved. */
  path: string;
  /** The validated destination; reported only if the file was renamed. */
  requestedPath: string;
  renamed: boolean;
  mimeType: string;
  bytes: number;
  inlineOutcome: InlineOutcome | undefined;
  /** `{ url, finalUrl }` for web, `{ mode }` for system. */
  extra: Omit<T, keyof Omit<WebOutput, 'url' | 'finalUrl'>>;
}): McpToolResponse {
  const { inline, image, notes } = inlineResultParts(o.inlineOutcome);
  const structured = {
    path: o.path,
    ...(o.renamed ? { requestedPath: o.requestedPath } : {}),
    mimeType: o.mimeType,
    bytes: o.bytes,
    inline,
    ...o.extra,
  };
  return okResult({
    text: `${o.label}: ${o.path}`,
    structured,
    image,
    notes: [...(o.renamed ? [`Requested path existed; saved as ${o.path}`] : []), ...notes],
  });
}
