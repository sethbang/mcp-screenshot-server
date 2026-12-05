import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock child_process for commandExists
vi.mock('child_process', () => ({
  execFile: vi.fn((_cmd: string, _args: string[], cb: Function) => cb(null, '', '')),
}));

vi.mock('util', () => ({
  promisify: () => vi.fn().mockResolvedValue({ stdout: '/usr/bin/screencapture', stderr: '' }),
}));

import { commandExists, sleep, resetProviderCache } from '../../src/utils/screenshot-provider.js';

describe('screenshot-provider utilities', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetProviderCache();
  });

  describe('sleep', () => {
    it('resolves after the specified time', async () => {
      vi.useFakeTimers();
      const promise = sleep(1);
      vi.advanceTimersByTime(1000);
      await promise;
      vi.useRealTimers();
    });

    it('handles zero seconds', async () => {
      vi.useFakeTimers();
      const promise = sleep(0);
      vi.advanceTimersByTime(0);
      await promise;
      vi.useRealTimers();
    });

    it('rejects with the signal reason on abort and clears the timer', async () => {
      vi.useFakeTimers();
      try {
        const ac = new AbortController();
        const promise = sleep(10, ac.signal);
        const reason = new Error('cancelled');
        const assertion = expect(promise).rejects.toBe(reason);
        ac.abort(reason);
        await assertion;
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('rejects immediately when the signal is already aborted', async () => {
      const ac = new AbortController();
      const reason = new Error('stop');
      ac.abort(reason);
      await expect(sleep(10, ac.signal)).rejects.toBe(reason);
    });

    it('resolves normally and removes its listener when the signal never aborts', async () => {
      vi.useFakeTimers();
      try {
        const ac = new AbortController();
        const removeSpy = vi.spyOn(ac.signal, 'removeEventListener');
        const promise = sleep(1, ac.signal);
        vi.advanceTimersByTime(1000);
        await expect(promise).resolves.toBeUndefined();
        expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
