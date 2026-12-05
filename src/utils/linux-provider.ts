// ============================================================================
// Linux screenshot provider — fallback chain of native tools
// ============================================================================

import type { ScreenshotProvider, CaptureOptions, WindowTarget, RegionTarget } from './screenshot-provider.js';
import { execFileAsync, commandExists, sleep } from './screenshot-provider.js';
import { detectLinuxDistro, getInstallCommand } from './linux-deps.js';

type LinuxBackend = 'gnome-screenshot' | 'spectacle' | 'scrot' | 'maim' | 'grim' | 'import';

/**
 * Linux screenshot provider with automatic tool detection.
 * Probes for available tools in priority order and uses the first one found.
 */
export class LinuxProvider implements ScreenshotProvider {
  readonly platform = 'Linux';

  private _backend: LinuxBackend | null = null;
  private _detected = false;

  async isAvailable(): Promise<boolean> {
    await this.detectBackend();
    return this._backend !== null;
  }

  async captureFullscreen(opts: CaptureOptions): Promise<void> {
    const backend = await this.getBackend();
    this.assertSupportedOptions(opts);
    if (opts.delay && opts.delay > 0) await sleep(opts.delay, opts.signal);

    switch (backend) {
      case 'gnome-screenshot':
        await execFileAsync('gnome-screenshot', ['-f', opts.outputPath], { signal: opts.signal });
        break;

      case 'spectacle':
        await execFileAsync('spectacle', ['-b', '-n', '-f', '-o', opts.outputPath], { signal: opts.signal });
        break;

      case 'scrot':
        await execFileAsync('scrot', [opts.outputPath], { signal: opts.signal });
        break;

      case 'maim':
        await execFileAsync('maim', [opts.outputPath], { signal: opts.signal });
        break;

      case 'grim':
        await execFileAsync('grim', [...this.grimTypeArgs(opts), opts.outputPath], { signal: opts.signal });
        break;

      case 'import':
        await execFileAsync('import', ['-window', 'root', opts.outputPath], { signal: opts.signal });
        break;
    }
  }

  async captureWindow(opts: CaptureOptions & WindowTarget): Promise<void> {
    const backend = await this.getBackend();
    this.assertSupportedOptions(opts);

    // grim cannot capture per-window on Wayland — fail fast with the
    // backend-specific error before attempting xdotool resolution, which
    // would otherwise mask the real reason with a misleading message.
    if (backend === 'grim') {
      throw new Error('Window capture is not supported on Wayland with grim. Use fullscreen or region mode.');
    }

    if (opts.delay && opts.delay > 0) await sleep(opts.delay, opts.signal);

    // Try to resolve window ID from name using xdotool (X11 only)
    let xWindowId: string | undefined;
    if (opts.windowName && !opts.windowId) {
      xWindowId = await this.findXWindowId(opts.windowName, opts.signal);
    } else if (opts.windowId) {
      xWindowId = String(opts.windowId);
    }

    switch (backend) {
      case 'gnome-screenshot':
        // gnome-screenshot -w captures the focused window
        // If we have a window ID, try to focus it first via xdotool
        if (xWindowId) await this.focusWindow(xWindowId, opts.signal);
        await execFileAsync('gnome-screenshot', ['-w', '-f', opts.outputPath], { signal: opts.signal });
        break;

      case 'spectacle':
        if (xWindowId) await this.focusWindow(xWindowId, opts.signal);
        await execFileAsync('spectacle', ['-b', '-n', '-a', '-o', opts.outputPath], { signal: opts.signal });
        break;

      case 'scrot':
        if (xWindowId) await this.focusWindow(xWindowId, opts.signal);
        await execFileAsync('scrot', ['-u', opts.outputPath], { signal: opts.signal });
        break;

      case 'maim':
        if (xWindowId) {
          await execFileAsync('maim', ['-i', xWindowId, opts.outputPath], { signal: opts.signal });
        } else {
          // Fallback: capture focused window
          throw new Error('maim requires a window ID or xdotool for window-by-name capture');
        }
        break;

      case 'import':
        if (xWindowId) {
          await execFileAsync('import', ['-window', xWindowId, opts.outputPath], { signal: opts.signal });
        } else {
          throw new Error('import requires a window ID for window capture');
        }
        break;
    }
  }

  async captureRegion(opts: CaptureOptions & RegionTarget): Promise<void> {
    const backend = await this.getBackend();
    this.assertSupportedOptions(opts);
    if (opts.delay && opts.delay > 0) await sleep(opts.delay, opts.signal);

    const geometry = `${opts.width}x${opts.height}+${opts.x}+${opts.y}`;

    switch (backend) {
      case 'gnome-screenshot':
        // gnome-screenshot doesn't support arbitrary region coordinates
        // Fall back to using maim/import if available, otherwise error
        throw new Error(
          'gnome-screenshot does not support region capture with coordinates. ' +
          'Install maim or scrot for region support.'
        );

      case 'spectacle':
        // spectacle --region requires interactive selection
        throw new Error(
          'spectacle does not support non-interactive region capture. ' +
          'Install maim or scrot for region support.'
        );

      case 'scrot':
        // scrot -a x,y,w,h
        await execFileAsync('scrot', ['-a', `${opts.x},${opts.y},${opts.width},${opts.height}`, opts.outputPath], { signal: opts.signal });
        break;

      case 'maim':
        await execFileAsync('maim', ['-g', geometry, opts.outputPath], { signal: opts.signal });
        break;

      case 'grim':
        await execFileAsync('grim', [...this.grimTypeArgs(opts), '-g', `${opts.x},${opts.y} ${opts.width}x${opts.height}`, opts.outputPath], { signal: opts.signal });
        break;

      case 'import':
        await execFileAsync('import', ['-crop', geometry, '-window', 'root', opts.outputPath], { signal: opts.signal });
        break;
    }
  }

  // ── Private helpers ────────────────────────────────────────────────────

  /**
   * grim writes PNG unless told otherwise with -t. (maim, scrot, import,
   * gnome-screenshot and spectacle choose the format from the output file's
   * extension, which the system tool sets to match `format`.)
   */
  private grimTypeArgs(opts: CaptureOptions): string[] {
    return opts.format === 'jpg' ? ['-t', 'jpeg'] : [];
  }

  private assertSupportedOptions(opts: CaptureOptions): void {
    if (opts.includeCursor) {
      throw new Error(
        'Linux provider does not support includeCursor — none of the supported backends ' +
        '(maim, scrot, gnome-screenshot, spectacle, grim, import) expose a cursor flag in our argv. ' +
        'Use macOS or Windows for cursor capture.'
      );
    }
  }

  private async detectBackend(): Promise<void> {
    if (this._detected) return;
    this._detected = true;

    // Priority order: most feature-complete first
    const candidates: LinuxBackend[] = [
      'maim', 'scrot', 'gnome-screenshot', 'spectacle', 'grim', 'import',
    ];

    for (const cmd of candidates) {
      if (await commandExists(cmd)) {
        this._backend = cmd;
        return;
      }
    }
  }

  private async getBackend(): Promise<LinuxBackend> {
    await this.detectBackend();
    if (!this._backend) {
      const distro = await detectLinuxDistro();
      const installCmd = getInstallCommand(distro.packageManager, ['maim', 'xdotool']);
      throw new Error(
        'No screenshot tool found on this Linux system. ' +
        'take_system_screenshot needs one of: maim, scrot, gnome-screenshot, spectacle, grim (Wayland), or ImageMagick (import). ' +
        `For a typical X11 install: ${installCmd}. ` +
        'See README for distro-specific instructions.'
      );
    }
    return this._backend;
  }

  /**
   * Find an X11 window ID by application name using xdotool. Never returns
   * undefined: a missing match or any lookup failure throws, so a named
   * capture can never silently fall back to the focused window.
   */
  private async findXWindowId(name: string, signal?: AbortSignal): Promise<string> {
    const notInstalled = async (): Promise<Error> => {
      const distro = await detectLinuxDistro();
      const installCmd = getInstallCommand(distro.packageManager, ['xdotool']);
      return new Error(
        'Window-by-name capture requires xdotool, which is not installed. ' +
        `Install it with: ${installCmd}. ` +
        'Alternatively, pass an explicit windowId.'
      );
    };
    if (!(await commandExists('xdotool'))) throw await notInstalled();
    try {
      const { stdout } = await execFileAsync('xdotool', ['search', '--name', name], { signal });
      const id = stdout.trim().split('\n').filter(Boolean)[0];
      if (id) return id;
    } catch (err) {
      if (signal?.aborted) throw err;
      const e = err as { code?: unknown; stderr?: unknown; message?: string };
      if (e.code === 'ENOENT') throw await notInstalled();
      // xdotool search exits 1 both for "no match" (empty stderr) and for
      // failures such as "Can't open display" (stderr set); anything else is
      // also a lookup failure.
      const stderr = typeof e.stderr === 'string' ? e.stderr.trim() : '';
      if (!(e.code === 1 && stderr === '')) {
        const detail = stderr || e.message || String(err);
        throw new Error(
          `Window lookup failed for "${name}": ${detail}. ` +
          'This is expected on Wayland sessions, where xdotool cannot see native windows; ' +
          'use fullscreen or region mode there. On X11, pass windowId instead.'
        );
      }
    }
    const waylandHint = process.env.XDG_SESSION_TYPE === 'wayland'
      ? ' (on Wayland, xdotool cannot see native Wayland windows; use fullscreen or region mode)'
      : '';
    throw new Error(`Window not found: ${name}${waylandHint}`);
  }

  /**
   * Focus a window by X11 window ID using xdotool.
   */
  private async focusWindow(windowId: string, signal?: AbortSignal): Promise<void> {
    try {
      await execFileAsync('xdotool', ['windowactivate', '--sync', windowId], { signal });
      // Brief pause to let the window manager bring it to front
      await sleep(0.3, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      // Non-fatal — window may still be capturable
    }
  }
}
