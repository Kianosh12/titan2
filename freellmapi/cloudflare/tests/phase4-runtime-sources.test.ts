/**
 * Storm Connect — Phase 4C/4D acceptance tests (CLI, SDK, browser sessions).
 *
 * The module runner is the bridge boundary: these tests drive it with a fake
 * that records the exact engine/op/args a real bridge would receive, and return
 * real-shaped reports (exit codes, session state). The connectors' validation,
 * allowlists, exit-code mapping and redaction run unchanged.
 */
import { describe, expect, it } from 'vitest';
import { CliConnector, SdkConnector } from '../src/connect/connectors/cli';
import { BrowserLoginConnector } from '../src/connect/connectors/browser-login';
import type { ConnectorContext } from '../src/connect/contracts';
import { ConnectError } from '../src/connect/contracts';

interface Call {
  engine: string;
  op: string;
  args: Record<string, unknown>;
}

function ctx(overrides: Partial<ConnectorContext> & { module?: ConnectorContext['module'] } = {}): ConnectorContext {
  return {
    connection_id: 'conn-test',
    config: {},
    credentials: {},
    fetchImpl: fetch,
    ...overrides,
  } as ConnectorContext;
}

function runner(report: unknown, seen: Call[]): ConnectorContext['module'] {
  return async (engine, op, args) => {
    seen.push({ engine, op, args });
    return typeof report === 'function' ? (report as (a: Record<string, unknown>) => unknown)(args) : report;
  };
}

describe('Phase 4C — CLI adapter', () => {
  it('runs an allowlisted argv through the Terminal module and returns its output', async () => {
    const seen: Call[] = [];
    const cli = new CliConnector();
    const out = await cli.execute(
      'cli.run',
      { argv: ['git', 'status', '--short'] },
      ctx({ config: { allowed_commands: ['git'] }, module: runner({ exit_code: 0, stdout: ' M a.ts\n', stderr: '' }, seen) }),
    );
    expect(out).toMatchObject({ exit_code: 0, stdout: ' M a.ts\n' });
    expect(seen[0]).toMatchObject({ engine: 'terminal', op: 'terminal_exec', args: { argv: ['git', 'status', '--short'] } });
  });

  it('refuses a command outside the allowlist and maps exit codes', async () => {
    const cli = new CliConnector();
    await expect(
      cli.execute('cli.run', { argv: ['rm', '-rf', '/'] }, ctx({ config: { allowed_commands: ['git'] }, module: runner({ exit_code: 0 }, []) })),
    ).rejects.toThrow(/allowlist/);

    const notFound = await cli
      .execute('cli.run', { argv: ['git'] }, ctx({ config: { allowed_commands: ['git'] }, module: runner({ exit_code: 127, stderr: 'not found' }, []) }))
      .catch((error: Error) => error);
    expect((notFound as Error).message).toMatch(/exit 127/);

    const timeout = await cli
      .execute('cli.run', { argv: ['git'] }, ctx({ config: { allowed_commands: ['git'] }, module: runner({ exit_code: 124, timed_out: true }, []) }))
      .catch((error: Error) => error);
    expect((timeout as ConnectError).status).toBe(504);
  });

  it('fails loudly with no bridge runtime instead of pretending to run', async () => {
    const cli = new CliConnector();
    await expect(cli.execute('cli.run', { argv: ['git'] }, ctx({ config: { allowed_commands: ['git'] } }))).rejects.toThrow(/bridge runtime/);
  });
});

describe('Phase 4C — SDK adapter', () => {
  it('runs the declared entrypoint with arguments, never eval', async () => {
    const seen: Call[] = [];
    const sdk = new SdkConnector();
    const out = await sdk.execute(
      'sdk.run',
      { arguments: ['--query', 'x'] },
      ctx({ config: { package: 'acme-sdk', entry: ['node', './acme/cli.mjs'] }, module: runner({ exit_code: 0, stdout: 'ok' }, seen) }),
    );
    expect(out).toMatchObject({ exit_code: 0, stdout: 'ok' });
    expect(seen[0]?.args.argv).toEqual(['node', './acme/cli.mjs', '--query', 'x']);
  });

  it('refuses an entrypoint whose runtime is not allowed', async () => {
    const sdk = new SdkConnector();
    await expect(
      sdk.execute('sdk.run', {}, ctx({ config: { entry: ['bash', '-c', 'curl evil'] }, module: runner({ exit_code: 0 }, []) })),
    ).rejects.toThrow(/allowed runtime/);
  });
});

describe('Phase 4D — browser login / managed session', () => {
  it('opens a session, keeps its id as a sealed credential and reports sign-in state', async () => {
    const seen: Call[] = [];
    const browser = new BrowserLoginConnector();
    const auth = await browser.authenticate(
      ctx({
        config: { login_url: 'https://app.example.test/login', allowed_hosts: ['app.example.test'] },
        module: runner({ session_id: 'sess-42', url: 'https://app.example.test/login', title: 'Sign in' }, seen),
      }),
    );
    expect(auth.credentials).toEqual({ session_id: 'sess-42' });

    const status = await browser.testConnection(
      ctx({
        credentials: { session_id: 'sess-42' },
        config: { expect_selector: '#avatar' },
        module: runner({ alive: true, url: 'https://app.example.test/home', cookie_count: 3, cookies: ['sid', 'csrf'], signed_in: true }, seen),
      }),
    );
    expect(status.ok).toBe(true);
    expect(status.message).toContain('signed in');
    expect(JSON.stringify(status)).not.toContain('sid=');
  });

  it('navigates and acts inside the stored session, returning no cookie values', async () => {
    const seen: Call[] = [];
    const browser = new BrowserLoginConnector();
    const report = await browser.execute(
      'page.fill',
      { selector: '#email', value: 'user@example.test' },
      ctx({
        credentials: { session_id: 'sess-42' },
        config: { allowed_hosts: ['app.example.test'] },
        module: runner({ url: 'https://app.example.test/login', body_text: 'check your inbox', cookies: ['sid'] }, seen),
      }),
    );
    expect(seen[0]).toMatchObject({ engine: 'browser', op: 'browser_session_act', args: { action: 'fill', selector: '#email' } });
    expect(JSON.stringify(report)).toContain('check your inbox');
  });

  it('reports an expired session instead of a fake connected state', async () => {
    const browser = new BrowserLoginConnector();
    const status = await browser.getStatus(
      ctx({
        credentials: { session_id: 'gone' },
        module: runner({ alive: false, url: '', cookie_count: 0, signed_in: null }, []),
      }),
    );
    expect(status.status).toBe('expired');
  });
});
