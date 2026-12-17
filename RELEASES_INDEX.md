# TITAN2 Releases Index

Generated: 2026-12-17T09:03:34Z

Repository: https://github.com/Kianosh12/titan2 (PRIVATE). All assets below are Release assets, not Git objects. Download URLs require authenticated access to the private repository.

### TITAN2 Persistent State — 2026-12-17

- Tag: `titan2-state-2026-12-17`
- Description: SQLite databases and persistent Wrangler/Miniflare state snapshots from the TITAN2 workspace.
- Release page: https://github.com/Kianosh12/titan2/releases/tag/titan2-state-2026-12-17

| Asset | Size | SHA-256 | Members | URL |
|---|---:|---|---:|---|
| `persistent-state-2026-12-17.tar.gz` | 8594098 B (8.20 MiB) | `aa7e0e61cc34042b76d1c9b4fd9a8113755b3f6d471f73d060aab947c2b30368` | 142 | https://github.com/Kianosh12/titan2/releases/download/titan2-state-2026-12-17/persistent-state-2026-12-17.tar.gz |

### TITAN2 Git History Bundles — 2026-12-17

- Tag: `titan2-history-2026-12-17`
- Description: Reachable Git history bundles for the primary freellmapi workspace and the bridge IDE workspace.
- Release page: https://github.com/Kianosh12/titan2/releases/tag/titan2-history-2026-12-17

| Asset | Size | SHA-256 | Members | URL |
|---|---:|---|---:|---|
| `freellmapi-history.bundle` | 338 B (338 B) | `c51aa97abf339505e4d1d98ad72b233aa24f6bfbea2db4487950d0260787ab6b` | Git bundle | https://github.com/Kianosh12/titan2/releases/download/titan2-history-2026-12-17/freellmapi-history.bundle |
| `ide-workspace-history.bundle` | 875880 B (855.35 KiB) | `fb451d1826c183da965c54d74a881a222b8a7e32b34a6ed73e53e47a2a82a433` | Git bundle | https://github.com/Kianosh12/titan2/releases/download/titan2-history-2026-12-17/ide-workspace-history.bundle |

### TITAN2 Build Artifacts — 2026-12-17

- Tag: `titan2-build-2026-12-17`
- Description: Build outputs and TypeScript incremental build metadata excluded from Git.
- Release page: https://github.com/Kianosh12/titan2/releases/tag/titan2-build-2026-12-17

| Asset | Size | SHA-256 | Members | URL |
|---|---:|---|---:|---|
| `build-artifacts-2026-12-17.tar.gz` | 973753 B (950.93 KiB) | `ce5e2da5ffec05fbe43b460d372df95f70d8caae6811f8f9735a945b5eede135` | 53 | https://github.com/Kianosh12/titan2/releases/download/titan2-build-2026-12-17/build-artifacts-2026-12-17.tar.gz |

### TITAN2 Uploaded User Files — 2026-12-17

- Tag: `titan2-uploads-2026-12-17`
- Description: User-uploaded workspace files preserved outside Git, excluding the OAuth client secret upload.
- Release page: https://github.com/Kianosh12/titan2/releases/tag/titan2-uploads-2026-12-17

| Asset | Size | SHA-256 | Members | URL |
|---|---:|---|---:|---|
| `user-uploads-2026-12-17.tar.gz` | 6275378 B (5.98 MiB) | `42e5fcdc5d8e38c4284f1017685b6a25d4c3a2dd3bfc2847db8e7c27804bdd30` | 83 | https://github.com/Kianosh12/titan2/releases/download/titan2-uploads-2026-12-17/user-uploads-2026-12-17.tar.gz |

### TITAN2 Auxiliary Workspace — 2026-12-17

- Tag: `titan2-auxiliary-2026-12-17`
- Description: Auxiliary sandbox workspace files: tools, screenshots, root HTML/script files, Storm metadata, and safe FreePi preview metadata.
- Release page: https://github.com/Kianosh12/titan2/releases/tag/titan2-auxiliary-2026-12-17

| Asset | Size | SHA-256 | Members | URL |
|---|---:|---|---:|---|
| `auxiliary-workspace-2026-12-17.tar.gz` | 95517350 B (91.09 MiB) | `6652f0d66daf145b80be3b1dd47b5c134d0ec426b5caea162369ebddf7a3e9ce` | 144 | https://github.com/Kianosh12/titan2/releases/download/titan2-auxiliary-2026-12-17/auxiliary-workspace-2026-12-17.tar.gz |

## Verification Commands

With GitHub CLI authenticated for the account that owns the private repository:

```bash
gh release download titan2-state-2026-12-17 -R Kianosh12/titan2 -D titan2-assets
gh release download titan2-history-2026-12-17 -R Kianosh12/titan2 -D titan2-assets
gh release download titan2-build-2026-12-17 -R Kianosh12/titan2 -D titan2-assets
gh release download titan2-uploads-2026-12-17 -R Kianosh12/titan2 -D titan2-assets
gh release download titan2-auxiliary-2026-12-17 -R Kianosh12/titan2 -D titan2-assets
cd titan2-assets
sha256sum -c ../titan2-assets.sha256
```

The checksum list is also embedded in `ARCHIVE_MANIFEST.json`. Release assets are not public; a token or authenticated `gh` session is required.
