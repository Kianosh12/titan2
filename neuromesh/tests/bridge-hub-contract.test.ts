/**
 * bridge-hub contract guard (decision A).
 *
 * Decision A keeps the current bridge-hub content and withdraws the unproven
 * "per-request isolate" claim. These assertions pin the contract the file
 * really implements, so the withdrawn claim cannot creep back in and the
 * documented inflight/cancellation behaviour stays true.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGovernance } from '../tools/governance-loader.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const source = readFileSync(join(root, 'freellmapi/cloudflare/src/bridge-hub.ts'), 'utf8');
const contractDoc = readFileSync(join(root, 'neuromesh/docs/bridge-hub-inflight-contract.md'), 'utf8');
const { governance } = loadGovernance();

describe('bridge-hub content pin (decision A)', () => {
  it('keeps the certified content at the hash governance pins', () => {
    const certified = createHash('sha256').update(source).digest('hex');
    expect(certified).toBe(governance.immutable_originals['freellmapi/cloudflare/src/bridge-hub.ts']);
    expect(contractDoc).toContain(certified);
  });

  it('does not claim per-request isolation anywhere in the file', () => {
    expect(source).not.toMatch(/\bisolate\b/i);
    expect(contractDoc).toMatch(/not a property\s+of this file|no per-request isolation/i);
  });
});

describe('inflight and cancellation contract', () => {
  it('implements the inflight and query_inflight frames it documents', () => {
    expect(source).toMatch(/type: 'query_inflight'/);
    expect(source).toMatch(/msg\.type === 'inflight'/);
    expect(source).toMatch(/msg\.inflight/);
    expect(source).toMatch(/Number\(msg\.queued\)/);
  });

  it('cancels with the cancel frame, never an abort frame', () => {
    expect(source).toMatch(/type: 'cancel'/);
    expect(source).not.toMatch(/type: 'abort'/);
    expect(contractDoc).toMatch(/`cancel`/);
    expect(contractDoc).not.toMatch(/`abort`/);
  });

  it('reports released only when the bridge count reaches zero, and -1 when unreadable', () => {
    expect(source).toMatch(/released: inflight === 0/);
    expect(source).toMatch(/typeof v\?\.inflight === 'number' \? v\.inflight : -1/);
    expect(contractDoc).toMatch(/`-1`\s+means "unreadable", never "idle"/);
  });

  it('bounds the cancel wait and the forward lifetime', () => {
    expect(source).toMatch(/Math\.min\(Math\.max\(Number\(body\?\.wait_ms\) \|\| 8_000, 0\), 30_000\)/);
    expect(source).toMatch(/Math\.min\(Math\.max\(Number\(body\?\.timeout_ms\) \|\| 240_000, 5_000\), 600_000\)/);
  });
});

describe('model forwarding (kept by decision A)', () => {
  it('validates a plain CLI model id and forwards it on the execute frame', () => {
    expect(source).toMatch(/\[A-Za-z0-9\._-\]\{0,63\}/);
    expect(source).toMatch(/must be a free-pi CLI model id/);
    expect(source).toMatch(/type: 'execute', id, prompt, model, deadline_ts/);
  });

  it('records the stale header comment instead of editing the file', () => {
    // The file still says model is "deliberately NOT forwarded"; the pin keeps it
    // byte-identical, so the contradiction is documented in the contract note.
    expect(source).toMatch(/deliberately NOT forwarded/);
    expect(contractDoc).toMatch(/deliberately NOT forwarded/);
    const retraction = governance.retractions[0] as { target: string };
    expect(retraction.target).toBe('bridge-hub-isolate-and-inflight');
  });
});
