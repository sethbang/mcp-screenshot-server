import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { createExecFileAsync } from '../../src/utils/screenshot-provider.js';

type Callback = (error: Error | null, stdout: string, stderr: string) => void;

interface FakeChild extends EventEmitter {
  kill: ReturnType<typeof vi.fn>;
}

/** A fake execFile: returns an EventEmitter child and captures the callback. */
function makeSpawn() {
  const child = Object.assign(new EventEmitter(), { kill: vi.fn() }) as FakeChild;
  let callback: Callback | undefined;
  const spawn = vi.fn((_cmd: string, _args: string[], _opts: unknown, cb: Callback) => {
    callback = cb;
    return child;
  });
  return {
    spawn,
    child,
    callback: (...args: Parameters<Callback>) => callback!(...args),
  };
}

const TIMING = { escalateMs: 1_000, exitWaitMs: 5_000 };

function makeExec() {
  const fake = makeSpawn();
  const exec = createExecFileAsync(
    fake.spawn as unknown as typeof import('child_process').execFile,
    TIMING,
  );
  return { ...fake, exec };
}

/** Track whether a promise has settled, without leaving a rejection unhandled. */
function track<T>(promise: Promise<T>) {
  const state: { settled: boolean; error?: unknown; value?: T } = { settled: false };
  promise.then(
    (value) => { state.settled = true; state.value = value; },
    (error: unknown) => { state.settled = true; state.error = error; },
  );
  return state;
}

describe('createExecFileAsync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves with stdout/stderr when the child succeeds', async () => {
    const { exec, spawn, callback } = makeExec();
    const promise = exec('tool', ['a', 'b']);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0][0]).toBe('tool');
    expect(spawn.mock.calls[0][1]).toEqual(['a', 'b']);
    callback(null, 'out', 'err');
    await expect(promise).resolves.toEqual({ stdout: 'out', stderr: 'err' });
  });

  it('rejects with code, stdout and stderr on a child error, as promisify does', async () => {
    const { exec, callback } = makeExec();
    const promise = exec('tool', []);
    callback(Object.assign(new Error('Command failed'), { code: 1 }), 'partial', 'oops');
    await expect(promise).rejects.toMatchObject({
      message: 'Command failed',
      code: 1,
      stdout: 'partial',
      stderr: 'oops',
    });
  });

  it('passes env to execFile but never the signal', () => {
    const { exec, spawn } = makeExec();
    const env = { FOO: 'bar' };
    void exec('tool', [], { env, signal: new AbortController().signal });
    expect(spawn.mock.calls[0][2]).toEqual({ env });
  });

  it('rejects without spawning when the signal is already aborted', async () => {
    const { exec, spawn } = makeExec();
    const ac = new AbortController();
    const reason = new Error('cancelled');
    ac.abort(reason);
    const promise = exec('tool', [], { signal: ac.signal });
    await expect(promise).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR', cause: reason });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('on abort sends SIGTERM and rejects only after the child closes', async () => {
    const { exec, child } = makeExec();
    const ac = new AbortController();
    const reason = new Error('cancelled');
    const state = track(exec('tool', [], { signal: ac.signal }));

    ac.abort(reason);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');

    await vi.advanceTimersByTimeAsync(500);
    expect(state.settled).toBe(false);

    child.emit('close', null, 'SIGTERM');
    await vi.advanceTimersByTimeAsync(0);
    expect(state.settled).toBe(true);
    expect(state.error).toMatchObject({ name: 'AbortError', code: 'ABORT_ERR', cause: reason });
  });

  it('escalates to SIGKILL after 1 s when the child has not closed', async () => {
    const { exec, child } = makeExec();
    const ac = new AbortController();
    track(exec('tool', [], { signal: ac.signal }));

    ac.abort();
    await vi.advanceTimersByTimeAsync(999);
    expect(child.kill).not.toHaveBeenCalledWith('SIGKILL');

    await vi.advanceTimersByTimeAsync(1);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('gives up waiting after 5 s and rejects', async () => {
    const { exec } = makeExec();
    const ac = new AbortController();
    const state = track(exec('tool', [], { signal: ac.signal }));

    ac.abort();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(state.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(state.settled).toBe(true);
    expect(state.error).toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });
  });

  it('clears its timers and listener after settling', async () => {
    const { exec, child } = makeExec();
    const ac = new AbortController();
    const removeSpy = vi.spyOn(ac.signal, 'removeEventListener');
    const state = track(exec('tool', [], { signal: ac.signal }));

    ac.abort();
    child.emit('close', null, 'SIGTERM');
    await vi.advanceTimersByTimeAsync(0);

    expect(state.settled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(child.listenerCount('close')).toBe(0);
  });

  it('detaches its close listener when it gives up waiting', async () => {
    const { exec, child } = makeExec();
    const ac = new AbortController();
    const state = track(exec('tool', [], { signal: ac.signal }));

    ac.abort();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(state.settled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(child.listenerCount('close')).toBe(0);
  });

  it('an abort after the child already succeeded is a no-op', async () => {
    const { exec, child, callback } = makeExec();
    const ac = new AbortController();
    const promise = exec('tool', [], { signal: ac.signal });
    callback(null, 'out', '');
    await expect(promise).resolves.toEqual({ stdout: 'out', stderr: '' });

    ac.abort();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(child.kill).not.toHaveBeenCalled();
    await expect(promise).resolves.toEqual({ stdout: 'out', stderr: '' });
  });

  it('removes its abort listener when the child succeeds', async () => {
    const { exec, callback } = makeExec();
    const ac = new AbortController();
    const removeSpy = vi.spyOn(ac.signal, 'removeEventListener');
    const promise = exec('tool', [], { signal: ac.signal });
    callback(null, 'out', '');
    await expect(promise).resolves.toEqual({ stdout: 'out', stderr: '' });
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('abort wins over a late callback error', async () => {
    const { exec, child, callback } = makeExec();
    const ac = new AbortController();
    const state = track(exec('tool', [], { signal: ac.signal }));

    ac.abort();
    callback(Object.assign(new Error('Command failed'), { code: null, signal: 'SIGTERM' }), '', '');
    child.emit('close', null, 'SIGTERM');
    await vi.advanceTimersByTimeAsync(0);

    expect(state.settled).toBe(true);
    expect((state.error as Error).name).toBe('AbortError');
  });
});
