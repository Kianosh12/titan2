/**
 * Criteria versus the tool contract.
 *
 * The observed failure: a specification asked a mission to open its artifact
 * with a `file://` URL, the browser tool accepts http(s) only, and a valid
 * artifact burned the single repair cycle on a capability no tool has. A
 * criterion that requires an unavailable capability is reported as unsupported
 * with its reason — never as a pass, and never as something to repair.
 */

export interface UnsupportedCapability {
  /** The capability the criterion would need, named for the report. */
  capability: string;
  /** Why it is unavailable, with the supported alternative. */
  reason: string;
}

interface Rule {
  match: RegExp;
  capability: string;
  reason: string;
}

const RULES: Rule[] = [
  {
    match: /\bfile:\/\//i,
    capability: 'local file URL',
    reason:
      'browser tools open http(s) URLs only; serve the artifact with dev_server_start and open the URL it returns',
  },
  {
    match: /\b(?:chrome|about|data|view-source):\/\//i,
    capability: 'browser-internal URL scheme',
    reason: 'browser tools open http(s) URLs only',
  },
];

/**
 * The first capability a text demands that no available tool provides, or null.
 * Text is the criterion, the task's acceptance list, or a reviewer demand; the
 * match is on the concrete scheme, never on a guess about intent.
 */
export function unsupportedCapability(text: string | null | undefined): UnsupportedCapability | null {
  if (typeof text !== 'string' || text.length === 0) return null;
  for (const rule of RULES) {
    if (rule.match.test(text)) return { capability: rule.capability, reason: rule.reason };
  }
  return null;
}

/** A reviewer demand cannot be executed when it asks for a capability the
 *  contract refuses: no correction cycle can satisfy it. */
export function unexecutableDemand(demand: string | null | undefined): UnsupportedCapability | null {
  const hit = unsupportedCapability(demand);
  if (!hit) return null;
  return { capability: hit.capability, reason: `correction demand requires ${hit.capability}: ${hit.reason}` };
}
