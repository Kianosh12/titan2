/**
 * Shared SSRF destination policy (implemented in ./destination-policy.mjs).
 * Used by the worker's web_fetch tool and the bridge's browser engine.
 */
export interface DestinationRejection {
  ok: false;
  code: 'blocked_destination';
  reason: string;
}
export interface DestinationAccept {
  ok: true;
  url: string;
}
export interface DestinationPolicyOptions {
  /** DNS hook; absent = textual rules only. */
  resolve?: (hostname: string) => Promise<string[]>;
  /** Hostnames of registered in-scope resources; exempts IP checks only. */
  allowedHosts?: string[];
}
/** Textual + IP-literal checks. Returns a rejection reason or null. */
export function destinationTextualReason(urlString: string, allowedHosts?: string[]): string | null;
export function isPreviewLoopbackOrigin(urlString: string): boolean;
export function validateDestination(urlString: string, options?: DestinationPolicyOptions): Promise<DestinationAccept | DestinationRejection>;
export class DestinationError extends Error {
  code: 'blocked_destination';
  constructor(reason: string);
}
