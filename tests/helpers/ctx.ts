import { vi, type Mock } from 'vitest';
import type { ServerContext } from '@modelcontextprotocol/server';

/**
 * Minimal ServerContext for unit-testing tool handlers. Only the fields the
 * handlers read are populated (`mcpReq.signal`, `mcpReq._meta`, `mcpReq.notify`);
 * the real type has many more members, so the object is cast. Handlers must not
 * touch anything else.
 */
export function makeCtx(opts: { progressToken?: string | number; signal?: AbortSignal } = {}): {
  ctx: ServerContext;
  notify: Mock;
} {
  const notify = vi.fn().mockResolvedValue(undefined);
  const ctx = {
    mcpReq: {
      signal: opts.signal ?? new AbortController().signal,
      _meta: opts.progressToken !== undefined ? { progressToken: opts.progressToken } : undefined,
      notify,
    },
  } as unknown as ServerContext;
  return { ctx, notify };
}
