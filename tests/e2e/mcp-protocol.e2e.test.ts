/**
 * E2E tests for the full MCP protocol round-trip.
 *
 * Uses InMemoryTransport and the MCP SDK Client to call tools through the
 * actual JSON-RPC protocol layer — no handler extraction, no mocked McpServer.
 * This exercises tool registration, Zod schema validation, and protocol dispatch.
 *
 * Note: The take_screenshot tool calls validateUrl which blocks 127.0.0.1 by default.
 * For tests that need real Puppeteer screenshots, we test against public URLs or
 * verify that SSRF blocking works correctly through the protocol.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../src/server.js';
import { createTestServer } from '../helpers/test-server.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectBuiltServer } from '../helpers/built-server.js';
import { existsSync } from 'node:fs';
import puppeteer from 'puppeteer';

let client: Client;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  const mcpServer = createServer();
  client = new Client({ name: 'test-client', version: '1.0.0' });

  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);

  cleanup = async () => {
    await client.close();
    await mcpServer.close();
  };
}, 15_000);

afterAll(async () => {
  await cleanup?.();
});

describe('MCP protocol — tool listing', () => {
  it('lists both tools with correct names', async () => {
    const { tools } = await client.listTools();
    const names = tools.map(t => t.name);

    expect(names).toContain('take_screenshot');
    expect(names).toContain('take_system_screenshot');
  });

  it('take_screenshot has url in its input schema', async () => {
    const { tools } = await client.listTools();
    const screenshotTool = tools.find(t => t.name === 'take_screenshot');
    expect(screenshotTool).toBeDefined();
    expect(screenshotTool!.inputSchema).toBeDefined();
    // The Zod schema should expose 'url' as a required property
    expect(screenshotTool!.inputSchema.properties).toHaveProperty('url');
  });

  it('take_system_screenshot has mode in its input schema', async () => {
    const { tools } = await client.listTools();
    const sysTool = tools.find(t => t.name === 'take_system_screenshot');
    expect(sysTool).toBeDefined();
    expect(sysTool!.inputSchema.properties).toHaveProperty('mode');
  });
});

describe('MCP protocol — output schemas', () => {
  it('tools/list exposes outputSchema with path and inline for both tools', async () => {
    const { tools } = await client.listTools();
    for (const name of ['take_screenshot', 'take_system_screenshot']) {
      const tool = tools.find(t => t.name === name);
      expect(tool?.outputSchema, name).toBeDefined();
      expect(tool!.outputSchema!.properties).toHaveProperty('path');
      expect(tool!.outputSchema!.properties).toHaveProperty('inline');
      expect(tool!.outputSchema!.properties).toHaveProperty('bytes');
      expect(tool!.outputSchema!.properties).toHaveProperty('mimeType');
    }
    const web = tools.find(t => t.name === 'take_screenshot')!;
    expect(web.outputSchema!.properties).toHaveProperty('finalUrl');
    const sys = tools.find(t => t.name === 'take_system_screenshot')!;
    expect(sys.outputSchema!.properties).toHaveProperty('mode');
  });
});

describe('MCP protocol — take_screenshot SSRF prevention', () => {
  it('blocks cloud metadata IP through the protocol', async () => {
    const result = await client.callTool({
      name: 'take_screenshot',
      arguments: { url: 'http://169.254.169.254/latest/meta-data/' },
    });

    expect(result.isError).toBe(true);
    const text = (result.content as any)[0]?.text;
    expect(text).toContain('URL validation failed');
  });

  it('blocks private network IPs through the protocol', async () => {
    const result = await client.callTool({
      name: 'take_screenshot',
      arguments: { url: 'http://10.0.0.1/' },
    });

    expect(result.isError).toBe(true);
    const text = (result.content as any)[0]?.text;
    expect(text).toContain('URL validation failed');
  });

  it('blocks localhost through the protocol', async () => {
    const result = await client.callTool({
      name: 'take_screenshot',
      arguments: { url: 'http://localhost:8080/' },
    });

    expect(result.isError).toBe(true);
    const text = (result.content as any)[0]?.text;
    expect(text).toContain('URL validation failed');
  });

  it('rejects non-http protocols through the protocol', async () => {
    const result = await client.callTool({
      name: 'take_screenshot',
      arguments: { url: 'ftp://example.com/file' },
    });

    expect(result.isError).toBe(true);
    const text = (result.content as any)[0]?.text;
    expect(text).toContain('URL validation failed');
  });
});

// The Linux Docker image installs with --ignore-scripts, so it has no Chromium
// (and Chrome for Testing has no linux-arm64 build). The integration job's
// real-sharp test covers web inlining on Linux. Elsewhere a missing Chromium
// must fail loudly, so the skip is Linux-only.
const hasChromium = await Promise.resolve()
  .then(() => puppeteer.executablePath())
  .then(p => existsSync(p), () => false);

describe('MCP protocol — take_screenshot inline image', () => {
  it.skipIf(process.platform === 'linux' && !hasChromium)('take_screenshot returns an image block', async () => {
    // ALLOW_LOCAL is read at import, so the local test server needs its own
    // server process; this also runs the real sharp install from build/.
    const web = await createTestServer();
    // Plain temp dir: createTempTestDir() makes symlinks, which Windows refuses.
    const outDir = await mkdtemp(join(tmpdir(), 'mcp-inline-proto-'));
    const local = await connectBuiltServer({ ALLOW_LOCAL: 'true' });
    try {
      const result = await local.callTool({
        name: 'take_screenshot',
        arguments: { url: `${web.url}/simple.html`, outputPath: join(outDir, 'inline.png') },
      });

      expect(result.isError).toBeUndefined();
      const content = result.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
      const sc = result.structuredContent as Record<string, any>;
      expect(content[0]).toEqual({ type: 'text', text: `Screenshot saved: ${sc.path}` });
      expect(content[1].type).toBe('image');
      expect(content[1].mimeType).toBe('image/jpeg');
      // A JPEG (FF D8 FF) within the base64 budget
      const bytes = Buffer.from(content[1].data!, 'base64');
      expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
      expect(content[1].data!.length).toBeLessThanOrEqual(1_000_000);
      expect(sc.inline).toMatchObject({ included: true, cropped: false });
      expect(sc.inline.width).toBeGreaterThan(0);
      expect(sc.inline.height).toBeGreaterThan(0);
      expect(JSON.parse(content[content.length - 1].text!)).toEqual(sc);
    } finally {
      await local.close();
      await web.close();
      await rm(outDir, { recursive: true, force: true });
    }
  }, 45_000);
});

describe('MCP protocol — take_system_screenshot', () => {
  it.skipIf(!['darwin', 'win32'].includes(process.platform))(
    'captures a fullscreen screenshot via the protocol on macOS and Windows',
    async () => {
      const result = await client.callTool({
        name: 'take_system_screenshot',
        arguments: { mode: 'fullscreen' },
      });

      // Should succeed — writes to default output dir
      expect(result.isError).toBeUndefined();
      const text = (result.content as any)[0]?.text;
      expect(text).toContain('System screenshot saved');
      const sc = result.structuredContent as Record<string, any>;
      expect(sc.path).toBe(text.replace('System screenshot saved: ', ''));
      expect(sc.mode).toBe('fullscreen');
      expect(sc.inline).toEqual({ included: false, reason: 'disabled' });
    },
    30_000,
  );

  it('rejects invalid mode values', async () => {
    const result = await client.callTool({
      name: 'take_system_screenshot',
      arguments: { mode: 'invalid_mode' },
    });

    // Zod validation should reject this at the protocol level
    expect(result.isError).toBe(true);
  });
});

describe('MCP protocol — metadata and server options', () => {
  const baseAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };

  it('take_screenshot annotations and title', async () => {
    const { tools } = await client.listTools();
    const tool = tools.find(t => t.name === 'take_screenshot');
    expect(tool?.title).toBe('Web Page Screenshot');
    expect(tool?.annotations).toEqual({ ...baseAnnotations, openWorldHint: true });
  });

  it('take_system_screenshot annotations and title', async () => {
    const { tools } = await client.listTools();
    const tool = tools.find(t => t.name === 'take_system_screenshot');
    expect(tool?.title).toBe('System Screenshot');
    expect(tool?.annotations).toEqual({ ...baseAnnotations, openWorldHint: false });
  });

  it('server instructions mention SCREENSHOT_INLINE and ALLOW_LOCAL', () => {
    const instructions = client.getInstructions();
    expect(instructions).toContain('SCREENSHOT_INLINE');
    expect(instructions).toContain('ALLOW_LOCAL');
    expect(instructions).toContain('SCREENSHOT_OUTPUT_DIR');
  });

  /**
   * Send one raw 2026-07-28 request (with the _meta envelope) to the built stdio
   * server and return its result. The in-memory Client negotiates the 2025 era,
   * so it cannot exercise 2026-era cache hints.
   */
  async function rawModernRequest(method: string): Promise<Record<string, unknown>> {
    const entry = fileURLToPath(new URL('../../build/index.js', import.meta.url));
    const child = spawn(process.execPath, [entry], { stdio: ['pipe', 'pipe', 'ignore'] });
    try {
      const line = await new Promise<string>((resolve, reject) => {
        let buf = '';
        const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 10_000);
        child.stdout.on('data', (d: Buffer) => {
          buf += d.toString();
          const nl = buf.indexOf('\n');
          if (nl >= 0) { clearTimeout(timer); resolve(buf.slice(0, nl)); }
        });
        child.on('error', reject);
        child.stdin.write(JSON.stringify({
          jsonrpc: '2.0', id: 1, method,
          params: { _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientCapabilities': {},
          } },
        }) + '\n');
      });
      const { result, error } = JSON.parse(line);
      expect(error).toBeUndefined();
      return result;
    } finally {
      child.kill();
    }
  }

  it('2026-era tools/list carries ttlMs 3600000 and cacheScope public', async () => {
    const result = await rawModernRequest('tools/list');
    expect({ ttlMs: result.ttlMs, cacheScope: result.cacheScope })
      .toEqual({ ttlMs: 3_600_000, cacheScope: 'public' });
  }, 20_000);

  // The discover result describes this server instance, so it must not sit in
  // a shared cache: private, unlike tools/list.
  it('2026-era server/discover carries ttlMs 3600000 and cacheScope private', async () => {
    const result = await rawModernRequest('server/discover');
    expect({ ttlMs: result.ttlMs, cacheScope: result.cacheScope })
      .toEqual({ ttlMs: 3_600_000, cacheScope: 'private' });
  }, 20_000);

  it('maxToolInputElements rejects a 100-element payload as a tool error', async () => {
    const region: Record<string, number> = { x: 0, y: 0, width: 10, height: 10 };
    for (let i = 0; i < 100; i++) region[`extra${i}`] = i;
    // The SDK surfaces the cap as a tool error (isError), not a protocol error.
    const result = await client.callTool({
      name: 'take_system_screenshot',
      arguments: { mode: 'region', region },
    });
    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0].text).toMatch(/maximum of 64 elements/);
  });
});
