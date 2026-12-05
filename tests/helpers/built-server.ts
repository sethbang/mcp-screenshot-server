import { existsSync, readdirSync, statSync } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import type { PassThrough } from 'node:stream';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';

const entry = join(process.cwd(), 'build', 'index.js');
const srcDir = join(process.cwd(), 'src');
const STDERR_TAIL_BYTES = 4096;

/**
 * Throw when any .ts file under src/ is newer than build/index.js, so a test never
 * silently runs against a stale build. Compares mtimes only.
 */
export function assertBuildFresh(): void {
  if (!existsSync(entry)) {
    throw new Error(`${entry} not found — run \`npm run build\` before the e2e tests`);
  }
  const builtAt = statSync(entry).mtimeMs;
  for (const rel of readdirSync(srcDir, { recursive: true, encoding: 'utf8' })) {
    if (!rel.endsWith('.ts')) continue;
    if (statSync(join(srcDir, rel)).mtimeMs > builtAt) {
      throw new Error(`build/index.js is older than src/${rel.split('\\').join('/')}; run \`npm run build\``);
    }
  }
}

/**
 * Spawn the built server (`build/index.js`) over stdio with extra environment
 * variables and return a connected Client.
 *
 * Config such as SCREENSHOT_INLINE and ALLOW_LOCAL is read once, at import, so
 * a test that needs a non-default value runs the server in its own process.
 * This also exercises the real `sharp` install the way a user's machine does.
 * Requires `npm run build`; throws if the build is older than src/.
 */
export async function connectBuiltServer(env: Record<string, string | undefined> = {}): Promise<Client> {
  assertBuildFresh();
  // getDefaultEnvironment() passes only a safe allowlist (HOME, PATH, ...).
  // The temp-dir variables keep the child's os.tmpdir() (an allowed output
  // directory) the same as the test's; DISPLAY is needed under Xvfb.
  // PSModuleAnalysisCachePath: the GitHub Windows runner image points it at a
  // prebuilt cache. Without it every PowerShell start rebuilds the module
  // analysis cache (~17 s per capture there), which pushed the built-server
  // Windows tests past their timeouts. Unset on ordinary machines.
  const base: Record<string, string> = { ...getDefaultEnvironment() };
  for (const k of ['TMPDIR', 'TMP', 'TEMP', 'DISPLAY', 'WAYLAND_DISPLAY', 'PSModuleAnalysisCachePath']) {
    const v = process.env[k];
    if (v) base[k] = v;
  }
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }

  const client = new Client({ name: 'built-server-e2e', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: base,
    stderr: 'pipe',
  });
  // Keep only the last few KB: enough to show why the server died.
  let stderrTail = '';
  const stderr = transport.stderr as PassThrough | null;
  stderr?.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-STDERR_TAIL_BYTES);
  });

  // The transport clears its private child handle on close, so take the exit
  // code from the child as it starts.
  let exitCode: number | null | undefined;
  const start = transport.start.bind(transport);
  transport.start = async () => {
    await start();
    const child = (transport as unknown as { _process?: ChildProcess })._process;
    if (!child) throw new Error('SDK internals changed: StdioClientTransport has no _process');
    child.once('close', (code) => { exitCode = code; });
  };

  try {
    // On an early exit the SDK rejects connect() with a bare "Connection
    // closed"; the stderr tail is what says why.
    await client.connect(transport);
  } catch (err) {
    if (exitCode !== undefined) {
      // The PassThrough can lag the child's own stream by a tick.
      await new Promise<void>((resolve) => {
        if (!stderr || stderr.readableEnded) return resolve();
        const timer = setTimeout(resolve, 500);
        stderr.once('end', () => { clearTimeout(timer); resolve(); });
      });
      throw new Error(
        `Built server exited before connecting (code ${exitCode}): ${stderrTail.trim()}`,
        { cause: err },
      );
    }
    await client.close().catch(() => {});
    const tail = stderrTail.trim();
    if (!tail) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${message}\nserver stderr:\n${tail}`, { cause: err });
  }
  return client;
}
