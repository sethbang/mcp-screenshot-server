# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

An MCP (Model Context Protocol) server that provides two screenshot tools to AI assistants:
- **`take_screenshot`** — web page capture via headless Puppeteer/Chromium
- **`take_system_screenshot`** — cross-platform system screenshots using native OS tools (macOS `screencapture`, Linux `maim`/`scrot`/etc., Windows PowerShell+.NET)

Published to npm as `universal-screenshot-mcp`.

## Commands

```bash
npm run build            # TypeScript → build/ (also runs on npm install via "prepare")
npm run watch            # Recompile on change
npm test                 # Unit tests only (fast, fully mocked)
npm run test:integration # Integration tests (real DNS, real filesystem)
npm run test:e2e         # E2E tests (real Puppeteer, real screencapture; run `npm run build` first)
npm run test:all         # All tiers together
npm run test:linux       # Linux e2e via Docker (Xvfb + maim/scrot/import)
npm run test:watch       # Watch mode
npm run test:coverage    # With coverage
npm run lint             # ESLint on src/
npm run typecheck        # tsc --noEmit over src/ and tests/ (tsconfig.typecheck.json)
npm run inspector        # Launch MCP Inspector for interactive tool debugging
```

Run a single test file: `npx vitest run tests/validators/url.test.ts`

## Environment Variables

- **`ALLOW_LOCAL=true`** — Permit loopback addresses (127.x.x.x, ::1, localhost) through SSRF validation. Useful for screenshotting local dev servers. Off by default.
- **`SCREENSHOT_INLINE`** — `web` (default) | `all` | `none`. Which captures also return an inline image. Environment only, never a tool parameter, so the model can't opt itself into seeing the desktop (`all` sends desktop contents to the model provider). An empty or whitespace-only value counts as unset (`web`); unrecognised values act as `none` with one stderr warning. Parsed in `src/config/index.ts`.
- **`SCREENSHOT_OUTPUT_DIR`** — Override the default screenshot output directory (relative to `~`). Defaults to `~/Documents/screenshots`.

## Architecture

**ESM-only** (`"type": "module"`), TypeScript strict mode, target ES2022, Node16 module resolution. Output goes to `build/`.

### Entry flow
`src/index.ts` → passes a `createServer` factory (from `src/server.ts`) to `serveStdio()`. `server.ts` registers both tools on an `McpServer` instance.

`serveStdio()` owns the protocol-era decision: the opening exchange selects the era and pins one server instance for the connection's lifetime. Its `legacy` option is deliberately left at the default `'serve'` so clients still speaking the 2025-era `initialize` handshake keep working — passing `'reject'` would break every currently-installed client.

### Tool registration pattern
Each tool in `src/tools/` exports a `register*` function that takes an `McpServer` and calls `server.registerTool()` with a `z.object({ ... })` input schema for validation. Tools are self-contained modules. Raw Zod shapes (an unwrapped object of field schemas) are deprecated in SDK v2 — always wrap them.

The SDK is v2, which ships as `@modelcontextprotocol/server` (not `@modelcontextprotocol/sdk`, which is the v1 package and stops at 1.30.0). `McpServer` and `InMemoryTransport` come from the package root; `serveStdio` from `@modelcontextprotocol/server/stdio`; the test-only `Client` from `@modelcontextprotocol/client`. SDK v2 requires zod 4.

### System screenshot provider pattern
`src/utils/screenshot-provider.ts` defines a `ScreenshotProvider` interface and a factory that returns the platform-specific implementation:
- `macos-provider.ts` — wraps `screencapture` CLI
- `linux-provider.ts` — detects and wraps `maim`/`scrot`/`gnome-screenshot`/`spectacle`/`grim`/`import`
- `windows-provider.ts` — generates and runs PowerShell scripts using .NET `System.Drawing`

All providers use `execFile` (no shell) to prevent command injection (SEC-003).

### Security validators (`src/validators/`)
- `url.ts` — SSRF prevention: blocks private IPs, resolves DNS pre-request, pins IPs via `--host-resolver-rules`
- `path.ts` — path traversal prevention: resolves symlinks via `fs.realpath()`, restricts to allowed dirs in `src/config/index.ts`

### Output files and inline images
Captures never write to the final path directly. `src/utils/output-file.ts` provides `tempPathFor` (a random `_shot-*` name in the validated directory, same extension for web; the effective format's `.png`/`.jpg` for system) and `commitOutput` (`copyFile` with `COPYFILE_EXCL`, stepping `name-1.ext`, `name-2.ext`… on `EEXIST`), so existing files are never overwritten. The temp file is always unlinked in `finally`; the web tool commits only after the final SSRF `blockedNavigation` check.

`src/utils/inline-image.ts` (`buildInlineImage`, `inlineEnabledFor`) makes the downscaled JPEG via a lazily imported `sharp`, with injected deps for tests. It never throws, and failure leaves a saved file with `inline.included: false`. The result's first text block stays byte-identical; anything the model must know also goes in `structuredContent` (shapes in `src/tools/output-schemas.ts`), because Claude Code shows the model the image and structured JSON but drops text blocks. Server `instructions` live in `src/config/instructions.ts` (`SERVER_INSTRUCTIONS`); progress notifications come from `makeProgress` in `src/utils/progress.ts`. Handlers take `ctx` and use `ctx.mcpReq.signal` for cancellation.

### Concurrency control
`src/utils/semaphore.ts` limits concurrent Puppeteer instances to 3 (configurable in `src/config/index.ts`). A second semaphore, `inlineSemaphore` (2 permits), limits concurrent `sharp` work; when it's full, inlining is skipped with reason `busy`. Both are runtime singletons in `src/config/runtime.ts` (the architecture test expects exactly two `new Semaphore(` there).

## Testing

Three-tier test architecture with separate vitest configs:

| Tier | Pattern | What's real | Command |
|------|---------|-------------|---------|
| Unit | `*.test.ts` | Nothing — full DI mocks | `npm test` |
| Integration | `*.integration.test.ts` | DNS, filesystem, Puppeteer | `npm run test:integration` |
| E2E | `*.e2e.test.ts` | Everything incl. native tools | `npm run test:e2e` |

Tests live in `tests/` mirroring `src/` structure. Shared mocks are in `tests/mocks/` (dns, fs, child-process). Test helpers (`tests/helpers/`) provide a temp directory factory and a local HTTP test server.

Unit tests use full dependency injection — **no real network, filesystem, or subprocess calls**. When adding unit tests, follow the existing DI pattern rather than mocking modules globally.

### Docker-based Linux testing

`npm run test:linux` builds a Docker image (`Dockerfile.linux-test`) with Xvfb, maim, scrot, ImageMagick, and xdotool, then runs the e2e suite inside it. This is the only way to test the Linux screenshot provider locally on macOS.

### Windows e2e in CI

The `Windows E2E` CI job runs `npm run test:e2e` on `windows-latest`, which has a live desktop session. `tests/tools/take-system-screenshot-windows.e2e.test.ts` exercises real PowerShell capture (fullscreen, region, window) and runs PowerShell-injection payloads through the real parser. That file includes a positive control proving the payload executes under the old escaping. There is no local equivalent on macOS; it is one of the seven required checks on `main`.
