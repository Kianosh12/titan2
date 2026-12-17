/**
 * Per-session execution status for the FreePi bridge.
 *
 * This module is deliberately pure: it is handed evidence collected from the
 * real tmux pane, the recorded turn and the CLI transcript, and decides one of
 * three states. "idle" is only ever claimed from positive evidence — a pane
 * that was actually inspected and shows no CLI working marker, and, when this
 * bridge recorded a turn, a transcript that shows that turn ended. A missing
 * HTTP request, a zero global inflight counter, an expired deadline, a lost
 * in-memory orphan entry or a failed inspection can only yield "busy" or
 * "unknown", never "idle".
 *
 * "busy" additionally requires that a *specific* turn can be named: a pane that
 * is visibly working with no recorded turn (a restarted bridge, or another
 * actor typing in the pane) is "unknown" with evidence.pane_busy set.
 *
 * Registry corruption is never papered over by a pane observation: when the
 * session registry was lost, a key whose identity this process cannot establish
 * is "unknown" with reason "registry_lost", however idle the pane looks.
 *
 * Nothing here mutates the pane, the session registry or a running turn.
 */

export const SESSION_STATUS_STATES = Object.freeze(['idle', 'busy', 'unknown']);

/** Reasons a status can carry. Kept as short codes: the response must never
 *  echo pane contents, prompts or command text. */
export const SESSION_STATUS_REASONS = Object.freeze([
  'pane_idle', //  pane inspected, no working marker, no recorded turn
  'turn_completed', //  recorded turn, transcript proves it ended
  'pane_absent', //  tmux says the pane is gone and no turn was recorded
  'pane_absent_turn_completed',
  'pane_dead', //  pane process exited (pane_dead=1), no recorded turn
  'pane_dead_turn_completed',
  'turn_running', //  pane busy and the busy turn is the one this bridge started
  'turn_identity_unknown', //  pane busy, but no specific turn can be named
  'turn_queued', //  a bridge job for this session is waiting to run
  'turn_end_unconfirmed', //  recorded turn, pane idle, no transcript end proof
  'pane_absent_turn_unconfirmed',
  'pane_dead_turn_unconfirmed',
  'registry_lost', //  registry corrupt/unreadable/unwritable: identity unknowable
  'session_not_found', //  unknown key and no pane of that name
  'pane_inspection_failed', //  tmux failed; never read as idle
  'pane_not_inspected', //  no probe evidence at all
  'probe_failed', //  the probe itself threw
]);

const iso = (ms) => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null);

function normaliseTurn(turn) {
  if (!turn || typeof turn !== 'object') return null;
  if (typeof turn.turn_id !== 'string' || turn.turn_id.length === 0) return null;
  return {
    turn_id: turn.turn_id,
    started_at: Number.isFinite(turn.started_at) ? turn.started_at : 0,
    transcript_path: typeof turn.transcript_path === 'string' && turn.transcript_path.length > 0
      ? turn.transcript_path
      : null,
    offset: Number.isFinite(turn.offset) && turn.offset >= 0 ? turn.offset : 0,
    // Carried across a pane rebuild: the turn never proved its end and the
    // best-effort kill is not proof that it stopped.
    ...(turn.stale === true ? { stale: true } : {}),
  };
}

/**
 * @param {object} input
 * @param {string} input.key          the caller's session key
 * @param {string} input.tmux         the tmux session/pane name that was probed
 * @param {boolean} input.registered  the bridge knows this key (live or persisted)
 * @param {object|null} input.turn    recorded turn {turn_id, started_at, transcript_path, offset}
 * @param {'live'|'persisted'|null} input.turnSource
 * @param {number} input.queuedJobs   bridge jobs waiting for this key
 * @param {boolean} input.registryLost the session registry file was lost, so a
 *   key with no recorded turn has no establishable identity
 * @param {object|null} input.probe   evidence from the real runtime:
 *   {found, dead, busy, error, transcript: {bytes, mtimeMs}|null, completed: true|false|null}
 * @param {number} input.now
 * @returns {object} status document
 */
export function deriveSessionStatus({
  key,
  tmux,
  registered = true,
  turn = null,
  turnSource = null,
  queuedJobs = 0,
  registryLost = false,
  probe = null,
  now = Date.now(),
} = {}) {
  const record = normaliseTurn(turn);
  const status = {
    session_key: typeof key === 'string' ? key : null,
    tmux_session: typeof tmux === 'string' ? tmux : null,
    registered: registered === true,
    state: 'unknown',
    reason: 'pane_not_inspected',
    active_turn: record
      ? {
        turn_id: record.turn_id,
        started_at: iso(record.started_at),
        source: turnSource ?? null,
        ...(record.stale === true ? { stale: true } : {}),
      }
      : null,
    turn_identity: record ? 'known' : 'unknown',
    queued_jobs: Number.isInteger(queuedJobs) && queuedJobs > 0 ? queuedJobs : 0,
    transcript_bytes: null,
    transcript_offset: record ? record.offset : null,
    last_output_at: null,
    observed_at: new Date(now).toISOString(),
    evidence: {
      pane_inspected: false,
      pane_present: false,
      pane_dead: false,
      pane_busy: false,
      turn_completed: null,
      registry_lost: registryLost === true,
    },
  };
  const conclude = (state, reason) => {
    status.state = state;
    status.reason = reason;
    return status;
  };

  if (!probe || typeof probe !== 'object') return conclude('unknown', 'pane_not_inspected');

  const bytes = probe.transcript && Number.isFinite(probe.transcript.bytes) ? probe.transcript.bytes : null;
  status.transcript_bytes = bytes;
  status.last_output_at = iso(probe.transcript?.mtimeMs);

  // An inspection error is never evidence of anything — least of all idle.
  if (probe.error) {
    return conclude(
      'unknown',
      typeof probe.reason === 'string' && SESSION_STATUS_REASONS.includes(probe.reason) ? probe.reason : 'pane_inspection_failed',
    );
  }

  const ev = status.evidence;
  ev.pane_inspected = true;
  ev.pane_present = probe.found === true;
  ev.pane_dead = ev.pane_present && probe.dead === true;
  ev.pane_busy = ev.pane_present && !ev.pane_dead && probe.busy === true;
  // Tri-state: an unreadable transcript is "unknown evidence", never "not ended".
  ev.turn_completed = record && typeof probe.completed === 'boolean' ? probe.completed : null;

  // A job queued for this session means a turn is about to run here. Even if
  // the pane were idle, this is not a safe "nothing will happen" answer.
  if (status.queued_jobs > 0) return conclude('busy', 'turn_queued');

  // A lost registry leaves every key without a recorded turn unestablished.
  // A pane-only observation must never supply the identity it lost.
  if (registryLost && !record) return conclude('unknown', 'registry_lost');

  if (!registered && probe.found !== true) return conclude('unknown', 'session_not_found');

  if (probe.found !== true) {
    // tmux answered and the pane is gone: no process can still be executing in
    // it, but a recorded turn that never showed its end is not "finished".
    if (!record) return conclude('idle', 'pane_absent');
    return probe.completed === true
      ? conclude('idle', 'pane_absent_turn_completed')
      : conclude('unknown', 'pane_absent_turn_unconfirmed');
  }

  if (probe.dead === true) {
    if (!record) return conclude('idle', 'pane_dead');
    return probe.completed === true
      ? conclude('idle', 'pane_dead_turn_completed')
      : conclude('unknown', 'pane_dead_turn_unconfirmed');
  }

  if (probe.busy === true) {
    // "busy" means a *specific* turn is executing. With a live panel and no
    // recorded turn (the bridge restarted, or another actor typed here) the
    // turn cannot be named, so this is "unknown" — evidence.pane_busy still
    // says the pane is working.
    return record ? conclude('busy', 'turn_running') : conclude('unknown', 'turn_identity_unknown');
  }

  if (!record) return conclude('idle', 'pane_idle');
  // The pane looks idle but this bridge recorded a turn that has no end proof:
  // a flushed-late transcript or a restarted bridge must not read as idle.
  return probe.completed === true
    ? conclude('idle', 'turn_completed')
    : conclude('unknown', 'turn_end_unconfirmed');
}

/** Status document for a probe that could not be collected at all. */
export function unknownSessionStatus({ key, tmux, registered = true, turn = null, turnSource = null, queuedJobs = 0, registryLost = false, reason = 'probe_failed', now = Date.now() } = {}) {
  return deriveSessionStatus({
    key,
    tmux,
    registered,
    turn,
    turnSource,
    queuedJobs,
    registryLost,
    probe: { error: reason, reason },
    now,
  });
}
