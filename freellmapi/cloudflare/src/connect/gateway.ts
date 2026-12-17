/**
 * Storm Connect — Tool Gateway (Phase 1).
 *
 * The single entry point every caller (HTTP API now, Tool Registry in Phase 3)
 * uses to run a connector capability. It is the place where a call is:
 *
 *   1. resolved to a connection owned by the caller,
 *   2. checked against the permission manager (grant + approval),
 *   3. executed by the Connection Manager with decrypted credentials,
 *   4. recorded in the audit log — refusals included,
 *   5. returned scrubbed of every credential value.
 *
 * A denied call never reaches the connector, and the denial is audited before
 * the error is returned, so a blocked agent is visible afterwards.
 */

import type { ConnectorAccess } from './contracts';
import { ConnectError } from './contracts';
import { ConnectionManager, type Actor } from './connection-manager';
import { ConnectionStore } from './store';
import { evaluateAccess, type GrantPermission } from './permissions';
import { recordAudit } from './audit';

export interface GatewayCall {
  ownerId: string;
  actor: Actor;
  connectionId: string;
  capability: string;
  args?: Record<string, unknown>;
  /** Explicit consent for a restricted capability. */
  approval?: boolean;
  /**
   * Phase 3 autonomous policy: the grant assumed when an agent holds no
   * explicit grant row. Callers that need per-agent grants (the HTTP surface)
   * leave it unset, so an ungranted agent is still refused there.
   */
  defaultAgentGrant?: GrantPermission;
  /** Execution attribution recorded with the audit row (mission/team/task). */
  context?: Record<string, string | undefined>;
}

export interface GatewayResult {
  connection_id: string;
  connector_id: string;
  capability: string;
  access: ConnectorAccess;
  data: unknown;
}

export class ConnectGateway {
  constructor(
    private readonly manager: ConnectionManager,
    private readonly store: ConnectionStore,
  ) {}

  async execute(call: GatewayCall): Promise<GatewayResult> {
    const row = await this.manager.requireRow(call.ownerId, call.connectionId);
    // Unknown capability is a request error, not a permission error: it is
    // reported before the grant check so a typo never looks like a refusal.
    const capability = this.manager.capabilityOf(row.connector_id, call.capability);

    const grantRow = call.actor.kind === 'agent'
      ? await this.store.getGrant(call.ownerId, row.id, call.actor.id)
      : null;
    const defaultGrant = call.actor.kind === 'agent' ? call.defaultAgentGrant ?? null : null;
    const grant = grantRow?.permission ?? defaultGrant;
    const decision = evaluateAccess({
      actor: call.actor,
      capability,
      grant,
      approval: call.approval === true,
    });
    const attribution: Record<string, unknown> = {
      grant_source: grantRow ? 'explicit' : defaultGrant ? 'autonomous_default' : 'none',
    };
    for (const [key, value] of Object.entries(call.context ?? {})) {
      if (typeof value === 'string' && value.length > 0) attribution[key] = value;
    }

    if (!decision.allowed) {
      await recordAudit(this.store, {
        ownerId: call.ownerId,
        connectionId: row.id,
        actor: call.actor,
        action: 'capability.executed',
        capability: capability.id,
        outcome: 'denied',
        errorCode: decision.code ?? 'forbidden',
        detail: { reason: decision.reason, ...attribution },
      });
      if (decision.code === 'needs_approval') throw new ConnectError('needs_approval', decision.reason, 403);
      throw new ConnectError('forbidden', decision.reason, 403);
    }

    try {
      const outcome = await this.manager.executeCapability(
        call.ownerId,
        row.id,
        capability.id,
        call.args ?? {},
      );
      await recordAudit(
        this.store,
        {
          ownerId: call.ownerId,
          connectionId: row.id,
          actor: call.actor,
          action: 'capability.executed',
          capability: capability.id,
          outcome: 'ok',
          detail: {
            access: capability.access,
            argument_keys: Object.keys(call.args ?? {}),
            ...attribution,
          },
        },
        outcome.secrets,
      );
      return {
        connection_id: row.id,
        connector_id: row.connector_id,
        capability: capability.id,
        access: capability.access,
        data: outcome.data,
      };
    } catch (error) {
      const code = error instanceof ConnectError ? error.code : 'connector_error';
      await recordAudit(this.store, {
        ownerId: call.ownerId,
        connectionId: row.id,
        actor: call.actor,
        action: 'capability.executed',
        capability: capability.id,
        outcome: 'error',
        errorCode: code,
        detail: { message: error instanceof Error ? error.message : String(error), ...attribution },
      });
      throw error;
    }
  }

  /** Ref-only handoff for an agent prompt: no credentials, no config, no ciphertext. */
  async refsForAgent(ownerId: string, agentId: string) {
    return this.manager.refsForAgent(ownerId, agentId);
  }
}
