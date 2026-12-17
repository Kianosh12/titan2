import test from 'node:test';
import assert from 'node:assert/strict';
import { backoffDelay, createWatchdog, DEFAULT_POLICY } from '../watchdog/core.mjs';
import { parseEnvFile } from '../watchdog/runtime.mjs';
import { createRedactor } from '../watchdog/util.mjs';

const SERVICES = [
  { name: 'worker', label: 'Worker' },
  { name: 'cli', label: 'FreePi CLI' },
  { name: 'bridge', label: 'Bridge' },
];

function harness({ healthy = {}, recoverImpl = {}, policy = {}, requires, dependents } = {}) {
  const health = { worker: true, cli: true, bridge: true, ...healthy };
  const calls = { worker: 0, cli: 0, bridge: 0 };
  const recovered = { worker: 0, cli: 0, bridge: 0 };
  const logs = [];
  let now = 1_000;
  const recover = {};
  for (const name of Object.keys(calls)) {
    recover[name] = async () => {
      recovered[name] += 1;
      if (recoverImpl[name]) await recoverImpl[name]();
    };
  }
  const watchdog = createWatchdog({
    services: SERVICES,
    probes: Object.fromEntries(
      Object.keys(calls).map((name) => [
        name,
        async () => {
          calls[name] += 1;
          const value = health[name];
          const ok = typeof value === 'function' ? value() : value;
          return { ok: Boolean(ok), detail: ok ? `${name} ok` : `${name} down` };
        },
      ]),
    ),
    recover,
    requires,
    dependents,
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    policy: { readyTimeoutMs: 0, readyPollMs: 0, baseDelayMs: 1_000, maxDelayMs: 8_000, maxAttempts: 3, actionTimeoutMs: 60_000, ...policy },
    onLog: (entry) => logs.push(entry),
    workspaceRoot: '/tmp/freepi-workspace',
    host: 'test',
  });
  return {
    watchdog,
    calls,
    recovered,
    logs,
    health,
    advance(ms) {
      now += ms;
    },
    service(name) {
      return watchdog.snapshot().services.find((s) => s.name === name);
    },
  };
}

test('healthy services are never restarted', async () => {
  const h = harness();
  const snapshot = await h.watchdog.step();
  assert.deepEqual(h.recovered, { worker: 0, cli: 0, bridge: 0 });
  assert.deepEqual(snapshot.services.map((s) => s.status), ['ready', 'ready', 'ready']);
  assert.equal(snapshot.log.filter((e) => e.event === 'restart').length, 0);
});

test('a dead worker is restarted and only becomes ready after the probe passes', async () => {
  const h = harness({
    healthy: { worker: false },
    recoverImpl: {
      worker: async () => {
        h.health.worker = true;
      },
    },
  });
  const snapshot = await h.watchdog.step();
  const worker = snapshot.services.find((s) => s.name === 'worker');
  assert.equal(h.recovered.worker, 1);
  assert.equal(worker.status, 'ready');
  assert.equal(worker.restarts, 1);
  assert.ok(worker.last_restart_at);
  assert.ok(snapshot.log.some((e) => e.service === 'worker' && e.event === 'restart'));
  assert.ok(snapshot.log.some((e) => e.service === 'worker' && e.event === 'ready'));
});

test('a recovery that does not fix the service stays restarting, never ready', async () => {
  const h = harness({ healthy: { worker: false } });
  let snapshot = await h.watchdog.step();
  let worker = snapshot.services.find((s) => s.name === 'worker');
  assert.equal(worker.status, 'restarting');
  assert.equal(worker.restarts, 1);
  assert.equal(worker.ok, false);
  h.advance(999);
  snapshot = await h.watchdog.step();
  worker = snapshot.services.find((s) => s.name === 'worker');
  assert.equal(h.recovered.worker, 1, 'no retry before the backoff delay');
  h.advance(1);
  snapshot = await h.watchdog.step();
  worker = snapshot.services.find((s) => s.name === 'worker');
  assert.equal(h.recovered.worker, 2, 'retry after the backoff delay');
  assert.equal(worker.status, 'restarting');
});

test('exponential backoff grows, is capped, and stops after max consecutive attempts', async () => {
  assert.equal(backoffDelay(1, { baseDelayMs: 1_000, maxDelayMs: 8_000 }), 1_000);
  assert.equal(backoffDelay(2, { baseDelayMs: 1_000, maxDelayMs: 8_000 }), 2_000);
  assert.equal(backoffDelay(3, { baseDelayMs: 1_000, maxDelayMs: 8_000 }), 4_000);
  assert.equal(backoffDelay(9, { baseDelayMs: 1_000, maxDelayMs: 8_000 }), 8_000);

  const h = harness({ healthy: { worker: false }, policy: { maxAttempts: 3 } });
  await h.watchdog.step();
  h.advance(1_000);
  await h.watchdog.step();
  h.advance(2_000);
  await h.watchdog.step();
  h.advance(60_000);
  const snapshot = await h.watchdog.step();
  const worker = snapshot.services.find((s) => s.name === 'worker');
  assert.equal(h.recovered.worker, 3, 'stops at maxAttempts');
  assert.equal(worker.status, 'failed');
  assert.ok(snapshot.log.some((e) => e.service === 'worker' && e.event === 'give_up'));
  assert.match(worker.last_error, /worker down/);
});

test('one failing service never stops the others from being healthy', async () => {
  const h = harness({ healthy: { worker: false } });
  const snapshot = await h.watchdog.step();
  const byName = Object.fromEntries(snapshot.services.map((s) => [s.name, s]));
  assert.equal(byName.worker.status, 'restarting');
  assert.equal(byName.cli.status, 'ready');
  assert.equal(byName.bridge.status, 'ready');
  assert.equal(h.recovered.cli, 0);
  assert.equal(h.recovered.bridge, 0);
});

test('a failing recovery action is isolated and logged with its reason', async () => {
  const h = harness({
    healthy: { cli: false },
    recoverImpl: {
      cli: async () => {
        throw new Error('tmux: no server running');
      },
    },
  });
  const snapshot = await h.watchdog.step();
  const byName = Object.fromEntries(snapshot.services.map((s) => [s.name, s]));
  assert.equal(byName.cli.status, 'restarting');
  assert.match(byName.cli.last_error, /no server running/);
  assert.equal(byName.worker.status, 'ready');
  assert.equal(byName.bridge.status, 'ready');
  assert.ok(
    snapshot.log.some((e) => e.service === 'cli' && e.event === 'restart' && /recovery failed/.test(e.message)),
  );
});

test('a dead bridge alone is reconnected without touching the worker or the CLI', async () => {
  const h = harness({ healthy: { bridge: false } });
  await h.watchdog.step();
  assert.equal(h.recovered.bridge, 1);
  assert.equal(h.recovered.worker, 0);
  assert.equal(h.recovered.cli, 0);
  assert.equal(h.service('worker').status, 'ready');
  assert.equal(h.service('cli').status, 'ready');
});

test('the bridge is not restarted while its requirement (worker) is down', async () => {
  const h = harness({ healthy: { worker: false, bridge: false }, requires: { bridge: ['worker'] } });
  const snapshot = await h.watchdog.step();
  const bridge = snapshot.services.find((s) => s.name === 'bridge');
  assert.equal(h.recovered.bridge, 0);
  assert.match(bridge.detail, /waiting for worker/);
});

test('CLI recovery leaves a healthy bridge untouched', async () => {
  let cliHealthy = false;
  const recovered = { cli: 0, bridge: 0 };
  const wd = createWatchdog({
    services: SERVICES,
    probes: {
      worker: async () => ({ ok: true }),
      cli: async () => ({ ok: cliHealthy, detail: cliHealthy ? 'cli up' : 'session gone' }),
      bridge: async () => ({ ok: true, detail: 'connected' }),
    },
    recover: {
      worker: async () => {},
      cli: async () => {
        recovered.cli += 1;
        cliHealthy = true;
      },
      bridge: async () => {
        recovered.bridge += 1;
      },
    },
    dependents: { cli: ['bridge'] },
    now: () => 1_000,
    sleep: async () => {},
    policy: { readyTimeoutMs: 0, readyPollMs: 0, maxAttempts: 3 },
  });
  const snapshot = await wd.step();
  const byName = Object.fromEntries(snapshot.services.map((s) => [s.name, s]));
  assert.equal(recovered.cli, 1);
  assert.equal(recovered.bridge, 0, 'a healthy bridge must not be restarted');
  assert.equal(byName.cli.status, 'ready');
  assert.equal(byName.bridge.status, 'ready');
});

test('CLI restart pulls the bridge back when the bridge is down', async () => {
  let cliHealthy = false;
  let bridgeHealthy = false;
  const recovered = { cli: 0, bridge: 0 };
  const wd = createWatchdog({
    services: SERVICES,
    probes: {
      worker: async () => ({ ok: true }),
      cli: async () => ({ ok: cliHealthy, detail: cliHealthy ? 'cli up' : 'session gone' }),
      bridge: async () => ({ ok: bridgeHealthy, detail: bridgeHealthy ? 'connected' : 'not connected' }),
    },
    recover: {
      worker: async () => {},
      cli: async () => {
        recovered.cli += 1;
        cliHealthy = true;
      },
      bridge: async () => {
        recovered.bridge += 1;
        bridgeHealthy = true;
      },
    },
    dependents: { cli: ['bridge'] },
    requires: { bridge: ['worker'] },
    now: () => 1_000,
    sleep: async () => {},
    policy: { readyTimeoutMs: 0, readyPollMs: 0, maxAttempts: 3 },
  });
  const snapshot = await wd.step();
  const byName = Object.fromEntries(snapshot.services.map((s) => [s.name, s]));
  assert.equal(recovered.cli, 1);
  assert.equal(recovered.bridge, 1);
  assert.equal(byName.cli.status, 'ready');
  assert.equal(byName.bridge.status, 'ready');
  assert.equal(byName.worker.restarts, 0);
});

test('health probes see no secrets in the snapshot', async () => {
  const redact = createRedactor(['super-secret-token-value']);
  const wd = createWatchdog({
    services: [{ name: 'worker', label: 'Worker' }],
    probes: { worker: async () => ({ ok: false, detail: 'failed for super-secret-token-value' }) },
    recover: {
      worker: async () => {
        throw new Error('Authorization: Bearer abcdefghijklmnop');
      },
    },
    redact,
    now: () => 1_000,
    sleep: async () => {},
    policy: { readyTimeoutMs: 0, maxAttempts: 1 },
  });
  const snapshot = await wd.step();
  const text = JSON.stringify(snapshot);
  assert.equal(text.includes('super-secret-token-value'), false);
  assert.equal(text.includes('abcdefghijklmnop'), false);
});

test('env file parsing keeps values out of the parsed keys', () => {
  const parsed = parseEnvFile('export FREEPI_BRIDGE_TOKEN="abc"\n# comment\nFREEPI_WORKSPACE_ROOT=/tmp/freepi-workspace\n');
  assert.deepEqual(parsed, { FREEPI_BRIDGE_TOKEN: 'abc', FREEPI_WORKSPACE_ROOT: '/tmp/freepi-workspace' });
});

test('default policy checks every 15 seconds', () => {
  assert.equal(DEFAULT_POLICY.intervalMs, 15_000);
});
