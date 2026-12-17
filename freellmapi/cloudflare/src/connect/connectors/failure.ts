/**
 * Storm Connect — provider failure mapping shared by the HTTP connectors.
 *
 * A provider's HTTP answer carries the part that matters (401 vs 403 vs 429 vs
 * 5xx). Re-throwing it as `ConnectError('connector_error', …)` with that status
 * lets the recovery classifier tell an expired credential from a rate limit,
 * without inventing a second error vocabulary.
 */
import { ConnectError } from '../contracts';
import { ConnectorRequestError } from './http';

export function asConnectError(error: unknown, label: string): Error {
  if (error instanceof ConnectError) return error;
  if (error instanceof ConnectorRequestError) {
    const status = error.status ?? 502;
    return new ConnectError('connector_error', `${label}: ${error.message}`, status);
  }
  return error instanceof Error ? error : new Error(String(error));
}
