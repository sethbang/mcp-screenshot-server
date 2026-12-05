# Architecture

This document describes the internal architecture of the MCP Screenshot Server.

## Overview

The server implements the [Model Context Protocol](https://modelcontextprotocol.io/) over standard I/O (stdin/stdout). It exposes two tools to MCP clients and handles screenshot capture through two distinct backends: Puppeteer (web) and cross-platform native OS tools (system).

```
┌─────────────────┐     stdio      ┌──────────────────────────────────┐
│   MCP Client    │◄──────────────►│       MCP Screenshot Server      │
│ (Claude, etc.)  │                │                                  │
└─────────────────┘                │  ┌────────────────────────────┐  │
                                   │  │     take_screenshot        │  │
                                   │  │  URL → Puppeteer → file    │  │
                                   │  └────────────────────────────┘  │
                                   │  ┌────────────────────────────┐  │
                                   │  │  take_system_screenshot    │  │
                                   │  │  Mode → OS Provider → file │  │
                                   │  └────────────────────────────┘  │
                                   └──────────────────────────────────┘
```

Every capture is saved to a file. Depending on `SCREENSHOT_INLINE`, the result may also carry a downscaled JPEG copy as an MCP image block (web captures by default, system captures only with `all`).

## Module Layers

The codebase is organized into four layers with strict dependency direction (top depends on bottom):

### 1. Entry Point

[`src/index.ts`](../src/index.ts) — Handles `--doctor`, otherwise passes a `createServer` factory to `serveStdio()` from `@modelcontextprotocol/server/stdio`. `serveStdio()` owns the protocol-era decision: the opening exchange selects the era and pins one server instance for the connection's lifetime. Its `legacy` option stays at the default `'serve'`, so clients still speaking the 2025-era `initialize` handshake keep working. This is the only file with process-level side effects. Excluded from test coverage.

### 2. Server Factory

[`src/server.ts`](../src/server.ts) — `createServer()` instantiates an `McpServer` with the server `instructions` ([`src/config/instructions.ts`](../src/config/instructions.ts)), `cacheHints` for `tools/list` and `server/discover`, and a `maxToolInputElements` cap, then registers both tools. It returns the server without connecting it, which keeps it testable.

### 3. Tools

Each tool is a self-contained registration function that receives an `McpServer` and calls `server.registerTool()` with a `title`, `annotations`, a `z.object({ ... })` input schema and an `outputSchema` ([`src/tools/output-schemas.ts`](../src/tools/output-schemas.ts)):

- `registerTakeScreenshot()` in [`src/tools/take-screenshot.ts`](../src/tools/take-screenshot.ts) — Web page capture via Puppeteer
- `registerTakeSystemScreenshot()` in [`src/tools/take-system-screenshot.ts`](../src/tools/take-system-screenshot.ts) — Cross-platform system capture via OS-native tools

Both tools follow the same pattern:
1. Ensure the default output directory exists
2. Validate inputs (URL, output path)
3. Capture to a temp file in the validated directory
4. Commit the temp file to the final path without overwriting anything
5. Optionally build the inline image
6. Return a result whose first text block is `Screenshot saved: <path>` (or `System screenshot saved: <path>`), plus `structuredContent`

Handlers take the SDK's `ctx` and use `ctx.mcpReq.signal` for client cancellation.

### 4. Shared Infrastructure

| Module | Purpose |
|--------|---------|
| [`src/config/index.ts`](../src/config/index.ts) | Static constants: concurrency limits, the 120 s deadline, allowed directories, safe patterns, `SCREENSHOT_INLINE` parsing and the inline-image limits |
| [`src/config/runtime.ts`](../src/config/runtime.ts) | Runtime singletons: `puppeteerSemaphore`, `inlineSemaphore`, the default directory and its lazy creation |
| [`src/config/instructions.ts`](../src/config/instructions.ts) | `SERVER_INSTRUCTIONS`, the server-level instructions sent at connection time |
| [`src/tools/output-schemas.ts`](../src/tools/output-schemas.ts) | Zod `outputSchema` for each tool (the `structuredContent` shape) |
| [`src/validators/url.ts`](../src/validators/url.ts) | URL validation with SSRF/DNS rebinding protection; `isBlockedIp()` |
| [`src/validators/path.ts`](../src/validators/path.ts) | Output path validation with symlink resolution |
| [`src/utils/output-file.ts`](../src/utils/output-file.ts) | `tempPathFor()` (random `_shot-*` name in the same directory) and `commitOutput()` (exclusive copy with `name-N` fallback) |
| [`src/utils/inline-image.ts`](../src/utils/inline-image.ts) | `buildInlineImage()` (downscaled JPEG via a lazily imported `sharp`; never throws), `inlineEnabledFor()`, `inlineResultParts()` |
| [`src/utils/progress.ts`](../src/utils/progress.ts) | `makeProgress()`: best-effort `notifications/progress`, a no-op without a progress token |
| [`src/utils/helpers.ts`](../src/utils/helpers.ts) | Result builders (`okResult`, `err`), MIME type lookup, timestamp generation, directory creation |
| [`src/utils/screenshot-provider.ts`](../src/utils/screenshot-provider.ts) | Cross-platform `ScreenshotProvider` interface, factory, shared utilities (`execFileAsync`, abortable `sleep`) |
| [`src/utils/macos-provider.ts`](../src/utils/macos-provider.ts) | macOS provider — wraps `screencapture` CLI |
| [`src/utils/linux-provider.ts`](../src/utils/linux-provider.ts) | Linux provider — auto-detects maim/scrot/gnome-screenshot/spectacle/grim/import |
| [`src/utils/windows-provider.ts`](../src/utils/windows-provider.ts) | Windows provider — PowerShell + .NET System.Drawing |
| [`src/utils/macos.ts`](../src/utils/macos.ts) | Window ID lookup via CoreGraphics/Swift (macOS-specific) |
| [`src/utils/doctor.ts`](../src/utils/doctor.ts), [`src/utils/linux-deps.ts`](../src/utils/linux-deps.ts) | `--doctor` host probe and distro-specific install hints |
| [`src/utils/semaphore.ts`](../src/utils/semaphore.ts) | Generic async semaphore implementation |
| [`src/types/index.ts`](../src/types/index.ts) | Shared TypeScript interfaces |

## Key Design Decisions

### Two Singleton Semaphores

[`src/config/runtime.ts`](../src/config/runtime.ts) creates exactly two `Semaphore` instances, and tools import them:

- `puppeteerSemaphore` (3 permits, `MAX_CONCURRENT_SCREENSHOTS`) limits concurrent Chromium instances.
- `inlineSemaphore` (2 permits, `MAX_CONCURRENT_INLINE`) limits concurrent `sharp` jobs. When it is full, inlining is skipped with reason `busy`; the capture itself still succeeds.

An ESLint rule in [`eslint.config.js`](../eslint.config.js) prevents `new Semaphore()` outside the designated files, and [`tests/architecture/singleton.test.ts`](../tests/architecture/singleton.test.ts) expects exactly two `new Semaphore(` in `runtime.ts`.

### Non-Blocking Acquisition

Both semaphores are taken with `tryAcquire()`, never the blocking `acquire()`. When all Puppeteer permits are taken, the call is rejected at once instead of queued, which prevents memory exhaustion from queued requests. When the inline permits are taken, the call returns its saved file without an inline copy.

### Capture to Temp, Then Exclusive Commit

Backends never write to the final path. `tempPathFor()` picks a random `_shot-<hex>` name in the validated directory, with the destination's extension for web captures (Puppeteer infers the format from it) and the effective format's extension (`.png` or `.jpg`) for system captures (not dot-prefixed, because macOS `screencapture` refuses to write hidden files). After a successful capture, `commitOutput()` copies the temp file to the requested path with `COPYFILE_EXCL`. On `EEXIST` it tries `name-1.ext`, `name-2.ext` and so on, up to 1000. `COPYFILE_EXCL` does not follow a symlink at the destination, so an existing file or symlink is never overwritten. The temp file is always unlinked, in `finally`. When a rename happens, the result reports `requestedPath` alongside `path`.

An `outputPath` that names an existing directory, or any path ending in `/` or `\`, is rejected, so the temp file and the committed file always land in the validated directory.

### Inline Images

`buildInlineImage()` runs only after the file is committed, and never throws: any failure (`sharp` unavailable, `busy`, `timed out` after 10 s, `cancelled`, `unreadable image`, `too large to inline`) leaves the saved file in place and is reported in `structuredContent.inline.reason`. The copy is a JPEG with a long edge of at most 1568 px and at most about 1 MB of base64. Any capture taller than max(1.5 × its width, 1568 px) is cropped to its top region for the inline copy only, and reports `cropped: true`. Whatever the model must know also goes in `structuredContent`, because some clients drop text blocks when structured output is present. `SCREENSHOT_INLINE` is read from the environment only, never from a tool parameter.

### Dependency Injection

External dependencies (DNS resolver, filesystem, command executor, `sharp` loader) are injectable via optional parameters with production defaults:

- `validateUrl()` accepts a `DnsResolver`
- `validateOutputPath()` accepts a `FileSystem`
- `commitOutput()` accepts an `OutputFs`
- `buildInlineImage()` accepts `InlineDeps` (file reader, `sharp` loader, semaphore, timeout, signal)
- `getWindowId()` accepts a `CommandExecutor`

This enables pure unit tests with no real I/O.

### Lazy Directory Creation

The default output directory (`~/Documents/screenshots`, or `SCREENSHOT_OUTPUT_DIR` relative to `~`) is created on first tool invocation via `ensureDefaultDirectory()`, not at import time. This avoids side effects during module loading and testing.

## Request Lifecycle

### `take_screenshot` Flow

```
 1. ensureDefaultDirectory()
 2. validateUrl(url)                 → SSRF check + DNS resolution
 3. validateOutputPath(path)         → path traversal check + symlink resolution
 4. tmp = tempPathFor(dest)
 5. if cancelled → return; puppeteerSemaphore.tryAcquire() → reject at once if full (SEC-005)
 6. Race capture() against the 120 s deadline and the client's abort signal:
      progress 1  puppeteer.launch({ args: [--host-resolver-rules=...] })
                  page.setRequestInterception(true)   → navigation requests re-validated; a refused main-frame
                                                        navigation sets blockedNavigation (a refused iframe is only aborted)
                  page.on('response')                  → connected-address check (blockedNavigation)
      progress 2  page.goto(url)
      progress 3  waitForSelector / waitForTimeout
                  blockedNavigation, or page.url() is chrome-error:// → error
      progress 4  page.screenshot({ path: tmp })  (or element.screenshot)
                  blockedNavigation, or page.url() is chrome-error:// → error (never committed)
 7. stat(tmp)
 8. if cancelled → error, no final file
 9. commitOutput(tmp, dest)          → COPYFILE_EXCL, name-1 … name-1000 on EEXIST
finally:
    close the browser (SIGKILL on timeout or cancel, or if close() takes over 5 s;
    a pending launch is awaited and then killed), puppeteerSemaphore.release(),
    unlink(tmp)
    (a goto() rejection caused by a block is reported as `URL validation failed: …`)
10. If SCREENSHOT_INLINE covers web: progress 5 (not sent after a cancel or timeout), buildInlineImage(committed path)
    → inlineSemaphore.tryAcquire() (else reason "busy"), 10 s timeout, honours the abort signal
11. Return the result: text block, optional image block, notes, structuredContent
```

An `outputPath` that is an existing directory, or any path ending in `/` or `\`, is rejected before any capture. Progress notifications are sent only when the client supplied a progress token; none is sent after a cancel or timeout, including stage 5. A blocked main-frame navigation (redirect or script) fails the call, as does a page that ends on `chrome-error://` (an HTTP error with an empty body fails with its status named); a blocked iframe is left blank. Neither leaves a final file. Once the file is committed, nothing turns the result into an error: a cancel that lands during the inline step only sets `inline.reason` to `cancelled`. `mimeType` is `image/jpeg` or `image/webp` for those extensions, and `image/png` otherwise, because Puppeteer writes PNG for any other extension.

### `take_system_screenshot` Flow

```
1. ensureDefaultDirectory()
2. getScreenshotProvider()    → detect OS, probe for available tools, cache provider
3. validateOutputPath(path)   → path traversal check + symlink resolution
4. (after format resolution) tmp = tempPathFor(dest, { ext: '.png' | '.jpg' })
5. Delegate to the provider (the abort signal is passed through to execFile and the delay sleep):
   - fullscreen → provider.captureFullscreen()
   - window     → provider.captureWindow()  (resolves window name/ID per platform)
   - region     → provider.captureRegion()
6. Verify the temp file exists, stat(tmp)
7. if cancelled → error, no final file
8. commitOutput(tmp, dest)
9. If SCREENSHOT_INLINE=all: buildInlineImage(committed path)
10. Return the result (mimeType reports the format actually written)
finally: unlink(tmp)
```

Before capture, the tool works out the format: `format` if given, else a `.png`/`.jpg`/`.jpeg` extension, else PNG. A `format` that conflicts with the extension is rejected, and so is an `outputPath` that is an existing directory, or any path ending in `/` or `\`. The temp file gets the effective format's extension, which is how maim/scrot/import/gnome-screenshot/spectacle pick the format; grim is given `-t jpeg`, screencapture `-t <format>`, Windows `ImageFormat::Png|Jpeg`. There is no semaphore around native capture. A cancel acts as soon as it can: the running native tool is killed and no final file is written. On macOS, a window-by-name lookup (`swift`) runs to completion first, and the cancel takes effect when the capture would start.

#### Platform Provider Dispatch

| Platform | Provider | Backend |
|----------|----------|---------|
| macOS | `MacOSProvider` | `screencapture` CLI + CoreGraphics (Swift) for window lookup |
| Linux | `LinuxProvider` | Auto-detected: maim → scrot → gnome-screenshot → spectacle → grim → import |
| Windows | `WindowsProvider` | PowerShell + .NET `System.Drawing` + `user32.dll` P/Invoke |

## Testing Strategy

Tests are located in `tests/` mirroring the `src/` structure, in three tiers: unit (`*.test.ts`, full dependency injection, no real I/O), integration (`*.integration.test.ts`: real DNS, filesystem and Puppeteer) and E2E (`*.e2e.test.ts`: native tools and the built server; run `npm run build` first). Shared mocks live in `tests/mocks/` and helpers in `tests/helpers/`.

| Test File | What It Tests |
|-----------|---------------|
| [`tests/validators/url.test.ts`](../tests/validators/url.test.ts) | URL validation, IP blocking, DNS rebinding |
| [`tests/validators/path.test.ts`](../tests/validators/path.test.ts) | Path validation, symlink resolution |
| [`tests/utils/helpers.test.ts`](../tests/utils/helpers.test.ts) | Result builders, timestamp format |
| [`tests/utils/output-file.test.ts`](../tests/utils/output-file.test.ts) | Temp naming, exclusive commit and rename sequence |
| [`tests/utils/inline-image.test.ts`](../tests/utils/inline-image.test.ts) | Downscale, crop, quality steps, timeout, cancel, `busy` |
| [`tests/utils/progress.test.ts`](../tests/utils/progress.test.ts) | Progress notifications |
| [`tests/config/inline-policy.test.ts`](../tests/config/inline-policy.test.ts) | `SCREENSHOT_INLINE` parsing |
| [`tests/utils/macos.test.ts`](../tests/utils/macos.test.ts) | Window ID lookup with mock executor |
| [`tests/utils/semaphore.test.ts`](../tests/utils/semaphore.test.ts) | Semaphore acquire/release/tryAcquire |
| [`tests/tools/take-screenshot.test.ts`](../tests/tools/take-screenshot.test.ts) | Web screenshot tool |
| [`tests/tools/take-system-screenshot.test.ts`](../tests/tools/take-system-screenshot.test.ts) | System screenshot tool (provider-based) |
| [`tests/utils/screenshot-provider.test.ts`](../tests/utils/screenshot-provider.test.ts) | Provider factory and shared utilities |
| [`tests/utils/macos-provider.test.ts`](../tests/utils/macos-provider.test.ts) | macOS provider — screencapture args, window lookup |
| [`tests/utils/linux-provider.test.ts`](../tests/utils/linux-provider.test.ts) | Linux provider — tool detection, all backends |
| [`tests/utils/windows-provider.test.ts`](../tests/utils/windows-provider.test.ts) | Windows provider — PowerShell scripts, injection prevention |
| [`tests/architecture/singleton.test.ts`](../tests/architecture/singleton.test.ts) | Semaphore singleton enforcement |
| [`tests/e2e/mcp-protocol.e2e.test.ts`](../tests/e2e/mcp-protocol.e2e.test.ts) | Protocol round trip against the built server |

Coverage thresholds are configured in [`vitest.shared.config.ts`](../vitest.shared.config.ts): 74% lines, 68% branches, 73% functions, 73% statements.
