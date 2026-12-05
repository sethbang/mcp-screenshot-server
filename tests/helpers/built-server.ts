import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';

const entry = join(process.cwd(), 'build', 'index.js');

/**
 * Spawn the built server (`build/index.js`) over stdio with extra environment
 * variables and return a connected Client.
 *
 * Config such as SCREENSHOT_INLINE and ALLOW_LOCAL is read once, at import, so
 * a test that needs a non-default value runs the server in its own process.
 * This also exercises the real `sharp` install the way a user's machine does.
 * Requires `npm run build`.
 */
export async function connectBuiltServer(env: Record<string, string | undefined> = {}): Promise<Client> {
  if (!existsSync(entry)) {
    throw new Error(`${entry} not found — run \`npm run build\` before the e2e tests`);
  }
  // getDefaultEnvironment() passes only a safe allowlist (HOME, PATH, ...).
  // The temp-dir variables keep the child's os.tmpdir() (an allowed output
  // directory) the same as the test's; DISPLAY is needed under Xvfb.
  const base: Record<string, string> = { ...getDefaultEnvironment() };
  for (const k of ['TMPDIR', 'TMP', 'TEMP', 'DISPLAY', 'WAYLAND_DISPLAY']) {
    const v = process.env[k];
    if (v) base[k] = v;
  }
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }

  const client = new Client({ name: 'built-server-e2e', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: base,
    stderr: 'ignore',
  }));
  return client;
}
