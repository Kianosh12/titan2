#!/usr/bin/env node
// NeuroMesh M2.0 — L2 (wrangler dev + local D1) scenario runner.
// Boots the spike worker from neuromesh/spike/d1, runs T1..T10 plus the §6 SQL
// probes, asserts the acceptance criteria of the M2.0 brief, and prints the raw
// D1 responses next to every check. Exit code 1 if any assertion fails.
//
// Usage: node tests/d1-spike/run-d1-spike.mjs [--scenario t3] [--port 8790] [--json out.json]

import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const spikeDir = resolve(root, 'spike/d1');
const args = process.argv.slice(2);
const argOf = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const PORT = Number(argOf('--port', 8790));
const only = argOf('--scenario', null);
const jsonOut = argOf('--json', resolve(spikeDir, 'last-run.json'));
const fresh = !args.includes('--keep-state');

const base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, body) {
  const res = await fetch(base + '/' + path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

async function stopWorker(child) {
  if (!child) return;
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  for (let i = 0; i < 20; i++) { await sleep(200); if (child.exitCode !== null) break; }
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
}

const results = [];
function check(scenario, name, pass, detail) {
  results.push({ scenario, name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${scenario}  ${name}${pass ? '' : '  <<< ' + JSON.stringify(detail)}`);
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const counts = (after) => after.counts;

async function startWorker() {
  // refuse to test against a server this run did not start
  try {
    const h = await fetch(base + '/health', { signal: AbortSignal.timeout(1500) });
    if (h.ok) {
      console.error(`port ${PORT} is already serving a worker; stop it first (this runner must own the process)`);
      process.exit(2);
    }
  } catch {}
  if (fresh) {
    try { rmSync(resolve(spikeDir, '.wrangler/state'), { recursive: true, force: true }); } catch {}
  }
  const log = [];
  const child = spawn('wrangler', ['dev', '--port', String(PORT), '--ip', '127.0.0.1'], {
    cwd: spikeDir,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', BROWSER: 'none' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  child.stdout.on('data', (d) => log.push(String(d)));
  child.stderr.on('data', (d) => log.push(String(d)));
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    try { const h = await call('health'); if (h.body?.ok) return { child, log }; } catch {}
  }
  console.error('worker did not become ready:\n' + log.join(''));
  await stopWorker(child);
  process.exit(2);
}

function envInfo(log) {
  const text = log.join('');
  const m = text.match(/Your Worker has access[\s\S]{0,400}/);
  return { wrangler: m ? m[0].trim().split('\n').filter(Boolean) : [], raw_tail: text.split('\n').slice(-8) };
}

async function main() {
  const started = await startWorker();
  const t0 = Date.now();
  const run = async (name, body) => {
    const r = await call(name, body);
    if (r.status !== 200) { console.error(name, r.status, JSON.stringify(r.body)); process.exit(3); }
    return r.body;
  };
  const sc = (n) => (only ? only === n : true);

  // ---------- §6 SQL probes ----------
  if (sc('probes')) {
    const p = await run('probes');
    console.log('\n--- /probes raw ---\n' + JSON.stringify(p, null, 2) + '\n');
    check('probes', 'UPDATE ... WHERE revision = expected reports changes=1 on hit', p.cas_hit?.meta?.changes === 1, p.cas_hit);
    check('probes', 'same UPDATE on a stale revision reports changes=0', p.cas_miss?.meta?.changes === 0, p.cas_miss);
    check('probes', 'changes() executes but always reports 0 in its own statement', p.changes_function?.ok === true && p.changes_function.meta?.changes === 0, p.changes_function);
    check('probes', 'UPDATE ... RETURNING is supported', p.returning?.ok === true, p.returning);
    check('probes', 'BEGIN is rejected (no explicit transactions)', p.begin_statement?.ok === false, p.begin_statement);
    check('probes', 'SAVEPOINT is rejected', p.savepoint?.ok === false, p.savepoint);
    check('probes', 'PRAGMA is not exposed', p.pragma?.ok === false, p.pragma);
    check('probes', '101 bound parameters rejected', p.bound_params_101?.ok === false, p.bound_params_101);
    check('probes', '100 bound parameters accepted', p.bound_params_100?.ok === true, p.bound_params_100);
    check('probes', 'a failing statement rolls the whole batch back', Boolean(p.mixed_batch?.error) && p.mixed_batch.after?.counts?.evidence === 0 && p.mixed_batch.after?.mission?.revision === p.mixed_batch.before_counts_revision, p.mixed_batch);
    check('probes', 'FOREIGN KEY is enforced by D1', p.fk_violation?.ok === false, p.fk_violation);
    check('probes', 'a parent row with a child cannot be deleted', p.fk_parent_delete?.ok === false, p.fk_parent_delete);
    check('probes', 'PRAGMA foreign_keys reads 1 and cannot be switched off', p.fk_pragma_read?.[0]?.foreign_keys === 1 && p.fk_pragma_off?.value?.[0]?.foreign_keys === 1, { read: p.fk_pragma_read, off: p.fk_pragma_off });
    check('probes', 'batch statements run in array order (S2 before S1 misses the fence)', eq(p.swapped_order?.changes, [0, 1, 1]) && p.swapped_order.checkpoints === 0 && p.swapped_order.mission?.revision === 1, p.swapped_order);
  }

  // ---------- T1 ----------
  if (sc('t1')) {
    const t = await run('t1', {});
    console.log('\n--- T1 raw ---\n' + JSON.stringify(t, null, 2) + '\n');
    const r = t.result;
    check('T1', 'all six statements report changes=1', eq(r.raw.map((x) => x.changes), [1, 1, 1, 1, 1, 1]), r.raw);
    check('T1', 'classified ok at revision 1', r.outcome.outcome === 'ok' && r.outcome.revision === 1, r.outcome);
    check('T1', 'mission revision advanced exactly once', t.after.mission.revision === 1, t.after.mission);
    check('T1', 'mission carries the invocation token', t.after.mission.commit_token === r.invocation.token, t.after.mission);
    check('T1', 'exactly one checkpoint at revision 1', t.after.counts.checkpoints === 1 && t.after.checkpoints[0].revision === 1, t.after.checkpoints);
    check('T1', 'secondary tables each hold exactly one row', eq(counts(t.after), { checkpoints: 1, transitions: 1, decisions: 1, memory: 1, evidence: 1, commit_tokens: 0 }), t.after.counts);
  }

  // ---------- T2 ----------
  if (sc('t2')) {
    const seq = await run('t2', {});
    console.log('\n--- T2 sequential raw ---\n' + JSON.stringify(seq, null, 2) + '\n');
    check('T2', 'first writer commits', seq.A.outcome.outcome === 'ok', seq.A.outcome);
    check('T2', 'stale writer is a conflict with zero changes', seq.B.outcome.outcome === 'conflict' && eq(seq.B.raw.map((x) => x.changes), [0, 0, 0, 0, 0, 0]), seq.B);
    check('T2', 'revision advanced once (5 -> 6), not twice', seq.after.mission.revision === 6, seq.after.mission);
    check('T2', 'no duplicate checkpoint or secondaries from the loser', eq(counts(seq.after), { checkpoints: 1, transitions: 1, decisions: 1, memory: 1, evidence: 1, commit_tokens: 0 }), seq.after.counts);

    const conc = await run('t2', { concurrent: 8 });
    console.log('\n--- T2 concurrent raw ---\n' + JSON.stringify(conc, null, 2) + '\n');
    const oks = conc.results.filter((x) => x.outcome.outcome === 'ok').length;
    check('T2c', 'exactly one of 8 concurrent writers commits', oks === 1, conc.results.map((x) => x.outcome.outcome));
    check('T2c', 'revision advanced exactly once', conc.after.mission.revision === 6, conc.after.mission);
    check('T2c', 'exactly one checkpoint row', conc.after.counts.checkpoints === 1, conc.after.counts);
    check('T2c', 'every loser left no side effect', conc.after.counts.transitions === 1, conc.after.counts);
    const loserWrites = conc.results.filter((x) => x.outcome.outcome !== 'ok').map((x) => ({ token: x.token, rows_written: x.raw.reduce((a, s) => a + (s.rows_written ?? 0), 0) }));
    check('T2c', 'every losing batch reports rows_written = 0', loserWrites.every((x) => x.rows_written === 0), loserWrites);
  }

  // ---------- T3 ----------
  if (sc('t3')) {
    const t = await run('t3', {});
    console.log('\n--- T3 raw ---\n' + JSON.stringify(t, null, 2) + '\n');
    check('T3', 'retry classifies as replay_ok', t.B.outcome.outcome === 'replay_ok', t.B.outcome);
    check('T3', 'replay reports the committed revision (1)', t.B.outcome.revision === 1, t.B.outcome);
    check('T3', 'revision did not advance on replay', t.after.mission.revision === 1, t.after.mission);
    check('T3', 'secondary writes were not duplicated', eq(counts(t.after), { checkpoints: 1, transitions: 1, decisions: 1, memory: 1, evidence: 1, commit_tokens: 0 }), t.after.counts);
    check('T3', 'replay still points at the first token', t.after.checkpoints[0].commit_token === 'tok-A', t.after.checkpoints[0]);
  }

  // ---------- T4 ----------
  if (sc('t4')) {
    const t = await run('t4', {});
    console.log('\n--- T4 raw ---\n' + JSON.stringify(t, null, 2) + '\n');
    check('T4', 'mismatched payload is an invariant_violation', t.B.outcome.outcome === 'invariant_violation', t.B.outcome);
    check('T4', 'the violation names the payload digest', String(t.B.outcome.detail).includes('payload_digest'), t.B.outcome);
    check('T4', 'no revision, checkpoint or secondary row was added', t.after.mission.revision === 1 && eq(counts(t.after), { checkpoints: 1, transitions: 1, decisions: 1, memory: 1, evidence: 1, commit_tokens: 0 }), t.after);
    check('T4', 'the stored payload digest is the original one', t.after.checkpoints[0].payload_sha256 === t.A.payload_sha256 && t.B.payload_sha256 !== t.A.payload_sha256, { stored: t.after.checkpoints[0].payload_sha256, A: t.A.payload_sha256, B: t.B.payload_sha256 });
  }

  // ---------- T5 ----------
  if (sc('t5')) {
    const t = await run('t5', {});
    console.log('\n--- T5 raw ---\n' + JSON.stringify(t, null, 2) + '\n');
    check('T5', 'checkpoint constraint failure aborts the batch', Boolean(t.s2_check_violation.raw.threw), t.s2_check_violation.raw);
    check('T5', 'S2 failure leaves revision, checkpoint and secondaries untouched', t.s2_check_violation.after.mission.revision === 0 && eq(counts(t.s2_check_violation.after), { checkpoints: 0, transitions: 0, decisions: 0, memory: 0, evidence: 0, commit_tokens: 0 }), t.s2_check_violation.after);
    check('T5', 'secondary (S6) constraint failure aborts the batch', Boolean(t.s6_notnull_violation.raw.threw), t.s6_notnull_violation.raw);
    check('T5', 'S6 failure leaves revision, checkpoint and secondaries untouched', t.s6_notnull_violation.after.mission.revision === 0 && eq(counts(t.s6_notnull_violation.after), { checkpoints: 0, transitions: 0, decisions: 0, memory: 0, evidence: 0, commit_tokens: 0 }), t.s6_notnull_violation.after);
  }

  // ---------- T6 ----------
  if (sc('t6')) {
    const t = await run('t6', {});
    console.log('\n--- T6 raw ---\n' + JSON.stringify(t, null, 2) + '\n');
    check('T6', 'losing writer is rejected', t.B.outcome.outcome === 'conflict', t.B.outcome);
    check('T6', 'loser left no transition, decision, evidence or memory row', eq(counts(t.after_loser), counts(t.after_winner)), { win: t.after_winner.counts, lose: t.after_loser.counts });
    check('T6', 'evidence table holds only the winner row', t.after_loser.counts.evidence === 1, t.after_loser.counts);
  }

  // ---------- T7 ----------
  if (sc('t7')) {
    const t = await run('t7', {});
    console.log('\n--- T7 raw ---\n' + JSON.stringify(t, null, 2) + '\n');
    check('T7', 'v3 as written: reusing a spent token still advances the revision (defect reproduced)', t.v3_token_reuse.reuse.outcome.outcome === 'invariant_violation' && t.v3_token_reuse.after.mission.revision === 2, t.v3_token_reuse.reuse);
    check('T7', 'v3 as written: secondaries landed while the checkpoint insert was swallowed', t.v3_token_reuse.after.counts.transitions === 2 && t.v3_token_reuse.after.counts.checkpoints === 1, t.v3_token_reuse.after.counts);
    check('T7', 'token_fence: reused token cannot commit', t.token_fence_reuse.reuse.outcome.outcome === 'conflict', t.token_fence_reuse.reuse);
    check('T7', 'token_fence: revision and rows unchanged after token reuse', t.token_fence_reuse.after.mission.revision === 1 && eq(counts(t.token_fence_reuse.after), { checkpoints: 1, transitions: 1, decisions: 1, memory: 1, evidence: 1, commit_tokens: 1 }), t.token_fence_reuse.after);
    check('T7', 'token_fence: a token minted on another mission is not accepted here', t.foreign_token.on_this_mission.outcome.outcome === 'conflict', t.foreign_token.on_this_mission);
    check('T7', 'token_fence: the foreign mission committed normally', t.foreign_token.on_other_mission.outcome.outcome === 'ok', t.foreign_token.on_other_mission);
    check('T7', 'checkpoint insert with an unrelated token writes nothing', eq(t.checkpoint_without_fence.raw.map((x) => x.changes), [0]), t.checkpoint_without_fence.raw);
  }

  // ---------- T8 ----------
  if (sc('t8')) {
    const t = await run('t8', {});
    console.log('\n--- T8 raw ---\n' + JSON.stringify(t, null, 2) + '\n');
    check('T8', 'stale revision is rejected', t.stale_revision.outcome.outcome === 'conflict', t.stale_revision.outcome);
    check('T8', 'future revision is rejected', t.future_revision.outcome.outcome === 'conflict', t.future_revision.outcome);
    check('T8', 'stale/future attempts changed nothing', t.after_stale_and_future.mission.revision === 1 && eq(counts(t.after_stale_and_future), { checkpoints: 0, transitions: 0, decisions: 0, memory: 0, evidence: 0, commit_tokens: 0 }), t.after_stale_and_future);
    check('T8', 'the real commit at the current revision succeeds', t.real_commit.outcome.outcome === 'ok', t.real_commit.outcome);
    check('T8', 'duplicate checkpoint attempt is replay_ok, not a second row', t.duplicate_checkpoint.outcome.outcome === 'replay_ok' && t.after_all.counts.checkpoints === 1, t.duplicate_checkpoint.outcome);
    check('T8', 'checkpoint without a successful CAS writes nothing', eq(t.checkpoint_without_cas.raw.map((x) => x.changes), [0]), t.checkpoint_without_cas.raw);
    check('T8', 'final revision is 2 with consistent rows', t.after_all.mission.revision === 2 && t.after_all.counts.transitions === 1, t.after_all.mission);
  }

  // ---------- T9 ----------
  if (sc('t9')) {
    const t = await run('t9', { concurrent: 8 });
    console.log('\n--- T9 raw ---\n' + JSON.stringify(t, null, 2) + '\n');
    const oks = t.results.filter((x) => x.outcome.outcome === 'ok').length;
    const replays = t.results.filter((x) => x.outcome.outcome === 'replay_ok').length;
    const conflicts = t.results.filter((x) => x.outcome.outcome === 'conflict').length;
    check('T9', 'exactly one real commit among 8 duplicate invocations', oks === 1, { oks, replays, conflicts });
    check('T9', 'every other invocation resolved to replay_ok or conflict', oks + replays + conflicts === 8, { oks, replays, conflicts });
    check('T9', 'one revision step and one checkpoint', t.after.mission.revision === 1 && t.after.counts.checkpoints === 1, t.after);
    const dupWrites = t.results.filter((x) => x.outcome.outcome !== 'ok').map((x) => x.raw.reduce((a, s) => a + (s.rows_written ?? 0), 0));
    check('T9', 'no duplicate invocation wrote a row', dupWrites.every((n) => n === 0), dupWrites);
    check('T9', 'no duplicated secondary row', eq(counts(t.after), { checkpoints: 1, transitions: 1, decisions: 1, memory: 1, evidence: 1, commit_tokens: 0 }), t.after.counts);
  }

  // ---------- T10 ----------
  if (sc('t10')) {
    const t = await run('t10', {});
    console.log('\n--- T10 raw ---\n' + JSON.stringify(t, null, 2) + '\n');
    check('T10', 'the original invocation committed', t.commit.outcome.outcome === 'ok', t.commit.outcome);
    check('T10', 'recovery reads the mission back from D1 at revision 1', t.recovered_from.revision === 1 && t.recovered_from.state === 'running', t.recovered_from);
    check('T10', 'recovery retry is replay_ok', t.retry.outcome.outcome === 'replay_ok', t.retry.outcome);
    check('T10', 'recovery applied nothing twice', t.after.mission.revision === 1 && eq(counts(t.after), { checkpoints: 1, transitions: 1, decisions: 1, memory: 1, evidence: 1, commit_tokens: 0 }), t.after);
  }

  const info = envInfo(started.log);
  const summary = {
    environment: {
      base_url: base,
      wrangler: info.wrangler,
      compatibility_date: '2026-11-17',
      database: 'neuromesh-m2-d1-spike (local, .wrangler/state/v3/d1)',
      remote: 'not used (--remote never passed)',
      started_at: new Date(t0).toISOString(),
      wall_ms: Date.now() - t0,
    },
    checks: results,
    passed: results.filter((r) => r.pass).length,
    failed: results.filter((r) => !r.pass).length,
  };
  mkdirSync(dirname(jsonOut), { recursive: true });
  writeFileSync(jsonOut, JSON.stringify(summary, null, 2));
  console.log(`\nsummary: ${summary.passed} passed, ${summary.failed} failed — raw JSON: ${jsonOut}`);
  await stopWorker(started.child);
  process.exit(summary.failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(4); });
