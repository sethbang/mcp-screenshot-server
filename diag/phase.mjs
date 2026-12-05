// Child process: time each step of a Windows capture under this process's env.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commandExists, execFileAsync } from '../build/utils/screenshot-provider.js';
import { WindowsProvider } from '../build/utils/windows-provider.js';

const t = {};
const time = async (name, fn) => { const s = performance.now(); try { await fn(); } catch (e) { t[name + '_err'] = String(e?.message ?? e).slice(0, 200); } t[name] = Math.round(performance.now() - s); };

const dir = mkdtempSync(join(tmpdir(), 'diag-'));
const p = new WindowsProvider();
await time('where_powershell', () => commandExists('powershell'));
await time('ps_echo_profile', () => execFileAsync('powershell', ['-Command', 'echo ok']));
await time('ps_echo_noprofile', () => execFileAsync('powershell', ['-NoProfile', '-Command', 'echo ok']));
await time('isAvailable', () => p.isAvailable());
await time('capture1', () => p.captureFullscreen({ outputPath: join(dir, 'a.png'), format: 'png' }));
await time('capture2', () => p.captureFullscreen({ outputPath: join(dir, 'b.png'), format: 'png' }));
rmSync(dir, { recursive: true, force: true });
process.stdout.write(JSON.stringify(t));
