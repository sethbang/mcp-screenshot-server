# Publishing Guide

This document describes how to publish `universal-screenshot-mcp` to npm and the MCP Registry using **trusted publishing** (OIDC) — no long-lived secrets required.

## Overview

Publishing happens in two places:

| Registry | What it hosts | Identifier |
|----------|--------------|------------|
| **npm** | Package artifacts (JS code) | `universal-screenshot-mcp` |
| **MCP Registry** | Server metadata (discovery info) | `io.github.sethbang/screenshot-server` |

Both use **OIDC trusted publishing** from GitHub Actions — no `NPM_TOKEN` or other long-lived secrets.

---

## First-Time Setup (v1.0.0)

Since this is the first publish, the package doesn't exist on npm yet. You need to do the initial publish manually, then configure trusted publishing for all future releases.

### Step 1: Log in to npm

```bash
npm login
```

Verify:

```bash
npm whoami
```

### Step 2: Publish v1.0.0 to npm

```bash
npm publish --access public
```

Verify it's live:

```bash
npm view universal-screenshot-mcp
# or visit https://www.npmjs.com/package/universal-screenshot-mcp
```

### Step 3: Configure npm Trusted Publishing

Now that the package exists on npm, set up OIDC trusted publishing so future releases don't need tokens:

1. Go to **https://www.npmjs.com/package/universal-screenshot-mcp/access**
2. Find the **"Trusted Publisher"** section
3. Click **GitHub Actions**
4. Fill in the fields:
   - **Organization or user**: `sethbang`
   - **Repository**: `mcp-screenshot-server`
   - **Workflow filename**: `publish-mcp.yml`
   - **Environment name**: *(leave blank)*
5. Save

### Step 4: (Recommended) Restrict token access

After verifying trusted publishing works on a future release, lock down traditional tokens:

1. Go to package **Settings** → **Publishing access**
2. Select **"Require two-factor authentication and disallow tokens"**
3. Save

This ensures only your GitHub Actions workflow can publish — not leaked tokens.

### Step 5: Install mcp-publisher CLI

```bash
brew install mcp-publisher
```

Or download the binary:

```bash
curl -L "https://github.com/modelcontextprotocol/registry/releases/latest/download/mcp-publisher_$(uname -s | tr '[:upper:]' '[:lower:]')_$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/').tar.gz" | tar xz mcp-publisher && sudo mv mcp-publisher /usr/local/bin/
```

### Step 6: Publish to MCP Registry

```bash
# Authenticate via GitHub OAuth
mcp-publisher login github

# Publish server.json metadata
mcp-publisher publish
```

Verify:

```bash
curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.sethbang/screenshot-server"
```

### Step 7: Commit, tag, and push

Stage the release files by name, so untracked local files are never swept in:

```bash
git add package.json package-lock.json server.json CHANGELOG.md
git commit -m "v1.0.0: Initial release"
git tag v1.0.0
git push origin main --tags
```

(This was the one-off first release. `main` is now protected, so later releases go through a pull request; see below.)

---

## Future Releases (Automated)

After initial setup, publishing is automated by the [`.github/workflows/publish-mcp.yml`](../.github/workflows/publish-mcp.yml) workflow. Pushing a `v*` tag publishes to npm and the MCP Registry and creates the GitHub Release.

### How the workflow works

The workflow triggers on `v*` tags and:

1. Checks out the tagged commit
2. Sets up Node.js 24 (npm 11.5.1+ required for trusted publishing)
3. Runs `npm ci` → `npm test` → `npm run build`
4. **Publishes to npm via OIDC** with `--provenance`. npm CLI auto-detects the GitHub Actions OIDC environment, no `NPM_TOKEN` needed. Skipped if that version is already on npm, so the job can be re-run
5. Waits up to 5 minutes for npm to serve the new version (the MCP Registry checks that it exists)
6. Installs `mcp-publisher` CLI
7. **Authenticates to MCP Registry via OIDC** — `mcp-publisher login github-oidc`
8. Sets the `server.json` versions from the git tag, in the runner's copy only (nothing is committed back)
9. Publishes to MCP Registry
10. **Creates the GitHub Release** `vX.Y.Z`, with notes taken from the `## [X.Y.Z]` section of `CHANGELOG.md` at the tagged commit. Skipped if the release already exists

### Release process

`main` is protected, so the version bump goes through a pull request, and the tag is created afterwards on the merged commit.

```bash
# 1. On a branch, bump the version without tagging
git switch -c release/vX.Y.Z
npm version X.Y.Z --no-git-tag-version   # updates package.json and package-lock.json only

# 2. Edit by hand: both "version" fields in server.json, and a
#    "## [X.Y.Z] - YYYY-MM-DD" section in CHANGELOG.md (the release notes come from it)

# 3. Commit by explicit path and open a PR
git add package.json package-lock.json server.json CHANGELOG.md
git commit -m "chore: release vX.Y.Z"
git push -u origin release/vX.Y.Z
gh pr create --fill
```

4. Wait for the required CI checks, then merge the PR.
5. Tag the merged commit on `main` and push the tag:

```bash
git switch main && git pull
git tag vX.Y.Z <main-commit-sha>
git push origin vX.Y.Z
```

The tag push starts the workflow, which publishes to npm, publishes to the MCP Registry and creates the GitHub Release, in that order.

Notes:
- `npm version` does not touch `server.json`. Keep it in step by hand; the workflow overwrites its versions from the tag at publish time, but the committed file should match.
- If you rebase-merge, the commit SHAs on `main` differ from the PR branch. Always tag the commit as it appears on `main`, so the tagged tree includes the CHANGELOG entry.

### No secrets required

| Authentication | Method | Secret needed? |
|---------------|--------|---------------|
| npm publish | OIDC trusted publishing | ❌ No |
| MCP Registry publish | GitHub OIDC | ❌ No |

Both use the `id-token: write` permission in the workflow to generate short-lived, cryptographically-signed tokens.

### Provenance

npm trusted publishing automatically generates [provenance attestations](https://docs.npmjs.com/generating-provenance-statements) — cryptographic proof of where and how the package was built. This is included by default with no extra flags needed.

---

## Verification Checklist

After publishing, verify:

- [ ] `npm view universal-screenshot-mcp` shows the correct version
- [ ] `npx universal-screenshot-mcp` starts the MCP server (prints to stderr, waits for stdin)
- [ ] MCP Registry API returns the server: `curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.sethbang/screenshot-server"`
- [ ] GitHub tag exists on the remote
- [ ] npm package page shows provenance badge (after first trusted publish)
