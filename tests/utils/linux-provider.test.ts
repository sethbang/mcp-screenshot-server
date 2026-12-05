import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';

// Mock the screenshot-provider module
vi.mock('../../src/utils/screenshot-provider.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/utils/screenshot-provider.js')>();
  return {
    ...original,
    commandExists: vi.fn().mockResolvedValue(false),
    execFileAsync: vi.fn().mockResolvedValue({ stdout: '', stderr: '' }),
    sleep: vi.fn().mockResolvedValue(undefined),
  };
});

// Mock linux-deps so detectLinuxDistro doesn't read real /etc/os-release.
vi.mock('../../src/utils/linux-deps.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/utils/linux-deps.js')>();
  return {
    ...original,
    detectLinuxDistro: vi.fn().mockResolvedValue({
      id: 'ubuntu',
      idLike: ['debian'],
      packageManager: 'apt',
    }),
  };
});

import { LinuxProvider } from '../../src/utils/linux-provider.js';
import { commandExists, execFileAsync, sleep } from '../../src/utils/screenshot-provider.js';

const mockCommandExists = vi.mocked(commandExists);
const mockExecFile = vi.mocked(execFileAsync);
const mockSleep = vi.mocked(sleep);

describe('LinuxProvider', () => {
  let provider: LinuxProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    // Create a fresh provider each time to reset backend detection
    provider = new LinuxProvider();
  });

  it('has platform name "Linux"', () => {
    expect(provider.platform).toBe('Linux');
  });

  describe('isAvailable', () => {
    it('returns false when no tools are found', async () => {
      mockCommandExists.mockResolvedValue(false);
      expect(await provider.isAvailable()).toBe(false);
    });

    it('returns true when maim is found', async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim');
      expect(await provider.isAvailable()).toBe(true);
    });

    it('returns true when scrot is found', async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'scrot');
      expect(await provider.isAvailable()).toBe(true);
    });

    it('returns true when gnome-screenshot is found', async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'gnome-screenshot');
      expect(await provider.isAvailable()).toBe(true);
    });
  });

  describe('captureFullscreen with maim', () => {
    beforeEach(async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim');
      await provider.isAvailable(); // trigger detection
    });

    it('calls maim with output path', async () => {
      await provider.captureFullscreen({ outputPath: '/tmp/test.png' });
      expect(mockExecFile).toHaveBeenCalledWith('maim', ['/tmp/test.png'], { signal: undefined });
    });

    it('sleeps when delay is specified', async () => {
      await provider.captureFullscreen({ outputPath: '/tmp/test.png', delay: 2 });
      expect(mockSleep).toHaveBeenCalledWith(2, undefined);
    });
  });

  describe('captureFullscreen with scrot', () => {
    beforeEach(async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'scrot');
      await provider.isAvailable();
    });

    it('calls scrot with output path', async () => {
      await provider.captureFullscreen({ outputPath: '/tmp/test.png' });
      expect(mockExecFile).toHaveBeenCalledWith('scrot', ['/tmp/test.png'], { signal: undefined });
    });
  });

  describe('captureFullscreen with gnome-screenshot', () => {
    beforeEach(async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'gnome-screenshot');
      await provider.isAvailable();
    });

    it('calls gnome-screenshot with -f flag', async () => {
      await provider.captureFullscreen({ outputPath: '/tmp/test.png' });
      expect(mockExecFile).toHaveBeenCalledWith('gnome-screenshot', ['-f', '/tmp/test.png'], { signal: undefined });
    });
  });

  describe('captureFullscreen with grim', () => {
    beforeEach(async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'grim');
      await provider.isAvailable();
    });

    it('calls grim with output path', async () => {
      await provider.captureFullscreen({ outputPath: '/tmp/test.png' });
      expect(mockExecFile).toHaveBeenCalledWith('grim', ['/tmp/test.png'], { signal: undefined });
    });
  });

  describe('captureRegion with maim', () => {
    beforeEach(async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim');
      await provider.isAvailable();
    });

    it('calls maim with -g geometry flag', async () => {
      await provider.captureRegion({
        outputPath: '/tmp/test.png',
        x: 100, y: 200, width: 800, height: 600,
      });
      expect(mockExecFile).toHaveBeenCalledWith('maim', ['-g', '800x600+100+200', '/tmp/test.png'], { signal: undefined });
    });
  });

  describe('captureRegion with grim', () => {
    beforeEach(async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'grim');
      await provider.isAvailable();
    });

    it('calls grim with -g geometry', async () => {
      await provider.captureRegion({
        outputPath: '/tmp/test.png',
        x: 10, y: 20, width: 400, height: 300,
      });
      expect(mockExecFile).toHaveBeenCalledWith('grim', ['-g', '10,20 400x300', '/tmp/test.png'], { signal: undefined });
    });
  });

  describe('captureRegion with gnome-screenshot', () => {
    beforeEach(async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'gnome-screenshot');
      await provider.isAvailable();
    });

    it('throws because gnome-screenshot does not support region coordinates', async () => {
      await expect(
        provider.captureRegion({
          outputPath: '/tmp/test.png',
          x: 0, y: 0, width: 100, height: 100,
        })
      ).rejects.toThrow('gnome-screenshot does not support region capture');
    });
  });

  describe('captureWindow with maim', () => {
    beforeEach(async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim');
      await provider.isAvailable();
    });

    it('calls maim with -i flag when windowId is provided as string from xdotool', async () => {
      // When windowId is provided directly
      await provider.captureWindow({ outputPath: '/tmp/test.png', windowId: 12345 });
      expect(mockExecFile).toHaveBeenCalledWith('maim', ['-i', '12345', '/tmp/test.png'], { signal: undefined });
    });

    it('uses xdotool to find window by name', async () => {
      // Make both maim and xdotool detected.
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim' || cmd === 'xdotool');
      // Mock xdotool response
      mockExecFile.mockResolvedValueOnce({ stdout: '67890\n', stderr: '' });

      await provider.captureWindow({ outputPath: '/tmp/test.png', windowName: 'Firefox' });

      // First call: xdotool search
      expect(mockExecFile).toHaveBeenCalledWith('xdotool', ['search', '--name', 'Firefox'], { signal: undefined });
      // Second call: maim with the found window ID
      expect(mockExecFile).toHaveBeenCalledWith('maim', ['-i', '67890', '/tmp/test.png'], { signal: undefined });
    });

    it.each(['scrot', 'gnome-screenshot', 'spectacle', 'maim', 'import'])(
      '%s: no xdotool match rejects with "Window not found: Foo" and runs no capture',
      async (backend) => {
        mockCommandExists.mockImplementation(async (cmd) => cmd === backend || cmd === 'xdotool');
        await provider.isAvailable();
        mockExecFile.mockRejectedValueOnce(Object.assign(new Error('Command failed'), { code: 1, stdout: '' }));

        await expect(
          provider.captureWindow({ outputPath: '/tmp/test.png', windowName: 'Foo' }),
        ).rejects.toThrow('Window not found: Foo');
        expect(mockExecFile).toHaveBeenCalledTimes(1);
        expect(mockExecFile).not.toHaveBeenCalledWith(backend, expect.anything(), expect.anything());
      },
    );

    it('real xdotool "Can\'t open display" (exit 1 with stderr) is a lookup failure, not a no-match', async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim' || cmd === 'xdotool');
      mockExecFile.mockRejectedValueOnce(
        Object.assign(new Error('Command failed'), {
          code: 1,
          stdout: '',
          stderr: "Error: Can't open display: (null)\nFailed creating new xdo instance\n",
        }),
      );

      const err = await provider
        .captureWindow({ outputPath: '/tmp/test.png', windowName: 'Foo' })
        .catch((e: Error) => e);
      expect((err as Error).message).toContain('Window lookup failed for "Foo"');
      expect((err as Error).message).toContain("Can't open display");
      expect((err as Error).message).toContain('This is expected on Wayland sessions');
      expect((err as Error).message).toContain('use fullscreen or region mode there');
      expect((err as Error).message).toContain('On X11, pass windowId instead.');
      expect(mockExecFile).toHaveBeenCalledTimes(1);
    });

    it('xdotool exiting with another code (2) is a lookup failure', async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim' || cmd === 'xdotool');
      mockExecFile.mockRejectedValueOnce(
        Object.assign(new Error('Command failed'), { code: 2, stdout: '', stderr: 'bad usage\n' }),
      );

      await expect(
        provider.captureWindow({ outputPath: '/tmp/test.png', windowName: 'Foo' }),
      ).rejects.toThrow('Window lookup failed for "Foo": bad usage.');
    });

    it('exit 1 with whitespace-only stderr is a no-match', async () => {
      vi.stubEnv('XDG_SESSION_TYPE', 'x11');
      onTestFinished(() => { vi.unstubAllEnvs(); });
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim' || cmd === 'xdotool');
      mockExecFile.mockRejectedValueOnce(
        Object.assign(new Error('Command failed'), { code: 1, stdout: '', stderr: ' \n' }),
      );

      await expect(
        provider.captureWindow({ outputPath: '/tmp/test.png', windowName: 'Foo' }),
      ).rejects.toThrow(/^Window not found: Foo$/);
    });

    it('no-match on Wayland appends the fullscreen/region hint', async () => {
      vi.stubEnv('XDG_SESSION_TYPE', 'wayland');
      try {
        mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim' || cmd === 'xdotool');
        mockExecFile.mockRejectedValueOnce(Object.assign(new Error('Command failed'), { code: 1, stdout: '' }));

        await expect(
          provider.captureWindow({ outputPath: '/tmp/test.png', windowName: 'Foo' }),
        ).rejects.toThrow(
          'Window not found: Foo (on Wayland, xdotool cannot see native Wayland windows; use fullscreen or region mode)',
        );
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('no-match off Wayland keeps the plain message', async () => {
      vi.stubEnv('XDG_SESSION_TYPE', 'x11');
      try {
        mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim' || cmd === 'xdotool');
        mockExecFile.mockRejectedValueOnce(Object.assign(new Error('Command failed'), { code: 1, stdout: '' }));

        await expect(
          provider.captureWindow({ outputPath: '/tmp/test.png', windowName: 'Foo' }),
        ).rejects.toThrow(/^Window not found: Foo$/);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('lookup failure without stderr falls back to the error message', async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim' || cmd === 'xdotool');
      mockExecFile.mockRejectedValueOnce(Object.assign(new Error('boom'), { code: 2, stderr: '  ' }));

      await expect(
        provider.captureWindow({ outputPath: '/tmp/test.png', windowName: 'Foo' }),
      ).rejects.toThrow('Window lookup failed for "Foo": boom.');
    });

    it('xdotool ENOENT at exec time still gives the not-installed error', async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim' || cmd === 'xdotool');
      mockExecFile.mockRejectedValueOnce(Object.assign(new Error('spawn xdotool ENOENT'), { code: 'ENOENT' }));

      await expect(
        provider.captureWindow({ outputPath: '/tmp/test.png', windowName: 'Foo' }),
      ).rejects.toThrow(/xdotool.*not installed/s);
    });

    it('empty xdotool output with exit 0 is a no-match', async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim' || cmd === 'xdotool');
      mockExecFile.mockResolvedValueOnce({ stdout: '\n', stderr: '' });

      await expect(
        provider.captureWindow({ outputPath: '/tmp/test.png', windowName: 'Foo' }),
      ).rejects.toThrow('Window not found: Foo');
      expect(mockExecFile).toHaveBeenCalledTimes(1);
    });

    it('throws a helpful install hint when xdotool is missing', async () => {
      // maim available but xdotool is not.
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim');

      await expect(
        provider.captureWindow({ outputPath: '/tmp/test.png', windowName: 'Firefox' }),
      ).rejects.toThrow(/xdotool.*not installed.*sudo apt install xdotool/s);
    });
  });

  describe('captureWindow with grim', () => {
    beforeEach(async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'grim');
      await provider.isAvailable();
    });

    it('throws because grim does not support window capture', async () => {
      await expect(
        provider.captureWindow({ outputPath: '/tmp/test.png', windowName: 'Firefox' })
      ).rejects.toThrow('Window capture is not supported on Wayland');
    });
  });

  describe('no backend available', () => {
    it('throws an error with a distro-specific install hint', async () => {
      mockCommandExists.mockResolvedValue(false);

      await expect(
        provider.captureFullscreen({ outputPath: '/tmp/test.png' }),
      ).rejects.toThrow(/No screenshot tool found.*sudo apt install maim xdotool/s);
    });
  });

  describe('includeCursor (unsupported on Linux)', () => {
    beforeEach(async () => {
      mockCommandExists.mockImplementation(async (cmd) => cmd === 'maim');
      await provider.isAvailable();
    });

    it('throws on captureFullscreen when includeCursor is true', async () => {
      await expect(
        provider.captureFullscreen({ outputPath: '/tmp/test.png', includeCursor: true })
      ).rejects.toThrow('Linux provider does not support includeCursor');
    });

    it('throws on captureWindow when includeCursor is true', async () => {
      await expect(
        provider.captureWindow({ outputPath: '/tmp/test.png', windowId: 1, includeCursor: true })
      ).rejects.toThrow('Linux provider does not support includeCursor');
    });

    it('throws on captureRegion when includeCursor is true', async () => {
      await expect(
        provider.captureRegion({
          outputPath: '/tmp/test.png',
          x: 0, y: 0, width: 100, height: 100,
          includeCursor: true,
        })
      ).rejects.toThrow('Linux provider does not support includeCursor');
    });

    it('does NOT throw when includeCursor is unset or false', async () => {
      await expect(
        provider.captureFullscreen({ outputPath: '/tmp/test.png' })
      ).resolves.not.toThrow();
      await expect(
        provider.captureFullscreen({ outputPath: '/tmp/test.png', includeCursor: false })
      ).resolves.not.toThrow();
    });
  });

  describe('abort signal', () => {
    it('passes { signal } to the capture and delay for fullscreen and region', async () => {
      mockCommandExists.mockImplementation(async (cmd: string) => cmd === 'maim');
      const signal = new AbortController().signal;

      await provider.captureFullscreen({ outputPath: '/tmp/a.png', delay: 1, signal });
      await provider.captureRegion({ outputPath: '/tmp/a.png', x: 0, y: 0, width: 1, height: 1, delay: 1, signal });

      expect(mockSleep).toHaveBeenNthCalledWith(1, 1, signal);
      expect(mockSleep).toHaveBeenNthCalledWith(2, 1, signal);
      expect(mockExecFile).toHaveBeenNthCalledWith(1, 'maim', ['/tmp/a.png'], { signal });
      expect(mockExecFile).toHaveBeenNthCalledWith(2, 'maim', expect.any(Array), { signal });
    });

    it('passes { signal } to xdotool, the capture and the focus sleep for window mode', async () => {
      mockCommandExists.mockImplementation(async (cmd: string) => cmd === 'scrot' || cmd === 'xdotool');
      mockExecFile.mockResolvedValueOnce({ stdout: '555\n', stderr: '' });
      const signal = new AbortController().signal;

      await provider.captureWindow({ outputPath: '/tmp/a.png', windowName: 'Firefox', signal });

      expect(mockExecFile).toHaveBeenCalledWith('xdotool', ['search', '--name', 'Firefox'], { signal });
      expect(mockExecFile).toHaveBeenCalledWith('xdotool', ['windowactivate', '--sync', '555'], { signal });
      expect(mockSleep).toHaveBeenCalledWith(0.3, signal);
      expect(mockExecFile).toHaveBeenCalledWith('scrot', ['-u', '/tmp/a.png'], { signal });
    });

    it('propagates abort when xdotool search is aborted', async () => {
      mockCommandExists.mockImplementation(async (cmd: string) => cmd === 'scrot' || cmd === 'xdotool');
      const ac = new AbortController();
      const abortErr = new Error('aborted');
      mockExecFile.mockImplementationOnce((async () => { ac.abort(); throw abortErr; }) as never);

      await expect(
        provider.captureWindow({ outputPath: '/tmp/a.png', windowName: 'Firefox', signal: ac.signal })
      ).rejects.toBe(abortErr);
      expect(mockExecFile).toHaveBeenCalledTimes(1);
    });

    it('propagates abort when the window focus step is aborted', async () => {
      mockCommandExists.mockImplementation(async (cmd: string) => cmd === 'scrot' || cmd === 'xdotool');
      const ac = new AbortController();
      const abortErr = new Error('aborted');
      mockExecFile.mockImplementationOnce((async () => {
        ac.abort();
        throw abortErr;
      }) as never);

      await expect(
        provider.captureWindow({ outputPath: '/tmp/a.png', windowId: 7, signal: ac.signal })
      ).rejects.toBe(abortErr);
      expect(mockExecFile).toHaveBeenCalledTimes(1); // scrot never ran
    });

    it('propagates abort raised during the focus sleep', async () => {
      mockCommandExists.mockImplementation(async (cmd: string) => cmd === 'scrot' || cmd === 'xdotool');
      const ac = new AbortController();
      const abortErr = new Error('aborted');
      mockSleep.mockImplementationOnce(async () => { ac.abort(); throw abortErr; });

      await expect(
        provider.captureWindow({ outputPath: '/tmp/a.png', windowId: 7, signal: ac.signal })
      ).rejects.toBe(abortErr);
      expect(mockExecFile).not.toHaveBeenCalledWith('scrot', expect.anything(), expect.anything());
    });

    it('a non-abort xdotool failure surfaces as the lookup-failed error, not a fall-back capture', async () => {
      mockCommandExists.mockImplementation(async (cmd: string) => cmd === 'maim' || cmd === 'xdotool');
      const signal = new AbortController().signal;
      mockExecFile.mockRejectedValueOnce(new Error('xdotool failed')); // search

      await expect(
        provider.captureWindow({ outputPath: '/tmp/a.png', windowName: 'Firefox', signal })
      ).rejects.toThrow(/Window lookup failed for "Firefox": xdotool failed/);
      expect(mockExecFile).toHaveBeenCalledTimes(1);
    });

    it('still swallows a non-abort focus failure when not aborted', async () => {
      mockCommandExists.mockImplementation(async (cmd: string) => cmd === 'scrot' || cmd === 'xdotool');
      const signal = new AbortController().signal;
      mockExecFile.mockRejectedValueOnce(new Error('activate failed')); // focus

      await provider.captureWindow({ outputPath: '/tmp/a.png', windowId: 7, signal });

      expect(mockExecFile).toHaveBeenCalledWith('scrot', ['-u', '/tmp/a.png'], { signal });
    });
  });

  // #6: the system tool passes the effective format and gives the temp file
  // the matching extension. maim, scrot, import, gnome-screenshot and
  // spectacle pick the format from that extension; grim needs -t.
  describe('JPEG output', () => {
    async function use(backend: string) {
      mockCommandExists.mockImplementation(async (cmd) => cmd === backend);
      await provider.isAvailable();
    }

    it('grim gets -t jpeg for fullscreen and region', async () => {
      await use('grim');
      await provider.captureFullscreen({ outputPath: '/tmp/t.jpg', format: 'jpg' });
      await provider.captureRegion({ outputPath: '/tmp/t.jpg', format: 'jpg', x: 1, y: 2, width: 3, height: 4 });
      expect(mockExecFile).toHaveBeenCalledWith('grim', ['-t', 'jpeg', '/tmp/t.jpg'], { signal: undefined });
      expect(mockExecFile).toHaveBeenCalledWith('grim', ['-t', 'jpeg', '-g', '1,2 3x4', '/tmp/t.jpg'], { signal: undefined });
    });

    it('grim keeps its PNG default argv for png', async () => {
      await use('grim');
      await provider.captureFullscreen({ outputPath: '/tmp/t.png', format: 'png' });
      expect(mockExecFile).toHaveBeenCalledWith('grim', ['/tmp/t.png'], { signal: undefined });
    });

    it.each(['maim', 'scrot', 'import', 'gnome-screenshot'])('%s takes the format from the .jpg temp path', async (backend) => {
      await use(backend);
      await provider.captureFullscreen({ outputPath: '/tmp/t.jpg', format: 'jpg' });
      const call = mockExecFile.mock.calls.find(([cmd]) => cmd === backend);
      expect(call![1]).toContain('/tmp/t.jpg');
    });
  });
});

