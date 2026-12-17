# TITAN2 Excluded Files

Generated: 2026-12-17T09:03:34Z

No original files or directories were deleted or modified. Items below were intentionally left out of Git and Release uploads because they are credentials, reproducible dependencies/caches/logs, or a credential-bearing legacy archive that was superseded by the clean Titan2 archive.

## Sensitive / credential files (not uploaded anywhere)

- `freellmapi/cloudflare/.dev.vars` — environment secrets: `UNIFIED_API_KEY`, `ADMIN_KEY`, `ENCRYPTION_KEY`, `CLOUDFLARE_ACCOUNT_ID`, `FREEPI_BRIDGE_TOKEN`, `NORA_WORKER_HMAC_KEY`, `NORA_LIVE_TEST_SECRET`. Restore from Vault or regenerate.
- `agent-ui/.env.local` — environment secret: `VITE_UNIFIED_API_KEY`. Restore from Vault or local environment.
- `.nora-ui-auth.json` — local auth token/hash material. Restore by re-authenticating.
- `/vercel/sandbox/uploads/77794ec2-f0dc-4a78-a804-31699ecef849/original/client_secret_790967221400-84buutvbgastnh9fbkl4uigof0p72d6e.apps.googleusercontent.com.json` — uploaded Google OAuth client secret JSON. Excluded; recover from the user's Google Cloud project if needed.
- `/vercel/sandbox/uploads/77794ec2-f0dc-4a78-a804-31699ecef849/manifest.json` — upload metadata referencing the excluded OAuth client secret upload.
- `/vercel/sandbox/.free-pi/agent/` — FreePi runtime credentials and session transcripts (`credentials.json`, `auth.json`, `mcp-auth.json`, `sessions/`, and related runtime state). Excluded to avoid exposing private session data or tokens.
- `/vercel/sandbox/.bash_history` — shell history excluded because it may contain sensitive command arguments or pasted secrets.

## Dependency trees, caches, logs, and ephemeral state

- Every `node_modules/` tree in the primary and IDE workspaces — installed dependencies, reproducible from the committed package manifests and lockfiles; excluded to avoid bloating Git and duplicating package-manager caches.
- `.wrangler/` cache/temporary bundle directories and every `.wrangler/state/v3/observability/` trace store — ephemeral local Miniflare/Wrangler caches and observability traces; not project source. Non-observability D1/KV/R2/DO state is preserved in the persistent-state Release asset.
- IDE workspace `.cache/`, `.logs/`, `.npm/` — tool caches and runtime logs.
- `/vercel/sandbox/.cache`, `.config`, `.kimi-runtime`, `.local`, `.mini`, `.npm`, `.pi`, `.semgrep`, `.venv`, and `go/` — environment/tool caches outside the project workspace; reproducible or machine-specific runtime state.
- `/tmp/freepi-workspace/.git/` — history preserved as the `ide-workspace-history.bundle` Release asset; nested Git metadata is not committed as files.
- `/vercel/sandbox/repo/.git/` — original repository history imported as the parent commit of `titan2` and preserved as `freellmapi-history.bundle`; unreachable loose objects were not uploaded.

## Legacy backups (left untouched)

- `/vercel/sandbox/backups/freellmapi-environment-backup-2026-12-17T0515Z.tar` (and `.tar.gz`) — large legacy archive of the environment. It was verified to contain raw credential files (including `freellmapi/cloudflare/.dev.vars` and `agent-ui/.env.local`) and duplicates content now archived cleanly. It was not modified or uploaded. Its `.sha256`, `.members.txt`, and `.log` metadata files were also excluded alongside it.

## Full exclusion entries

- `/vercel/sandbox/repo/node_modules` — 1143 files, 71933686 B (68.60 MiB) — Installed dependency tree excluded from Git and Releases; reproducible from package manifests and lockfiles with the package manager.
- `/vercel/sandbox/repo/.nora-ui-auth.json` — 117 B (117 B) — Credential/secret file; intentionally not committed to Git or uploaded to a Release. Restore from Vault/user secrets.
- `/vercel/sandbox/repo/agent-max/node_modules` — 343 files, 10236049 B (9.76 MiB) — Installed dependency tree excluded from Git and Releases; reproducible from package manifests and lockfiles with the package manager.
- `/vercel/sandbox/repo/agent-ui/node_modules` — 10234 files, 190311849 B (181.50 MiB) — Installed dependency tree excluded from Git and Releases; reproducible from package manifests and lockfiles with the package manager.
- `/vercel/sandbox/repo/agent-ui/.env.local` — 37 B (37 B) — Credential/secret file; intentionally not committed to Git or uploaded to a Release. Restore from Vault/user secrets.
- `/vercel/sandbox/repo/freellmapi/node_modules` — 39429 files, 390599724 B (372.50 MiB) — Installed dependency tree excluded from Git and Releases; reproducible from package manifests and lockfiles with the package manager.
- `/vercel/sandbox/repo/freellmapi/bridge/node_modules` — 1643 files, 26564915 B (25.33 MiB) — Installed dependency tree excluded from Git and Releases; reproducible from package manifests and lockfiles with the package manager.
- `/vercel/sandbox/repo/freellmapi/cli/node_modules` — 154 files, 3388645 B (3.23 MiB) — Installed dependency tree excluded from Git and Releases; reproducible from package manifests and lockfiles with the package manager.
- `/vercel/sandbox/repo/freellmapi/client/node_modules` — 275 files, 30223582 B (28.82 MiB) — Installed dependency tree excluded from Git and Releases; reproducible from package manifests and lockfiles with the package manager.
- `/vercel/sandbox/repo/freellmapi/cloudflare/.wrangler/cache` — 1 files, 2077 B (2.03 KiB) — Wrangler local cache/temporary bundle directory; reproducible from project source and configuration.
- `/vercel/sandbox/repo/freellmapi/cloudflare/.wrangler/state/v3/observability` — 6 files, 855085624 B (815.47 MiB) — Ephemeral Wrangler/Miniflare observability trace store; not project source or persistent project state.
- `/vercel/sandbox/repo/freellmapi/cloudflare/.wrangler/tmp` — 36 files, 45698349 B (43.58 MiB) — Wrangler local cache/temporary bundle directory; reproducible from project source and configuration.
- `/vercel/sandbox/repo/freellmapi/cloudflare/node_modules` — 1938 files, 80581750 B (76.85 MiB) — Installed dependency tree excluded from Git and Releases; reproducible from package manifests and lockfiles with the package manager.
- `/vercel/sandbox/repo/freellmapi/cloudflare/.dev.vars` — 425 B (425 B) — Credential/secret file; intentionally not committed to Git or uploaded to a Release. Restore from Vault/user secrets.
- `/vercel/sandbox/repo/freellmapi/server/node_modules` — 1755 files, 37221255 B (35.50 MiB) — Installed dependency tree excluded from Git and Releases; reproducible from package manifests and lockfiles with the package manager.
- `/vercel/sandbox/repo/neuromesh/node_modules` — 3521 files, 494882075 B (471.96 MiB) — Installed dependency tree excluded from Git and Releases; reproducible from package manifests and lockfiles with the package manager.
- `/vercel/sandbox/repo/neuromesh/tests/d1/.wrangler/state/v3/observability` — 6 files, 1812432 B (1.73 MiB) — Ephemeral Wrangler/Miniflare observability trace store; not project source or persistent project state.
- `/vercel/sandbox/repo/neuromesh/tests/d1/.wrangler/tmp` — 0 files, 0 B (0 B) — Wrangler local cache/temporary bundle directory; reproducible from project source and configuration.
- `/vercel/sandbox/repo/neuromesh/tests/d1-learning/.wrangler/state/v3/observability` — 6 files, 2022552 B (1.93 MiB) — Ephemeral Wrangler/Miniflare observability trace store; not project source or persistent project state.
- `/vercel/sandbox/repo/neuromesh/tests/d1-learning/.wrangler/tmp` — 0 files, 0 B (0 B) — Wrangler local cache/temporary bundle directory; reproducible from project source and configuration.
- `/vercel/sandbox/repo/neuromesh/tests/d1-memory/.wrangler/state/v3/observability` — 6 files, 357982200 B (341.40 MiB) — Ephemeral Wrangler/Miniflare observability trace store; not project source or persistent project state.
- `/vercel/sandbox/repo/neuromesh/tests/d1-memory/.wrangler/tmp` — 0 files, 0 B (0 B) — Wrangler local cache/temporary bundle directory; reproducible from project source and configuration.
- `/vercel/sandbox/repo/neuromesh/tests/d1-mesh/.wrangler/state/v3/observability` — 6 files, 1350992 B (1.29 MiB) — Ephemeral Wrangler/Miniflare observability trace store; not project source or persistent project state.
- `/vercel/sandbox/repo/neuromesh/tests/d1-mesh/.wrangler/tmp` — 0 files, 0 B (0 B) — Wrangler local cache/temporary bundle directory; reproducible from project source and configuration.
- `/tmp/freepi-workspace/.cache` — 7 files, 48472 B (47.34 KiB) — IDE workspace runtime cache or logs; excluded from Git and Releases.
- `/tmp/freepi-workspace/.logs` — 19 files, 32921 B (32.15 KiB) — IDE workspace runtime cache or logs; excluded from Git and Releases.
- `/tmp/freepi-workspace/.npm` — 3 files, 2118 B (2.07 KiB) — IDE workspace runtime cache or logs; excluded from Git and Releases.
- `/tmp/freepi-workspace/node_modules` — 3502 files, 105748589 B (100.85 MiB) — Installed dependency tree excluded from Git and Releases; reproducible from package manifests and lockfiles.
- `/tmp/freepi-workspace/missions/msn_8d0379ec-3f01-4874-b4d3-b652e634086b/auth-service/node_modules` — 3502 files, 105748589 B (100.85 MiB) — Installed dependency tree excluded from Git and Releases; reproducible from package manifests and lockfiles.
- `/vercel/sandbox/uploads/77794ec2-f0dc-4a78-a804-31699ecef849/manifest.json` — 425 B (425 B) — Contains Google OAuth client secret material or metadata for it; intentionally excluded from Git and Release assets.
- `/vercel/sandbox/uploads/77794ec2-f0dc-4a78-a804-31699ecef849/original/client_secret_790967221400-84buutvbgastnh9fbkl4uigof0p72d6e.apps.googleusercontent.com.json` — 372 B (372 B) — Contains Google OAuth client secret material or metadata for it; intentionally excluded from Git and Release assets.
- `/vercel/sandbox/.free-pi/agent` — 209 files, 118151698 B (112.68 MiB) — FreePi agent runtime credentials and session transcripts (credentials.json, auth.json, mcp-auth.json, sessions/); excluded to avoid uploading secrets or private session data.
- `/vercel/sandbox/.free-pi/bridge.lock` — 59 B (59 B) — Ephemeral FreePi bridge lock file; not project data.
- `/vercel/sandbox/.bash_history` — 171 B (171 B) — Shell history may contain sensitive commands or pasted secrets; excluded from Git and Releases.
- `/vercel/sandbox/.cache` — 6365 files, 2364161868 B (2.20 GiB) — Environment/tool cache outside the project workspace; reproducible from package managers or tool installations. Not project source.
- `/vercel/sandbox/.config` — 1538 files, 29787604 B (28.41 MiB) — Environment/tool cache outside the project workspace; reproducible from package managers or tool installations. Not project source.
- `/vercel/sandbox/.kimi-runtime` — 901 files, 50908782 B (48.55 MiB) — Environment/tool cache outside the project workspace; reproducible from package managers or tool installations. Not project source.
- `/vercel/sandbox/.local` — 18890 files, 163215092 B (155.65 MiB) — Environment/tool cache outside the project workspace; reproducible from package managers or tool installations. Not project source.
- `/vercel/sandbox/.mini` — 26836 files, 1323545110 B (1.23 GiB) — Environment/tool cache outside the project workspace; reproducible from package managers or tool installations. Not project source.
- `/vercel/sandbox/.npm` — 34606 files, 1975056568 B (1.84 GiB) — Environment/tool cache outside the project workspace; reproducible from package managers or tool installations. Not project source.
- `/vercel/sandbox/.pi` — 1 files, 4237440 B (4.04 MiB) — Environment/tool cache outside the project workspace; reproducible from package managers or tool installations. Not project source.
- `/vercel/sandbox/.semgrep` — 2 files, 786 B (786 B) — Environment/tool cache outside the project workspace; reproducible from package managers or tool installations. Not project source.
- `/vercel/sandbox/.venv` — 3357 files, 358995274 B (342.36 MiB) — Environment/tool cache outside the project workspace; reproducible from package managers or tool installations. Not project source.
- `/vercel/sandbox/go` — 6543 files, 453067947 B (432.08 MiB) — Environment/tool cache outside the project workspace; reproducible from package managers or tool installations. Not project source.
- `/vercel/sandbox/backups/freellmapi-environment-backup-2026-12-17T0515Z.members.txt` — 12514962 B (11.94 MiB) — Member listing for the excluded legacy credential-bearing backup archive.
- `/vercel/sandbox/backups/freellmapi-environment-backup-2026-12-17T0515Z.tar` — 3671132160 B (3.42 GiB) — Legacy environment backup archives contain raw credential files (verified .dev.vars and agent-ui/.env.local members) and duplicate content now preserved cleanly in Titan2 Git/Releases; original left untouched.
- `/vercel/sandbox/backups/freellmapi-environment-backup-2026-12-17T0515Z.tar.gz` — 894670636 B (853.22 MiB) — Legacy environment backup archives contain raw credential files (verified .dev.vars and agent-ui/.env.local members) and duplicate content now preserved cleanly in Titan2 Git/Releases; original left untouched.
- `/vercel/sandbox/backups/freellmapi-environment-backup-2026-12-17T0515Z.tar.gz.sha256` — 120 B (120 B) — Checksum metadata for the excluded legacy credential-bearing backup archive.
- `/vercel/sandbox/backups/freellmapi-environment-backup-2026-12-17T0515Z.tar.log` — 0 B (0 B) — Log for the excluded legacy credential-bearing backup archive.
