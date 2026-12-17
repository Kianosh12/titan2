# Storm watchdog: services per gateway mode

The watchdog (`bridge/watchdog/index.mjs`) supervises three things on the host that runs the bridge — the Wrangler Worker, the FreePi CLI in tmux, and the bridge — and answers `GET /v1/watchdog/{status,logs}` through the Worker for the Storm panel's Services tab.

- [What runs in each mode](#what-runs-in-each-mode)
- [Variables](#variables)
- [Check it](#check-it)
- [Troubleshooting](#troubleshooting)

## What runs in each mode

The service set comes from `selectServices(config)` and is fixed by the gateway the host talks to. Nothing is registered twice, and the order is always Worker → CLI → bridge.

| Mode | Selected when | Supervised services |
| --- | --- | --- |
| `local` | No bridge URL, or the gateway is on loopback (`127.0.0.1`, `localhost`, `[::1]`), or `STORM_GATEWAY_MODE=local` | worker, cli, bridge |
| `remote` | The bridge URL is not loopback (the deployed gateway, `wss://…`), or `STORM_GATEWAY_MODE=remote` | bridge, plus cli when `STORM_SUPERVISE_CLI=1` |

Requirements follow the selection: in `local` mode the bridge requires a healthy Worker and a CLI restart pulls the bridge back; in `remote` mode the Worker is not a local service, so the bridge is probed and restarted on its own.

Every probe is HTTP, including the bridge probe, which fetches `<worker-origin>/v1/freepi/bridge/status`. `workerOrigin()` maps a WebSocket origin to its HTTP form (`ws://` → `http://`, `wss://` → `https://`) and treats a scheme-less `host:port` as `http://`.

## Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `STORM_WORKER_URL` | `http://127.0.0.1:8787` | Worker origin the watchdog probes. A path is dropped; a scheme-less `host:port` is read as `http://`. |
| `FREEPI_BRIDGE_URL` | Unset | Bridge WebSocket URL. Its origin selects the mode when `STORM_WORKER_URL` is unset, so the deployed gateway's `wss://…/v1/freepi/bridge` means `remote`. |
| `STORM_GATEWAY_MODE` | Derived, as in the table above | Forces `local` or `remote` regardless of the URLs. |
| `STORM_SUPERVISE_CLI` | Unset (CLI supervised in `local` mode only) | `1` supervises the tmux CLI in `remote` mode too. |

## Check it

From the repository root, the configuration tests cover both modes and the origin mapping:

```bash
cd freellmapi/bridge && node --test tests/watchdog-config.test.mjs
```

```
✔ an absent gateway config keeps the local dev shape
✔ a remote bridge URL selects remote mode: no local Worker, no CLI
✔ remote mode can still supervise the free-pi CLI when asked
✔ STORM_WORKER_URL wins over the bridge URL, and loopback stays local
ℹ pass 4
ℹ fail 0
```

The live service list for the current environment is what the panel shows; the same selection can be read from the watchdog without starting it:

```bash
cd freellmapi/bridge && node -e "import('./watchdog/index.mjs').then(async ({ selectServices }) => { const { defaultConfig } = await import('./watchdog/runtime.mjs'); const s = selectServices(defaultConfig()); console.log(s.services.map((x) => x.name).join(','), JSON.stringify(s.requires)); })"
```

```
worker,cli,bridge {"bridge":["worker"]}
```

## Troubleshooting

- **A 502 from the Storm panel's Services tab** means the Worker is up but the watchdog's status server is not reachable: check that the watchdog process is running on the host and that `STORM_WORKER_URL` points at the same Worker the panel reads.
- **The bridge restarts in a loop in `remote` mode** means its probe cannot read the Worker's status route. Confirm `FREEPI_BRIDGE_URL` starts with `wss://` and that `curl -s https://<gateway-host>/v1/freepi/bridge/status` answers JSON.
- **The CLI is not restarted after it dies in `remote` mode** is expected: it is supervised only when `STORM_SUPERVISE_CLI=1`.

See [02-updates-and-backup.md](02-updates-and-backup.md) for host maintenance, and [01-docker.md](01-docker.md) when the Worker runs in a container.
