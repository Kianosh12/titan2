/**
 * Live two-turn CLI session — the regression that `prompt_not_accepted` hid.
 *
 * A mission reuses objective text between acceptance runs, so a bound
 * transcript must belong to *this* pane. This test drives the real free-pi CLI
 * through the same transport and adoption path the bridge uses and proves that
 * the second prompt is accepted in the same conversation, without a resend and
 * without a second session id.
 *
 * Run (uses real CLI quota):  node bridge/tests/multi-turn-live.mjs
 * It never prints prompts' sensitive content, only the session id, sizes and
 * turn outcomes.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import {
  CFG,
  ensureDedicatedSession,
  sendPromptToPane,
  adoptPromptTranscript,
  confirmPromptAccepted,
  waitForTurn,
  sessionIdFromTranscriptPath,
  readPaneTail,
} from '../bridge.mjs';

const pexec = promisify(execFile);
const target = `fpe-mt-${process.pid}`;
const marker = `ISO-MT-${Date.now().toString(36)}`;
const turn1 = `You are the central brain.\nObjective: reply with the single token ${marker} and nothing else.\nConstraints: none`;
const turn2 = `Objective: reply with the single token ${marker}-TWO and nothing else.\nConstraints: none`;

async function waitForPromptReady(ms = 60_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const lines = await readPaneTail(target).catch(() => []);
    if (lines.length && lines.some((l) => /Try |\/help|for commands/i.test(l))) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 500));
  }
}

const log = (...parts) => console.log(...parts);

let sessionId = null;
let failed = null;
try {
  await ensureDedicatedSession(target, { mode: 'new' });
  const startedAt = Date.now();
  if (!(await waitForPromptReady())) throw new Error('CLI prompt never appeared in the pane');

  // Turn 1 — same path as execute(): send, adopt by objective, wait for the turn.
  await sendPromptToPane(turn1, target);
  const adopted = await adoptPromptTranscript(turn1, CFG.promptAckMs, { sinceMs: startedAt });
  if (!adopted) throw new Error('turn 1: no transcript written after this pane started carries the objective');
  sessionId = sessionIdFromTranscriptPath(adopted.path);
  const t1 = await waitForTurn(adopted.path, 0, CFG.requestTimeoutMs);
  const after1 = (await stat(adopted.path)).size;
  log(`turn 1: session=${sessionId} outcome=${t1.outcome} chars=${after1}`);
  if (!['complete', 'turn_error'].includes(t1.outcome)) throw new Error(`turn 1 did not finish: ${t1.outcome} (${t1.detail})`);

  // Turn 2 — the same conversation must accept the next prompt: the transcript
  // grows, the session id is unchanged, nothing is resent.
  await sendPromptToPane(turn2, target);
  const accepted = await confirmPromptAccepted(adopted.path, after1, CFG.promptAckMs);
  if (!accepted) throw new Error('turn 2: the same session never acknowledged the prompt (prompt_not_accepted)');
  const t2 = await waitForTurn(adopted.path, after1, CFG.requestTimeoutMs);
  const after2 = (await stat(adopted.path)).size;
  log(`turn 2: session=${sessionIdFromTranscriptPath(adopted.path)} outcome=${t2.outcome} chars=${after2} grew=${after2 > after1}`);
  if (!['complete', 'turn_error'].includes(t2.outcome)) throw new Error(`turn 2 did not finish: ${t2.outcome} (${t2.detail})`);
  if (sessionIdFromTranscriptPath(adopted.path) !== sessionId) throw new Error('the CLI session id changed between turns');
  if (after2 <= after1) throw new Error('the session transcript did not grow on turn 2');
  log('PASS: two consecutive prompts accepted in one CLI session');
} catch (err) {
  failed = err;
  log('FAIL:', err instanceof Error ? err.message : String(err));
} finally {
  await pexec('tmux', ['kill-session', '-t', target]).catch(() => {});
}
process.exit(failed ? 1 : 0);
