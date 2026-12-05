// Windows diagnostic: why is a system capture through a built server so slow?
// Runs serially. Throwaway; never merged.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';

const FULL = { ...process.env };
const SDK = { ...getDefaultEnvironment() };
for (const k of ['TMP', 'TEMP']) if (process.env[k]) SDK[k] = process.env[k];
const missing = Object.keys(FULL).filter((k) => !(k in SDK) && !Object.keys(SDK).some((s) => s.toUpperCase() === k.toUpperCase()));
console.log('Vars missing from the SDK default env:', missing.join(', '));

function phase(env) {
  const out = execFileSync(process.execPath, ['diag/phase.mjs'], { env, encoding: 'utf8', timeout: 300_000 });
  return JSON.parse(out);
}

async function viaServer(env, label) {
  const dir = mkdtempSync(join(tmpdir(), 'diag-srv-'));
  const client = new Client({ name: 'diag', version: '1' });
  const s0 = performance.now();
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['build/index.js'], env: { ...env, SCREENSHOT_INLINE: 'none' }, stderr: 'ignore' }));
  const r = { connect: Math.round(performance.now() - s0) };
  for (const n of [1, 2]) {
    const s = performance.now();
    const res = await client.callTool({ name: 'take_system_screenshot', arguments: { mode: 'fullscreen', outputPath: join(dir, `c${n}.png`) } });
    r[`call${n}`] = Math.round(performance.now() - s);
    if (res.isError) r[`call${n}_err`] = res.content?.[0]?.text;
  }
  await client.close();
  rmSync(dir, { recursive: true, force: true });
  console.log(`server[${label}]`, JSON.stringify(r));
  return r;
}

const rows = {};
for (const [label, env] of [['FULL', FULL], ['SDK', SDK], ['FULL', FULL], ['SDK', SDK]]) {
  const r = phase(env);
  console.log(`phase[${label}]`, JSON.stringify(r));
  (rows[label] ??= []).push(r);
}
await viaServer(FULL, 'FULL');
await viaServer(SDK, 'SDK');

// Bisect on the slowest SDK step, if the SDK env is clearly slower.
const steps = ['where_powershell', 'ps_echo_profile', 'ps_echo_noprofile', 'isAvailable', 'capture1', 'capture2'];
const med = (label, s) => Math.min(...rows[label].map((r) => r[s]));
let worst = null;
for (const s of steps) {
  const gap = med('SDK', s) - med('FULL', s);
  if (gap > 2000 && (!worst || gap > worst.gap)) worst = { s, gap };
}
if (!worst) {
  console.log('VERDICT: no env-dependent step (>2 s gap). Env is not the cause.');
} else {
  console.log(`Bisecting on ${worst.s} (SDK slower by ${worst.gap} ms)`);
  const threshold = (med('SDK', worst.s) + med('FULL', worst.s)) / 2;
  const fast = (keys) => {
    const env = { ...SDK };
    for (const k of keys) env[k] = FULL[k];
    const v = phase(env)[worst.s];
    console.log(`  +[${keys.join(',')}] -> ${worst.s}=${v} ms`);
    return v < threshold;
  };
  let cand = missing;
  if (!fast(cand)) console.log('VERDICT: adding all missing vars back does not fix it.');
  else {
    while (cand.length > 1) {
      const half = cand.slice(0, Math.ceil(cand.length / 2));
      const rest = cand.slice(half.length);
      if (fast(half)) cand = half;
      else if (fast(rest)) cand = rest;
      else { console.log('Needs vars from both halves:', half, rest); break; }
    }
    console.log('VERDICT: culprit var(s):', cand.join(', '));
  }
}
