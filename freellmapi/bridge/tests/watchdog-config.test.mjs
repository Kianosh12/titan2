import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultConfig, isLoopbackUrl, workerOrigin } from '../watchdog/runtime.mjs';

test('an absent gateway config keeps the local dev shape', () => {
  const config = defaultConfig({});
  assert.equal(config.gatewayMode, 'local');
  assert.equal(config.workerUrl, 'http://127.0.0.1:8787');
  assert.equal(config.superviseWorker, true);
  assert.equal(config.superviseCli, true);
  assert.match(config.bridgeEnvFile, /cloudflare[\\/]\.dev\.vars$/);
});

test('a remote bridge URL selects remote mode: no local Worker, no CLI', () => {
  const config = defaultConfig({
    FREEPI_BRIDGE_URL: 'wss://storm.example.workers.dev/v1/freepi/bridge',
    FREEPI_BRIDGE_TOKEN: 'not-a-real-token',
  });
  assert.equal(config.gatewayMode, 'remote');
  assert.equal(config.workerUrl, 'https://storm.example.workers.dev');
  assert.equal(config.superviseWorker, false);
  assert.equal(config.superviseCli, false);
  assert.match(config.bridgeEnvFile, /\.storm[\\/]runtime[\\/]bridge\.env$/);
});

test('remote mode can still supervise the free-pi CLI when asked', () => {
  const config = defaultConfig({
    FREEPI_BRIDGE_URL: 'wss://storm.example.workers.dev/v1/freepi/bridge',
    STORM_SUPERVISE_CLI: '1',
  });
  assert.equal(config.superviseCli, true);
  assert.equal(config.superviseWorker, false);
});

test('STORM_WORKER_URL wins over the bridge URL, and loopback stays local', () => {
  assert.equal(
    workerOrigin({ STORM_WORKER_URL: 'https://other.example', FREEPI_BRIDGE_URL: 'wss://x.example/v1/freepi/bridge' }),
    'https://other.example',
  );
  assert.equal(defaultConfig({ STORM_WORKER_URL: 'http://localhost:8787' }).gatewayMode, 'local');
  assert.equal(defaultConfig({ STORM_WORKER_URL: '[::1]:8787' }).gatewayMode, 'local');
  assert.equal(isLoopbackUrl('https://127.0.0.1:8787'), true);
  assert.equal(isLoopbackUrl('https://storm.example.workers.dev'), false);
  assert.equal(isLoopbackUrl('not a url'), false);
});
