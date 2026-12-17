import { describe, expect, it } from 'vitest';
import {
  CONTRACT_VERSION,
  assertCompatibleContract,
  compareVersions,
  isCompatibleContract,
  parseVersion,
  satisfiesVersion,
} from '../src/version.js';
import { IncompatibleContractError } from '../src/errors.js';

describe('contract versioning', () => {
  it('parses semver and rejects malformed versions', () => {
    expect(parseVersion('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, prerelease: null });
    expect(parseVersion('1.2')).toBeNull();
    expect(parseVersion('v1.2.3')).toBeNull();
    expect(parseVersion('1.2.3-rc.1')?.prerelease).toBe('rc.1');
  });

  it('compares versions numerically', () => {
    expect(compareVersions('1.2.3', '1.10.0')).toBe(-1);
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });

  it('matches exact, caret and tilde ranges', () => {
    expect(satisfiesVersion('1.2.3', '^1.0.0')).toBe(true);
    expect(satisfiesVersion('2.0.0', '^1.0.0')).toBe(false);
    expect(satisfiesVersion('1.2.9', '~1.2.0')).toBe(true);
    expect(satisfiesVersion('1.3.0', '~1.2.0')).toBe(false);
    expect(satisfiesVersion('1.2.3', '1.2.3')).toBe(true);
    expect(satisfiesVersion('1.2.4', '1.2.3')).toBe(false);
    expect(satisfiesVersion('1.2.4', '*')).toBe(true);
  });

  it('only same-major contracts are compatible', () => {
    expect(isCompatibleContract('1.9.0', CONTRACT_VERSION)).toBe(true);
    expect(isCompatibleContract('2.0.0', CONTRACT_VERSION)).toBe(false);
    expect(() => assertCompatibleContract('demo', '2.0.0')).toThrow(IncompatibleContractError);
  });
});
