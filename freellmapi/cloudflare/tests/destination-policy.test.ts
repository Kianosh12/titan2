/**
 * SSRF destination-policy tests (Phase 1B/1E). The shared policy is exercised
 * directly (no mocks): scheme, private/reserved IPv4+IPv6 literals, decimal /
 * hex / octal numeric-host encodings, cloud metadata endpoints, internal
 * hostnames, DNS-resolved private addresses and fail-closed resolution
 * failures, plus the registered-resource allowlist.
 */
import { describe, expect, it } from 'vitest';
import {
  destinationTextualReason,
  validateDestination,
  DestinationError,
} from '../src/tools/destination-policy.mjs';

const ok = (u: string, hosts: string[] = []) => expect(destinationTextualReason(u, hosts)).toBeNull();
const blocked = (u: string, hosts: string[] = []) => expect(destinationTextualReason(u, hosts)).toMatch(/blocked|only http|not a valid/);

describe('destinationTextualReason', () => {
  it('allows public http(s) URLs and IP literals', () => {
    ok('https://example.com/x');
    ok('http://8.8.8.8/');
    ok('https://[2606:4700:4700::1111]/');
  });

  it('blocks non-http schemes', () => {
    blocked('file:///etc/passwd');
    blocked('data:text/html,hi');
    blocked('ftp://example.com/');
  });

  it('blocks private, loopback, link-local and reserved IPv4 literals', () => {
    for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.1.1', '172.31.9.9', '192.168.1.4', '169.254.169.254', '0.0.0.0', '100.100.100.200', '224.0.0.1', '255.255.255.255']) {
      blocked(`http://${ip}/`);
    }
  });

  it('blocks private IPv6 literals and IPv4-mapped forms', () => {
    blocked('http://[::1]/');
    blocked('http://[fe80::1]/');
    blocked('http://[fd00::5]/');
    blocked('http://[::ffff:127.0.0.1]/');
    blocked('http://[::ffff:10.0.0.1]/');
  });

  it('blocks numeric-host encodings that land in private space', () => {
    blocked('http://2130706433/'); // 127.0.0.1 decimal
    blocked('http://0x7f000001/');
    blocked('http://0177.0.0.1/'); // octal loopback
    blocked('http://0x7f.0.0.1/');
    blocked('http://127.1'); // inet_aton shorthand
  });

  it('blocks internal hostnames and malformed numerics', () => {
    blocked('http://localhost/');
    blocked('http://api.localhost/');
    blocked('http://printer.local/');
    blocked('http://db.internal/');
    blocked('http://300.300.300.300/');
  });

  it('rejects unparseable URLs', () => {
    blocked('not-a-url');
  });

  it('waives IP checks only for allowlisted hosts, never the scheme check', () => {
    ok('http://127.0.0.1:8080/probe', ['127.0.0.1']);
    blocked('http://169.254.169.254/', ['127.0.0.1']);
    blocked('file:///etc/passwd', ['127.0.0.1']);
  });
});

describe('validateDestination', () => {
  it('accepts a public host that resolves publicly', async () => {
    const verdict = await validateDestination('https://example.com/', { resolve: async () => ['93.184.216.34'] });
    expect(verdict.ok).toBe(true);
  });

  it('blocks a host that resolves to a private address (DNS rebinding shape)', async () => {
    const verdict = await validateDestination('https://evil.example.com/', { resolve: async () => ['10.1.2.3'] });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.code).toBe('blocked_destination');
  });

  it('fails closed on resolution errors and empty answers', async () => {
    const failing = await validateDestination('https://nx.example.com/', { resolve: async () => { throw new Error('ENOTFOUND'); } });
    expect(failing.ok).toBe(false);
    const empty = await validateDestination('https://nx.example.com/', { resolve: async () => [] });
    expect(empty.ok).toBe(false);
  });

  it('blocks textually-invalid destinations without touching the resolver', async () => {
    let resolverCalls = 0;
    const verdict = await validateDestination('http://127.0.0.1/', { resolve: async () => { resolverCalls++; return ['1.2.3.4']; } });
    expect(verdict.ok).toBe(false);
    expect(resolverCalls).toBe(0);
  });

  it('skips DNS for IP literals and allowlisted hosts', async () => {
    let resolverCalls = 0;
    const opts = {
      resolve: async () => { resolverCalls++; return ['1.2.3.4']; },
      allowedHosts: ['127.0.0.1'],
    };
    expect((await validateDestination('http://8.8.4.4/', opts)).ok).toBe(true);
    expect((await validateDestination('http://127.0.0.1:9000/', opts)).ok).toBe(true);
    expect(resolverCalls).toBe(0);
  });
});

describe('DestinationError', () => {
  it('carries the blocked_destination code', () => {
    const err = new DestinationError('nope');
    expect(err.code).toBe('blocked_destination');
    expect(err.message).toBe('nope');
  });
});
