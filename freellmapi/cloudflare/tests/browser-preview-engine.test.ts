/**
 * Stage 3 — the Browser Engine reaches a real preview without widening policy.
 *
 * The failure this pins: a mission pointed `browser_navigate` at
 * http://127.0.0.1:3000 (the app server) and the destination policy blocked it
 * as `blocked_destination`. The correct path is the bridge's own preview
 * server: preview-ops allocates a port from its list, and exactly those ports
 * are the loopback exception. No blanket loopback allow is added here — the
 * control cases below prove every other local port still fails closed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const WORKSPACE = mkdtempSync(path.join(tmpdir(), 'freepi-preview-'));
process.env.FREEPI_WORKSPACE_ROOT = WORKSPACE;

const { setModuleRunner } = await import('../src/tools/registry');
const { invokeEngine } = await import('../src/neuromesh/engines');
const { runModuleOp } = await import('../../bridge/module-ops.mjs');
const { browserOps } = await import('../../bridge/browser-ops.mjs');
const { previewOps } = await import('../../bridge/preview-ops.mjs');
const { isPreviewLoopbackOrigin } = await import('../src/tools/destination-policy.mjs');

setModuleRunner(async (engine, op, args) => {
  if (engine === 'browser') {
    const fn = (browserOps as Record<string, (a: Record<string, unknown>) => unknown>)[op];
    if (!fn) throw new Error(`unknown browser op '${op}'`);
    return fn(args ?? {});
  }
  return runModuleOp(engine, op, args);
});

const ctx = {
  mission_id: 'msn_preview',
  trace_id: 'trc_preview',
  agent_id: 'specialist-reviewer',
  workspace_prefix: 'mission-artifact',
};

const navigate = (url: string) =>
  invokeEngine({ engine: 'browser', capability: 'browser_navigate', arguments: { url } }, ctx as never);

let previewUrl = '';

beforeAll(async () => {
  mkdirSync(path.join(WORKSPACE, 'mission-artifact'), { recursive: true });
  writeFileSync(
    path.join(WORKSPACE, 'mission-artifact', 'index.html'),
    '<!doctype html><html><head><title>Mission artifact</title></head><body><h1>preview-ok</h1></body></html>',
  );
  await previewOps.dev_server_start({ cwd: 'mission-artifact' });
  for (let i = 0; i < 60; i += 1) {
    const snap = await previewOps.dev_server_status({ cwd: 'mission-artifact' });
    if (snap.state === 'ready' && snap.url) {
      previewUrl = snap.url;
      break;
    }
    if (snap.state === 'error') throw new Error(`preview failed: ${snap.error ?? 'unknown'}`);
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!previewUrl) throw new Error('preview did not become ready');
}, 40_000);

afterAll(async () => {
  try {
    await previewOps.dev_server_stop({ cwd: 'mission-artifact' });
  } catch {}
  rmSync(WORKSPACE, { recursive: true, force: true });
});

describe('Browser Engine — real preview origin, policy unchanged', () => {
  it('preview-ops allocates an origin inside the preview-port exception', () => {
    expect(previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+/);
    expect(isPreviewLoopbackOrigin(previewUrl)).toBe(true);
    expect(previewUrl).not.toContain(':3000');
  });

  it('browser_navigate opens the preview with no allowlist entry', async () => {
    const result = await navigate(previewUrl);
    expect(result.ok).toBe(true);
    const out = result.output as { title?: string; body_text?: string };
    expect(out.title).toBe('Mission artifact');
    expect(String(out.body_text)).toContain('preview-ok');
    expect(result.evidence.mission_id).toBe('msn_preview');
    expect(result.evidence.output_digest).toMatch(/^[0-9a-f]{64}$/);
  }, 30_000);

  it('a non-preview loopback port stays blocked (no blanket loopback allow)', async () => {
    const result = await navigate('http://127.0.0.1:3000/');
    expect(result.ok).toBe(false);
    expect(result.error_class).toBe('policy_blocked');
    expect(String(result.error)).toContain("blocked private/reserved address '127.0.0.1'");
  });

  it('metadata and private destinations stay blocked', async () => {
    const meta = await navigate('http://169.254.169.254/latest/meta-data/');
    expect(meta.ok).toBe(false);
    expect(meta.error_class).toBe('policy_blocked');
    const lan = await navigate('http://10.0.0.5/');
    expect(lan.ok).toBe(false);
    expect(lan.error_class).toBe('policy_blocked');
  });
});
