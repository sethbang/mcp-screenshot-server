import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/server';
import { SERVER_INSTRUCTIONS } from './config/instructions.js';
import { registerTakeScreenshot } from './tools/take-screenshot.js';
import { registerTakeSystemScreenshot } from './tools/take-system-screenshot.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json') as { version: string };

export function createServer(): McpServer {
  const server = new McpServer(
    { name: 'screenshot-server', version },
    {
      instructions: SERVER_INSTRUCTIONS,
      cacheHints: {
        'tools/list': { ttlMs: 3_600_000, cacheScope: 'public' },
        'server/discover': { ttlMs: 3_600_000, cacheScope: 'private' },
      },
      // Largest real input is 13 elements: take_system_screenshot's 9 top-level
      // fields + 4 in region.
      maxToolInputElements: 64,
    },
  );
  registerTakeScreenshot(server);
  registerTakeSystemScreenshot(server);
  return server;
}
