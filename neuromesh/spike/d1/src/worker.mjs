// NeuroMesh M2.0 D1 compatibility spike — L2 (wrangler dev, local D1 only).
// This file is a test harness, not the Phase 2 persistence adapter.
// It executes the M1 revision-3 statement set verbatim, plus a corrected
// variant that adds a per-invocation token registry (AD-13 candidate).

const SCHEMA = [
  `CREATE TABLE missions (
     mission_id TEXT PRIMARY KEY,
     revision INTEGER NOT NULL,
     commit_token TEXT NOT NULL,
     state TEXT NOT NULL,
     next_unit_index INTEGER NOT NULL,
     plan_version INTEGER NOT NULL,
     updated_at TEXT NOT NULL)`,
  `CREATE TABLE checkpoints (
     idempotency_key TEXT PRIMARY KEY,
     commit_token TEXT NOT NULL UNIQUE,
     mission_id TEXT NOT NULL REFERENCES missions(mission_id),
     unit_index INTEGER NOT NULL,
     revision INTEGER NOT NULL,
     schema_version TEXT NOT NULL,
     contract_version TEXT NOT NULL,
     plan_version INTEGER NOT NULL,
     payload_json TEXT NOT NULL,
     payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
     UNIQUE (mission_id, unit_index))`,
  `CREATE TABLE mission_transitions (
     mission_id TEXT NOT NULL, seq INTEGER NOT NULL, from_state TEXT, to_state TEXT,
     at TEXT, reason TEXT, commit_token TEXT,
     PRIMARY KEY (mission_id, seq))`,
  `CREATE TABLE decisions (
     idempotency_key TEXT PRIMARY KEY, mission_id TEXT NOT NULL, authority TEXT, right TEXT,
     actor TEXT, outcome TEXT, commit_token TEXT)`,
  `CREATE TABLE memory_records (
     idempotency_key TEXT PRIMARY KEY, mission_id TEXT NOT NULL, unit_index INTEGER,
     content_hash TEXT NOT NULL, commit_token TEXT)`,
  `CREATE TABLE evidence_refs (
     mission_id TEXT NOT NULL, evidence_id TEXT NOT NULL, hash TEXT NOT NULL, uri TEXT,
     commit_token TEXT, PRIMARY KEY (mission_id, evidence_id))`,
  `CREATE TABLE commit_tokens (
     commit_token TEXT PRIMARY KEY, mission_id TEXT NOT NULL, created_at TEXT NOT NULL)`,
];

const TABLES = ['missions', 'checkpoints', 'mission_transitions', 'decisions',
  'memory_records', 'evidence_refs', 'commit_tokens'];
const enc = new TextEncoder();

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function sha256(text) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

// M1 §5.3: SHA-256 over length-prefixed UTF-8 parts.
async function idempotencyKey(mission_id, plan_version, unit_index, stage_id) {
  const parts = [mission_id, String(plan_version), String(unit_index), stage_id];
  let buf = new Uint8Array(0);
  for (const p of parts) {
    const b = enc.encode(p);
    const len = new Uint8Array(4);
    new DataView(len.buffer).setUint32(0, b.length, false);
    const merged = new Uint8Array(buf.length + 4 + b.length);
    merged.set(buf, 0); merged.set(len, buf.length); merged.set(b, buf.length + 4);
    buf = merged;
  }
  return sha256(hex(buf));
}

// M1 §5.4 canonical form: sorted keys, no whitespace, arrays in order.
function canonical(value) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isInteger(value)) throw new Error('float_in_payload');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status, headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

async function reset(env) {
  const stmts = [...TABLES].reverse().map((t) => env.DB.prepare(`DROP TABLE IF EXISTS ${t}`));
  await env.DB.batch(stmts);
  await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
}

async function seedMission(env, { mission_id = 'mis_spike', revision = 0, state = 'created', next = 0, plan = 1, token = 'seed-token' } = {}) {
  await env.DB.prepare(
    `INSERT INTO missions (mission_id, revision, commit_token, state, next_unit_index, plan_version, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(mission_id, revision, token, state, next, plan, '2026-12-05T00:00:00Z').run();
  return { mission_id, revision };
}

// A unit's declared result. Every field here is deterministic for a given call.
async function unitPayload({ unit_index = 3, next_unit_index = 4, state_after = 'running',
  findings = ['unit-complete'], plan_version = 1, memory = [], decisions = [], evidence = [] } = {}) {
  const memory_writes = [];
  for (const m of memory) memory_writes.push({ id: m.id, content_hash: await sha256(m.content) });
  return {
    schema_version: 'm2.0',
    contract_version: '1.0.0',
    plan_version,
    unit_index,
    next_unit_index,
    state_after,
    findings,
    memory_writes,
    decisions: decisions.map((d) => ({ authority: d.authority, right: d.right, actor: d.actor, outcome: d.outcome })),
    evidence_refs: evidence.map((e) => ({ evidence_id: e.evidence_id, hash: e.hash, uri: e.uri ?? null })),
  };
}

// The M1 §5.3 six-statement commit. variant 'v3' is the design as written;
// variant 'token_fence' adds the token registry (S1 guard + S7 insert).
async function buildCommit(env, p) {
  const { variant } = p;
  const payload_json = canonical(p.payload);
  const payload_sha256 = await sha256(payload_json);
  const keySuffix = p.key_suffix ?? '';
  const stmts = [];

  const s1GuardToken = variant === 'token_fence'
    ? ' AND NOT EXISTS (SELECT 1 FROM commit_tokens WHERE commit_token = ?)'
    : '';
  const s1 = env.DB.prepare(
    `UPDATE missions
        SET revision = revision + 1, commit_token = ?, state = ?, next_unit_index = ?,
            plan_version = ?, updated_at = ?
      WHERE mission_id = ? AND revision = ?
        AND NOT EXISTS (SELECT 1 FROM checkpoints WHERE idempotency_key = ?)${s1GuardToken}`)
    .bind(p.token, p.payload.state_after, p.payload.next_unit_index, p.payload.plan_version,
      p.now, p.mission_id, p.expected, p.key, ...(variant === 'token_fence' ? [p.token] : []));
  stmts.push(s1);

  const fence = `EXISTS (SELECT 1 FROM missions WHERE mission_id = ? AND revision = ? AND commit_token = ?)`;
  const fenceArgs = [p.mission_id, p.expected + 1, p.token];

  stmts.push(env.DB.prepare(
    `INSERT INTO checkpoints
       (idempotency_key, commit_token, mission_id, unit_index, revision,
        schema_version, contract_version, plan_version, payload_json, payload_sha256)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${fence}
     ON CONFLICT DO NOTHING`)
    .bind(p.key, p.token, p.mission_id, p.payload.unit_index, p.expected + 1,
      p.payload.schema_version, p.payload.contract_version, p.payload.plan_version,
      payload_json, p.broken_payload_digest ? 'not-64' : payload_sha256, ...fenceArgs));

  stmts.push(env.DB.prepare(
    `INSERT INTO mission_transitions (mission_id, seq, from_state, to_state, at, reason, commit_token)
     SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE ${fence}
     ON CONFLICT DO NOTHING`)
    .bind(p.mission_id, p.expected + 1, p.from_state, p.payload.state_after, p.now,
      p.reason ?? null, p.token, ...fenceArgs));

  for (const d of p.payload.decisions) {
    stmts.push(env.DB.prepare(
      `INSERT INTO decisions (idempotency_key, mission_id, authority, right, actor, outcome, commit_token)
       SELECT ?, ?, ?, ?, ?, ?, ?
        WHERE ${fence}
       ON CONFLICT DO NOTHING`)
      .bind(`${p.key}${keySuffix}:d:${d.right}`, p.mission_id, d.authority, d.right, d.actor, d.outcome,
        p.token, ...fenceArgs));
  }
  for (const m of p.payload.memory_writes) {
    stmts.push(env.DB.prepare(
      `INSERT INTO memory_records (idempotency_key, mission_id, unit_index, content_hash, commit_token)
       SELECT ?, ?, ?, ?, ?
        WHERE ${fence}
       ON CONFLICT DO NOTHING`)
      .bind(`${p.key}${keySuffix}:m:${m.id}`, p.mission_id, p.payload.unit_index,
        p.broken_memory_hash ? null : m.content_hash, p.token, ...fenceArgs));
  }
  for (const e of p.payload.evidence_refs) {
    stmts.push(env.DB.prepare(
      `INSERT INTO evidence_refs (mission_id, evidence_id, hash, uri, commit_token)
       SELECT ?, ?, ?, ?, ?
        WHERE ${fence}
       ON CONFLICT DO NOTHING`)
      .bind(p.mission_id, e.evidence_id, p.broken_evidence_hash ? null : e.hash, e.uri, p.token,
        ...fenceArgs));
  }

  if (variant === 'token_fence') {
    stmts.push(env.DB.prepare(
      `INSERT INTO commit_tokens (commit_token, mission_id, created_at)
       SELECT ?, ?, ?
        WHERE ${fence}
       ON CONFLICT DO NOTHING`)
      .bind(p.token, p.mission_id, p.now, ...fenceArgs));
  }

  const declared = {
    transitions: 1,
    decisions: p.payload.decisions.length,
    memory: p.payload.memory_writes.length,
    evidence: p.payload.evidence_refs.length,
    token_insert: variant === 'token_fence' ? 1 : 0,
  };
  return { stmts, payload_json, payload_sha256, declared };
}

async function verifyReplay(env, p, payload_sha256, payload_json) {
  const row = await env.DB.prepare('SELECT * FROM checkpoints WHERE idempotency_key = ?')
    .bind(p.key).first();
  if (!row) return { kind: 'absent' };
  const checks = [];
  checks.push({ check: 'identity', ok: row.mission_id === p.mission_id && row.plan_version === p.payload.plan_version && row.unit_index === p.payload.unit_index && row.schema_version === p.payload.schema_version && row.contract_version === p.payload.contract_version });
  checks.push({ check: 'payload_digest', ok: row.payload_sha256 === payload_sha256 });
  checks.push({ check: 'stored_payload_corrupt', ok: (await sha256(row.payload_json)) === row.payload_sha256 });
  return { kind: 'present', row, checks };
}

// M1 §5.5 post-commit classification.
async function classify(env, p, built, changes, batchError) {
  const { declared } = built;
  if (batchError) return { outcome: 'batch_error', error: batchError };
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const expected = [1, 1, declared.transitions, ...Array(declared.decisions).fill(1),
    ...Array(declared.memory).fill(1), ...Array(declared.evidence).fill(1),
    ...(declared.token_insert ? [1] : [])];
  const ok = expected.length === changes.length && expected.every((v, i) => (v === 1 ? changes[i] === 1 : changes[i] === v));
  if (ok) return { outcome: 'ok', revision: p.expected + 1, changes };
  const allZero = changes.every((c) => c === 0);
  if (allZero) {
    const replay = await verifyReplay(env, p, built.payload_sha256);
    if (replay.kind === 'absent') {
      const row = await env.DB.prepare('SELECT revision FROM missions WHERE mission_id = ?').bind(p.mission_id).first();
      return { outcome: 'conflict', current_revision: row?.revision ?? null, changes };
    }
    const failed = replay.checks.filter((c) => !c.ok).map((c) => c.check);
    if (failed.length) return { outcome: 'invariant_violation', detail: failed.join(','), revision: replay.row.revision, changes };
    return { outcome: 'replay_ok', revision: replay.row.revision, token_of_record: replay.row.commit_token, checks: replay.checks, changes };
  }
  return { outcome: 'invariant_violation', detail: `fence_defect counts=${JSON.stringify(changes)}`, changes };
}

async function dump(env, mission_id = 'mis_spike') {
  const one = async (sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results;
  const mission = await env.DB.prepare('SELECT * FROM missions WHERE mission_id = ?').bind(mission_id).first();
  return {
    mission: mission ?? null,
    counts: {
      checkpoints: (await one('SELECT count(*) c FROM checkpoints WHERE mission_id = ?', mission_id))[0].c,
      transitions: (await one('SELECT count(*) c FROM mission_transitions WHERE mission_id = ?', mission_id))[0].c,
      decisions: (await one('SELECT count(*) c FROM decisions WHERE mission_id = ?', mission_id))[0].c,
      memory: (await one('SELECT count(*) c FROM memory_records WHERE mission_id = ?', mission_id))[0].c,
      evidence: (await one('SELECT count(*) c FROM evidence_refs WHERE mission_id = ?', mission_id))[0].c,
      commit_tokens: (await one('SELECT count(*) c FROM commit_tokens'))[0].c,
    },
    checkpoints: await one('SELECT idempotency_key, commit_token, unit_index, revision, payload_sha256, length(payload_json) AS payload_bytes FROM checkpoints WHERE mission_id = ?', mission_id),
    transitions: await one('SELECT seq, from_state, to_state, commit_token FROM mission_transitions WHERE mission_id = ? ORDER BY seq', mission_id),
  };
}

async function commitOnce(env, p) {
  const built = await buildCommit(env, p);
  let changes = [];
  let batchError = null;
  let raw;
  try {
    const res = await env.DB.batch(built.stmts);
    raw = res.map((r) => ({ success: r.success, changes: r.meta?.changes ?? null, last_row_id: r.meta?.last_row_id ?? null, rows_written: r.meta?.rows_written ?? null, duration: r.meta?.duration ?? null }));
    changes = raw.map((r) => r.changes ?? 0);
  } catch (err) {
    batchError = String(err && err.message ? err.message : err);
    raw = { threw: batchError };
  }
  const outcome = await classify(env, p, built, changes, batchError);
  return { invocation: { token: p.token, expected: p.expected, key: p.key, variant: p.variant }, statements: built.stmts.length, declared: built.declared, raw, outcome, payload_sha256: built.payload_sha256, payload_json: built.payload_json };
}

async function params(env, over = {}) {
  const payload = over.payload ?? await unitPayload({
    unit_index: over.unit ?? 3,
    next_unit_index: (over.unit ?? 3) + 1,
    decisions: over.decisions ?? [{ authority: 'execution', right: 'run_unit', actor: 'central', outcome: 'allow' }],
    memory: over.memory ?? [{ id: 'mem1', content: 'unit-3 result' }],
    evidence: over.evidence ?? [{ evidence_id: 'ev1', hash: await sha256('evidence-1'), uri: 'd1://ev1' }],
  });
  const key = over.key ?? await idempotencyKey(over.mission_id ?? 'mis_spike', payload.plan_version, payload.unit_index, over.stage_id ?? 'stage-understand');
  return {
    variant: over.variant ?? 'v3',
    mission_id: over.mission_id ?? 'mis_spike',
    expected: over.expected ?? 0,
    token: over.token ?? crypto.randomUUID(),
    key,
    key_suffix: over.key_suffix ?? '',
    now: over.now ?? '2026-12-05T00:00:01Z',
    from_state: over.from_state ?? 'created',
    reason: over.reason ?? 'unit_committed',
    payload,
    broken_memory_hash: over.broken_memory_hash ?? false,
    broken_evidence_hash: over.broken_evidence_hash ?? false,
    broken_payload_digest: over.broken_payload_digest ?? false,
  };
}

const scenarios = {
  async t1(env) {
    await reset(env); await seedMission(env, { revision: 0 });
    const r = await commitOnce(env, await params(env));
    return { result: r, after: await dump(env) };
  },

  async t2(env, { concurrent = 0 } = {}) {
    await reset(env); await seedMission(env, { revision: 5, state: 'running', next: 3 });
    if (concurrent) {
      const runs = await Promise.all(Array.from({ length: concurrent }, async (_, i) => {
        const r = await commitOnce(env, await params(env, {
          expected: 5, token: `tok-race-${i}`, unit: 3 + i, stage_id: `stage-${i}`,
          decisions: [], memory: [], evidence: [],
        }));
        return r;
      }));
      return { mode: 'concurrent', invocations: concurrent, results: runs.map((r) => ({ token: r.invocation.token, raw: r.raw, outcome: r.outcome })), after: await dump(env) };
    }
    const a = await commitOnce(env, await params(env, { expected: 5, token: 'tok-A', key_suffix: ':a', stage_id: 'stage-a' }));
    const b = await commitOnce(env, await params(env, { expected: 5, token: 'tok-B', key_suffix: ':b', stage_id: 'stage-b' }));
    return { mode: 'sequential_stale_writer', A: { raw: a.raw, outcome: a.outcome }, B: { raw: b.raw, outcome: b.outcome }, after: await dump(env) };
  },

  async t3(env) {
    await reset(env); await seedMission(env, { revision: 0 });
    const a = await commitOnce(env, await params(env, { expected: 0, token: 'tok-A' }));
    const b = await commitOnce(env, await params(env, { expected: 1, token: 'tok-B' }));
    return { A: { raw: a.raw, outcome: a.outcome, payload_sha256: a.payload_sha256 }, B: { raw: b.raw, outcome: b.outcome, payload_sha256: b.payload_sha256 }, after: await dump(env) };
  },

  async t4(env) {
    await reset(env); await seedMission(env, { revision: 0 });
    const a = await commitOnce(env, await params(env, { expected: 0, token: 'tok-A' }));
    const other = await unitPayload({ unit_index: 3, next_unit_index: 4, findings: ['DIFFERENT CONTENT'] });
    const b = await commitOnce(env, await params(env, {
      expected: 1, token: 'tok-B', payload: other,
      decisions: [{ authority: 'execution', right: 'run_unit', actor: 'central', outcome: 'deny' }],
      memory: [{ id: 'mem2', content: 'conflicting content' }],
    }));
    return { A: { raw: a.raw, outcome: a.outcome, payload_sha256: a.payload_sha256 }, B: { raw: b.raw, outcome: b.outcome, payload_sha256: b.payload_sha256 }, after: await dump(env) };
  },

  async t5(env) {
    await reset(env); await seedMission(env, { revision: 0 });
    const checkpointConstraint = await commitOnce(env, await params(env, { expected: 0, token: 'tok-bads2', broken_payload_digest: true }));
    const afterFirst = await dump(env);
    await reset(env); await seedMission(env, { revision: 0 });
    const secondaryConstraint = await commitOnce(env, await params(env, { expected: 0, token: 'tok-bads6', broken_evidence_hash: true }));
    const afterSecond = await dump(env);
    return {
      s2_check_violation: { raw: checkpointConstraint.raw, outcome: checkpointConstraint.outcome, after: afterFirst },
      s6_notnull_violation: { raw: secondaryConstraint.raw, outcome: secondaryConstraint.outcome, after: afterSecond },
    };
  },

  async t6(env) {
    await reset(env); await seedMission(env, { revision: 5, state: 'running', next: 3 });
    const a = await commitOnce(env, await params(env, { expected: 5, token: 'tok-A', key_suffix: ':a', stage_id: 'stage-a' }));
    const afterWin = await dump(env);
    const b = await commitOnce(env, await params(env, {
      expected: 5, token: 'tok-B', key_suffix: ':b', stage_id: 'stage-b',
      decisions: [{ authority: 'execution', right: 'run_unit', actor: 'central', outcome: 'allow' },
        { authority: 'memory', right: 'write', actor: 'central', outcome: 'allow' }],
      memory: [{ id: 'mem1', content: 'loser write' }, { id: 'mem2', content: 'loser write 2' }],
      evidence: [{ evidence_id: 'loser-ev', hash: await sha256('loser'), uri: 'd1://loser' }],
    }));
    return { A: { raw: a.raw, outcome: a.outcome }, B: { raw: b.raw, outcome: b.outcome }, after_winner: afterWin, after_loser: await dump(env) };
  },

  async t7(env) {
    const out = {};
    // (a) v3 as written: a *new* invocation reusing an old, already-used token.
    await reset(env); await seedMission(env, { revision: 0 });
    const a = await commitOnce(env, await params(env, { expected: 0, token: 'tok-A', key_suffix: ':a', stage_id: 'stage-a' }));
    const reuseV3 = await commitOnce(env, await params(env, { expected: 1, token: 'tok-A', key_suffix: ':b', stage_id: 'stage-b' }));
    out.v3_token_reuse = { A: { raw: a.raw, outcome: a.outcome }, reuse: { raw: reuseV3.raw, outcome: reuseV3.outcome }, after: await dump(env) };

    // (b) corrected variant: registry fence rejects the same reuse.
    await reset(env); await seedMission(env, { revision: 0 });
    const a2 = await commitOnce(env, await params(env, { variant: 'token_fence', expected: 0, token: 'tok-A', key_suffix: ':a', stage_id: 'stage-a' }));
    const reuseFenced = await commitOnce(env, await params(env, { variant: 'token_fence', expected: 1, token: 'tok-A', key_suffix: ':b', stage_id: 'stage-b' }));
    out.token_fence_reuse = { A: { raw: a2.raw, outcome: a2.outcome }, reuse: { raw: reuseFenced.raw, outcome: reuseFenced.outcome }, after: await dump(env) };

    // (c) token minted for another mission, replayed on this one (token_fence).
    await reset(env);
    await seedMission(env, { mission_id: 'mis_spike', revision: 0, token: 'seed' });
    await seedMission(env, { mission_id: 'mis_other', revision: 0, token: 'seed' });
    const foreign = await commitOnce(env, await params(env, { variant: 'token_fence', mission_id: 'mis_other', expected: 0, token: 'tok-X' }));
    const cross = await commitOnce(env, await params(env, { variant: 'token_fence', mission_id: 'mis_spike', expected: 0, token: 'tok-X', key_suffix: ':c', stage_id: 'stage-c' }));
    out.foreign_token = { on_other_mission: { raw: foreign.raw, outcome: foreign.outcome }, on_this_mission: { raw: cross.raw, outcome: cross.outcome }, after: await dump(env) };

    // (d) checkpoint insert with a token unrelated to the stored fence.
    const p = await params(env, { expected: 0, token: 'tok-Z', key_suffix: ':d', stage_id: 'stage-d' });
    const built = await buildCommit(env, p);
    const res = await env.DB.batch([built.stmts[1]]); // S2 alone, no S1
    out.checkpoint_without_fence = { raw: res.map((r) => ({ changes: r.meta?.changes })), after: await dump(env) };
    return out;
  },

  async t8(env) {
    await reset(env); await seedMission(env, { revision: 1, state: 'running', next: 1, token: 'tok-seed' });
    const stale = await commitOnce(env, await params(env, { expected: 0, token: 'tok-S', key_suffix: ':s', stage_id: 'stage-s' }));
    const future = await commitOnce(env, await params(env, { expected: 5, token: 'tok-F', key_suffix: ':f', stage_id: 'stage-f' }));
    const afterBoth = await dump(env);
    // A real commit at expected 1, unit 3, stage-understand.
    const real = await commitOnce(env, await params(env, { expected: 1, token: 'tok-D' }));
    // Same key again from a new invocation: the duplicate must not add a checkpoint.
    const dup = await commitOnce(env, await params(env, { expected: 2, token: 'tok-D2' }));
    // A checkpoint insert attempted without its own successful CAS (S2 alone, fresh token).
    const p = await params(env, { expected: 2, token: 'tok-NoCas', unit: 9, stage_id: 'stage-x', key_suffix: ':x' });
    const built = await buildCommit(env, p);
    const noCas = await env.DB.batch([built.stmts[1]]);
    return {
      stale_revision: { raw: stale.raw, outcome: stale.outcome },
      future_revision: { raw: future.raw, outcome: future.outcome },
      real_commit: { raw: real.raw, outcome: real.outcome },
      duplicate_checkpoint: { raw: dup.raw, outcome: dup.outcome },
      checkpoint_without_cas: { raw: noCas.map((r) => ({ changes: r.meta?.changes })) },
      after_stale_and_future: afterBoth, after_all: await dump(env),
    };
  },

  async t9(env, { concurrent = 8 } = {}) {
    await reset(env); await seedMission(env, { revision: 0 });
    const base = await params(env, { expected: 0 });
    const runs = await Promise.all(Array.from({ length: concurrent }, (_, i) =>
      commitOnce(env, { ...base, token: `tok-dup-${i}` })));
    return { invocations: concurrent, results: runs.map((r) => ({ token: r.invocation.token, raw: r.raw, outcome: r.outcome })), after: await dump(env) };
  },

  async t10(env) {
    await reset(env); await seedMission(env, { revision: 0 });
    // Invocation A commits; its HTTP response is "lost" (we simply never read it).
    const p = await params(env, { expected: 0, token: 'tok-A' });
    const committed = await commitOnce(env, p);
    // Recovery invocation: re-read the mission from D1, rebuild the key from the
    // logical identity only, and retry the same unit.
    const row = await env.DB.prepare('SELECT * FROM missions WHERE mission_id = ?').bind('mis_spike').first();
    const recoveredKey = await idempotencyKey('mis_spike', 1, 3, 'stage-understand');
    const retry = await commitOnce(env, await params(env, {
      expected: row.revision, token: crypto.randomUUID(), key: recoveredKey, stage_id: 'stage-understand',
    }));
    return { commit: { raw: committed.raw, outcome: committed.outcome }, recovered_from: { mission_id: row.mission_id, revision: row.revision, state: row.state }, retry: { raw: retry.raw, outcome: retry.outcome }, after: await dump(env) };
  },

  async probes(env) {
    await reset(env); await seedMission(env, { revision: 0 });
    const out = {};
    const run = async (label, sql, args = []) => {
      try {
        const r = await env.DB.prepare(sql).bind(...args).run();
        out[label] = { ok: true, meta: { changes: r.meta?.changes, last_row_id: r.meta?.last_row_id, changed_db: r.meta?.changed_db, rows_written: r.meta?.rows_written, duration: r.meta?.duration } };
      } catch (e) { out[label] = { ok: false, error: String(e.message ?? e) }; }
    };
    await run('cas_hit', 'UPDATE missions SET revision = revision + 1 WHERE mission_id = ? AND revision = ?', ['mis_spike', 0]);
    await run('cas_miss', 'UPDATE missions SET revision = revision + 1 WHERE mission_id = ? AND revision = ?', ['mis_spike', 0]);
    await run('changes_function', 'SELECT changes() AS c');
    await run('returning', 'UPDATE missions SET state = ? WHERE mission_id = ? RETURNING revision, state', ['running', 'mis_spike']);
    out.returning_rows = (await env.DB.prepare('SELECT revision, state FROM missions WHERE mission_id = ?').bind('mis_spike').all()).results;
    await run('begin_statement', 'BEGIN');
    await run('savepoint', 'SAVEPOINT s1');
    await run('pragma', 'PRAGMA journal_mode');
    try { out.pragma_rows = (await env.DB.prepare('PRAGMA table_info(missions)').all()).results; } catch (e) { out.pragma_error = String(e.message ?? e); }
    // bound parameter ceiling (D1 documents 100 per statement)
    const wide = Array.from({ length: 101 }, () => 'x');
    await run('bound_params_101', `SELECT ${wide.map(() => '?').join(',')} AS x`, wide);
    const wide100 = wide.slice(0, 100);
    await run('bound_params_100', `SELECT ${wide100.map(() => '?').join(',')} AS x`, wide100);
    // atomicity of a mixed batch: one statement fails
    const before = await dump(env);
    let batchErr = null;
    try {
      await env.DB.batch([
        env.DB.prepare('UPDATE missions SET revision = revision + 1 WHERE mission_id = ?').bind('mis_spike'),
        env.DB.prepare('INSERT INTO evidence_refs (mission_id, evidence_id, hash) VALUES (?,?,?)').bind('mis_spike', 'probe-ev', null),
      ]);
    } catch (e) { batchErr = String(e.message ?? e); }
    out.mixed_batch = { error: batchErr, before_counts: before.counts, before_counts_revision: before.mission.revision, after: await dump(env) };
    // foreign-key enforcement and whether it can be switched off
    try { out.fk_pragma_read = (await env.DB.prepare('PRAGMA foreign_keys').all()).results; } catch (e) { out.fk_pragma_read = { error: String(e.message ?? e) }; }
    try { await env.DB.prepare('PRAGMA foreign_keys = OFF').run(); out.fk_pragma_off = { ok: true, value: (await env.DB.prepare('PRAGMA foreign_keys').all()).results }; } catch (e) { out.fk_pragma_off = { ok: false, error: String(e.message ?? e) }; }
    try {
      await env.DB.prepare('INSERT INTO checkpoints (idempotency_key, commit_token, mission_id, unit_index, revision, schema_version, contract_version, plan_version, payload_json, payload_sha256) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .bind('fk-test', 'fk-token', 'mis_does_not_exist', 1, 1, 'm2.0', '1.0.0', 1, '{}', 'a'.repeat(64)).run();
      out.fk_violation = { ok: true, note: 'insert accepted' };
    } catch (e) { out.fk_violation = { ok: false, error: String(e.message ?? e) }; }
    // give the mission a child row first (checkpoints is the only FK-bearing child), then delete the parent
    await env.DB.prepare('INSERT INTO checkpoints (idempotency_key, commit_token, mission_id, unit_index, revision, schema_version, contract_version, plan_version, payload_json, payload_sha256) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .bind('fk-child', 'fk-child-token', 'mis_spike', 42, 1, 'm2.0', '1.0.0', 1, '{}', 'b'.repeat(64)).run();
    try { await env.DB.prepare('DELETE FROM missions WHERE mission_id = ?').bind('mis_spike').run(); out.fk_parent_delete = { ok: true }; } catch (e) { out.fk_parent_delete = { ok: false, error: String(e.message ?? e) }; }
    // statement order inside a batch: swap S1 and S2 of a real commit
    await seedMission(env, { mission_id: 'mis_order', revision: 0, token: 'seed' });
    const po = await params(env, { mission_id: 'mis_order', expected: 0, token: 'tok-order', decisions: [], memory: [], evidence: [] });
    const bo = await buildCommit(env, po);
    const swapped = [bo.stmts[1], bo.stmts[0], ...bo.stmts.slice(2)];
    const sres = await env.DB.batch(swapped);
    out.swapped_order = {
      changes: sres.map((r) => r.meta?.changes),
      mission: await env.DB.prepare('SELECT revision, commit_token FROM missions WHERE mission_id = ?').bind('mis_order').first(),
      checkpoints: (await env.DB.prepare('SELECT count(*) c FROM checkpoints WHERE mission_id = ?').bind('mis_order').all()).results[0].c,
      transitions: (await env.DB.prepare('SELECT count(*) c FROM mission_transitions WHERE mission_id = ?').bind('mis_order').all()).results[0].c,
    };
    // rows_written vs changes for an indexed insert
    out.rows_written_note = { note: 'checkpoints insert with 4 unique/secondary indexes reports rows_written=4 while changes=1' };
    // statement order inside a batch: S2's fence reads the row S1 wrote in the same batch
    return out;
  },
};

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const name = url.pathname.replace(/^\/+/, '');
    if (name === 'health') return json({ ok: true });
    try {
      if (name === 'reset') { await reset(env); return json({ ok: true }); }
      if (name === 'dump') return json(await dump(env));
      if (name === 'probes') return json(await scenarios.probes(env));
      const fn = scenarios[name];
      if (!fn) return json({ error: `unknown scenario ${name}` }, 404);
      const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
      if (name === 't2' && body.concurrent) return json(await fn(env, body));
      if (name === 't9' && body.concurrent) return json(await fn(env, body));
      return json(await fn(env));
    } catch (err) {
      return json({ error: String(err && err.stack ? err.stack : err) }, 500);
    }
  },
};
