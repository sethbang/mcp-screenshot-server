import { describe, it, expect, vi } from 'vitest';
import { getWindowId, type CommandExecutor } from '../../src/utils/macos.js';
import { createMockExecutor } from '../mocks/child-process.js';

async function expectUnsupported(
  name: string,
  executor: CommandExecutor,
  spy: { mock: { calls: unknown[] } },
  quoted: string = name,
): Promise<void> {
  const err = await getWindowId(name, executor).then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err).toBeInstanceOf(Error);
  expect(err!.message).toContain('Unsupported characters in windowName');
  expect(err!.message).toContain(`"${quoted}"`);
  expect(err!.message).toContain('windowId');
  expect(spy.mock.calls).toHaveLength(0);
}

describe('getWindowId', () => {
  it('returns window ID for a valid app name', async () => {
    const executor = createMockExecutor(new Map([
      ['safari', '42\n'],
    ]));
    const result = await getWindowId('Safari', executor);
    expect(result).toBe(42);
  });

  it('returns null when app not found (stdout = -1)', async () => {
    const executor = createMockExecutor(new Map([
      ['notfound', '-1\n'],
    ]));
    const result = await getWindowId('notfound', executor);
    expect(result).toBeNull();
  });

  it('returns null when app not found (stdout = 0)', async () => {
    const executor = createMockExecutor(new Map([
      ['zeroapp', '0\n'],
    ]));
    const result = await getWindowId('zeroapp', executor);
    expect(result).toBeNull();
  });

  it('throws the unsupported-characters error for empty string app name', async () => {
    const executor = createMockExecutor(new Map());
    const spy = vi.spyOn(executor, 'execFile');
    await expectUnsupported('', executor, spy);
  });

  it('throws the unsupported-characters error for app name with special characters', async () => {
    const executor = createMockExecutor(new Map());
    const spy = vi.spyOn(executor, 'execFile');
    await expectUnsupported('evil;rm -rf /', executor, spy);
  });

  it('throws the unsupported-characters error for app name with unicode characters', async () => {
    const executor = createMockExecutor(new Map());
    const spy = vi.spyOn(executor, 'execFile');
    await expectUnsupported('Ünïcödé', executor, spy);
  });

  it('throws the unsupported-characters error for app name with quotes', async () => {
    const executor = createMockExecutor(new Map());
    const spy = vi.spyOn(executor, 'execFile');
    await expectUnsupported('App"Name', executor, spy);
  });

  it('returns null when executor throws an error', async () => {
    const executor = createMockExecutor(new Map([
      ['swift', new Error('command failed')],
    ]));
    const result = await getWindowId('Safari', executor);
    expect(result).toBeNull();
  });

  it('accepts app names with spaces, hyphens, and underscores', async () => {
    const executor = createMockExecutor(new Map([
      ['my-cool app_name', '100\n'],
    ]));
    const result = await getWindowId('My-Cool App_Name', executor);
    expect(result).toBe(100);
  });

  it('normalizes NFC unicode before regex check', async () => {
    // Composed é (U+00E9) is not in [a-zA-Z0-9 \-_], so it should be rejected
    const executor = createMockExecutor(new Map());
    const spy = vi.spyOn(executor, 'execFile');
    await expectUnsupported('Cafe\u0301', executor, spy, 'Caf\u00e9');
  });

  it('passes the signal to the executor', async () => {
    const executor = createMockExecutor(new Map([['safari', '42\n']]));
    const spy = vi.spyOn(executor, 'execFile');
    const controller = new AbortController();
    await getWindowId('Safari', executor, controller.signal);
    expect(spy).toHaveBeenCalledWith('swift', expect.any(Array), { signal: controller.signal });
  });

  it('rethrows when the executor rejects after an abort', async () => {
    const controller = new AbortController();
    const abortError = new Error('aborted');
    const executor: CommandExecutor = {
      async execFile() {
        controller.abort();
        throw abortError;
      },
    };
    await expect(getWindowId('Safari', executor, controller.signal)).rejects.toBe(abortError);
  });

  it('still returns null when the executor fails without an abort', async () => {
    const controller = new AbortController();
    const executor = createMockExecutor(new Map([['swift', new Error('command failed')]]));
    expect(await getWindowId('Safari', executor, controller.signal)).toBeNull();
  });
});
