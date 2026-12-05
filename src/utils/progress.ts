// ============================================================================
// Progress notifications (MCP notifications/progress)
// ============================================================================

import type { ServerContext } from '@modelcontextprotocol/server';

/**
 * Build a progress reporter for a tool call. Returns a no-op when the client
 * did not supply a progressToken. Notification failures are swallowed:
 * progress is best-effort and must never fail a capture.
 */
export function makeProgress(
  ctx: ServerContext,
  total: number,
): (step: number, message: string) => void {
  const progressToken = ctx.mcpReq._meta?.progressToken;
  if (progressToken === undefined) return () => {};
  return (step, message) => {
    try {
      void Promise.resolve(
        ctx.mcpReq.notify({
          method: 'notifications/progress',
          params: { progressToken, progress: step, total, message },
        }),
      ).catch(() => {});
    } catch {
      // notify threw synchronously; ignore
    }
  };
}
