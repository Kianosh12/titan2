/**
 * Sparse route resolution (M2.4).
 *
 * Direct routes name exactly one brain; capability routes expand to a bounded,
 * deterministically ordered set of eligible brains. There is no broadcast
 * route, and a capability expansion that would exceed `max_fan_out` is refused
 * rather than truncated: silently dropping recipients would make delivery
 * semantics unpredictable.
 */

import type { MeshLimits, MeshMessage, MeshRejection, MeshRejectionCode } from './contracts.js';
import type { MeshMembership } from './membership.js';

export type MeshRouteResolution =
  | { ok: true; recipients: readonly string[] }
  | { ok: false; code: MeshRejectionCode; reasons: readonly MeshRejection[] };

function refuse(code: MeshRejectionCode, message: string): MeshRouteResolution {
  return { ok: false, code, reasons: [{ code, message, path: '$.route' }] };
}

export function resolveRoute(
  message: MeshMessage,
  membership: MeshMembership,
  limits: MeshLimits,
): MeshRouteResolution {
  if (message.route.kind === 'direct') {
    const recipient = membership.get(message.route.brain_id);
    if (!recipient) {
      return refuse('unknown_recipient', `brain ${message.route.brain_id} is not a mesh member`);
    }
    if (recipient.state !== 'active') {
      return refuse('recipient_inactive', `brain ${recipient.brain_id} is ${recipient.state}`);
    }
    return { ok: true, recipients: [recipient.brain_id] };
  }

  if (message.type === 'escalation') {
    return refuse('unauthorized_escalation', 'an escalation must name its ancestor or governing brain directly');
  }
  if (!message.route.capability) {
    return refuse('invalid_message', 'a capability route requires a capability reference');
  }
  const candidates = membership.discover({
    capability_id: message.route.capability.capability_id,
    action: message.route.capability.action,
    scope: message.scope,
    exclude_brain_id: message.sender_brain_id,
  });
  if (candidates.length === 0) {
    return refuse(
      'no_eligible_recipient',
      `no active brain advertises ${message.route.capability.capability_id}:${message.route.capability.action} for the requested scope`,
    );
  }
  if (candidates.length > limits.max_fan_out) {
    return refuse(
      'fan_out_exceeded',
      `${candidates.length} eligible brains exceed the fan-out limit of ${limits.max_fan_out}`,
    );
  }
  return { ok: true, recipients: candidates.map((candidate) => candidate.brain_id) };
}
