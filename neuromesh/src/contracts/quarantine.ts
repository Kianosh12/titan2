import type { BrainContractV2 } from './local-brain.js';
import { LOCAL_BRAIN_MARKER, isLocalBrain, validateBrainContractV2 } from './local-brain.js';
import { ValidationError } from '../errors.js';
import type { ValidationIssue } from '../errors.js';
import { compareVersions, isVersion } from '../version.js';

/**
 * Non-destructive rollback quarantine for `local` brains.
 *
 * A quarantine envelope wraps the original document verbatim. Nothing is
 * deleted, rewritten or activated automatically: a reader that cannot handle
 * `local_brain` resolves the record as `quarantined`, and returning it to
 * service requires an explicit `recoverQuarantined` call that re-validates the
 * payload with the V2 validator. Phase 1's direct validator keeps rejecting
 * `local` when called on the bare document (fail-closed).
 */
export const QUARANTINE_KIND = 'neuromesh.brain.quarantine' as const;
export const QUARANTINE_ENVELOPE_VERSION = '1.0.0' as const;
export const QUARANTINE_CAPABILITY = LOCAL_BRAIN_MARKER;
export const MINIMUM_LOCAL_READER_VERSION = '2.0.0' as const;

export interface QuarantineEnvelope {
  kind: typeof QUARANTINE_KIND;
  envelope_version: string;
  reason: string;
  required_capability: typeof QUARANTINE_CAPABILITY;
  minimum_reader_version: string;
  quarantined_at: string;
  /** Original document, byte-for-byte as stored. Never normalized. */
  payload: unknown;
}

export interface ReaderCapability {
  version: string;
  capabilities: readonly string[];
}

export type StoredBrainState = 'active' | 'quarantined' | 'invalid';

export interface ResolvedBrain {
  state: StoredBrainState;
  brain: BrainContractV2 | null;
  envelope: QuarantineEnvelope | null;
  /** An explicit `recoverQuarantined` call can return this record to service. */
  recoverable: boolean;
  reasons: string[];
}

function issue(path: string, message: string): ValidationIssue {
  return { path, message };
}

export function isQuarantineEnvelope(value: unknown): value is QuarantineEnvelope {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === QUARANTINE_KIND
  );
}

export function readerSupportsLocalBrain(reader: ReaderCapability): boolean {
  return (
    isVersion(reader.version) &&
    reader.capabilities.includes(QUARANTINE_CAPABILITY) &&
    compareVersions(reader.version, MINIMUM_LOCAL_READER_VERSION) >= 0
  );
}

export function quarantineBrain(
  value: unknown,
  reason: string,
  options: { now?: string; minimum_reader_version?: string } = {},
): QuarantineEnvelope {
  if (typeof value !== 'object' || value === null) {
    throw new ValidationError('quarantine', [issue('$.payload', 'a quarantined brain must be an object')]);
  }
  return {
    kind: QUARANTINE_KIND,
    envelope_version: QUARANTINE_ENVELOPE_VERSION,
    reason,
    required_capability: QUARANTINE_CAPABILITY,
    minimum_reader_version: options.minimum_reader_version ?? MINIMUM_LOCAL_READER_VERSION,
    quarantined_at: options.now ?? new Date().toISOString(),
    payload: value,
  };
}

/**
 * Resolves a stored brain for a reader. `active` requires a reader that
 * declares `local_brain` and meets the envelope's minimum version; an envelope
 * always resolves to `quarantined` (recovery is explicit, never automatic).
 */
export function resolveStoredBrain(value: unknown, reader: ReaderCapability): ResolvedBrain {
  if (isQuarantineEnvelope(value)) {
    const capable = readerSupportsLocalBrain(reader) &&
      isVersion(value.minimum_reader_version) &&
      compareVersions(reader.version, value.minimum_reader_version) >= 0;
    return {
      state: 'quarantined',
      brain: null,
      envelope: value,
      recoverable: capable,
      reasons: [
        'stored in a quarantine envelope; call recoverQuarantined explicitly to return it to service',
        ...(capable ? [] : [`reader ${reader.version} does not meet the envelope requirements`]),
      ],
    };
  }
  if (typeof value !== 'object' || value === null) {
    return { state: 'invalid', brain: null, envelope: null, recoverable: false, reasons: ['must be an object'] };
  }
  if (isLocalBrain(value) && !readerSupportsLocalBrain(reader)) {
    return {
      state: 'quarantined',
      brain: null,
      envelope: null,
      recoverable: true,
      reasons: [
        `reader ${reader.version} does not declare "${QUARANTINE_CAPABILITY}" at ${MINIMUM_LOCAL_READER_VERSION}+`,
      ],
    };
  }
  try {
    const brain = validateBrainContractV2(value);
    return { state: 'active', brain, envelope: null, recoverable: false, reasons: [] };
  } catch (error) {
    const issues = (error as { issues?: ValidationIssue[] }).issues ?? [];
    return {
      state: 'invalid',
      brain: null,
      envelope: null,
      recoverable: false,
      reasons: issues.map((entry) => `${entry.path}: ${entry.message}`),
    };
  }
}

/**
 * Explicit recovery. Verifies the envelope, the reader's capability, the
 * reader version floor and then re-validates the original payload with the V2
 * validator. Throws ValidationError when any check fails; never mutates input.
 */
export function recoverQuarantined(value: unknown, reader: ReaderCapability): BrainContractV2 {
  if (!isQuarantineEnvelope(value)) {
    throw new ValidationError('quarantine', [issue('$', 'not a quarantine envelope')]);
  }
  const issues: ValidationIssue[] = [];
  if (!isVersion(value.envelope_version)) {
    issues.push(issue('$.envelope_version', 'must be a semantic version'));
  }
  if (value.required_capability !== QUARANTINE_CAPABILITY) {
    issues.push(issue('$.required_capability', `must be "${QUARANTINE_CAPABILITY}"`));
  }
  if (typeof value.reason !== 'string' || value.reason.trim() === '') {
    issues.push(issue('$.reason', 'must be a non-empty reason'));
  }
  if (!isVersion(value.minimum_reader_version)) {
    issues.push(issue('$.minimum_reader_version', 'must be a semantic version'));
  }
  if (typeof value.quarantined_at !== 'string' || value.quarantined_at.trim() === '') {
    issues.push(issue('$.quarantined_at', 'must be an ISO timestamp'));
  }
  if (!reader.capabilities.includes(QUARANTINE_CAPABILITY) || !isVersion(reader.version)) {
    issues.push(
      issue('$.required_capability', `reader ${reader.version} does not support "${QUARANTINE_CAPABILITY}"`),
    );
  } else if (isVersion(value.minimum_reader_version) && compareVersions(reader.version, value.minimum_reader_version) < 0) {
    issues.push(
      issue('$.minimum_reader_version', `reader ${reader.version} is older than ${value.minimum_reader_version}`),
    );
  }
  if (value.payload === undefined || value.payload === null) {
    issues.push(issue('$.payload', 'the original payload is missing'));
  }
  if (issues.length > 0) throw new ValidationError('quarantine', issues);

  const brain = validateBrainContractV2(value.payload);
  if (!isLocalBrain(brain)) {
    throw new ValidationError('quarantine', [
      issue('$.payload', `a "${QUARANTINE_CAPABILITY}" envelope can only carry a local brain`),
    ]);
  }
  return brain;
}
