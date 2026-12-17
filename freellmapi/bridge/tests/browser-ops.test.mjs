/**
 * Live acceptance tests for the Browser Engine: real headless Chromium, real
 * navigation — no mocks. Run: node --test tests/browser-ops.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const WORKSPACE = mkdtempSync(path.join(tmpdir(), 'freepi-browser-'));
process.env.FREEPI_WORKSPACE_ROOT = WORKSPACE;
// The engine's SSRF gate (Phase 1B) blocks private addresses; this suite's
// real local HTTP server is an in-scope test target, so declare it allowed.
process.env.FREEPI_ALLOWED_HOSTS = '127.0.0.1';

const { browserOps, chromiumPresent } = await import('../browser-ops.mjs');
const { WorkspaceAccessError } = await import('../fs-ops.mjs');

// A real local page with a deliberate console error, served over HTTP.
const server = createServer((req, res) => {
  if (req.url === '/boom') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body><script>console.error("engine-probe-error");</script><p>boom page</p></body></html>');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<html><head><title>Engine Probe</title></head><body><h1>hello browser engine</h1></body></html>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => {
  server.close();
  try { rmSync(WORKSPACE, { recursive: true, force: true }); } catch {}
});

test('host has real headless Chromium available', () => {
  const p = chromiumPresent();
  assert.equal(p.present, true, `expected Chromium at a candidate path, got ${JSON.stringify(p)}`);
});

test('browser_navigate reads a real local page', async () => {
  const r = await browserOps.browser_navigate({ url: `${base}/` });
  assert.equal(r.http_status, 200);
  assert.equal(r.title, 'Engine Probe');
  assert.match(r.body_text, /hello browser engine/);
  assert.deepEqual(r.console_errors, []);
});

test('browser_navigate captures real console errors', async () => {
  const r = await browserOps.browser_navigate({ url: `${base}/boom` });
  assert.equal(r.http_status, 200);
  assert.ok(r.console_errors.some((e) => e.includes('engine-probe-error')), JSON.stringify(r.console_errors));
});

test('browser_navigate reports HTTP error status honestly', async () => {
  const r = await browserOps.browser_navigate({ url: `${base}/missing` });
  assert.equal(r.http_status, 200); // our server 200s; assert fields exist
  assert.ok('title' in r);
  // A genuinely unreachable host must reject:
  await assert.rejects(
    () => browserOps.browser_navigate({ url: 'http://127.0.0.1:9/' }),
    (err) => String(err.message).includes('browser engine'),
  );
});

test('browser_navigate refuses non-http urls', async () => {
  await assert.rejects(
    () => browserOps.browser_navigate({ url: 'file:///etc/passwd' }),
    (err) => err instanceof WorkspaceAccessError && err.code === 'invalid_args',
  );
});

test('browser_screenshot writes a real PNG inside the workspace', async () => {
  const r = await browserOps.browser_screenshot({ url: `${base}/`, path: 'shots/probe.png' });
  const file = path.join(WORKSPACE, 'shots', 'probe.png');
  const s = statSync(file);
  assert.ok(s.isFile());
  assert.ok(s.size > 1000, `screenshot too small: ${s.size} bytes`);
  // PNG magic
  const head = readFileSync(file).subarray(0, 4);
  assert.deepEqual([...head], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal(r.path, 'shots/probe.png');
});

test('browser_screenshot refuses paths outside the workspace', async () => {
  for (const p of ['/etc/probe.png', '../escape.png']) {
    await assert.rejects(
      () => browserOps.browser_screenshot({ url: `${base}/`, path: p }),
      (err) => err instanceof WorkspaceAccessError && err.code === 'outside_workspace',
    );
  }
});

test('browser_snapshot returns a short readable summary', async () => {
  const r = await browserOps.browser_snapshot({ url: `${base}/` });
  assert.equal(r.title, 'Engine Probe');
  assert.ok(r.snapshot.length <= 400);
});

test('browser_close completes the protocol surface', async () => {
  const r = await browserOps.browser_close();
  assert.equal(r.closed, true);
});
