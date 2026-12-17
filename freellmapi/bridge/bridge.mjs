#!/usr/bin/env node
/**
 * Local Execution Bridge for the FreePi provider (FreeLLMAPI).
 *
 * Runs on the same machine as the official, signed-in free-pi CLI and connects
 * OUTBOUND over WebSocket to the FreeLLMAPI Cloudflare Worker's bridge hub.
 * The worker hands it execution requests; this bridge drives the official CLI
 * in its existing tmux session and returns the assistant's real reply read
 * from the CLI's own session transcript on disk.
 *
 * Rules honoured here:
 *  - Only documented CLI surfaces are used: the interactive TUI in its tmux
 *    session and the CLI's own on-disk session transcript. No tokens are
 *    extracted, no private endpoints are called.
 *  - Credentials: the bridge identifies itself to the worker with
 *    FREEPI_BRIDGE_TOKEN (set in the environment; never logged).
 *  - Concurrency is capped; requests carry deadlines and cooperative cancel.
 *
 * Usage: FREEPI_BRIDGE_URL=ws://127.0.0.1:8787/v1/freepi/bridge \
 *        FREEPI_BRIDGE_TOKEN=... [FREEPI_TMUX_SESSION=fp] node bridge.mjs
 */
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, readFile, stat, writeFile, unlink, mkdir, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { runFsOp, WORKSPACE_ROOT } from './fs-ops.mjs';
import { runModuleOp } from './module-ops.mjs';
import { runTelegramOp } from './telegram-ops.mjs';
import { browserOps } from './browser-ops.mjs';
import { previewOps } from './preview-ops.mjs';
import { createRuntimeOps } from './runtime-ops.mjs';
import { paneShowsWorking } from './pane-state.mjs';
import { deriveSessionStatus, unknownSessionStatus } from './session-status.mjs';

const pexecFile = promisify(execFile);

/**
 * The signed-in CLI usually lives on an interactive shell's PATH
 * (~/.local/bin, a project .venv/bin), which a tmux server started by a
 * supervisor does not have. Measured live 2026-12-11: a mission pane answered
 * `free-pi-cli: command not found` while the same binary resolved for the
 * bridge process, so the launch has to carry an absolute path.
 */
export function resolveCliBin(env = process.env, fileExists = existsSync) {
  const configured = env.FREEPI_CLI_BIN;
  if (configured) return configured;
  const dirs = [
    ...(env.PATH ?? '').split(':'),
    join(homedir(), '.local', 'bin'),
    join(homedir(), '.venv', 'bin'),
    '/usr/local/bin',
  ].filter((d) => typeof d === 'string' && d.length > 0);
  for (const dir of dirs) {
    const candidate = join(dir, 'free-pi-cli');
    if (fileExists(candidate)) return candidate;
  }
  return 'free-pi-cli';
}

export const CFG = {
  url: process.env.FREEPI_BRIDGE_URL ?? 'ws://127.0.0.1:8787/v1/freepi/bridge',
  token: process.env.FREEPI_BRIDGE_TOKEN ?? '',
  tmuxSession: process.env.FREEPI_TMUX_SESSION ?? 'fpe2e',
  // The signed-in CLI binary, resolved once so no pane depends on PATH.
  cliBin: resolveCliBin(),
  maxConcurrent: Number(process.env.FREEPI_MAX_CONCURRENT ?? 1),
  requestTimeoutMs: Number(process.env.FREEPI_REQUEST_TIMEOUT_MS ?? 240_000),
  idleTimeoutMs: Number(process.env.FREEPI_IDLE_TIMEOUT_MS ?? 3_600_000),
  // How often the transcript is re-read while a turn is running, and how often
  // the tmux session is probed for a lost CLI (both bounded, both tunable so a
  // test can drive the wait deterministically).
  turnPollMs: Number(process.env.FREEPI_TURN_POLL_MS ?? 1_500),
  sessionProbeMs: Number(process.env.FREEPI_SESSION_PROBE_MS ?? 10_000),
  // How long to wait for the transcript to grow after a prompt is typed: a
  // prompt typed while the CLI is still finishing an earlier turn is accepted
  // by the terminal but never starts a turn (measured 2026-12-11), so the
  // request would otherwise wait out its whole budget for a reply that can
  // never come.
  promptAckMs: Number(process.env.FREEPI_PROMPT_ACK_MS ?? 20_000),
  transcriptDir: join(homedir(), '.free-pi', 'agent', 'sessions'),
  // Mission-scoped CLI sessions (Agent Pro): every mission key owns one tmux
  // pane and one CLI conversation. Live panes are capped and reaped, and the
  // key -> CLI session id map is persisted so a resume reconnects to the same
  // conversation after a bridge restart. Legacy callers (chat, probes) send no
  // session scope and keep using `tmuxSession` exactly as before.
  sessionMaxLive: Number(process.env.FREEPI_SESSION_MAX_LIVE ?? 4),
  sessionIdleMs: Number(process.env.FREEPI_SESSION_IDLE_MS ?? 3_600_000),
  // Overridable so tests (and an operator with two checkouts) never touch the
  // real registry that a live bridge is using.
  sessionStatePath: process.env.FREEPI_SESSION_STATE_PATH ?? join(homedir(), '.free-pi', 'bridge-sessions.json'),
  // 'remote' = this machine only serves Storm Runtime operations (the phone /
  // Termux case); 'local' = it also drives the signed-in free-pi CLI session.
  mode: process.env.STORM_GATEWAY_MODE === 'remote' ? 'remote' : 'local',
};

/**
 * Single-instance guard. Two bridges attached to the same hub fight over the
 * same CLI session: the hub keeps only the newest socket (so requests hit the
 * stale one) and both may type into the same tmux pane. Refuse to start when a
 * live bridge already holds the lock.
 */
const LOCK_PATH = join(homedir(), '.free-pi', 'bridge.lock');

async function acquireLock() {
  try {
    const raw = await readFile(LOCK_PATH, 'utf8');
    const pid = Number(JSON.parse(raw)?.pid);
    if (Number.isInteger(pid) && pid !== process.pid) {
      try {
        process.kill(pid, 0); // alive?
        console.error(`[bridge] another bridge is already running (pid ${pid}); refusing to start a duplicate.`);
        process.exit(3);
      } catch (err) {
        if (err?.code === 'EPERM') {
          console.error(`[bridge] another bridge is already running (pid ${pid}); refusing to start a duplicate.`);
          process.exit(3);
        }
        // ESRCH: stale lock from a dead process — take it over.
      }
    }
  } catch {
    // no lock yet (or unreadable): proceed
  }
  // A fresh Termux/Ubuntu home has no ~/.free-pi yet: create it, or the very
  // first start of the runtime agent on a phone dies on ENOENT.
  await mkdir(dirname(LOCK_PATH), { recursive: true });
  await writeFile(LOCK_PATH, JSON.stringify({ pid: process.pid, tmux: CFG.tmuxSession, started: new Date().toISOString() }));
}

async function releaseLock() {
  try {
    const raw = await readFile(LOCK_PATH, 'utf8');
    if (Number(JSON.parse(raw)?.pid) === process.pid) await unlink(LOCK_PATH);
  } catch {}
}

process.on('exit', () => { try { void releaseLock(); } catch {} });
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    closedByUs = true;
    try { socket?.close(); } catch {}
    await releaseLock();
    process.exit(0);
  });
}

const running = new Map(); // id -> { resolve, timer }
const cancelled = new Set(); // ids cancelled while their CLI turn was running
let inflight = 0;
let queue = [];
let socket = null;
let closedByUs = false;
// A turn whose request timed out but whose CLI execution is still running in
// the tmux session. Its reply must be drained (and discarded) before the next
// prompt, or the next request would read the stale turn's reply as its own.
const orphans = new Map(); // tmux target -> { path, size, expiresAt }

function log(...args) {
  console.log('[bridge]', new Date().toISOString(), ...args);
}

/** Host dir name the CLI uses for a working directory, e.g.
 *  /vercel/sandbox/repo -> --vercel-sandbox-repo--.  Used only to prefer the
 *  transcript of the pane we actually drive; matching is done on a normalized
 *  form so a different encoding still resolves. */
function normalizeHost(name) {
  return name.replace(/^-+|-+$/g, '').replace(/-/g, '/');
}

/** Newest transcript per host dir, plus the cwd of the tmux pane. */
async function transcriptCandidates() {
  const hosts = await readdir(CFG.transcriptDir);
  const out = [];
  for (const host of hosts) {
    const dir = join(CFG.transcriptDir, host);
    let files;
    try {
      files = await readdir(dir);
    } catch {
      continue; // not a directory / unreadable
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      const p = join(dir, f);
      let s;
      try {
        s = await stat(p);
      } catch {
        continue;
      }
      if (!s.isFile()) continue;
      out.push({ path: p, host, dir, mtimeMs: s.mtimeMs });
    }
  }
  return out;
}

/** Working directory of the free-pi CLI pane, so we read the transcript of the
 *  session we are actually driving and not another CLI running elsewhere. */
async function paneCwd(target = CFG.tmuxSession) {
  try {
    const { stdout } = await pexecFile(
      'tmux',
      ['display-message', '-p', '-t', target, '#{pane_current_path}'],
      { timeout: 5_000 },
    );
    const cwd = stdout.trim();
    return cwd || null;
  } catch {
    return null;
  }
}

/** Transcript file to read replies from: newest one inside the pane's host dir
 *  when that is resolvable, otherwise the newest overall. */
async function latestTranscript() {
  let candidates;
  try {
    candidates = await transcriptCandidates();
  } catch (err) {
    throw new Error(`cannot read transcript dir ${CFG.transcriptDir}: ${err?.code ?? err?.message ?? err}`);
  }
  if (candidates.length === 0) {
    throw new Error(`no free-pi session transcript found under ${CFG.transcriptDir}`);
  }
  const cwd = await paneCwd();
  if (cwd) {
    const want = cwd.replace(/^\/+|\/+$/g, '').replace(/\//g, '/');
    const scoped = candidates.filter((c) => normalizeHost(c.host) === want);
    if (scoped.length > 0) {
      scoped.sort((a, b) => b.mtimeMs - a.mtimeMs);
      if (typeof scoped[0].path !== 'string') throw new Error('internal: transcript path is not a string');
      return scoped[0].path;
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (typeof candidates[0].path !== 'string') throw new Error('internal: transcript path is not a string');
  return candidates[0].path;
}

/**
 * Ensure a DEDICATED tmux session exists for bridge-driven turns. Sharing the
 * user's own session fails when the user types into it mid-test, so the bridge
 * owns `fpe2e` and starts the official CLI there once. The credentials are the
 * same signed-in account (shared on-disk state, same official binary).
 */
/** Wait until the pane of the dedicated session really looks like a live
 *  free-pi CLI (bounded). A stale on-disk conversation shows a "Continue last
 *  session…? [Y/n]" prompt on startup; accept it so the TUI can reach
 *  readiness. Never echoes the pane beyond the loop's own decision. */
async function waitForCliReady(target = CFG.tmuxSession) {
  for (let i = 0; i < 30; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 2_000));
    try {
      const cap = await pexecFile('tmux', ['capture-pane', '-p', '-t', target], { timeout: 5_000 });
      if (/Continue last session/.test(cap.stdout)) {
        await pexecFile('tmux', ['send-keys', '-t', target, 'y', 'Enter'], { timeout: 5_000 });
        continue;
      }
      if (cap.stdout.includes('Try "') || cap.stdout.includes('credits')) return;
    } catch {}
  }
  throw new Error(`free-pi CLI did not become ready in tmux session '${target}'`);
}

async function tmuxHas(target) {
  try {
    await pexecFile('tmux', ['has-session', '-t', target], { timeout: 5_000 });
    return true;
  } catch {
    // `has-session` exits non-zero whenever the session is absent — that is its
    // normal negative answer, not an error. A genuinely broken tmux (permission,
    // no server) still surfaces from the new-session that follows.
    return false;
  }
}

/**
 * Create `target` and start the CLI in it with an explicit launch mode:
 *   default  — the legacy shared pane (`free-pi-cli`; may offer to continue)
 *   new      — a brand-new conversation for this mission (`--new`)
 *   session  — reconnect to the mission's own conversation (`--session <id>`)
 */
async function createOrVerifySession(launch = { mode: 'default' }, target = CFG.tmuxSession) {
  if (await tmuxHas(target)) return;
  let created = false;
  try {
    // cwd at the SAME workspace root the fs tools read/write (one source of
    // truth) — otherwise files the CLI creates land outside the root and
    // read_file fails with "No such file".
    await pexecFile('tmux', ['new-session', '-d', '-s', target, '-c', WORKSPACE_ROOT], { timeout: 5_000 });
    created = true;
  } catch (err) {
    // Another creator won the race between has-session and new-session: the
    // session exists now. Never type a second CLI into it.
    const detail = err instanceof Error ? err.message : String(err);
    if (!/duplicate session/i.test(detail)) throw err;
  }
  if (created) {
    const cmd = launch.mode === 'new'
      ? [CFG.cliBin, '--new']
      : launch.mode === 'session'
        ? [CFG.cliBin, '--session', launch.id]
        : [CFG.cliBin];
    // One literal argument: `send-keys` types each argument without inserting a
    // separator, so ['free-pi-cli','--new'] reached the pane as
    // `free-pi-cli--new` and the mission pane sat at a bash prompt forever.
    await pexecFile('tmux', ['send-keys', '-t', target, cmd.join(' '), 'Enter'], { timeout: 5_000 });
  }
  await waitForCliReady(target);
  // A rebuild only counts when tmux itself confirms the session exists again.
  await pexecFile('tmux', ['has-session', '-t', target], { timeout: 5_000 });
}

// One rebuild at a time per bridge process: concurrent callers (a live turn
// and the Worker's readiness probe, or two self-heals) share this promise
// instead of racing `new-session` into parallel 'fpe2e' sessions.
const sessionEnsureInFlight = new Map();

export async function ensureDedicatedSession(target = CFG.tmuxSession, launch = { mode: 'default' }) {
  const inflight = sessionEnsureInFlight.get(target);
  if (inflight) return inflight;
  const p = createOrVerifySession(launch, target).finally(() => {
    sessionEnsureInFlight.delete(target);
  });
  sessionEnsureInFlight.set(target, p);
  return p;
}

/* ------------------------------------------------------------------ *
 * Mission-scoped CLI sessions (Agent Pro)
 *
 * Every mission key owns one tmux pane and one CLI conversation. A pane is
 * created with `--new` (first turn of the mission) or `--session <id>`
 * (resume of that same mission); it is never shared with another key. The
 * key -> CLI session id map is persisted under ~/.free-pi so a bridge
 * restart reconnects a resumed mission to its original conversation.
 * ------------------------------------------------------------------ */

const liveSessions = new Map(); // key -> { key, tmux, cliSessionId, startedAt, fresh, lastUsed }

/** Clock slack when comparing a transcript's mtime with the pane start time. */
export const ADOPT_CLOCK_TOLERANCE_MS = 5000;

/** A fresh pane (`--new`) may only bind a transcript written after it started:
 *  a previous mission's file can carry the same objective text. Resumed panes
 *  (`--session <id>`) legitimately read a transcript older than the pane. */
export function transcriptBelongsToPane(info, entry) {
  if (!entry || entry.fresh !== true || !entry.startedAt) return true;
  return Boolean(info) && info.mtimeMs >= entry.startedAt - ADOPT_CLOCK_TOLERANCE_MS;
}
let sessionStateLoaded = false;

/** Deterministic tmux name per mission key: concurrent missions can never
 *  collide on a pane, and the name survives a bridge restart. */
export function sessionTmuxName(key) {
  return `fpe-${createHash('sha1').update(String(key)).digest('hex').slice(0, 12)}`;
}

/** Session id from a transcript filename (`<ISO>_<uuid>.jsonl`). */
export function sessionIdFromTranscriptPath(p) {
  const base = basename(String(p)).replace(/\.jsonl$/i, '');
  const idx = base.lastIndexOf('_');
  return idx >= 0 ? base.slice(idx + 1) : base;
}

/** On-disk shape of the mission session registry. Exported so the turn record's
 *  survival across a bridge restart is testable without the real state file. */
export function parseSessionState(raw) {
  const out = new Map();
  for (const [key, v] of Object.entries(raw?.sessions ?? {})) {
    if (typeof v?.tmux !== 'string' || typeof v?.cliSessionId !== 'string') continue;
    const turn = v.activeTurn;
    out.set(key, {
      key,
      tmux: v.tmux,
      cliSessionId: v.cliSessionId,
      startedAt: typeof v.startedAt === 'number' ? v.startedAt : 0,
      // A persisted entry comes from an older bridge: never treat it as a
      // fresh conversation whose transcript must post-date the pane.
      fresh: v.fresh === true,
      lastUsed: 0,
      activeTurn: turn && typeof turn.turn_id === 'string' && turn.turn_id.length > 0
        ? {
          turn_id: turn.turn_id,
          started_at: typeof turn.started_at === 'number' ? turn.started_at : 0,
          transcript_path: typeof turn.transcript_path === 'string' ? turn.transcript_path : null,
          offset: typeof turn.offset === 'number' && turn.offset >= 0 ? turn.offset : 0,
          ...(turn.stale === true ? { stale: true } : {}),
        }
        : null,
    });
  }
  return out;
}

export function serializeSessionState(sessions) {
  const out = {};
  for (const [key, v] of sessions) {
    out[key] = { tmux: v.tmux, cliSessionId: v.cliSessionId, startedAt: v.startedAt ?? 0, fresh: v.fresh === true };
    if (v.activeTurn && typeof v.activeTurn.turn_id === 'string' && v.activeTurn.turn_id.length > 0) {
      out[key].activeTurn = {
        turn_id: v.activeTurn.turn_id,
        started_at: typeof v.activeTurn.started_at === 'number' ? v.activeTurn.started_at : 0,
        transcript_path: typeof v.activeTurn.transcript_path === 'string' ? v.activeTurn.transcript_path : null,
        offset: typeof v.activeTurn.offset === 'number' ? v.activeTurn.offset : 0,
        ...(v.activeTurn.stale === true ? { stale: true } : {}),
      };
    }
  }
  return { sessions: out };
}

/** Process-level health of the session registry file. A lost registry is not
 *  an empty one: every turn identity it carried is unknowable, so a status
 *  probe for a session this process did not record itself answers "unknown"
 *  (reason "registry_lost") and never a pane-only "idle". Recovery is explicit
 *  (`recoverSessionRegistry`); missing identity is never reconstructed from a
 *  pane. */
let registryHealth = { ok: true, reason: null, detail: null };
let registryWriteSeq = 0;

export function sessionRegistryHealth() {
  return { ...registryHealth };
}

function markRegistryLost(reason, err) {
  const detail = err instanceof Error ? err.message : err == null ? null : String(err);
  if (registryHealth.ok) {
    log(`session registry lost (${reason}): ${detail ?? 'no detail'}; unrecorded sessions will read as unknown`);
  }
  registryHealth = { ok: false, reason, detail };
}

async function loadSessionState() {
  if (sessionStateLoaded) return;
  sessionStateLoaded = true;
  let raw;
  try {
    raw = await readFile(CFG.sessionStatePath, 'utf8');
  } catch (err) {
    // ENOENT is the normal "no mission has run here yet" state. Any other read
    // failure may be hiding identities and must never be read as empty.
    if (err?.code !== 'ENOENT') markRegistryLost('read_failed', err);
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    // A truncated or corrupt file loses every identity it carried; treating it
    // as an empty registry would let a later pane-only probe answer "idle".
    markRegistryLost('parse_failed', err);
    return;
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.sessions || typeof parsed.sessions !== 'object' || Array.isArray(parsed.sessions)) {
    markRegistryLost('shape_invalid', new Error('registry has no sessions map'));
    return;
  }
  // Merge, never replace: a reload must not overwrite identity this process
  // already holds for a live pane.
  for (const [key, entry] of parseSessionState(parsed)) {
    if (!liveSessions.has(key)) liveSessions.set(key, entry);
  }
}

/** Explicit recovery from a lost registry. The cause must already be dealt with
 *  (repaired or removed file, writable directory); this clears the health flag
 *  and re-reads the file. Turn identity is only ever restored from valid
 *  registry or transcript evidence, never from an idle-looking pane. */
export async function recoverSessionRegistry() {
  registryHealth = { ok: true, reason: null, detail: null };
  sessionStateLoaded = false;
  await loadSessionState();
  return sessionRegistryHealth();
}

/** Persist the registry atomically: write a sibling temp file, then rename it
 *  over the real one, so a reader sees either the previous complete file or the
 *  new complete file — never a half-written registry. A failure is recorded in
 *  the process health state, not swallowed. */
export async function persistSessionState() {
  const path = CFG.sessionStatePath;
  const tmp = `${path}.${process.pid}.${++registryWriteSeq}.tmp`;
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(tmp, JSON.stringify(serializeSessionState(liveSessions), null, 2));
    await rename(tmp, path);
    return true;
  } catch (err) {
    markRegistryLost('write_failed', err);
    await unlink(tmp).catch(() => {});
    return false;
  }
}

/** The turn this bridge last started, by session key (legacy callers use the
 *  shared tmux session name). Kept in memory for live panes and persisted on
 *  the registry entry so a restarted bridge can still name the turn — never as
 *  proof that the turn ended. */
const activeTurns = new Map();

export async function recordTurnStart(key, turn) {
  const record = {
    turn_id: String(turn.turn_id),
    started_at: Number.isFinite(turn.started_at) ? Number(turn.started_at) : Date.now(),
    transcript_path: typeof turn.transcript_path === 'string' ? turn.transcript_path : null,
    offset: Number.isFinite(turn.offset) && turn.offset >= 0 ? Number(turn.offset) : 0,
  };
  activeTurns.set(String(key), record);
  const entry = liveSessions.get(String(key));
  if (entry) {
    entry.activeTurn = record;
    await persistSessionState();
  }
  return record;
}

/** Clear a recorded turn, but only for the request that owns it: a newer turn
 *  on the same session must never be forgotten by an older one finishing. */
export async function recordTurnEnd(key, turnId) {
  const k = String(key);
  const current = activeTurns.get(k);
  if (current && current.turn_id !== String(turnId)) return false;
  activeTurns.delete(k);
  const entry = liveSessions.get(k);
  if (entry?.activeTurn && entry.activeTurn.turn_id === String(turnId)) {
    delete entry.activeTurn;
    await persistSessionState();
  }
  return true;
}

/** Bind a recorded turn to the transcript it actually runs in. A fresh
 *  conversation adopts its file after the send, and the record must follow it.
 *  Only the matching turn is touched: an older request never rewrites a newer
 *  turn's identity. */
export async function recordTurnBinding(key, turnId, { transcript_path = null, offset = null } = {}) {
  const k = String(key);
  const id = String(turnId);
  let changed = false;
  for (const rec of [activeTurns.get(k), liveSessions.get(k)?.activeTurn]) {
    if (!rec || rec.turn_id !== id) continue;
    if (typeof transcript_path === 'string' && transcript_path.length > 0 && rec.transcript_path !== transcript_path) {
      rec.transcript_path = transcript_path;
      changed = true;
    }
    if (Number.isFinite(offset) && offset >= 0 && rec.offset !== Number(offset)) {
      rec.offset = Number(offset);
      changed = true;
    }
  }
  if (changed) await persistSessionState();
  return changed;
}

/**
 * Start one turn with its identity recorded BEFORE the prompt can be typed.
 *
 * `transmit` owns the send and the acceptance/resend logic and resolves either
 * `{ outcome: 'started', transcript_path, offset }` or
 * `{ outcome: 'not_started' }`. The record therefore exists for the whole
 * prompt-ack and resend window, so a status probe can name the turn while the
 * pane has not drawn a working marker yet (which would otherwise read as idle).
 *
 * Clearing rules:
 *   - `not_started` clears the record, but only while it is still this turn's
 *     (`recordTurnEnd` is a compare-and-delete).
 *   - a thrown transmission is `ambiguous`: the prompt may already have been
 *     typed, so the record is kept as an uncertain identity. Uncertainty is
 *     never converted into idle.
 *
 * The record callbacks are injectable so this sequence is testable without a
 * real CLI or tmux.
 */
/**
 * Whether this turn may adopt a fresh mission conversation (a transcript the
 * pane created for it). Only a mission-scoped *fresh* session can: the legacy
 * shared session passes `null` here, and dereferencing it crashed `transmit`
 * with a TypeError that surfaced as an HTTP 502.
 */
export function canAdoptFreshConversation(sessionEntry) {
  return sessionEntry?.fresh === true;
}

export async function beginTurn({
  key,
  turnId,
  startedAt = Date.now(),
  transcriptPath = null,
  offset = 0,
  recordStart = recordTurnStart,
  recordBinding = recordTurnBinding,
  recordEnd = recordTurnEnd,
  transmit,
} = {}) {
  if (typeof transmit !== 'function') throw new TypeError('beginTurn requires a transmit function');
  const k = String(key);
  const id = String(turnId);
  await recordStart(k, { turn_id: id, started_at: startedAt, transcript_path: transcriptPath, offset });
  let outcome;
  try {
    outcome = await transmit();
  } catch (error) {
    // The prompt may have been typed before this failure: keep the record.
    return { outcome: 'ambiguous', error, turn_id: id };
  }
  if (outcome?.outcome === 'not_started') {
    await recordEnd(k, id);
    return { outcome: 'not_started', turn_id: id };
  }
  const boundPath = outcome?.transcript_path ?? transcriptPath;
  const boundOffset = outcome?.offset ?? offset;
  await recordBinding(k, id, { transcript_path: boundPath, offset: boundOffset });
  return { outcome: 'started', turn_id: id, transcript_path: boundPath, offset: boundOffset };
}

/** Transcript paths of the workspace host dir only: a mission's conversation
 *  is created in the pane's cwd (WORKSPACE_ROOT), never another project's.
 *  The CLI encodes the cwd into the directory name lossily (`-` and `/` are
 *  the same character), so a workspace path containing `-` cannot be decoded
 *  back; when no host decodes to the workspace, every host dir is returned and
 *  the caller selects by session id or by content (both are unique per mission). */
async function workspaceTranscriptPaths() {
  const want = WORKSPACE_ROOT.replace(/^\/+|\/+$/g, '');
  const out = [];
  let hosts;
  try {
    hosts = await readdir(CFG.transcriptDir);
  } catch {
    return out;
  }
  const read = async (host) => {
    const dir = join(CFG.transcriptDir, host);
    let files;
    try {
      files = await readdir(dir);
    } catch {
      return;
    }
    for (const f of files) if (f.endsWith('.jsonl')) out.push(join(dir, f));
  };
  for (const host of hosts) {
    if (normalizeHost(host) !== want) continue;
    await read(host);
  }
  if (out.length === 0) for (const host of hosts) await read(host);
  return out;
}

/** The transcript of one CLI session id, or null when the CLI has not written
 *  it yet (a brand-new conversation has no file until its first turn). */
async function transcriptPathFor(cliSessionId) {
  if (typeof cliSessionId !== 'string' || cliSessionId.length === 0) return null;
  const paths = await workspaceTranscriptPaths();
  return paths.find((p) => sessionIdFromTranscriptPath(p) === cliSessionId) ?? null;
}

/** Evict the least-recently-used live panes beyond the cap. Their
 *  conversations stay on disk, so a resumed mission reconnects by id. */
async function reapSessions() {
  const now = Date.now();
  for (const [key, s] of liveSessions) {
    if (now - s.lastUsed > CFG.sessionIdleMs) {
      await killSessionPane(s.tmux);
      liveSessions.delete(key);
    }
  }
  const live = [...liveSessions.values()].sort((a, b) => a.lastUsed - b.lastUsed);
  while (live.length > Math.max(1, CFG.sessionMaxLive)) {
    const s = live.shift();
    await killSessionPane(s.tmux);
    liveSessions.delete(s.key);
  }
  await persistSessionState();
}

async function killSessionPane(tmux) {
  try {
    await pexecFile('tmux', ['kill-session', '-t', tmux], { timeout: 5_000 });
  } catch {
    /* already gone */
  }
}

/**
 * Resolve the CLI session a mission request runs in. `scope.id` (from the
 * persisted mission record) wins over local state: resume reconnects to the
 * mission's own conversation even after this bridge forgot the pane.
 * A mission with no known id gets `--new`, so it can never inherit the
 * previous mission's conversation.
 */
export async function resolveMissionSession(scope) {
  await loadSessionState();
  const key = String(scope.key);
  let entry = liveSessions.get(key) ?? null;
  if (entry && (await tmuxHas(entry.tmux))) {
    entry.lastUsed = Date.now();
    return entry;
  }
  const resumeId = typeof scope.id === 'string' && scope.id.length > 0
    ? scope.id
    : entry?.cliSessionId ?? null;
  const tmux = entry?.tmux ?? sessionTmuxName(key);
  // A turn the old entry recorded but never proved finished keeps its identity
  // across the rebuild. The kill below is best-effort, so it is no proof that
  // the turn stopped; only transcript/end evidence may clear it.
  const previousTurn = entry?.activeTurn ?? null;
  if (entry) {
    // Hold the old entry out of the reaper's idle eviction until the rebuild
    // has succeeded: if ensureDedicatedSession throws, its record must survive.
    entry.lastUsed = Date.now();
    await killSessionPane(entry.tmux); // stale pane under the same name
  }
  await reapSessions();
  if (resumeId) {
    await ensureDedicatedSession(tmux, { mode: 'session', id: resumeId });
    entry = { key, tmux, cliSessionId: resumeId, startedAt: Date.now(), fresh: false, lastUsed: Date.now() };
  } else {
    await ensureDedicatedSession(tmux, { mode: 'new' });
    // The CLI writes its transcript at the first turn; the id is bound then.
    // `fresh` marks a conversation this pane created, so adoption can require a
    // transcript written after `startedAt` and never bind a previous mission's
    // file that happens to carry the same objective text.
    entry = { key, tmux, cliSessionId: null, startedAt: Date.now(), fresh: true, lastUsed: Date.now() };
  }
  if (previousTurn) entry.activeTurn = { ...previousTurn, stale: true };
  liveSessions.set(key, entry);
  await persistSessionState();
  return entry;
}

/** Bind the CLI session id the fresh pane created (discovered from the new
 *  transcript file) so the mission can be resumed later. */
async function bindSessionId(entry, transcriptPath) {
  const id = sessionIdFromTranscriptPath(transcriptPath);
  if (!id) return null;
  if (!transcriptBelongsToPane(await stat(transcriptPath).catch(() => null), entry)) return null;
  entry.cliSessionId = id;
  entry.lastUsed = Date.now();
  await persistSessionState();
  return id;
}

/** Poll for a transcript file the pane did not have before (a fresh mission's
 *  first turn creates it). Returns the path or null when the turn never began. */
export async function discoverSessionTranscript(knownPaths, timeoutMs, opts = {}) {
  const known = knownPaths instanceof Set ? knownPaths : new Set(knownPaths);
  const pollMs = opts.pollMs ?? 500;
  const list = opts.list ?? workspaceTranscriptPaths;
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const deadline = Date.now() + Math.max(0, timeoutMs);
  for (;;) {
    try {
      const fresh = (await list()).find((p) => !known.has(p));
      if (fresh) return fresh;
    } catch {
      /* transcript dir not readable yet: keep polling */
    }
    if (Date.now() >= deadline) return null;
    await sleep(pollMs);
  }
}

/** Longest single line: the mission-specific part of a prompt when it has no
 *  `Objective:` label. Serialized tool/JSON blocks are skipped: they are large,
 *  identical across prompts and carry no mission identity. A serialized `user:`
 *  line wins, because that is the actual request text. */
function longestLine(text) {
  const lines = String(text).split('\n');
  const prose = lines.filter((line) => !/^\s*[\[{]/.test(line));
  const pool = prose.length > 0 ? prose : lines;
  const userLines = pool.filter((line) => /^\s*user:/i.test(line));
  const candidates = userLines.length > 0 ? userLines : pool;
  return candidates.reduce((best, line) => (line.trim().length > best.trim().length ? line : best), '');
}

/** Decoded text of the transcript lines. The raw JSONL escapes quotes and
 *  newlines, so a prompt marker containing `"` never matches the raw file even
 *  though the CLI recorded the prompt verbatim. */
function decodedTranscriptText(body) {
  const chunks = [];
  for (const raw of String(body).split('\n')) {
    if (!raw.trim()) continue;
    let record;
    try {
      record = JSON.parse(raw);
    } catch {
      continue;
    }
    const message = record?.type === 'message' ? record.message : record;
    const content = message?.content;
    if (typeof content === 'string') chunks.push(content);
    else if (Array.isArray(content)) {
      for (const part of content) {
        if (part && typeof part.text === 'string') chunks.push(part.text);
      }
    }
  }
  return chunks.join('\n');
}

/** A fresh CLI conversation's transcript exists from the moment the CLI boots
 *  (v0.6.34 writes `<ISO>_<uuid>.jsonl` at launch), so "a new file appeared
 *  after send" is not a turn-start signal: the prompt is appended to a file
 *  that already exists. Adopt the unbound transcript whose content carries this
 *  prompt's opening line — every prompt embeds its mission's own objective, so
 *  two concurrent missions can never adopt each other's file. */
export async function adoptPromptTranscript(prompt, timeoutMs, opts = {}) {
  const list = opts.list ?? workspaceTranscriptPaths;
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const probe = opts.stat ?? stat;
  // A new mission reuses objective text (the same acceptance run repeated), so
  // the objective marker alone cannot tell this pane's transcript from an older
  // mission's. Only files written after the pane started qualify, and the
  // newest match wins.
  const sinceMs = typeof opts.sinceMs === 'number' ? opts.sinceMs : null;
  const text = String(prompt);
  const objective = text.match(/Objective:\s*([^\n]{20,400})/i);
  const marker = (objective ? objective[1] : longestLine(text)).trim().slice(0, 120);
  if (marker.length < 20) return null;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  for (;;) {
    const bound = new Set([...liveSessions.values()].map((v) => v.cliSessionId).filter(Boolean));
    let paths = [];
    try {
      paths = await list();
    } catch {
      /* transcript dir not readable yet: keep polling */
    }
    let best = null;
    for (const p of paths) {
      if (bound.has(sessionIdFromTranscriptPath(p))) continue;
      let info = null;
      try {
        info = await probe(p);
      } catch {
        continue;
      }
      if (sinceMs !== null && info.mtimeMs < sinceMs - ADOPT_CLOCK_TOLERANCE_MS) continue;
      let body = '';
      try {
        body = await readFile(p, 'utf8');
      } catch {
        continue;
      }
      if (!body.includes(marker) && !decodedTranscriptText(body).includes(marker)) continue;
      if (!best || info.mtimeMs > best.mtimeMs) best = { path: p, mtimeMs: info.mtimeMs };
    }
    if (best) return { path: best.path, size: 0 };
    if (Date.now() >= deadline) return null;
    await sleep(500);
  }
}

/** Close a mission's pane (mission completed/cancelled/failed) and forget the
 *  live entry. The recorded CLI session id stays so nothing else can inherit
 *  it; a new mission always gets a new key and a new conversation. */
export async function releaseMissionSession(key) {
  await loadSessionState();
  const entry = liveSessions.get(String(key));
  if (!entry) return { released: false };
  await killSessionPane(entry.tmux);
  liveSessions.delete(String(key));
  await persistSessionState();
  return { released: true, cli_session_id: entry.cliSessionId ?? null };
}


/** Wait (bounded) until the CLI pane is no longer running a turn. Uses the
 *  request's remaining budget instead of a fixed number of attempts, so a
 *  long-running workload is not failed while the CLI is merely still working. */
/** The pane's non-empty lines, for the ack decision below. */
async function paneTail(target = CFG.tmuxSession) {
  const { stdout } = await pexecFile('tmux', ['capture-pane', '-p', '-t', target], { timeout: 5_000 });
  return stdout.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.length > 0);
}

/** True when the CLI is visibly working — a turn was accepted even if its
 *  transcript has not been flushed yet. */
async function paneIsWorking(target = CFG.tmuxSession) {
  try {
    return paneShowsWorking(await paneTail(target));
  } catch {
    return false;
  }
}

async function waitUntilIdle(remaining, target = CFG.tmuxSession) {
  // Bounded by the request's own remaining budget: the session is serialized,
  // so a turn that arrives while the CLI is still finishing a long tool-using
  // turn must wait for it, not fail at a fixed ceiling (a 120s cap raced the
  // caller's 120s transport timeout and surfaced as "free-pi CLI is busy").
  const busyWaitMs = Math.max(0, remaining - 10_000);
  const deadline = Date.now() + busyWaitMs;
  const capture = async () => {
    const { stdout } = await pexecFile('tmux', ['capture-pane', '-p', '-t', target], { timeout: 5_000 });
    return stdout.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.length > 0);
  };
  let lines = await capture();
  // The status bar's wrapped cwd line can end in "… (" (e.g. "… (cf-clean)");
  // paneShowsWorking excludes footer/status lines so an idle CLI is never
  // mistaken for busy.
  if (!paneShowsWorking(lines)) return;
  // A just-finished turn can leave the spinner line painted for a moment;
  // re-check until the pane is idle or the bounded wait expires.
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5_000));
    lines = await capture();
    if (!paneShowsWorking(lines)) return;
  }
  throw new Error(`free-pi CLI is busy (pane tail: "${lines[lines.length - 1].slice(-60)}")`);
}

/** Detect a saturated CLI session: auto-compaction failed (context 100%) and
 *  the harness refuses new turns. Pasting into such a pane starts no turn, so
 *  waiting for a reply can only end in a timeout — fail fast with the exact
 *  cause instead. */
async function assertSessionHealthy(target = CFG.tmuxSession) {
  const { stdout } = await pexecFile('tmux', ['capture-pane', '-p', '-t', target], { timeout: 5_000 });
  if (/Auto-compaction failed|could not be compacted|100% context/.test(stdout)) {
    throw new Error(
      'free-pi CLI session is saturated (auto-compaction failed, context 100%); new turns are refused. Recover with /new or /compact in the CLI session.',
    );
  }
}

/** The CLI's own model ids are plain tokens (`particle`, `glm-5.3-flash`). */
const CLI_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Filter text typed into the CLI model picker, or null when the id is not a
 *  plain CLI model token. Nothing else is ever typed into the TUI. */
export function modelFilterQuery(model) {
  const id = typeof model === 'string' ? model.trim() : '';
  if (!id || !CLI_MODEL_ID.test(id)) return null;
  return id;
}

/** Letters and digits only, so `GLM 5.3 Flash` and `glm-5.3-flash` agree. */
export function normalizeModelName(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** True when a picker/model name the CLI shows names the requested model id.
 *  Names must agree exactly once normalized; the one exception is the CLI's
 *  numeric suffix (`Particle-1` for id `particle`). A variant name such as
 *  `DeepSeek V4.1 Flash 600tps` is a different, premium model and must not
 *  satisfy the id. */
export function modelNameMatches(displayName, model) {
  const id = normalizeModelName(model);
  const name = normalizeModelName(displayName);
  if (!id || !name) return false;
  if (name === id) return true;
  return name.startsWith(id) && /^\d+$/.test(name.slice(id.length));
}

/** The entry the picker currently highlights (`→ …`), minus selection marks. */
export function highlightedModelEntry(pane) {
  const line = String(pane ?? '')
    .split('\n')
    .find((l) => /^\s*→/.test(l));
  if (!line) return null;
  return line.replace(/^\s*→\s*/, '').replace(/^✓\s*/, '').trim();
}

/** Display name of the highlighted picker entry (`Model Name: X · Free…`). */
export function highlightedModelName(pane) {
  const m = /Model Name:\s*(.+?)\s*·/.exec(String(pane ?? ''));
  return m ? m[1] : null;
}

/** Model names a pane shows: the switch confirmation and every `🔥 … ·` spot. */
export function paneModelNames(pane) {
  const text = String(pane ?? '');
  return [
    ...[...text.matchAll(/Model set to\s+(.+)/g)].map((m) => m[1].trim()),
    ...[...text.matchAll(/🔥\s*(.+?)\s*·/g)].map((m) => m[1].trim()),
  ];
}

/** Model this bridge last switched each CLI session to (pane -> model id). */
const activeModels = new Map();

/**
 * Switch the signed-in CLI session to `model` through the CLI's own `/model`
 * picker: open it, filter to the id, confirm the highlighted free entry is the
 * requested model, select it, then confirm the footer reports that model. Each
 * per-mission pane keeps its own model; this runs only while that pane is idle,
 * so the prompt that asked for the model is the first turn served by it.
 */
async function applySessionModel(model, deadlineTs, target = CFG.tmuxSession) {
  const query = modelFilterQuery(model);
  if (!query) throw new Error(`invalid free-pi model id '${model}'`);
  if (activeModels.get(target) === model) return;
  const stop = Math.min(deadlineTs, Date.now() + 120_000);
  const pane = async () => {
    const { stdout } = await pexecFile('tmux', ['capture-pane', '-p', '-t', target], { timeout: 5_000 });
    return stdout;
  };
  const typeKeys = (keys) => pexecFile('tmux', ['send-keys', '-t', target, '-l', keys], { timeout: 5_000 });
  const press = (key) => pexecFile('tmux', ['send-keys', '-t', target, key], { timeout: 5_000 });

  await typeKeys('/model');
  await press('Enter');
  let current = '';
  while (Date.now() < stop) {
    current = await pane();
    // `Model Name:` is the picker's own panel; `Enter to select` is its hint
    // line, which scrolls out on short panes.
    if (/Model Name:|Enter to select/.test(current)) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  if (!/Model Name:|Enter to select/.test(current)) {
    await closeModelPicker(target);
    throw new Error(`free-pi CLI model picker did not open within 120s for '${model}'`);
  }

  await typeKeys(query);
  let shown = null;
  while (Date.now() < stop) {
    current = await pane();
    shown = highlightedModelName(current) ?? highlightedModelEntry(current);
    if (shown && modelNameMatches(shown, model)) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  if (!shown || !modelNameMatches(shown, model)) {
    await closeModelPicker(target);
    throw new Error(`free-pi CLI model picker has no '${model}' (highlighted '${shown ?? 'nothing'}')`);
  }

  await press('Enter');
  while (Date.now() < stop) {
    current = await pane();
    // The pane carries the model in several places (confirmation line, footer,
    // header). The header still names the *previous* model right after the
    // switch, so every occurrence is a candidate, never just the first one.
    const name = paneModelNames(current).find((c) => modelNameMatches(c, model));
    if (name) {
      activeModels.set(target, model);
      log(`model -> ${model} (${name.trim()}) in ${target}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  // A half-driven picker would swallow the next prompt: close it first.
  await closeModelPicker(target);
  const tail = current.split('\n').filter((l) => l.trim()).slice(-1)[0] ?? '';
  throw new Error(`free-pi CLI did not switch to model '${model}' within 120s (pane: "${tail.slice(-80)}")`);
}

/** Dismiss the CLI model picker if a failed switch left it open. */
async function closeModelPicker(target = CFG.tmuxSession) {
  await pexecFile('tmux', ['send-keys', '-t', target, 'Escape'], { timeout: 5_000 }).catch(() => {});
  activeModels.delete(target);
}

/** Send a prompt to the interactive free-pi CLI tmux session (`target`). The
 *  pane is already ensured by the caller; the legacy shared pane is rebuilt
 *  on demand here exactly as before. */
/** The tmux paste buffer for one pane. tmux buffers are server-wide, so a
 *  single shared name lets a second request overwrite a prompt that another
 *  pane has not pasted yet (measured: pane A received mission B's prompt). */
export function pasteBufferName(target = CFG.tmuxSession) {
  return `freepi-bridge-${String(target).replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

/** Live multi-turn harness entry points (see tests/multi-turn-live.mjs). */
export { sendPromptToTmux as sendPromptToPane, paneTail as readPaneTail };

async function sendPromptToTmux(prompt, target = CFG.tmuxSession) {
  if (target === CFG.tmuxSession) await ensureDedicatedSession(target);
  // Typing through tmux keeps the official interactive session untouched —
  // no tokens, no internal APIs, exactly what the user types by hand.
  // A prompt with newlines is wrapped in bracketed-paste markers (-p) when the
  // CLI has requested bracketed paste mode, so embedded newlines are delivered
  // as text instead of submitting the message mid-prompt.
  const BRIDGE_BUFFER = pasteBufferName(target);
  await loadTmuxBuffer(prompt, BRIDGE_BUFFER);
  try {
    await pexecFile('tmux', ['paste-buffer', '-d', '-p', '-b', BRIDGE_BUFFER, '-t', target], { timeout: 5_000 });
  } catch (err) {
    throw new Error(`tmux paste-buffer into '${target}' failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Submit only after the whole buffer has been pasted into the pane.
  await new Promise((r) => setTimeout(r, 120));
  await pexecFile('tmux', ['send-keys', '-t', target, 'Enter'], { timeout: 5_000 });
}

/** Transfer `data` into a tmux buffer via `tmux load-buffer -b <name> -`,
 *  reading the prompt from stdin. tmux send-keys takes the text as one argv
 *  element and fails with "command too long" for large prompts; the stdin
 *  path has no argv limit and its writes block until tmux has consumed the
 *  bytes, so the buffer holds the complete, untruncated prompt. */
function loadTmuxBuffer(data, bufferName) {
  return new Promise((resolve, reject) => {
    const child = spawn('tmux', ['load-buffer', '-b', bufferName, '-'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    let settled = false;
    const fail = (err) => {
      if (!settled) {
        settled = true;
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.on('close', (code) => {
      if (code === 0) {
        if (!settled) { settled = true; resolve(); }
      } else {
        fail(new Error(`tmux load-buffer failed (exit ${code})${stderr.trim() ? `: ${stderr.trim()}` : ''}`));
      }
    });
    child.stdin.end(data, 'utf8');
  });
}

/** The transcript lines written after byte offset `startSize`. Byte offsets
 *  must be matched with byte reads: stat().size is a byte count while a utf8
 *  string's indices are character counts, and the two diverge on any non-ASCII
 *  transcript (Persian prompts) — which made the boundary land past the string
 *  end and returned zero candidate lines. Shared so the reply parser and the
 *  turn analyzer can never disagree about the window's start. */
function windowLines(buf, startSize) {
  const boundary = buf.lastIndexOf(0x0a, startSize);
  return buf.slice(boundary + 1).toString('utf8').split('\n').filter((l) => l.length > 0);
}

/** An assistant message's text and native tool-call parts. */
function assistantParts(m) {
  if (Array.isArray(m.content)) {
    return {
      text: m.content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n'),
      calls: m.content.filter((c) => c?.type === 'toolCall' && typeof c.name === 'string' && c.name.length > 0),
    };
  }
  return { text: typeof m.content === 'string' ? m.content : '', calls: [] };
}

/** Join native calls with their real toolResults, in call order. */
function joinToolCalls(calls, results) {
  return calls.map((c, i) => {
    const r = c.id !== null ? results.get(c.id) : undefined;
    const result = r?.result ?? null;
    // The CLI's own runtime rejects unknown tools with "Tool <name> not found"
    // and writes nothing else; such a call never executed anything.
    const rejected = result !== null && /^Tool .+ not found/.test(result.trim());
    return {
      id: c.id ?? `native-${i}`,
      name: c.name,
      arguments: c.arguments,
      result,
      is_error: r?.is_error ?? false,
      executed: r !== undefined && !rejected,
    };
  });
}

function finiteCount(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
}

/**
 * Real token usage of one assistant message, exactly as the CLI wrote it.
 *
 * Measured on the CLI's own transcript (2026-12-11): every assistant message
 * carries `usage: {input, output, cacheRead, cacheWrite, reasoning,
 * totalTokens, cost}`, while `api` is an array-like transport record whose
 * `usage` is ALWAYS null. Reading only `api.usage` (the earlier code) reported
 * null usage for all 135 assistant messages of an 11-turn mission, so no turn
 * ever carried a context size. The raw object is passed through unchanged —
 * the response contract `parse-reply.test.mjs` pins — and `usageContext`
 * derives the numbers from it.
 */
export function messageUsage(m) {
  const u = m?.usage ?? m?.api?.usage ?? null;
  return u && typeof u === 'object' ? u : null;
}

/**
 * Normalised view of a raw usage record: `context_tokens` is the prompt the
 * model actually had in front of it (fresh input + cached read + cache write).
 * Unknown fields are never invented — a missing record yields null.
 */
export function usageContext(u) {
  if (!u || typeof u !== 'object') return null;
  const input = finiteCount(u.input ?? u.input_tokens ?? u.prompt_tokens);
  const output = finiteCount(u.output ?? u.output_tokens ?? u.completion_tokens);
  const cacheRead = finiteCount(u.cacheRead ?? u.cache_read_input_tokens);
  const cacheWrite = finiteCount(u.cacheWrite ?? u.cache_write_input_tokens);
  return {
    input,
    output,
    cache_read: cacheRead,
    cache_write: cacheWrite,
    context_tokens: input + cacheRead + cacheWrite,
    total_tokens: finiteCount(u.totalTokens ?? u.total_tokens) || input + output + cacheRead + cacheWrite,
  };
}

/** The model that actually answered. `api` is array-like, so only a string
 *  `modelId`/`model` on it counts; the message's own fields come first. */
export function messageModel(m) {
  const candidates = [m?.model, m?.modelId, m?.responseModel];
  const apiId = m?.api?.modelId;
  if (typeof apiId === 'string' && apiId.length > 0) candidates.push(apiId);
  for (const c of candidates) if (typeof c === 'string' && c.trim().length > 0) return c;
  return null;
}

/**
 * Parse the whole reply window from a transcript buffer for lines written
 * after the byte offset `startSize`. Pure so it can be tested without a CLI.
 *
 * Returns the last assistant text (the protocol reply) plus every NATIVE tool
 * call the free-pi CLI harness made in this window, joined with its real
 * toolResult. `executed: false` marks calls the CLI's own runtime rejected
 * (its stable error is "Tool <name> not found") — those never ran, so the
 * worker may execute the corresponding registered tool for real.
 */
export function parseReplyWindow(buf, startSize) {
  const newLines = windowLines(buf, startSize);
  const results = new Map();
  const calls = [];
  let text = null;
  let model = null;
  let usage = null;
  for (const l of newLines) {
    let d;
    try {
      d = JSON.parse(l);
    } catch {
      continue;
    }
    if (d?.type !== 'message' || !d.message) continue;
    const m = d.message;
    if (m.role === 'toolResult' && typeof m.toolCallId === 'string') {
      const t = Array.isArray(m.content)
        ? m.content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n')
        : typeof m.content === 'string' ? m.content : '';
      results.set(m.toolCallId, { result: t, is_error: m.isError === true });
    } else if (m.role === 'assistant') {
      if (Array.isArray(m.content)) {
        for (const c of m.content) {
          if (c?.type === 'toolCall' && typeof c.name === 'string' && c.name.length > 0) {
            calls.push({
              id: typeof c.id === 'string' && c.id.length > 0 ? c.id : null,
              name: c.name,
              arguments: c.arguments && typeof c.arguments === 'object' && !Array.isArray(c.arguments) ? c.arguments : {},
            });
          }
        }
        const t = m.content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n');
        if (t.trim().length > 0) {
          text = t;
          model = messageModel(m) ?? model;
          usage = messageUsage(m) ?? usage;
        }
      } else if (typeof m.content === 'string' && m.content.trim().length > 0) {
        text = m.content;
        model = messageModel(m) ?? model;
        usage = messageUsage(m) ?? usage;
      }
    }
  }
  if (text === null) return null;
  return { text, model, usage, tool_calls: joinToolCalls(calls, results) };
}

/** Parse the bridge reply from a transcript buffer for lines written after
 *  the byte offset `startSize`. Pure so it can be tested without a CLI. */
export function parseReply(buf, startSize) {
  const w = parseReplyWindow(buf, startSize);
  return w ? { text: w.text, model: w.model, usage: w.usage } : null;
}

/**
 * Turn boundary contract, measured from the real free-pi CLI transcript
 * (2026-12-11: 508 assistant messages across the whole session history): every
 * assistant message carries `stopReason`.
 *
 *   'toolUse' — the harness runs the tool(s) and continues the SAME turn. Any
 *               text on it is narration ("I'll build the login form now."),
 *               never a deliverable.
 *   'stop'    — the turn ended; this message is the turn's final answer.
 *   'length'  — ended at the output limit (truncated answer, never text-complete).
 *   'error'   — ended on a provider/CLI error (no text in any measured sample).
 *
 * The boundary is therefore the FIRST terminal assistant message written after
 * the baseline offset; everything after it belongs to a later turn. The pane's
 * idle banner is deliberately not used: it is redrawn by the TUI and is not a
 * per-turn event.
 */
const TURN_TERMINAL = new Set(['stop', 'length', 'error', 'aborted']);
const TURN_OK = new Set(['stop']);

/**
 * Classify the turn from the transcript window after `startSize`. Pure, so the
 * boundary rule can be tested against recorded transcript shapes.
 *
 * `text` is the final answer only (assistant text after the last toolResult,
 * joined in order) and is null until the turn has ended — an interim sentence
 * can never be handed to a caller as the deliverable. `interim_text` keeps the
 * narration that arrived before it, so nothing is silently dropped.
 */
export function analyzeTurnWindow(buf, startSize) {
  const results = new Map();
  const calls = [];
  let segment = [];
  const interim = [];
  let ended = false;
  let stopReason = null;
  let model = null;
  let usage = null;
  // Context accounting for this turn (see messageUsage): the first assistant
  // message of the window shows the prompt the model actually had; output is
  // what the turn added; tool_result_chars is how much of the history the
  // harness's tool output contributed.
  let contextTokens = null;
  let outputTokens = 0;
  let toolResultChars = 0;
  let lastRole = null;
  let messages = 0;
  for (const l of windowLines(buf, startSize)) {
    if (ended) break;
    let d;
    try {
      d = JSON.parse(l);
    } catch {
      continue;
    }
    if (d?.type !== 'message' || !d.message) continue;
    const m = d.message;
    if (m.role === 'toolResult') {
      if (typeof m.toolCallId === 'string') {
        const t = Array.isArray(m.content)
          ? m.content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n')
          : typeof m.content === 'string' ? m.content : '';
        results.set(m.toolCallId, { result: t, is_error: m.isError === true });
        toolResultChars += t.length;
      }
      // Anything said before a tool result is narration: the turn continued.
      interim.push(...segment);
      segment = [];
      lastRole = 'toolResult';
      messages++;
      continue;
    }
    if (m.role !== 'assistant') {
      lastRole = m.role;
      continue;
    }
    const { text, calls: parts } = assistantParts(m);
    for (const c of parts) {
      calls.push({
        id: typeof c.id === 'string' && c.id.length > 0 ? c.id : null,
        name: c.name,
        arguments: c.arguments && typeof c.arguments === 'object' && !Array.isArray(c.arguments) ? c.arguments : {},
      });
    }
    if (text.trim().length > 0) {
      segment.push(text);
      model = messageModel(m) ?? model;
      usage = messageUsage(m) ?? usage;
    }
    const u = usageContext(messageUsage(m));
    if (u) {
      if (contextTokens === null) contextTokens = u.context_tokens;
      outputTokens += u.output;
    }
    const stop = typeof m.stopReason === 'string' ? m.stopReason : null;
    lastRole = 'assistant';
    messages++;
    if (stop && TURN_TERMINAL.has(stop)) {
      ended = true;
      stopReason = stop;
    }
  }
  const finalText = ended ? segment.join('\n').trim() : '';
  // While the turn is open, whatever has been said so far is narration; once
  // it ends, only the last segment is the answer and the rest is narration.
  const narration = (ended ? interim : [...interim, ...segment]).join('\n').trim();
  const boundary = ended
    ? 'ended'
    : lastRole === 'assistant' ? 'tool_running' : lastRole === 'toolResult' ? 'model_working' : 'waiting';
  return {
    ended,
    stop_reason: stopReason,
    // A clean end is 'stop' WITH a real answer: an empty end is inconclusive,
    // never a successful turn.
    ok: ended && TURN_OK.has(stopReason) && finalText.length > 0,
    text: finalText.length > 0 ? finalText : null,
    interim_text: narration.length > 0 ? narration : null,
    model,
    usage,
    // Measured context accounting for this turn (null when the CLI transcript
    // carries no usage — an older CLI, never a guessed number).
    context_tokens: contextTokens,
    output_tokens: outputTokens,
    tool_result_chars: toolResultChars,
    tool_calls: joinToolCalls(calls, results),
    pending_calls: calls.filter((c) => c.id === null || !results.has(c.id)).length,
    boundary,
    messages,
  };
}

/** The bounded, additive turn report attached to a bridge response. */
function turnSummary(turn) {
  if (!turn) return null;
  return {
    complete: turn.ended && turn.ok,
    stop_reason: turn.stop_reason,
    boundary: turn.boundary,
    messages: turn.messages,
    interim_text: turn.interim_text,
    tool_calls: turn.tool_calls.length,
    pending_calls: turn.pending_calls,
    model: turn.model ?? null,
    context_tokens: turn.context_tokens ?? null,
    output_tokens: turn.output_tokens ?? 0,
    tool_result_chars: turn.tool_result_chars ?? 0,
  };
}

/** Map a terminal stop reason to the outcome the runner sees. */
function turnOutcome(turn) {
  if (turn.ok) return 'complete';
  if (turn.stop_reason === 'length') return 'truncated';
  if (turn.stop_reason === 'error' || turn.stop_reason === 'aborted') return 'turn_error';
  return 'inconclusive';
}

/** Is the dedicated tmux session still there? true/false, or null when tmux
 *  itself cannot answer (a missing binary is not a lost CLI). */
/** The session key a queued job will run in: mission-scoped jobs name one,
 *  legacy jobs share the default tmux session. */
function jobSessionKey(job) {
  return job?.session && typeof job.session.key === 'string' ? job.session.key : CFG.tmuxSession;
}

/** Runtime evidence for one pane. `found:false` only when tmux itself says the
 *  pane is gone; every other failure is an error (never read as idle). */
async function probePaneState(target) {
  let meta;
  try {
    const { stdout } = await pexecFile('tmux', ['display-message', '-p', '-t', target, '#{pane_dead}\t#{pane_pid}\t#{pane_current_command}'], { timeout: 5_000 });
    meta = String(stdout ?? '').trim();
  } catch (err) {
    const detail = `${err?.stderr ?? ''} ${err?.message ?? ''}`.trim();
    if (isSessionGoneError(detail)) return { found: false, dead: false, busy: false, error: null };
    return { found: false, dead: false, busy: false, error: detail.split('\n')[0].slice(0, 160) || 'tmux display-message failed' };
  }
  if (meta.length === 0) return { found: false, dead: false, busy: false, error: 'tmux display-message returned no pane state' };
  if (meta.split('\t')[0] === '1') return { found: true, dead: true, busy: false, error: null };
  try {
    return { found: true, dead: false, busy: paneShowsWorking(await paneTail(target)), error: null };
  } catch (err) {
    const detail = `${err?.stderr ?? ''} ${err?.message ?? ''}`.trim();
    if (isSessionGoneError(detail)) return { found: false, dead: false, busy: false, error: null };
    return { found: true, dead: false, busy: false, error: detail.split('\n')[0].slice(0, 160) || 'tmux capture-pane failed' };
  }
}

/**
 * Observational, per-session execution status.
 *
 * Derived from the real tmux pane (pane existence, pane_dead, the pane's
 * working markers), the turn this bridge recorded for the session (in memory,
 * or persisted on the registry entry across a restart) and the CLI transcript
 * (byte size, mtime, and whether that turn ended). It never types into, kills,
 * releases or reassigns anything; a failure yields "unknown", never "idle".
 * When the session registry itself was lost, a key with no recorded turn is
 * "unknown" (reason "registry_lost"): a pane observation cannot supply the
 * identity the registry carried.
 */
export async function probeSessionStatus(key) {
  const sessionKey = String(key);
  await loadSessionState();
  const legacy = sessionKey === CFG.tmuxSession;
  const entry = liveSessions.get(sessionKey) ?? null;
  const registered = Boolean(entry) || legacy;
  const tmux = entry?.tmux ?? (legacy ? CFG.tmuxSession : sessionTmuxName(sessionKey));
  const memoryTurn = activeTurns.get(sessionKey) ?? null;
  const persistedTurn = !memoryTurn && entry?.activeTurn ? entry.activeTurn : null;
  const turn = memoryTurn ?? persistedTurn ?? null;
  const turnSource = memoryTurn ? 'live' : persistedTurn ? 'persisted' : null;
  const queuedJobs = queue.reduce((n, job) => n + (jobSessionKey(job) === sessionKey ? 1 : 0), 0);
  const registryLost = registryHealth.ok === false;
  try {
    const pane = await probePaneState(tmux);
    const turnPath = turn && typeof turn.transcript_path === 'string' && turn.transcript_path.length > 0 ? turn.transcript_path : null;
    const watchPath = turnPath ?? (entry?.cliSessionId ? await transcriptPathFor(entry.cliSessionId) : null);
    let transcript = null;
    if (watchPath) {
      try {
        const info = await stat(watchPath);
        transcript = { bytes: info.size, mtimeMs: info.mtimeMs };
      } catch {
        transcript = null;
      }
    }
    let completed = null;
    if (turnPath) {
      try {
        const buf = await readFile(turnPath);
        completed = analyzeTurnWindow(buf, Number.isFinite(turn.offset) ? turn.offset : 0).ended === true;
      } catch {
        // An unreadable transcript is missing evidence, not proof of an end.
        completed = null;
      }
    }
    return deriveSessionStatus({
      key: sessionKey,
      tmux,
      registered,
      turn,
      turnSource,
      queuedJobs,
      registryLost,
      probe: { ...pane, transcript, completed },
      now: Date.now(),
    });
  } catch (err) {
    log(`session_status probe failed for ${sessionKey}: ${err instanceof Error ? err.message : String(err)}`);
    return unknownSessionStatus({ key: sessionKey, tmux, registered, turn, turnSource, queuedJobs, registryLost, reason: 'probe_failed' });
  }
}

/** Protocol handler for {type:'session_status', id, session:{key}}. The reply
 *  carries a status document and never pane contents, prompts or credentials. */
export async function handleSessionStatusMessage(msg) {
  const key = msg?.session?.key ?? msg?.key;
  if (typeof key !== 'string' || key.length === 0 || key.length > 200) {
    return { type: 'session_status', id: msg?.id, ok: false, error: 'invalid session key (expected 1-200 chars)', error_code: 'invalid_session' };
  }
  return { type: 'session_status', id: msg?.id, ok: true, status: await probeSessionStatus(key) };
}

/** Counters behind the existing `query_inflight` reply. */
export function inflightSnapshot() {
  return { inflight, queued: queue.length };
}

async function probeSessionAlive(target = CFG.tmuxSession) {
  try {
    await pexecFile('tmux', ['has-session', '-t', target], { timeout: 5_000 });
    return true;
  } catch (err) {
    const detail = `${err?.stderr ?? ''} ${err?.message ?? ''}`;
    return isSessionGoneError(detail) ? false : null;
  }
}

/**
 * Did the prompt actually start a turn? The CLI writes the incoming prompt as
 * a user message, so the transcript grows. A prompt typed while the CLI is
 * still finishing an earlier turn is accepted by the terminal but never starts
 * a turn (measured 2026-12-11): without this check the request waits out its
 * whole budget for a reply that can never come.
 */
export async function confirmPromptAccepted(transcriptPath, startSize, timeoutMs, opts = {}) {
  const pollMs = opts.pollMs ?? 500;
  const read = opts.read ?? readFile;
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const deadline = Date.now() + Math.max(0, timeoutMs);
  for (;;) {
    try {
      const buf = await read(transcriptPath);
      if (buf.length > startSize) return true;
    } catch {
      /* transcript not readable yet: keep polling until the deadline */
    }
    if (Date.now() >= deadline) return false;
    await sleep(pollMs);
  }
}

/**
 * Wait until the CLI's turn really ends (see TURN_TERMINAL), bounded by
 * `timeoutMs` and by real cancellation. Returns one typed outcome:
 *   complete | timeout | cancelled | disconnected | truncated | turn_error | inconclusive
 * so a lost CLI, an expired deadline and a finished turn are never conflated.
 * Dependencies are injectable for deterministic tests.
 */
export async function waitForTurn(transcriptPath, startSize, timeoutMs, opts = {}) {
  const pollMs = opts.pollMs ?? CFG.turnPollMs;
  const probeEveryMs = opts.probeEveryMs ?? CFG.sessionProbeMs;
  const read = opts.read ?? readFile;
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const isCancelled = opts.isCancelled ?? (() => false);
  const sessionAlive = opts.sessionAlive ?? probeSessionAlive;
  const started = Date.now();
  const deadline = started + Math.max(0, timeoutMs);
  let turn = analyzeTurnWindow(Buffer.alloc(0), 0);
  let detail = 'no assistant message yet';
  let nextProbe = started;
  for (;;) {
    if (isCancelled()) return { outcome: 'cancelled', turn, detail: 'cancelled while the turn was running' };
    const left = deadline - Date.now();
    if (left <= 0) return { outcome: 'timeout', turn, detail };
    await sleep(Math.min(pollMs, left));
    try {
      const buf = await read(transcriptPath);
      turn = analyzeTurnWindow(buf, startSize);
      detail = `${turn.boundary} after ${turn.messages} message(s)`;
      if (turn.ended) return { outcome: turnOutcome(turn), turn, detail: turn.stop_reason };
    } catch (err) {
      detail = err instanceof Error ? err.message : String(err);
      // The session transcript was removed/rotated: nothing more will ever be
      // written to it, so waiting out the deadline would only hide the cause.
      if (err?.code === 'ENOENT') return { outcome: 'disconnected', turn, detail: 'CLI transcript disappeared' };
    }
    if (Date.now() >= nextProbe) {
      nextProbe = Date.now() + probeEveryMs;
      const alive = await sessionAlive();
      if (alive === false) {
        return { outcome: 'disconnected', turn, detail: `tmux session '${CFG.tmuxSession}' is gone` };
      }
    }
  }
}

function pump() {
  while (queue.length > 0 && inflight < CFG.maxConcurrent) {
    const job = queue.shift();
    inflight++;
    execute(job)
      // Belt on top of execute()'s own error handling: an unexpected throw must
      // still answer the waiting hub request and free the slot, never surface as
      // an unhandled rejection (which exits the process on modern Node).
      .catch((err) => {
        log(`execute crashed ${job.id}: ${err instanceof Error ? err.message : String(err)}`);
        try {
          send({ type: 'response', id: job.id, ok: false, error: `bridge execute crashed: ${err instanceof Error ? err.message : String(err)}` });
        } catch {
          /* socket already gone; nothing to answer */
        }
      })
      .finally(() => {
        inflight--;
        pump();
      });
  }
}

/** A request whose CLI turn outlived its deadline left an orphaned turn in the
 *  shared tmux session. Wait (bounded) for its reply and discard it, so the
 *  next request's byte-offset match cannot pick up the stale turn's reply. */
async function drainOrphanTurn(remaining, target = CFG.tmuxSession) {
  const orphan = orphans.get(target);
  if (!orphan) return;
  const o = orphan;
  orphans.delete(target);  const budget = Math.max(0, Math.min(remaining - 5_000, 90_000, o.expiresAt - Date.now()));
  if (budget <= 0) {
    log('orphan drain skipped: no budget');
    return;
  }
  log(`draining orphaned turn from a timed-out request (grace ${Math.round(budget / 1000)}s)`);
  const until = Date.now() + budget;
  while (Date.now() < until) {
    try {
      const buf = await readFile(o.path);
      // Wait for the orphaned turn's real end (tool calls and their results
      // included), not merely its first text: draining only the first interim
      // sentence would leave the remainder of that turn to collide with the
      // next request's window.
      if (analyzeTurnWindow(buf, o.size).ended) {
        log('orphaned turn end drained and discarded');
        if (o.key && o.turn_id) await recordTurnEnd(o.key, o.turn_id);
        return;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 2_000));
  }
  log('orphan drain window expired; proceeding with fresh offset');
}

// A tmux error that means "this session/server is gone" and is therefore safe
// to rebuild. Deliberately narrow: each pattern is a phrasing tmux actually
// prints for a missing server, a missing named session, or a missing socket.
// Unrelated tmux failures (permission denied on the socket, "server exited",
// "duplicate session", a missing binary) must never trigger a rebuild.
const SESSION_GONE_PATTERNS = [
  /\bno server running\b/i,
  /\bcan'?t find session\b/i,
  /\b(?:no such session|session not found)\b/i,
  // `tmux <cmd>` when the socket directory/socket itself is gone, e.g.
  // "error connecting to /tmp/tmux-1000/default (No such file or directory)".
  // Only the parenthetical wording tmux uses for a vanished socket matches:
  // "Permission denied" or "Connection refused" are different failures.
  /\berror connecting to\s+\S*tmux[-\w]*[\/\\][\w.-]+\s+\(no such file or directory\)/i,
];

export function isSessionGoneError(detail) {
  if (typeof detail !== 'string' || detail.length === 0) return false;
  return SESSION_GONE_PATTERNS.some((re) => re.test(detail));
}

/**
 * Applies one hub cancel: drop the job from the queue if it has not started,
 * and mark a running turn so its late reply is reported as `cancelled` instead
 * of success. The tmux CLI turn itself cannot be killed; this is the honest
 * limit of cooperative cancellation and is documented in the run report.
 */
export function applyCancel(id, state) {
  const target = state ?? { queue, running, cancelled };
  const before = target.queue.length;
  const wasRunning = target.running.has(id);
  if (state) {
    state.queue = target.queue.filter((j) => j.id !== id);
  } else {
    queue = target.queue.filter((j) => j.id !== id);
  }
  if (wasRunning) target.cancelled.add(id);
  return { dropped: before !== target.queue.length, wasRunning };
}

// The `cancel` branch of the socket message handler. It takes the message the
// hub sent (whose id lives on `msg`, not in an outer binding) so a cancel can
// never throw mid-handler; a thrown error here used to exit the whole bridge.
export function takeCancel(msg) {
  if (!msg || msg.type !== 'cancel' || typeof msg.id !== 'string') return null;
  const applied = applyCancel(msg.id);
  return {
    applied,
    response: { type: 'response', id: msg.id, ok: false, error: 'cancelled', error_code: 'cancelled' },
  };
}

/**
 * Baseline (path + byte size) of the CLI transcript this request will read.
 * Returns a reason instead of throwing, so a missing session turns into an
 * error response for that one request instead of an unhandled rejection.
 */
export async function transcriptBaseline(probe = latestTranscript, size = stat) {
  try {
    const path = await probe();
    if (typeof path !== 'string' || path.length === 0) {
      return { ok: false, reason: `transcript path is ${typeof path}` };
    }
    return { ok: true, path, size: (await size(path)).size };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

async function execute(job) {
  const { id, prompt, deadlineTs } = job;
  const startedAt = Date.now();
  const remaining = deadlineTs - Date.now();
  log(`execute ${id} (${prompt.length} chars, ${Math.max(0, remaining)}ms budget, queue-wait ${startedAt - (job.queuedAt ?? startedAt)}ms)`);
  if (remaining <= 0) {
    log(`drop ${id}: deadline expired before execution started`);
    send({ type: 'response', id, ok: false, error: 'deadline expired before execution started' });
    return;
  }
  // Mission scope (Agent Pro): one CLI conversation per mission key, never the
  // shared pane another mission uses. No scope = the legacy shared session.
  const scope = job.session ?? null;
  let target = CFG.tmuxSession;
  let sessionEntry = null;
  if (scope) {
    try {
      sessionEntry = await resolveMissionSession(scope);
      target = sessionEntry.tmux;
      log(`session ${id}: mission ${scope.key} -> ${target}${sessionEntry.cliSessionId ? ` (cli ${sessionEntry.cliSessionId})` : ' (new)'}`);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      log(`refuse ${id}: mission session unavailable: ${detail}`);
      send({ type: 'response', id, ok: false, error: `mission CLI session unavailable: ${detail}`, error_code: 'session_unavailable' });
      return;
    }
  }
  const sessionReply = scope
    ? { session: { key: scope.key, cli_session_id: sessionEntry?.cliSessionId ?? null } }
    : {};
  // Turn identity is the request id; legacy callers share the default pane.
  const turnKey = scope ? String(scope.key) : target;
  await drainOrphanTurn(remaining, target);
  const refuse = (detail) => {
    log(`refuse ${id} after ${Date.now() - startedAt}ms: ${detail}`);
    send({ type: 'response', id, ok: false, error: detail, ...sessionReply });
  };
  const healthy = async () => {
    await waitUntilIdle(remaining, target);
    await assertSessionHealthy(target);
  };
  const rebuild = () => (scope
    ? ensureDedicatedSession(target, sessionEntry?.cliSessionId
      ? { mode: 'session', id: sessionEntry.cliSessionId }
      : { mode: 'new' })
    : ensureDedicatedSession());
  try {
    await healthy();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    // A dead tmux SERVER (e.g. after a machine/job restart) kills the pane but
    // not this bridge process; waitUntilIdle/assertSessionHealthy then fail
    // before sendPromptToTmux ever ensures the session. Rebuild and retry once
    // instead of refusing every request.
    if (!isSessionGoneError(detail)) {
      refuse(detail);
      return;
    }
    log(`rebuild ${id}: tmux session '${target}' is gone; recreating it`);
    try {
      await rebuild();
      await healthy();
    } catch (err2) {
      refuse(err2 instanceof Error ? err2.message : String(err2));
      return;
    }
  }
  // The caller named a CLI model from the composer menu: put the session on
  // it before the prompt is pasted, and refuse (never silently answer from a
  // different model) when the CLI does not have it.
  if (job.model) {
    try {
      await applySessionModel(job.model, deadlineTs, target);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      log(`fail ${id} before start: ${detail}`);
      send({ type: 'response', id, ok: false, error: detail, error_code: 'model_unavailable', ...sessionReply });
      return;
    }
  }
  // A missing/unreadable CLI transcript is a normal state on a fresh machine or
  // right after the session was restarted. It must never throw out of execute():
  // pump() only attaches `finally`, so a throw here was an unhandled rejection
  // that killed the whole bridge and left the hub request waiting its timeout.
  // A brand-new mission conversation already has a transcript when its CLI
  // boots, but its session id is not known yet; adopt that file after the first
  // send by the prompt it carries (see adoptPromptTranscript).
  let freshKnown = null;
  let baseline;
  if (scope && !sessionEntry.cliSessionId) {
    freshKnown = await workspaceTranscriptPaths();
    baseline = { ok: true, path: null, size: 0, fresh: true };
  } else if (scope) {
    let path = await transcriptPathFor(sessionEntry.cliSessionId);
    // A binding can point at another mission's conversation when the recorded
    // id was adopted from an older transcript (the same objective text is
    // reused by repeated acceptance runs). A fresh conversation's transcript is
    // written after this pane started; anything older is not ours.
    if (path && sessionEntry.fresh && sessionEntry.startedAt) {
      const info = await stat(path).catch(() => null);
      if (!transcriptBelongsToPane(info, sessionEntry)) {
        log(`session ${id}: dropping stale transcript binding ${sessionEntry.cliSessionId}`);
        sessionEntry.cliSessionId = null;
        sessionReply.session.cli_session_id = null;
        await persistSessionState();
        path = null;
      }
    }
    if (path) baseline = await transcriptBaseline(() => path);
    else {
      freshKnown = await workspaceTranscriptPaths();
      baseline = { ok: true, path: null, size: 0, fresh: true };
    }
  } else {
    baseline = await transcriptBaseline();
  }
  if (!baseline.ok) {
    log(`fail ${id} before start: ${baseline.reason}`);
    send({
      type: 'response',
      id,
      ok: false,
      error: `no usable free-pi CLI session transcript yet (${baseline.reason}); start the CLI session once and retry`,
      error_code: 'no_transcript',
      ...sessionReply,
    });
    return;
  }
  let transcriptBefore = baseline.path;
  let sizeBefore = baseline.size;
  /** Bind the transcript a fresh mission conversation writes its first turn
   *  into. The file is created when the CLI boots, so it is adopted by the
   *  prompt it now carries rather than by "appeared after send". */
  const discoverFresh = async () => {
    if (!freshKnown) return true;
    const adopted = await adoptPromptTranscript(prompt, CFG.promptAckMs, { sinceMs: sessionEntry.startedAt ?? null });
    if (!adopted) return false;
    transcriptBefore = adopted.path;
    sizeBefore = adopted.size;
    await bindSessionId(sessionEntry, adopted.path);
    sessionReply.session.cli_session_id = sessionEntry.cliSessionId;
    log(`session ${id}: bound new CLI conversation ${sessionEntry.cliSessionId}`);
    return true;
  };
  /** Switch to a transcript this pane wrote for this prompt, without resending.
   *  Covers a binding that pointed at another conversation: the turn did run,
   *  under a file we were not polling. */
  const adoptFresh = async (windowMs) => {
    if (!canAdoptFreshConversation(sessionEntry)) return false;
    const adopted = await adoptPromptTranscript(prompt, windowMs, { sinceMs: sessionEntry.startedAt ?? null });
    if (!adopted) return false;
    transcriptBefore = adopted.path;
    sizeBefore = adopted.size;
    freshKnown = null;
    await bindSessionId(sessionEntry, adopted.path);
    sessionReply.session.cli_session_id = sessionEntry.cliSessionId;
    log(`session ${id}: adopted CLI conversation ${sessionEntry.cliSessionId} without resending`);
    return true;
  };
  let timer = null;
  // Turn bookkeeping for session_status. The record is written BEFORE the prompt
  // is typed (beginTurn): a probe during the prompt-ack or resend window can
  // then name this turn instead of reading a not-yet-working pane as idle. It is
  // kept when the turn outlives this request (orphaned) or when the transmission
  // outcome is unknown (ambiguous), and cleared once the turn ends or for a
  // definitive "not_started" — only while the record is still this request's.
  let turnRecorded = false;
  let turnOrphaned = false;
  let turnAmbiguous = false;
  let promptTyped = false;
  try {
    const result = await Promise.race([
      (async () => {
        const started = await beginTurn({
          key: turnKey,
          turnId: id,
          startedAt: Date.now(),
          transcriptPath: transcriptBefore,
          offset: sizeBefore,
          recordStart: async (key, turn) => {
            const record = await recordTurnStart(key, turn);
            turnRecorded = true;
            return record;
          },
          recordBinding: recordTurnBinding,
          recordEnd: recordTurnEnd,
          transmit: async () => {
            await sendPromptToTmux(prompt, target);
            promptTyped = true;
            // A prompt typed while the CLI still finishes an earlier turn never
            // starts a turn. Confirm the transcript grew (the CLI records the
            // prompt) and resend once, instead of waiting out the whole budget for
            // a reply that cannot come.
            let accepted = freshKnown && !transcriptBefore
              ? await discoverFresh()
              : await confirmPromptAccepted(transcriptBefore, sizeBefore, CFG.promptAckMs);
            if (!accepted && canAdoptFreshConversation(sessionEntry)) accepted = await adoptFresh(0);
            if (!accepted) {
              // The transcript is the only proof of a turn, but it is flushed after
              // the CLI has already started working. A pane that is visibly working
              // on our prompt has accepted it: resending would type the same prompt
              // twice and run the turn (and its tools) twice. Only a pane that is
              // idle after the ack window gets the one resend, and only after this
              // pane's own transcript was searched for the prompt.
              if (await paneIsWorking(target)) {
                log(`prompt accepted by pane activity ${id}; not resending`);
                accepted = canAdoptFreshConversation(sessionEntry) ? await adoptFresh(CFG.promptAckMs) : true;
              } else {
                log(`prompt not acknowledged ${id}; resending once`);
                await sendPromptToTmux(prompt, target);
                accepted = freshKnown && !transcriptBefore
                  ? await discoverFresh()
                  : await confirmPromptAccepted(transcriptBefore, sizeBefore, CFG.promptAckMs);
                if (!accepted && canAdoptFreshConversation(sessionEntry)) accepted = await adoptFresh(CFG.promptAckMs);
              }
            }
            if (!accepted && await paneIsWorking(target)) {
              // Working, but the fresh conversation was not bound yet: adopt the
              // transcript now (no resend) so the reply is still read. The shared
              // session has no conversation to adopt; the working pane is proof.
              accepted = canAdoptFreshConversation(sessionEntry) ? await adoptFresh(CFG.promptAckMs) : true;
            }
            if (!accepted) return { outcome: 'not_started' };
            // Bind the record to the transcript this turn actually landed in (a
            // fresh conversation adopts its file after the send) before waiting.
            return { outcome: 'started', transcript_path: transcriptBefore, offset: sizeBefore };
          },
        });
        if (started.outcome === 'ambiguous') {
          // The prompt may already have been typed: the record stays as an
          // uncertain identity and is never cleared here. When the prompt did
          // reach the pane, the turn is drained like any other orphan.
          turnAmbiguous = true;
          if (promptTyped) {
            turnOrphaned = true;
            orphans.set(target, { path: transcriptBefore, size: sizeBefore, expiresAt: Date.now() + 90_000, turn_id: id, key: turnKey });
          }
          throw started.error;
        }
        if (started.outcome === 'not_started') {
          return {
            outcome: 'not_started',
            turn: null,
            detail: 'the free-pi CLI never started a turn for the prompt (its pane was busy or the session is saturated)',
          };
        }
        // The reply is published only after the CLI's turn really ends (see
        // TURN_TERMINAL). A text-only notice the model writes before a tool
        // call is narration, not the deliverable.
        return waitForTurn(transcriptBefore, sizeBefore, Math.min(remaining, CFG.requestTimeoutMs), {
          isCancelled: () => cancelled.has(id),
          sessionAlive: () => probeSessionAlive(target),
        });
      })(),
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error('request timed out')), remaining);
      }),
    ]);
    clearTimeout(timer);
    const turn = result.turn ?? null;
    if (result.outcome === 'cancelled' || cancelled.has(id)) {
      // The hub cancelled this turn while the CLI was still working. The CLI
      // turn itself is not abortable, so it is marked orphaned: the next
      // request on this pane drains its real end instead of reading that late
      // reply as its own answer.
      cancelled.delete(id);
      turnOrphaned = true;
      orphans.set(target, { path: transcriptBefore, size: sizeBefore, expiresAt: Date.now() + 90_000, turn_id: id, key: turnKey });
      log(`cancelled ${id} after ${Date.now() - startedAt}ms; late reply discarded`);
      send({ type: 'response', id, ok: false, error: 'cancelled', error_code: 'cancelled', ...sessionReply });
      return;
    }
    if (result.outcome !== 'complete') {
      if (result.outcome === 'timeout') {
        // Execution timeout (not connection): the CLI turn is still running.
        turnOrphaned = true;
        orphans.set(target, { path: transcriptBefore, size: sizeBefore, expiresAt: Date.now() + 90_000, turn_id: id, key: turnKey });
      }
      const code = {
        timeout: 'turn_timeout',
        disconnected: 'cli_disconnected',
        truncated: 'turn_truncated',
        turn_error: 'turn_error',
        not_started: 'prompt_not_accepted',
      }[result.outcome] ?? 'turn_inconclusive';
      const why = result.outcome === 'timeout'
        ? 'deadline expired before the free-pi CLI turn ended'
        : result.outcome === 'not_started'
          ? 'the free-pi CLI never started a turn for the prompt (its pane was busy or the session is saturated)'
          : result.outcome === 'disconnected'
          ? `free-pi CLI session lost (${result.detail})`
          : result.outcome === 'truncated'
            ? 'the free-pi CLI turn ended at the output limit, so its answer is truncated'
            : result.outcome === 'turn_error'
              ? 'the free-pi CLI turn ended on a CLI/provider error'
              : 'the free-pi CLI turn ended without a text answer';
      const seen = turn
        ? ` (${turn.boundary}; ${turn.messages} message(s); ${turn.tool_calls.length} tool call(s), ${turn.pending_calls} without a result)`
        : '';
      log(`fail_turn ${code} ${id} after ${Date.now() - startedAt}ms: ${why}${seen}`);
      send({
        type: 'response',
        id,
        ok: false,
        error: `${why}${seen}; no deliverable published`,
        error_code: code,
        turn: turnSummary(turn),
        ...sessionReply,
      });
      return;
    }
    log(
      `done ${id} in ${Date.now() - startedAt}ms (${turn.text.length} chars, ` +
        `${turn.tool_calls.length} tool call(s), stop=${turn.stop_reason}` +
        `${turn.interim_text ? `, interim narration not published: ${JSON.stringify(turn.interim_text.slice(0, 80))}` : ''})`,
    );
    send({
      type: 'response', id, ok: true, text: turn.text, model: turn.model ?? activeModels.get(target) ?? null,
      requested_model: job.model ?? null, usage: turn.usage,
      // Native tool calls the CLI harness made across the whole turn (executed
      // or rejected); the worker's adapter decides what to do with them.
      tool_calls: turn.tool_calls,
      turn: turnSummary(turn),
      ...sessionReply,
    });
  } catch (err) {
    clearTimeout(timer);
    const detail = err instanceof Error ? err.message : String(err);
    let errorCode = 'cli_error';
    if (detail === 'request timed out') {
      errorCode = 'turn_timeout';
      // Execution timeout (not connection): the CLI turn is still running.
      // Mark it orphaned so the next request drains it instead of reading it,
      // and keep its turn record so status can still name the running turn.
      turnOrphaned = true;
      orphans.set(target, { path: transcriptBefore, size: sizeBefore, expiresAt: Date.now() + 90_000, turn_id: id, key: turnKey });
      log(`timeout_kind=execution ${id} after ${Date.now() - startedAt}ms; orphaned CLI turn marked for drain`);
    } else {
      log(`fail ${id} after ${Date.now() - startedAt}ms: ${detail}`);
    }
    const stack = err instanceof Error ? (err.stack ?? '').split('\n').slice(1, 3).join(' | ') : '';
    send({
      type: 'response', id, ok: false, error_code: errorCode,
      error: stack ? `${detail} [${stack}]` : detail,
      ...sessionReply,
    });
  } finally {
    if (timer) clearTimeout(timer);
    cancelled.delete(id);
    // An orphaned or ambiguous turn outlives its request: its record stays until
    // the drain sees the transcript end, so status can never read it as idle
    // meanwhile. Only a definitive "not_started" or an ended turn clears it, and
    // recordTurnEnd refuses to clear a newer turn on the same session.
    if (turnRecorded && !turnOrphaned && !turnAmbiguous) await recordTurnEnd(turnKey, id);
  }
}

let runtimeTimer = null;
const runtimeOps = createRuntimeOps(() => ({
  workspaceRoot: WORKSPACE_ROOT,
  // The Worker's readiness probe reuses the one dedicated-session creator, so a
  // cold start and a live turn share its in-flight promise instead of racing.
  ensureSession: (target) => ensureDedicatedSession(target),
}));

/** Announce the runtime identity/telemetry; refreshed every minute. */
async function announceRuntime() {
  try {
    const runtime = await runtimeOps.info();
    send({
      type: 'hello',
      bridge: 'freepi-local-bridge',
      version: '1.0.0',
      runtime_agent: 'storm-runtime-agent@1.0.0',
      tmux_session: CFG.tmuxSession,
      max_concurrent: CFG.maxConcurrent,
      request_timeout_ms: CFG.requestTimeoutMs,
      // Mission-scoped conversations are supported: a request may name
      // { session: { key, id? } } and an unknown key gets a fresh `--new`
      // conversation instead of the shared pane.
      session_scoped: true,
      session_max_live: CFG.sessionMaxLive,
      // Additive capability flag: the bridge answers
      // {type:'session_status', id, session:{key}} with a per-session
      // execution state. Older hubs ignore it.
      session_status: true,
      runtime,
    });
  } catch (err) {
    log('runtime info failed:', err instanceof Error ? err.message : String(err));
  }
}

function send(obj) {
  if (socket && socket.readyState === 1) {
    socket.send(JSON.stringify(obj));
  }
  if (obj.id) running.delete(obj.id);
}

function connect() {
  if (!CFG.token) {
    console.error('[bridge] FREEPI_BRIDGE_TOKEN is required (must match the worker binding).');
    process.exit(2);
  }
  closedByUs = false;
  // Node's built-in WebSocket takes no options; the worker accepts the token
  // from the ?token= query parameter (also accepted as x-bridge-token header).
  const u = new URL(CFG.url);
  u.searchParams.set('token', CFG.token);
  // The hub keeps execution bridges and remote runtimes apart by mode, so a
  // phone runtime never displaces the machine that drives the free-pi CLI.
  u.searchParams.set('mode', CFG.mode);
  log('connecting to', u.origin + u.pathname);
  const ws = new WebSocket(u);
  socket = ws;

  ws.addEventListener('open', () => {
    log('connected; announcing capabilities');
    send({
      type: 'hello',
      bridge: 'freepi-local-bridge',
      version: '1.0.0',
      tmux_session: CFG.tmuxSession,
      max_concurrent: CFG.maxConcurrent,
      request_timeout_ms: CFG.requestTimeoutMs,
      session_status: true,
    });
    void announceRuntime();
    if (!runtimeTimer) {
      runtimeTimer = setInterval(() => void announceRuntime(), 60_000);
      runtimeTimer.unref?.();
    }
    pump();
  });

  ws.addEventListener('message', (ev) => {
    let msg;
    try {
      msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
    } catch {
      return;
    }
    // A handler bug must never take down the whole bridge: one `cancel` with an
    // undefined identifier used to throw a ReferenceError and exit Node.
    try {
      if (msg.type === 'execute' && typeof msg.id === 'string' && typeof msg.prompt === 'string') {
        if (running.has(msg.id)) return;
        // Mission scope: { key, id? } — validated here so a malformed scope
        // fails the one request instead of being silently treated as legacy
        // (which would run it in the shared conversation).
        let session = null;
        if (msg.session !== undefined && msg.session !== null) {
          const key = msg.session?.key;
          const sid = msg.session?.id;
          if (typeof key !== 'string' || key.length === 0 || key.length > 200
            || (sid !== undefined && sid !== null && (typeof sid !== 'string' || sid.length > 200))) {
            send({ type: 'response', id: msg.id, ok: false, error: "invalid session scope (expected {key, id?} of strings)", error_code: 'invalid_session' });
            return;
          }
          session = { key, ...(typeof sid === 'string' && sid.length > 0 ? { id: sid } : {}) };
        }
        const job = { id: msg.id, prompt: msg.prompt, model: typeof msg.model === 'string' ? msg.model : null, session, deadlineTs: Number(msg.deadline_ts) || Date.now() + CFG.requestTimeoutMs };
        running.set(msg.id, true);
        queue.push({
          ...job,
          queuedAt: Date.now(),
          // execute() removes nothing; entries are just dedup markers
        });
        log(`queued ${msg.id} (queue depth ${queue.length}, inflight ${inflight})`);
        pump();
        return;
      }
      if (msg.type === 'release_session' && typeof msg.id === 'string' && typeof msg.session_key === 'string') {
        // A mission reached a terminal state: close its pane so nothing from
        // that conversation can leak into a later mission. Its recorded CLI
        // session id stays on disk for audit; a new mission gets a new key.
        releaseMissionSession(msg.session_key)
          .then((result) => send({ type: 'session_released', id: msg.id, ok: true, result }))
          .catch((err) => send({ type: 'session_released', id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) }));
        return;
      }
      if (msg.type === 'fs' && typeof msg.id === 'string' && typeof msg.op === 'string') {
        // Workspace filesystem op executed on the host (the worker runtime has
        // no fs). Sandboxing is re-enforced inside runFsOp on this side.
        runFsOp(msg.op, msg.args ?? {})
          .then((result) => send({ type: 'fs_response', id: msg.id, ok: true, result }))
          .catch((err) => send({ type: 'fs_response', id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err), error_code: typeof err?.code === 'string' ? err.code : undefined }));
        return;
      }
      if (msg.type === 'module' && typeof msg.id === 'string' && typeof msg.engine === 'string' && typeof msg.op === 'string') {
        // Execution Infrastructure Module: terminal / test_runner / browser run
        // for real on this host, inside the workspace sandbox (module-ops.mjs
        // and browser-ops.mjs re-enforce the same rules bridge-side).
        const dispatch = msg.engine === 'telegram'
          ? runTelegramOp(msg.op, msg.args ?? {})
          : (msg.engine === 'browser' && browserOps[msg.op])
          ? browserOps[msg.op](msg.args ?? {})
          : (msg.engine === 'terminal' && String(msg.op).startsWith('dev_server_') && previewOps[msg.op])
            ? previewOps[msg.op](msg.args ?? {})
            : runModuleOp(msg.engine, msg.op, msg.args ?? {});
        dispatch
          .then((result) => send({ type: 'module_response', id: msg.id, ok: true, result }))
          .catch((err) => send({ type: 'module_response', id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err), error_code: typeof err?.code === 'string' ? err.code : undefined }));
        return;
      }
      if (msg.type === 'runtime' && typeof msg.id === 'string' && typeof msg.op === 'string') {
        // Storm Runtime Agent: system info, real command execution with live
        // polling, process list. Same authenticated channel as the rest.
        const op = runtimeOps[msg.op];
        if (typeof op !== 'function') {
          send({ type: 'runtime_response', id: msg.id, ok: false, error: `unknown runtime op '${msg.op}'`, error_code: 'invalid_args' });
          return;
        }
        Promise.resolve()
          .then(() => op(msg.args ?? {}))
          .then((result) => send({ type: 'runtime_response', id: msg.id, ok: true, result }))
          .catch((err) => send({
            type: 'runtime_response',
            id: msg.id,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            error_code: typeof err?.code === 'string' ? err.code : undefined,
          }));
        return;
      }
      if (msg.type === 'query_inflight' && typeof msg.id === 'string') {
        // Real release signal for the hub: a cancelled request may still occupy
        // the single CLI turn, so report both the running and the queued count.
        send({ type: 'inflight', id: msg.id, ...inflightSnapshot() });
        return;
      }
      if (msg.type === 'session_status' && typeof msg.id === 'string') {
        // Observational per-session status (see session-status.mjs): reads the
        // pane and transcript, never types, kills, releases or reassigns.
        void handleSessionStatusMessage(msg)
          .then(send)
          .catch((err) => {
            log(`session_status failed: ${err instanceof Error ? err.message : String(err)}`);
            send({ type: 'session_status', id: msg.id, ok: false, error: 'session status probe failed', error_code: 'status_probe_failed' });
          });
        return;
      }
      if (msg.type === 'cancel' && typeof msg.id === 'string') {
        const taken = takeCancel(msg);
        const applied = taken.applied;
        log(`cancel ${msg.id} (dropped from queue: ${applied.dropped}, was running: ${applied.wasRunning}, discarded late reply: ${applied.wasRunning})`);
        send(taken.response);
      }
    } catch (err) {
      log(`message handler error: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  ws.addEventListener('close', () => {
    socket = null;
    if (closedByUs) return;
    log('connection lost; retrying in 3s');
    setTimeout(connect, 3_000);
  });

  ws.addEventListener('error', (err) => {
    log('ws error:', err?.message ?? err?.type ?? 'unknown');
  });

  // Keepalive: report liveness; close idle connections gracefully.
  const iv = setInterval(() => {
    if (ws.readyState === 1) send({ type: 'ping', ts: Date.now(), inflight });
  }, 20_000);
  ws.addEventListener('close', () => clearInterval(iv));
}

// Node's built-in WebSocket (undici) accepts a URL only; use a tiny connect
// wrapper that supports headers via http upgrade when needed. For simplicity
// and zero dependencies, we require the header through a query param instead.
// The worker accepts the token from either the header or ?token=.
// The worker accepts the token from either the header or ?token=.

// Run only when executed directly, not when the parser is imported by tests.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await acquireLock();
  connect();
}
