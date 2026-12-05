import { McpServer, type ServerContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { existsSync } from 'fs';
import { stat, unlink } from 'node:fs/promises';
import { defaultOutDir, ensureDefaultDirectory } from '../config/runtime.js';
import { ALLOWED_OUTPUT_DIRS, INLINE_POLICY } from '../config/index.js';
import { validateOutputPath } from '../validators/path.js';
import { okResult, err, timestamp, ensureDir, mimeTypeForPath } from '../utils/helpers.js';
import { getScreenshotProvider } from '../utils/screenshot-provider.js';
import { tempPathFor, commitOutput } from '../utils/output-file.js';
import { buildInlineImage, inlineEnabledFor, inlineResultParts } from '../utils/inline-image.js';
import { systemOutputSchema } from './output-schemas.js';

// No semaphore — system screenshot tools are lightweight (< 100ms, < 10MB)

export function registerTakeSystemScreenshot(server: McpServer): void {
  server.registerTool(
    'take_system_screenshot',
    {
      title: 'System Screenshot',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        'Capture desktop, window, or region screenshot. Cross-platform: macOS (screencapture), Linux (maim/scrot/gnome-screenshot/etc.), Windows (PowerShell+.NET). Saves to ~/Documents/screenshots by default (configurable via SCREENSHOT_OUTPUT_DIR env var). For window mode, provide windowName (app name like "Safari") or windowId. Never overwrites: if the file exists, a numeric suffix is added.',
      inputSchema: z.object({
        mode: z
          .enum(['fullscreen', 'window', 'region'])
          .describe(
            'fullscreen=entire screen, window=specific app (requires windowName or windowId), region=coordinates'
          ),
        windowId: z.number().int().min(0).optional().describe('Window ID (for window mode)'),
        windowName: z
          .string()
          .optional()
          .describe('App name like "Safari", "Firefox" (for window mode)'),
        region: z
          .object({
            x: z.number().int().min(0),
            y: z.number().int().min(0),
            width: z.number().int().min(1).max(7680),
            height: z.number().int().min(1).max(4320),
          })
          .optional()
          .describe('Region {x,y,width,height}'),
        display: z.number().int().min(1).optional().describe('Display number'),
        includeCursor: z.boolean().optional().describe('Include cursor'),
        format: z.enum(['png', 'jpg']).optional().describe('Image format (png or jpg)'),
        delay: z.number().min(0).max(10).optional().describe('Delay seconds'),
        outputPath: z
          .string()
          .optional()
          .describe('Absolute path, or relative to home dir'),
      }),
      outputSchema: systemOutputSchema,
    },
    async ({
      mode,
      windowId,
      windowName,
      region,
      display,
      includeCursor,
      format,
      delay,
      outputPath: custom,
    }, ctx: ServerContext) => {
      // D8: client cancellation, threaded to the provider's execFile and sleep.
      const signal = ctx.mcpReq.signal;
      ensureDefaultDirectory();

      let tmp: string | undefined;
      try {
        // Get the platform-appropriate screenshot provider
        const provider = await getScreenshotProvider();

        const ext = format || 'png';

        // Security: Validate output path (path traversal prevention)
        const pathValidation = await validateOutputPath(
          custom,
          `system-screenshot-${timestamp()}.${ext}`,
          { allowedOutputDirs: ALLOWED_OUTPUT_DIRS, defaultOutDir }
        );
        if (!pathValidation.valid) {
          return err(`Output path validation failed: ${pathValidation.error}`);
        }
        const dest = pathValidation.path!;
        ensureDir(dest);
        // D6: the native tool writes a temp file in the validated directory; it is
        // committed to `dest` (or a free variant) without overwriting anything.
        tmp = tempPathFor(dest);

        const captureOpts = {
          outputPath: tmp,
          format: format as 'png' | 'jpg' | undefined,
          includeCursor,
          delay,
          display,
          signal,
        };

        if (mode === 'fullscreen') {
          await provider.captureFullscreen(captureOpts);
        } else if (mode === 'window') {
          await provider.captureWindow({ ...captureOpts, windowId, windowName });
        } else if (mode === 'region') {
          if (!region) return err('Region mode requires region coordinates');
          await provider.captureRegion({ ...captureOpts, ...region });
        }

        if (!existsSync(tmp)) return err('Screenshot failed — file not created');
        // Size the temp file BEFORE committing: once the commit succeeds the file is
        // saved, and no later step may turn that into an error (a retry would leave
        // an orphaned duplicate via auto-rename). The copy is byte-identical.
        const { size } = await stat(tmp);
        // D8a: a cancel before the commit leaves no final file; finally{} removes
        // the temp file. (The client never sees this result.)
        if (signal.aborted) return err('System screenshot cancelled');
        const committed = await commitOutput(tmp, dest);
        // D8a: the file is saved. buildInlineImage never throws, so inlining
        // cannot turn this into an error; a failure is reported in inline.reason.
        const inlineOutcome = inlineEnabledFor('system', INLINE_POLICY)
          ? await buildInlineImage(committed.path, { signal })
          : undefined;
        const { inline, image, notes } = inlineResultParts(inlineOutcome);
        const structured = {
          path: committed.path,
          ...(committed.renamed ? { requestedPath: dest } : {}),
          mimeType: mimeTypeForPath(committed.path),
          bytes: size,
          inline,
          mode,
        };
        return okResult({
          text: `System screenshot saved: ${committed.path}`,
          structured,
          image,
          notes: [
            ...(committed.renamed ? [`Requested path existed; saved as ${committed.path}`] : []),
            ...notes,
          ],
        });
      } catch (e) {
        // Key off the signal, not the error: sleep rejects with signal.reason,
        // an aborted execFile with a Node AbortError.
        if (signal.aborted) return err('System screenshot cancelled');
        return err(
          `System screenshot error: ${e instanceof Error ? e.message : e}`
        );
      } finally {
        if (tmp) await unlink(tmp).catch(() => { /* already gone */ });
      }
    }
  );
}
