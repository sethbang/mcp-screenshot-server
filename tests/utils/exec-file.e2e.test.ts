/**
 * E2E test for the abort path of createExecFileAsync: a cancel must kill a real
 * child process, not just reject the promise. Runs on every platform.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { createExecFileAsync } from '../../src/utils/screenshot-provider.js';

const isWindows = process.platform === 'win32';

describe('createExecFileAsync abort (real child)', () => {
  let pid: number | undefined;

  // A failed test must not leave a 30 s sleeper behind
  afterEach(() => {
    if (pid === undefined) return;
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    pid = undefined;
  });

  it('kills the child and rejects with AbortError within the bound', async () => {
    const run = createExecFileAsync(((...a: Parameters<typeof execFile>) => {
      const child = execFile(...a);
      pid = child.pid;
      return child;
    }) as typeof execFile);

    const [cmd, args] = isWindows
      ? ['powershell', ['-NoProfile', '-Command', 'Start-Sleep 30']]
      : ['sleep', ['30']];

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    const started = Date.now();

    await expect(run(cmd, args, { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(6000);
    expect(pid).toBeTypeOf('number');
    // Signal 0 only probes: ESRCH means the process no longer exists
    expect(() => process.kill(pid!, 0)).toThrowError(expect.objectContaining({ code: 'ESRCH' }));
  }, 15_000);
});
