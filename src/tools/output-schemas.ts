// ============================================================================
// Output schemas (D5) — the structuredContent shape of each tool's success result
// ============================================================================

import { z } from 'zod';

/** Whether an inline image copy was included, and why not. */
export const inlineInfoSchema = z.object({
  included: z.boolean(),
  reason: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  cropped: z.boolean().optional(),
});

const baseOutputShape = {
  path: z.string().describe('Where the file was actually saved'),
  requestedPath: z.string().optional().describe('Present only when the requested path existed and the file was saved under a new name'),
  mimeType: z.string().describe('MIME type of the saved file, from its extension'),
  bytes: z.number().describe('Saved file size in bytes'),
  inline: inlineInfoSchema.describe('Whether an inline image copy is included in this result'),
};

export const webOutputSchema = z.object({
  ...baseOutputShape,
  url: z.string().describe('The URL that was requested'),
  finalUrl: z.string().describe('The page URL after redirects'),
});

export const systemOutputSchema = z.object({
  ...baseOutputShape,
  mode: z.enum(['fullscreen', 'window', 'region']),
});

export type InlineInfo = z.infer<typeof inlineInfoSchema>;
export type WebOutput = z.infer<typeof webOutputSchema>;
export type SystemOutput = z.infer<typeof systemOutputSchema>;
