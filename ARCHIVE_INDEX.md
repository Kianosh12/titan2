# TITAN2 Archive Index

Generated: 2026-12-17T09:03:34Z

- Repository: https://github.com/Kianosh12/titan2 (PRIVATE)
- Archive name: TITAN2
- Primary workspace: `/vercel/sandbox/repo`
- Bridge IDE workspace: `/tmp/freepi-workspace` (archived under `ide-workspace/`)
- Supporting sandbox files: `/vercel/sandbox/tools`, `/vercel/sandbox/uploads`, `/vercel/sandbox/screenshots`, `/vercel/sandbox/.storm`, `/vercel/sandbox/.free-pi` safe metadata, and sandbox root files

## What is in Git

All non-secret project source, tests, scripts, manifests, migrations, documentation, reports, UI assets, and uncommitted/untracked source files are committed to `titan2` with the original relative directory structure preserved under `repo/` semantics (the repository root is the primary workspace root). The bridge IDE workspace is included under `ide-workspace/`.

Original primary Git history is preserved: commit `b3d7f9e` (`Workspace starting point`) is the parent commit imported into `titan2`, and both the primary and IDE reachable histories are also attached to the history Release as Git bundles.

## What is in Releases

Large, runtime, database, build, upload, and auxiliary files are preserved as Release assets rather than Git objects. See `RELEASES_INDEX.md` for tags, asset names, sizes, SHA-256 checksums, and download URLs. See `ARCHIVE_MANIFEST.json` for the full per-file mapping.

- `titan2-state-2026-12-17` — persistent SQLite/Wrangler state
- `titan2-history-2026-12-17` — Git history bundles
- `titan2-build-2026-12-17` — build artifacts
- `titan2-uploads-2026-12-17` — uploaded user files (secret upload excluded)
- `titan2-auxiliary-2026-12-17` — auxiliary workspace files

## Counts

- Git-tracked files: 3501 (including these five archive documents)
- Release assets: 6
- Files inside Release archives: 422
- Excluded entries: 49 (representing 166795 files / 13.25 GiB)

## Required Documents

- `ARCHIVE_INDEX.md` — this overview
- `ARCHIVE_MANIFEST.json` — per-file manifest with sizes, hashes, destinations, Release tags/assets, and exclusions
- `RELEASES_INDEX.md` — Release tags, asset checksums, and download commands
- `RESTORE_GUIDE.md` — restoration steps, including secret names to restore
- `EXCLUDED_FILES.md` — exact exclusion paths and reasons

## Safety Notes

- No raw credentials, API keys, OAuth secrets, passwords, or authentication tokens were committed to Git or uploaded to Release assets.
- The legacy `/vercel/sandbox/backups` archive was left untouched and excluded because it contains raw credential files and duplicates content now preserved cleanly.
- Original project directories, databases, caches, and running services were not modified, reset, cleaned, or deleted.
