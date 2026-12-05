# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.6.1] - 2026-12-05

### Changed

- **Behaviour change: on Linux, window-by-name now fails with `Window not found: <name>`** (or `Window lookup failed for "<name>": …` when xdotool itself fails, for example with no X display) instead of silently capturing the focused window. Under `SCREENSHOT_INLINE=all`, that wrong window was also sent to the model.
- **Behaviour change: on Wayland with gnome-screenshot or spectacle, window-by-name no longer works**, because xdotool cannot see native Wayland windows. Use fullscreen or region mode.
- **Behaviour change: macOS app names with characters outside ASCII letters, digits, space, `-` and `_`** (for example `zoom.us`) now get an unsupported-characters error that suggests `windowId`, instead of "Window not found".

### Known issues

- With scrot, gnome-screenshot and spectacle on Linux, if bringing the target window to the front fails, the tool can still capture the focused window. This also applies with an explicit `windowId`. Tracked for 1.7.0.

### Fixed

- **A cancelled system capture now cleans up after itself.** It kills the native tool (SIGTERM, then SIGKILL after 1 s), waits up to 5 s for it to exit, and removes the temp file again 3 s later. Previously a slow writer could leave a `_shot-*` file behind.
- **The macOS window-by-name lookup now stops on cancel**, instead of running to completion first.
- **Inline images have an explicit input limit of 268,402,689 pixels.** An over-limit image now reports `too large to inline` (it used to say `unreadable image`), and sharp reads the file from its path rather than from a buffer loaded into memory first.
- **`take_screenshot` has an explicit 30 s browser launch timeout**, and no longer creates an output directory after a capture is cancelled or times out.
- **On Windows, inlining no longer holds the saved screenshot open.** sharp's file cache is turned off, so libvips does not keep input files open and the file can be deleted or moved afterwards.
- **`take_screenshot` returns a tool error instead of throwing** if its temp-path check ever fails.

### Internal

- The publish workflow publishes to the MCP Registry from a separate job after npm.
- Test hygiene fixes, including real-child abort tests on Linux and Windows.

## [1.6.0] - 2026-12-04

### Added

- **Inline images.** `take_screenshot` now returns the captured image to the model as an image block, as well as saving it. The inline copy is a downscaled JPEG (long edge 1568 px, at most about 1 MB of base64); the saved file is untouched. Any capture taller than max(1.5 × its width, 1568 px) is cropped to its top region for the inline copy only (`inline.cropped: true`). If inlining fails, the screenshot is still saved and returned as a path.
- **`SCREENSHOT_INLINE` environment variable**: `web` (default), `all` or `none`. It is environment-only, never a tool parameter. An empty value means the default; an unrecognised value acts as `none` and logs one warning. **`all` also inlines `take_system_screenshot`, which sends the contents of your desktop to the model provider.** The default keeps system captures path-only.
- **Structured output.** Both tools declare an `outputSchema` and return `structuredContent` (`path`, `requestedPath`, `mimeType`, `bytes`, `inline`, plus `url`/`finalUrl` or `mode`). `mimeType` reports the format actually written. The same data is also serialized as JSON in a final text block. The first text block (`Screenshot saved: <path>`) is unchanged and still comes first.
- **Cancellation and progress.** A client cancel now kills Chromium (or the native capture process) and frees the concurrency slot as soon as it can. A pending browser launch is allowed to finish first, and on macOS a window-by-name lookup runs to completion before the cancel takes effect. `take_screenshot` sends progress notifications when the client supplies a progress token.
- Tool `title` and accurate `annotations`, server `instructions`, `cacheHints` on `tools/list` and `server/discover`, and a `maxToolInputElements` cap.
- `npm run typecheck`, which type-checks `src/` and `tests/`.
- `server.json`: `runtimeHint`, `registryBaseUrl` and `environmentVariables` (`ALLOW_LOCAL`, `SCREENSHOT_OUTPUT_DIR`, `SCREENSHOT_INLINE`).

### Changed

- **Behaviour change: web captures are now sent to the model inline by default.** By default, `take_screenshot` results carry a downscaled image, which the client passes to the model provider, including pages served through `ALLOW_LOCAL`. Set `SCREENSHOT_INLINE=none` to keep the 1.5 behaviour (path only). Images and other subresources a page loads are not SSRF-checked, so a hostile page can render LAN content into an inlined capture; `docs/SECURITY.md` recommends `none` on sensitive networks.
- **Behaviour change: existing files are never overwritten.** Captures are written to a temporary file and then committed exclusively. If the requested path already exists, a numeric suffix is added. A caller that reuses a fixed name such as `latest.png` now gets `latest-1.png`, `latest-2.png` and so on, and the old `latest.png` stays as it was. Use the returned path (`structuredContent.path`; `requestedPath` is set when a rename happened). This is what makes `destructiveHint: false` accurate.
- A blocked page (SSRF checks) now never produces a final file; the temp capture is discarded. Any blocked main-frame navigation (redirect or script) fails with `URL validation failed: navigation to <url> blocked: <reason>`; a blocked redirect used to report `Screenshot error: net::ERR_BLOCKED_BY_CLIENT`. A page that ends on Chrome's error page (`chrome-error://`, e.g. an unreachable host) fails with `Navigation failed: the page ended on Chrome's error page`, rather than saving that page. This includes an HTTP error status with an empty body, which Chrome renders as its own error page; the message then names the status (e.g. `HTTP 500 with an empty body`). A blocked iframe is deliberately only left blank and the capture succeeds, so ad-blocking DNS (0.0.0.0) on third-party frames does not fail it.
- An `outputPath` that names a directory is rejected with `outputPath is a directory; give a file name (e.g. <dir>/shot.png)`: an existing directory (an allowed root such as `~/Downloads`, a subdirectory, `.`, `..`, or a symlink to one) and any path ending in `/` or `\`, even one that does not exist yet. (1.5.x failed on an existing directory with EISDIR.)
- `take_system_screenshot` saves in `format` if given, else in the format of a `.png`/`.jpg`/`.jpeg` extension (any case), else PNG. **Without `format`, a `.jpg`/`.jpeg` `outputPath` now writes JPEG; 1.5 wrote PNG bytes under that name on macOS and Windows.** Any other extension, or none, gets PNG bytes reported as `image/png` (a `.webp` name used to be reported as `image/webp`). A `format` that contradicts a png/jpg extension is rejected before capture: `format "jpg" does not match the outputPath extension ".png"; drop format or use a .jpg file name`.
- Linux: grim is now passed `-t jpeg` for JPEG (it used to write PNG bytes under a `.jpg` name), and every backend writes to a `.png`/`.jpg` temp name, so an uppercase, `.webp` or missing extension no longer makes maim or import fail.
- `take_screenshot` saves an unrecognised `outputPath` extension as PNG and reports it as `image/png`.
- The `outputPath` description now says it is an absolute path or relative to the default output directory, and must be a file, not a directory. It previously said "relative to home dir", which was wrong.
- `@modelcontextprotocol/server` and `@modelcontextprotocol/client` 2.0 → 2.4.
- Added `sharp` (prebuilt binaries, no install script) for the inline copy. It is loaded lazily; if it is unavailable, captures fall back to path-only.
- Bumped dev tooling: `vitest` and `@vitest/coverage-v8` 4 → 5, upgraded together because they peer-pin each other. No test changes were needed. A new Dependabot `vitest` group keeps them in one PR from now on, majors included.

### Notes

- Clients on older v1 SDKs (below about 1.17) log a harmless "Failed to compile output schema" warning when they connect, because the advertised `outputSchema` uses JSON Schema 2020-12. Tool calls still work.

## [1.5.0] - 2026-10-29

### Security

- **Fixed PowerShell injection in the Windows system screenshot provider (SEC-003).** `outputPath` and `windowName` were interpolated into single-quoted PowerShell string literals, escaping only ASCII quotes. PowerShell also treats U+2018–U+201B as single quotes (and U+201C–U+201E as double quotes), so a value such as `x’+$(Start-Process calc)+’.png` broke out of the literal and ran arbitrary commands. These values are now passed as environment variables (`SS_OUTPUT_PATH`, `SS_WINDOW_NAME`) and read via `$env:`, so they never appear in script text. The script body itself is still sent via `-EncodedCommand`.
- **SSRF: IP validation is now an allow-list.** `src/validators/url.ts` parses addresses and accepts only globally reachable unicast. Newly blocked: `::` (unspecified), IPv4-compatible `::/96` (e.g. `::127.0.0.1`), NAT64 `64:ff9b::/96` and 6to4 `2002::/16` addresses that wrap a blocked IPv4 address, IPv6 multicast and other non-`2000::/3` space, IPv6 documentation/Teredo/benchmarking blocks, and IPv4 `224.0.0.0/4` (multicast), `240.0.0.0/4` (reserved), `192.0.0.0/24`, `192.88.99.0/24`, and the TEST-NETs. The `ALLOW_LOCAL` exception still re-opens loopback only.
- **SSRF: DNS rebinding on redirect and iframe hostnames.** Chromium re-resolves hostnames it was not pinned to, so `take_screenshot` now checks the address Chromium actually connected to for every navigation response and refuses to return a screenshot if any is blocked. Remaining limits are documented in `docs/SECURITY.md`.
- A DNS answer with no usable IPv4/IPv6 address is now rejected instead of being accepted without an IP pin.
- New export `isBlockedIp(ip, { allowLocal, family })`: a fail-closed check for either address family.
- **`take_screenshot`: block popups (SSRF bypass).** Puppeteer disables Chromium's popup blocker by default, so a page could call `window.open()` (or click a `target="_blank"` link / submit a `target="_blank"` form) to send a request to a loopback or internal address. Popup navigations happen in a new target and never pass through the page's request interceptor, so they skipped SSRF validation entirely. The blocker is now kept on (`ignoreDefaultArgs: ['--disable-popup-blocking']`), and any popup target that gets through anyway is closed.
- **`take_screenshot`: overall deadline (hang / permit lockout).** An open popup could make `page.screenshot()` hang forever. The semaphore permit was never released and Chromium was orphaned, so three such calls locked the tool permanently. Each call now has a hard 120 s deadline (`SCREENSHOT_DEADLINE_MS`), set above the combined 90 s of the per-step navigation, selector and `waitForTimeout` limits. When it fires, the browser is SIGKILLed and the permit released. A normal `browser.close()` that hangs for more than 5 s also falls back to SIGKILL.

### Changed

- Windows `windowName` matching is now a literal, case-insensitive substring match. Previously `` ` ``, `$` and `"` were silently stripped and `*`, `?`, `[` `]` acted as wildcards.

## [1.4.0] - 2026-08-24

### Changed

- **Migrated to MCP TypeScript SDK v2.** Replaced the monolithic `@modelcontextprotocol/sdk` (v1.30.0) with `@modelcontextprotocol/server` 2.0.0; added `@modelcontextprotocol/client` 2.0.0 as a devDependency for the protocol round-trip tests. Note that SDK v2 did not ship as `@modelcontextprotocol/sdk@2.0.0` — v2 is a package split.
- **BREAKING (internal):** Bumped `zod` from `^3.25.76` to `^4.2.0`. SDK v2 requires zod 4; zod 3 schemas fail silently at runtime under it. No effect on consumers — tool input schemas are unchanged.
- `src/index.ts` now uses `serveStdio()` from `@modelcontextprotocol/server/stdio` instead of hand-wiring `StdioServerTransport`. This adds support for the `2026-07-28` protocol revision (stateless core, `server/discover`, `resultType`, cacheable list hints) while leaving the `legacy` option at its default `'serve'`, so clients still speaking the 2025-era `initialize` handshake continue to work unchanged.
- Tool `inputSchema` definitions are now wrapped in `z.object({ ... })`. Raw Zod shapes are deprecated in SDK v2.
- `server.json` version resynced — it had drifted to 1.2.0 while the package was at 1.3.0.

### Notes

- The `2026-07-28` specification required no functional changes to this server. Its headline changes (stateless core, session removal, `subscriptions/listen`, header-based routing, Multi Round-Trip Requests, authorization hardening) are all either Streamable-HTTP-only or features this server does not implement. The Roots/Sampling/Logging deprecations do not apply; this server already logs to stderr, which is the recommended replacement for the Logging feature on stdio.
- Verified against both protocol eras: a `2025-06-18` `initialize` handshake still negotiates and serves `tools/list` and `tools/call`, and a `2026-07-28` client gets a correct `server/discover` response.
- `engines.node` (`^22.13.0 || >=24`) already satisfies SDK v2's `>=20` floor and is unchanged.

## [1.3.0] - 2026-05-18

### Changed

- Bumped `puppeteer` from 24.43.1 to 25.0.4 (major). Puppeteer 25 is ESM-only — already the case for this project — and the only Puppeteer API used here (`puppeteer.launch()`) is unaffected by v25's breaking changes.
- **BREAKING:** `engines.node` floor raised from `^20.19.0 || ^22.13.0 || >=24` to `^22.13.0 || >=24`. Puppeteer 25 requires Node 22+, so Node 20 is no longer supported. Users on Node 20 can no longer install.
- CI workflow (`ci.yml`) now runs on Node 22 instead of Node 20, matching the new `engines` floor.

## [1.2.0] - 2026-05-01

### Added

- **`--doctor` subcommand** (`npx universal-screenshot-mcp --doctor`) probes the host and reports per-platform check results with copy-pasteable install commands for any missing tools. Exits non-zero on failures so it can gate CI/scripting. Linux distros recognized via `/etc/os-release`: Debian/Ubuntu/Pop/Mint/Kali (apt), Fedora/RHEL/CentOS/Rocky/Alma (dnf), Arch/Manjaro/EndeavourOS (pacman), openSUSE/SLES (zypper), Alpine (apk).
- **Linux startup stderr warning.** When the server starts on Linux and no screenshot backend is detected, prints a one-line warning pointing users at `--doctor` so the missing-dependency surprise surfaces at boot instead of at first tool call. Fire-and-forget so it doesn't add boot latency.
- README: Claude Code install subsection (`claude mcp add`) mirroring the existing Claude Desktop pattern, plus a `--doctor` verification line at the end of the Linux Installation Examples.
- CI matrix: unit tests now run on `ubuntu-latest`, `macos-latest`, and `windows-latest` (was Linux only). New separate `lint` job runs `eslint src/` on every push and PR.
- Cross-platform test fixtures (`os.tmpdir()`/`os.homedir()`) so the test suite runs on Windows. Plus a Node-contract test in `tests/validators/path.test.ts` that locks the `path.win32.isAbsolute` semantics the v1.1.2 cross-drive Windows fix depends on.
- Vitest coverage thresholds tightened from 50/40/50/50 to 73/68/73/74 (statements/branches/functions/lines), set ~2pp below current measured coverage so meaningful regressions surface in CI.

### Changed

- **Linux runtime errors now include distro-specific install commands** inferred from `/etc/os-release`. The "no screenshot tool found" error from `LinuxProvider` ends with e.g. `For a typical X11 install: sudo apt install maim xdotool` (or `sudo pacman -S maim xdotool` on Arch, `sudo apk add maim xdotool` on Alpine, etc.) instead of a generic tool list. Same treatment for the missing-`xdotool` path when calling `take_system_screenshot` with `windowName`.
- **BREAKING:** `engines.node` floor raised from `>=18.0.0` to `^20.19.0 || ^22.13.0 || >=24` to match ESLint 10's runtime requirement. Users on Node 18 or early Node 20 (<20.19) can no longer install.
- Bumped dev tooling: TypeScript 5.7 → 6.0, ESLint 9 → 10, `@typescript-eslint/*` 8.54 → 8.59. New devDep `jiti` (ESLint 10 needs it to load TS config files).

## [1.1.2] - 2026-04-22

### Changed

- Tool descriptions for `take_screenshot` and `take_system_screenshot` now correctly advertise `~/Documents/screenshots` as the default output directory and mention the `SCREENSHOT_OUTPUT_DIR` env var (had been stale since v1.1.0).
- Path validation error message no longer hardcodes `/tmp`; says "system temp directory" so it's accurate on Windows.
- Linux provider now throws a clear error when `includeCursor: true` is requested, instead of silently dropping the option. None of the supported Linux backends (maim, scrot, gnome-screenshot, spectacle, grim, import) exposes a cursor flag in our argv shape. `format` continues to work via the output-path extension.

### Fixed

- **Windows: DPI awareness and multi-monitor virtual screen capture.** Previously screenshots on high-DPI Windows displays could be cropped, scaled incorrectly, or miss secondary monitors. *(PR #8 from @Supremesir)*
- **Windows: Fall back to absolute PowerShell path** (`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`) when `powershell` is not on `PATH`. Fixes the "No screenshot tools found for Windows" error when the server runs as a subprocess via the Agent Client Protocol with a minimal inherited `PATH`. *(PR #8 from @Supremesir)*
- **Windows: Cross-platform home directory resolution** — replaced `process.env.HOME || '/tmp'` with `os.homedir()` so screenshots no longer get written to `C:\tmp\Documents\screenshots` on Windows. *(PR #8 from @Supremesir)*
- **Windows: Unicode (CJK) window names** — switched the PowerShell invocation from `-Command` to `-EncodedCommand` (base64 UTF-16LE) so non-ASCII window names like `微信` survive the ANSI codepage on non-English Windows. *(PR #8 from @Supremesir)*
- **Path validator (Windows): cross-drive containment bypass.** Containment check used `relativePath.startsWith('/')` to detect when `path.relative()` returned an absolute path. On Windows that path looks like `D:\other\foo`, which doesn't start with `/`, allowing cross-drive paths to incorrectly pass validation. Replaced with `path.isAbsolute()`.
- **`display` parameter validation.** Zod schema for `take_system_screenshot` accepted non-integer values (`z.number().min(1)`), which would interpolate floats into the PowerShell `$screens[${i}]` template on Windows. Now `z.number().int().min(1)`.

## [1.1.1] - 2026-04-12

### Fixed

- CI: Added `--provenance` flag for npm OIDC trusted publishing so `npm publish` succeeds under the GitHub Actions OIDC publish flow.

## [1.1.0] - 2026-04-12

### Added

- **`SCREENSHOT_OUTPUT_DIR` environment variable** to configure the default screenshot output directory (relative to home). Defaults to `~/Documents/screenshots`. *(#6 from @prismaymedia)*
- **`ALLOW_LOCAL` environment variable** to permit loopback addresses (127.x.x.x, ::1, localhost) through SSRF validation, useful for screenshotting local dev servers. Off by default.
- **Three-tier test architecture** with separate vitest configs for unit (`*.test.ts`), integration (`*.integration.test.ts`), and e2e (`*.e2e.test.ts`) tiers. New scripts: `test:integration`, `test:e2e`, `test:all`, `test:linux`, `test:coverage`.
- **Docker-based Linux e2e testing** (`Dockerfile.linux-test`) with Xvfb, maim, scrot, ImageMagick, and xdotool — the only way to test the Linux provider locally on macOS. Runs in CI as a separate job.
- **CI workflow** (`.github/workflows/ci.yml`) running unit, integration, and Linux e2e tiers on every push and pull request.
- DPI-awareness assertions for all Windows capture methods.
- `CLAUDE.md` with project guidance for AI coding assistants.

### Changed

- **Default screenshot output directory** changed from `~/Desktop/Screenshots` to `~/Documents/screenshots`. The original `~/Desktop/Screenshots` remains in `ALLOWED_OUTPUT_DIRS` so existing scripts that wrote there still work.
- README and CLAUDE.md updated for new test tiers, env vars, and security model.
- GitHub Actions upgraded to v5 for Node.js 24 compatibility.

### Fixed

- **Windows high-DPI displays:** Resolved an issue (#5) where screenshots were captured at the wrong resolution on high-DPI Windows displays.
- **IPv6 host-resolver-rules:** Wrapped IPv6 addresses in brackets so Chromium's `--host-resolver-rules` parses them correctly.

## [1.0.0] - 2026-02-07

### Added

- MCP Screenshot Server implementing Model Context Protocol for screenshot capture
- Published to npm as `universal-screenshot-mcp` and to the MCP Registry as `io.github.sethbang/screenshot-server`
- `take_screenshot` tool for web page capture via headless Puppeteer browser
  - Full-page capture mode
  - CSS selector-based element capture
  - Configurable viewport dimensions (up to 3840x2160)
  - Wait for selector/timeout options for dynamic content
  - Customizable output path with default to `~/Desktop/Screenshots`
- `take_system_screenshot` tool for cross-platform system screenshots via native OS tools
  - Fullscreen capture mode
  - Window capture by app name or window ID
  - Region capture with coordinate specification
  - Multi-display support
  - PNG and JPG output formats
  - Optional cursor inclusion and capture delay
- `ScreenshotProvider` interface and factory in `src/utils/screenshot-provider.ts`
- **macOS**: `screencapture` CLI wrapper (`MacOSProvider`)
- **Linux**: Auto-detects available tool (maim → scrot → gnome-screenshot → spectacle → grim → import) (`LinuxProvider`). Window-by-name uses `xdotool` on X11.
- **Windows**: PowerShell + .NET `System.Drawing` — zero external dependencies (`WindowsProvider`)
- Provider-specific unit tests: `macos-provider.test.ts`, `linux-provider.test.ts`, `windows-provider.test.ts`, `screenshot-provider.test.ts`
- GitHub Actions workflow for automated npm + MCP Registry publishing on tag push

### Security

- **SEC-001**: DNS rebinding protection - URL validation resolves DNS before allowing requests to prevent attackers from using DNS rebinding to access internal resources
- **SEC-003**: Command injection prevention - uses `execFileAsync` instead of shell execution for all subprocess calls, eliminating shell interpretation vulnerabilities
- **SEC-004**: Path traversal prevention - validates output paths with symlink resolution using `fs.realpath()` to prevent TOCTOU attacks; restricts output to allowed directories (`~/Desktop/Screenshots`, `~/Downloads`, `~/Documents`, `/tmp`)
- **SEC-005**: DoS protection - limits concurrent Puppeteer instances to 3 via semaphore to prevent resource exhaustion attacks
- SSRF prevention with comprehensive IP blocking:
  - IPv4: loopback (127.x.x.x), private networks (10.x.x.x, 172.16-31.x.x, 192.168.x.x), link-local/metadata (169.254.x.x)
  - IPv6: loopback (::1), link-local (fe80::/10), unique local (fc00::/7), IPv4-mapped addresses
- App name validation pattern for window capture to prevent injection via Swift code execution

[Unreleased]: https://github.com/sethbang/mcp-screenshot-server/compare/v1.6.1...HEAD
[1.6.1]: https://github.com/sethbang/mcp-screenshot-server/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/sethbang/mcp-screenshot-server/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/sethbang/mcp-screenshot-server/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/sethbang/mcp-screenshot-server/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/sethbang/mcp-screenshot-server/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/sethbang/mcp-screenshot-server/compare/v1.1.2...v1.2.0
[1.1.2]: https://github.com/sethbang/mcp-screenshot-server/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/sethbang/mcp-screenshot-server/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/sethbang/mcp-screenshot-server/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/sethbang/mcp-screenshot-server/releases/tag/v1.0.0
