/**
 * Storm Connect — Permission Manager (Phase 1).
 *
 * Three access classes, enforced per (connection, agent) grant:
 *   read       — observe only
 *   write      — create/update
 *   restricted — destructive/irreversible, and only with an explicit approval
 *                on the call itself (a grant alone is not consent for this run)
 *
 * A capability's own class sets the bar, the grant raises it: a `read` grant
 * cannot run a `write` capability, and no grant runs a `restricted` capability
 * without `approval: true`. The connection owner acting directly is treated as
 * holding a `restricted` grant, but still needs the same approval for
 * restricted capabilities — so a stale model turn cannot delete data by itself.
 */

import type { ConnectorCapability } from './contracts';
import { ConnectError } from './contracts';

export type GrantPermission = 'read' | 'write' | 'restricted';

const RANK: Record<GrantPermission, number> = { read: 1, write: 2, restricted: 3 };

export interface PrincipalIdentity {
  kind: 'user' | 'agent';
  id: string;
}

export interface AccessQuery {
  actor: PrincipalIdentity;
  capability: ConnectorCapability;
  /** The actor's grant on this connection; null = no grant. */
  grant: GrantPermission | null;
  /** Explicit consent supplied with this call (required for restricted capabilities). */
  approval: boolean;
}

export type DenyCode = 'no_grant' | 'insufficient_permission' | 'needs_approval';

export interface AccessDecision {
  allowed: boolean;
  code?: DenyCode;
  reason: string;
}

export function isGrantPermission(value: unknown): value is GrantPermission {
  return value === 'read' || value === 'write' || value === 'restricted';
}

export function evaluateAccess(query: AccessQuery): AccessDecision {
  const { actor, capability, grant, approval } = query;
  const effective: GrantPermission | null = actor.kind === 'user' ? 'restricted' : grant;

  if (!effective) {
    return {
      allowed: false,
      code: 'no_grant',
      reason: `agent '${actor.id}' holds no grant on this connection`,
    };
  }

  if (capability.access === 'restricted') {
    if (effective !== 'restricted') {
      return {
        allowed: false,
        code: 'insufficient_permission',
        reason: `capability '${capability.id}' is restricted and needs a 'restricted' grant (actor has '${effective}')`,
      };
    }
    if (!approval) {
      return {
        allowed: false,
        code: 'needs_approval',
        reason: `capability '${capability.id}' is restricted and requires explicit approval on this call`,
      };
    }
    return { allowed: true, reason: 'restricted capability with approval' };
  }

  if (RANK[effective] < RANK[capability.access]) {
    return {
      allowed: false,
      code: 'insufficient_permission',
      reason: `capability '${capability.id}' is ${capability.access} and needs a '${capability.access}' grant (actor has '${effective}')`,
    };
  }

  return { allowed: true, reason: `${capability.access} capability within '${effective}' grant` };
}

/** Throws the matching ConnectError for a denied decision. */
export function assertAccess(decision: AccessDecision): void {
  if (decision.allowed) return;
  if (decision.code === 'needs_approval') {
    throw new ConnectError('needs_approval', decision.reason, 403);
  }
  if (decision.code === 'no_grant' || decision.code === 'insufficient_permission') {
    throw new ConnectError('forbidden', decision.reason, 403);
  }
  throw new ConnectError('forbidden', decision.reason, 403);
}
