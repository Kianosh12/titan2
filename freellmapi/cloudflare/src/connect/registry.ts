/**
 * Storm Connect — Connector Registry (Phase 1).
 *
 * Holds connector classes by id. Registration validates the standard contract
 * (see contracts.ts) and capability ids, so a half-implemented connector can
 * never be discovered by the gateway or, later, by the Tool Registry.
 *
 * The registry carries no credentials and no per-user state; connections live
 * in ConnectionStore.
 */

import {
  ConnectError,
  connectorContractProblems,
  type Connector,
  type ConnectorCapability,
} from './contracts';
import { assertStaticClaims } from './capabilities';

const CAPABILITY_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export interface ConnectorSummary {
  id: string;
  label: string;
  description: string;
  auth: Connector['auth'];
  /** Vault field names this connector reads, when they differ from the auth default. */
  credential_fields?: readonly string[];
  capabilities: ConnectorCapability[];
  supports: {
    connect: boolean;
    disconnect: boolean;
    refresh: boolean;
    getStatus: boolean;
  };
}

export class ConnectorRegistry {
  private readonly connectors = new Map<string, Connector>();

  register(connector: Connector): ConnectorSummary {
    const problems = connectorContractProblems(connector);
    if (problems.length > 0) {
      throw new ConnectError('connector_contract', `connector '${String(connector.id)}' violates the contract: ${problems.join('; ')}`, 400);
    }
    if (this.connectors.has(connector.id)) {
      throw new ConnectError('duplicate_connector', `connector '${connector.id}' is already registered`, 409);
    }
    const capabilities = this.validateCapabilities(connector);
    void capabilities;
    this.connectors.set(connector.id, connector);
    return this.summarize(connector);
  }

  /** Replaces a registration (deployment reload) without duplicating it. */
  replace(connector: Connector): ConnectorSummary {
    const problems = connectorContractProblems(connector);
    if (problems.length > 0) {
      throw new ConnectError('connector_contract', `connector '${String(connector.id)}' violates the contract: ${problems.join('; ')}`, 400);
    }
    this.validateCapabilities(connector);
    this.connectors.set(connector.id, connector);
    return this.summarize(connector);
  }

  unregister(id: string): boolean {
    return this.connectors.delete(id);
  }

  get(id: string): Connector | null {
    return this.connectors.get(id) ?? null;
  }

  require(id: string): Connector {
    const connector = this.connectors.get(id);
    if (!connector) throw new ConnectError('connector_not_registered', `connector '${id}' is not registered`, 404);
    return connector;
  }

  list(): ConnectorSummary[] {
    return [...this.connectors.values()]
      .map((connector) => this.summarize(connector))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  capabilitiesOf(id: string): ConnectorCapability[] {
    return this.require(id).getCapabilities();
  }

  capabilityOf(connectorId: string, capabilityId: string): ConnectorCapability {
    const found = this.capabilitiesOf(connectorId).find((capability) => capability.id === capabilityId);
    if (!found) {
      throw new ConnectError(
        'unknown_capability',
        `connector '${connectorId}' has no capability '${capabilityId}'`,
        400,
      );
    }
    return found;
  }

  private validateCapabilities(connector: Connector): ConnectorCapability[] {
    const capabilities = connector.getCapabilities();
    if (!Array.isArray(capabilities) || capabilities.length === 0) {
      throw new ConnectError('connector_contract', `connector '${connector.id}' declares no capabilities`, 400);
    }
    const seen = new Set<string>();
    for (const capability of capabilities) {
      if (!capability || !CAPABILITY_ID_RE.test(String(capability.id ?? ''))) {
        throw new ConnectError('connector_contract', `connector '${connector.id}' has an invalid capability id`, 400);
      }
      if (seen.has(capability.id)) {
        throw new ConnectError('connector_contract', `connector '${connector.id}' declares '${capability.id}' twice`, 400);
      }
      seen.add(capability.id);
      if (!['read', 'write', 'restricted'].includes(capability.access)) {
        throw new ConnectError('connector_contract', `capability '${capability.id}' has an invalid access class`, 400);
      }
      if (typeof capability.description !== 'string' || capability.description.trim().length === 0) {
        throw new ConnectError('connector_contract', `capability '${capability.id}' needs a description`, 400);
      }
    }
    const falseClaims = assertStaticClaims(capabilities);
    if (falseClaims.length > 0) {
      throw new ConnectError(
        'connector_contract',
        `connector '${connector.id}' violates the capability contract: ${falseClaims.join('; ')}`,
        400,
      );
    }
    return capabilities;
  }

  private summarize(connector: Connector): ConnectorSummary {
    const candidate = connector as unknown as Record<string, unknown>;
    return {
      id: connector.id,
      label: connector.label,
      description: connector.description,
      auth: connector.auth,
      credential_fields: connector.credential_fields ? [...connector.credential_fields] : undefined,
      capabilities: connector.getCapabilities(),
      supports: {
        connect: typeof candidate.connect === 'function',
        disconnect: typeof candidate.disconnect === 'function',
        refresh: typeof candidate.refresh === 'function',
        getStatus: typeof candidate.getStatus === 'function',
      },
    };
  }
}

/** Process-wide registry used by the worker; tests build their own instance. */
export const connectorRegistry = new ConnectorRegistry();
