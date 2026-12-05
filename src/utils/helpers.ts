// ============================================================================
// Shared helper functions
// ============================================================================

import { dirname, extname } from 'path';
import { existsSync, mkdirSync } from 'fs';
import type { ImageBlock, McpToolResponse, TextBlock } from '../types/index.js';

/** Return a successful MCP tool response. */
export const ok = (text: string): McpToolResponse => ({
  content: [{ type: 'text' as const, text }],
});

/**
 * Return a successful MCP tool response carrying structured output (D4).
 * Content order: text, image?, one text block per note, then the structured
 * content serialized as JSON (spec backward-compatibility SHOULD).
 */
export function okResult(o: {
  text: string;
  structured: Record<string, unknown>;
  image?: ImageBlock;
  notes?: string[];
}): McpToolResponse {
  const content: Array<TextBlock | ImageBlock> = [{ type: 'text', text: o.text }];
  if (o.image) content.push(o.image);
  for (const note of o.notes ?? []) content.push({ type: 'text', text: note });
  content.push({ type: 'text', text: JSON.stringify(o.structured) });
  return { content, structuredContent: o.structured };
}

/** Return an error MCP tool response. */
export const err = (text: string): McpToolResponse => ({
  content: [{ type: 'text' as const, text }],
  isError: true,
});

/** Generate an ISO-8601 timestamp safe for filenames (colons/dots replaced with dashes). */
export const timestamp = (): string =>
  new Date().toISOString().replace(/[:.]/g, '-');

/** Ensure the parent directory of a file path exists, creating it recursively if needed. */
export const ensureDir = (p: string): void => {
  const d = dirname(p);
  if (!existsSync(d)) mkdirSync(d, { recursive: true });
};

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

/** MIME type implied by a file's extension (case-insensitive). */
export const mimeTypeForPath = (p: string): string =>
  MIME_BY_EXT[extname(p).toLowerCase()] ?? 'application/octet-stream';
