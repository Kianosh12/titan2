/**
 * Conservative recovery gate over the bridge's `session_status` capability.
 *
 * This module decides one question only: may a *new* attempt replace an
 * expired execution lease for this mission's CLI session? It never starts
 * recovery, never retries, and never schedules anything.
 *
 * The bridge status document is evidence, not authorization. `idle` on its own
 * is an observation — a pane that looks idle with no recorded turn proves
 * nothing about an earlier (or foreign) CLI turn, so it parks. Only `idle`
 * plus a recorded, non-stale turn whose transcript shows its end proceeds.
 */
export type RecoveryDecision = 'proceed' | 'block' | 'park';

export interface RecoveryVerdict {
  decision: RecoveryDecision;
  reason: string;
}

export interface BridgeSessionStatus {
  state?: string;
  reason?: string;
  turn_identity?: string;
  active_turn?: {
    turn_id?: string | null;
    started_at?: string | null;
    stale?: boolean;
  } | null;
  queued_jobs?: number;
  evidence?: {
    turn_completed?: boolean | null;
    registry_lost?: boolean;
    pane_inspected?: boolean;
  } | null;
}

function verdict(decision: RecoveryDecision, reason: string): RecoveryVerdict {
  return { decision, reason };
}

/**
 * @param status the bridge probe document, or null when no probe was possible
 */
export function recoveryGate(status: BridgeSessionStatus | null): RecoveryVerdict {
  if (!status) return verdict('park', 'probe_unavailable');
  if (status.evidence?.registry_lost === true && status.turn_identity !== 'known') {
    return verdict('park', 'registry_lost');
  }
  if ((status.queued_jobs ?? 0) > 0) return verdict('block', 'turn_queued');

  switch (status.state) {
    case 'busy':
      return verdict('block', 'bridge_busy');
    case 'idle':
      return idleVerdict(status);
    case 'unknown':
    default:
      return verdict('park', `bridge_unknown:${status.reason ?? 'unreported'}`);
  }
}

function idleVerdict(status: BridgeSessionStatus): RecoveryVerdict {
  if (status.evidence?.registry_lost === true) return verdict('park', 'registry_lost');
  const turn = status.active_turn;
  // Pane-only idle: no recorded turn, so no identity that could prove an old
  // or foreign turn stopped.
  if (!turn || status.turn_identity !== 'known') return verdict('park', 'pane_only_idle');
  if (turn.stale === true) return verdict('park', 'stale_turn');
  if (status.evidence?.turn_completed === true) return verdict('proceed', 'turn_confirmed_finished');
  return verdict('park', 'turn_end_unconfirmed');
}
