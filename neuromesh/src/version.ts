import { IncompatibleContractError } from './errors.js';

export const CONTRACT_VERSION = '1.0.0' as const;

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

export function parseVersion(input: string): ParsedVersion | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(input.trim());
  if (!match) return null;
  const [, major, minor, patch, prerelease] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease ?? null,
  };
}

export function isVersion(input: string): boolean {
  return parseVersion(input) !== null;
}

export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) throw new Error(`compareVersions: invalid version (${!pa ? a : b})`);
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  return 0;
}

/** A range is `*`, an exact version, `^x.y.z` (same major) or `~x.y.z` (same minor). */
export function satisfiesVersion(version: string, range: string): boolean {
  const parsed = parseVersion(version);
  if (!parsed) return false;
  const trimmed = range.trim();
  if (trimmed === '*' || trimmed === '') return true;
  const operator = trimmed[0] === '^' || trimmed[0] === '~' ? trimmed[0] : '';
  const base = parseVersion(operator ? trimmed.slice(1) : trimmed);
  if (!base) return false;
  if (operator === '^') return parsed.major === base.major && compareVersions(version, base.major + '.' + base.minor + '.' + base.patch) >= 0;
  if (operator === '~') {
    return parsed.major === base.major && parsed.minor === base.minor && compareVersions(version, base.major + '.' + base.minor + '.' + base.patch) >= 0;
  }
  return version === base.major + '.' + base.minor + '.' + base.patch;
}

/** Phase 1 policy: only same-major contracts are loadable, nothing is silently migrated. */
export function isCompatibleContract(version: string, supported: string = CONTRACT_VERSION): boolean {
  const a = parseVersion(version);
  const b = parseVersion(supported);
  if (!a || !b) return false;
  return a.major === b.major;
}

export function assertCompatibleContract(subject: string, version: string, supported: string = CONTRACT_VERSION): void {
  if (!isCompatibleContract(version, supported)) {
    throw new IncompatibleContractError(subject, supported, version);
  }
}
