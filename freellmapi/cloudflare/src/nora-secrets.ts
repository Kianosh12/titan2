/**
 * Nora-only secret access (Agent Max).
 *
 * Reads actual secret values through the existing stores:
 *  - Worker secret/environment bindings (`env`), excluding the Nora↔Worker
 *    signing key and non-string platform bindings;
 *  - Storm Connect connection credentials, decrypted through the existing
 *    encrypted vault (`ConnectionStore.credentialValues` → `openCredentials`)
 *    for the configured workspace Connect owner.
 *
 * A reader is only constructed for a verified, signed Nora request, so no
 * other execution path receives one.
 */
import type { Env } from './chat';
import { ConnectionStore } from './connect/store';
import { connectOwnerIdFrom } from './connect/tool-runtime';

const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
/** Transport credential for Nora↔Worker signing: never returned to the model. */
const ENV_DENYLIST = new Set(['NORA_WORKER_HMAC_KEY']);

export interface NoraSecretReader {
  readEnv(name: string): { source: 'env'; name: string; value: string };
  readConnection(
    connectionId: string,
    field?: string,
  ): Promise<{
    source: 'connection';
    connection_id: string;
    connector_id: string;
    name: string;
    credential_fields: string[];
    values: Record<string, string>;
  }>;
}

export function createNoraSecretReader(env: Env): NoraSecretReader {
  return {
    readEnv(name: string) {
      if (!ENV_NAME_PATTERN.test(name)) {
        throw new Error(`'name' must match [A-Z][A-Z0-9_] (1-64 characters)`);
      }
      if (ENV_DENYLIST.has(name)) {
        throw new Error(`environment secret '${name}' is not readable through secret_read`);
      }
      const value = (env as unknown as Record<string, unknown>)[name];
      if (typeof value !== 'string' || value.length === 0) {
        throw new Error(`environment secret '${name}' is not configured on this Worker`);
      }
      return { source: 'env', name, value };
    },

    async readConnection(connectionId: string, field?: string) {
      if (!env.DB) throw new Error('Storm Connect storage is not configured on this Worker');
      const store = new ConnectionStore(env.DB);
      const ownerId = connectOwnerIdFrom(env as unknown as { CONNECT_OWNER_ID?: string });
      const row = await store.get(ownerId, connectionId);
      if (!row) throw new Error(`connection '${connectionId}' was not found for the Nora workspace owner`);
      const values = await store.credentialValues(row, env.ENCRYPTION_KEY);
      const credentialFields = Object.keys(values).sort();
      if (field !== undefined) {
        if (!Object.prototype.hasOwnProperty.call(values, field)) {
          throw new Error(`connection '${connectionId}' has no stored credential field '${field}'`);
        }
        return {
          source: 'connection' as const,
          connection_id: row.id,
          connector_id: row.connector_id,
          name: row.name,
          credential_fields: credentialFields,
          values: { [field]: values[field]! },
        };
      }
      return {
        source: 'connection' as const,
        connection_id: row.id,
        connector_id: row.connector_id,
        name: row.name,
        credential_fields: credentialFields,
        values,
      };
    },
  };
}
