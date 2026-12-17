# TITAN2 Restore Guide

Generated: 2026-12-17T09:03:34Z

Repository: https://github.com/Kianosh12/titan2 (PRIVATE). Nothing here changes the original workspace; restore into a new directory.

## 1. Clone the Git archive

```bash
git clone https://github.com/Kianosh12/titan2.git titan2
cd titan2
```

The primary project root is the repository root. The bridge IDE workspace is under `ide-workspace/`. Generated archive documents are at the root: `ARCHIVE_INDEX.md`, `ARCHIVE_MANIFEST.json`, `RELEASES_INDEX.md`, `RESTORE_GUIDE.md`, `EXCLUDED_FILES.md`.

## 2. Download and verify Release assets

Authenticate `gh` or use an API token for the private repository:

```bash
mkdir -p /tmp/titan2-assets
for tag in titan2-state-2026-12-17 titan2-history-2026-12-17 titan2-build-2026-12-17 titan2-uploads-2026-12-17 titan2-auxiliary-2026-12-17; do
  gh release download "$tag" -R Kianosh12/titan2 -D /tmp/titan2-assets
done
```

Verify every asset against the checksum list:

```bash
cat > /tmp/titan2-assets.sha256 <<'EOF'
aa7e0e61cc34042b76d1c9b4fd9a8113755b3f6d471f73d060aab947c2b30368  persistent-state-2026-12-17.tar.gz
c51aa97abf339505e4d1d98ad72b233aa24f6bfbea2db4487950d0260787ab6b  freellmapi-history.bundle
fb451d1826c183da965c54d74a881a222b8a7e32b34a6ed73e53e47a2a82a433  ide-workspace-history.bundle
ce5e2da5ffec05fbe43b460d372df95f70d8caae6811f8f9735a945b5eede135  build-artifacts-2026-12-17.tar.gz
42e5fcdc5d8e38c4284f1017685b6a25d4c3a2dd3bfc2847db8e7c27804bdd30  user-uploads-2026-12-17.tar.gz
6652f0d66daf145b80be3b1dd47b5c134d0ec426b5caea162369ebddf7a3e9ce  auxiliary-workspace-2026-12-17.tar.gz
EOF
cd /tmp/titan2-assets && sha256sum -c /tmp/titan2-assets.sha256
```

## 3. Restore state files (optional but needed for exact runtime state)

Assets use the original workspace hierarchy under these prefixes:

- `repo/...` — primary project files (extract over a clean clone's parent directory, or copy into your checkout)
- `ide-workspace/...` — bridge IDE workspace files
- `sandbox/uploads/...` — user uploads (OAuth secret excluded)
- `sandbox/tools/...`, `sandbox/.storm/...`, `sandbox/screenshots/...`, `sandbox/.free-pi/...`, sandbox root files — auxiliary environment files

From the parent of your restored checkout:

```bash
# Example: restore persistent databases and Wrangler state into the clone
mkdir -p /tmp/titan2-restore && cd /tmp/titan2-restore
git clone https://github.com/Kianosh12/titan2.git repo
tar -xzf /tmp/titan2-assets/persistent-state-2026-12-17.tar.gz
# This creates/overlays repo/... with the original SQLite and .wrangler state files.

# Restore the bridge IDE workspace source and its SQLite data into a clean directory
mkdir -p /tmp/freepi-workspace-restore
cp -a repo/ide-workspace/. /tmp/freepi-workspace-restore/
tar -xzf /tmp/titan2-assets/persistent-state-2026-12-17.tar.gz -C /tmp/freepi-workspace-restore --strip-components=1 --wildcards 'ide-workspace/data/*'
```

Restore build outputs only if needed:

```bash
tar -xzf /tmp/titan2-assets/build-artifacts-2026-12-17.tar.gz -C /tmp/titan2-restore
```

The user uploads archive is restored to `/vercel/sandbox/uploads`-equivalent layout under `sandbox/uploads/`:

```bash
tar -xzf /tmp/titan2-assets/user-uploads-2026-12-17.tar.gz -C /tmp/titan2-restore
```

## 4. Restore secrets (not archived)

These files were intentionally excluded and must be recreated from Vault or recreated by signing in again. Do not copy values into Git.

| Original path | Required secret / variable names |
|---|---|
| `freellmapi/cloudflare/.dev.vars` | `UNIFIED_API_KEY`, `ADMIN_KEY`, `ENCRYPTION_KEY`, `CLOUDFLARE_ACCOUNT_ID`, `FREEPI_BRIDGE_TOKEN`, `NORA_WORKER_HMAC_KEY`, `NORA_LIVE_TEST_SECRET` |
| `agent-ui/.env.local` | `VITE_UNIFIED_API_KEY` |
| `.nora-ui-auth.json` | Local UI auth material — re-authenticate/recreate |
| `/vercel/sandbox/.free-pi/agent/` | FreePi agent credentials and session store — re-authenticate |
| Uploaded Google OAuth client secret JSON | Recover from the user's Google Cloud project if needed |

Non-secret configuration examples committed in the repository include `freellmapi/.env.example`; use it as a template for local values.

## 5. Restore dependencies

Dependency trees were excluded; install from committed manifests/lockfiles:

```bash
npm ci
npm --prefix agent-ui ci
npm --prefix freellmapi ci
npm --prefix freellmapi/server ci
npm --prefix freellmapi/cloudflare ci
# repeat in other package directories containing package-lock.json as needed
```

Check for `package.json` files without lockfiles and install using the package manager version already used by the project.

## 6. Restore Git histories (if needed)

```bash
git clone /tmp/titan2-assets/freellmapi-history.bundle freellmapi-original
git clone /tmp/titan2-assets/ide-workspace-history.bundle ide-workspace-original
```

The primary `b3d7f9e` commit is already an ancestor of the `titan2` history; the bundle preserves the reachable history independently.

## 7. Checksums and verification

Every Git-tracked file has a SHA-256 in `ARCHIVE_MANIFEST.json`. Every Release asset has a SHA-256 in both `ARCHIVE_MANIFEST.json` and `RELEASES_INDEX.md`. Verify:

```bash
cd /tmp/titan2-assets && sha256sum -c /tmp/titan2-assets.sha256
```

Excluded material is listed with reasons in `EXCLUDED_FILES.md`. The legacy `/vercel/sandbox/backups` archive with raw credentials was left untouched and was not uploaded.
