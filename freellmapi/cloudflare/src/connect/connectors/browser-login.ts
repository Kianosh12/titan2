/**
 * Storm Connect — Phase 4D browser-login source adapter.
 *
 * For services with no usable API or OAuth: one managed browser session on the
 * bridge (the only place Chromium runs), driven step by step. The session id
 * is the single thing Storm stores — sealed in the vault like any credential —
 * and it is NOT an API token: the connection's `authentication_type` stays
 * `browser_session`, so nothing can mistake it for an OAuth/API credential.
 *
 * Cookie and storage state never leave the bridge process: every answer here
 * carries names/counts only, never values, so nothing can reach a prompt, a
 * chat message or a log.
 *
 * Human hand-off (MFA, CAPTCHA, e-mail/device confirmation) is the normal case:
 * `session.status` reports `signed_in: false` and the agent asks the user only
 * for that step, then continues the same run once the session reports true.
 */
import { ConnectError } from '../contracts';
import type {
  AuthResult,
  Connector,
  ConnectorAuthMethod,
  ConnectorCapability,
  ConnectorContext,
  StatusResult,
  TestResult,
} from '../contracts';

const MAX_TEXT = 2_000;

type ModuleRunner = NonNullable<ConnectorContext['module']>;

interface SessionReport {
  session_id?: string;
  alive?: boolean;
  url?: string;
  title?: string;
  http_status?: number | null;
  cookie_count?: number;
  cookies?: string[];
  signed_in?: boolean | null;
  body_text?: string;
}

function runner(ctx: ConnectorContext): ModuleRunner {
  if (!ctx.module) {
    throw new ConnectError(
      'connector_error',
      'the bridge runtime is not available in this environment (no Browser module runner configured)',
      503,
    );
  }
  return ctx.module;
}

function allowedHosts(ctx: ConnectorContext): string[] {
  const raw = ctx.config.allowed_hosts;
  return Array.isArray(raw) ? raw.map((h) => String(h)) : [];
}

function sessionId(ctx: ConnectorContext): string {
  const id = ctx.credentials.session_id;
  if (!id) {
    throw new ConnectError('connector_error', 'no browser session is stored for this connection; re-run the connection test to open one', 502);
  }
  return id;
}

async function browse(ctx: ConnectorContext, op: string, args: Record<string, unknown>): Promise<SessionReport> {
  return (await runner(ctx)('browser', op, args)) as SessionReport;
}

async function status(ctx: ConnectorContext): Promise<SessionReport> {
  const report = await browse(ctx, 'browser_session_status', {
    session_id: sessionId(ctx),
    ...(typeof ctx.config.expect_selector === 'string' ? { expect_selector: ctx.config.expect_selector } : {}),
  });
  return report;
}

export class BrowserLoginConnector implements Connector {
  readonly id = 'browser';
  readonly label = 'Browser Login';
  readonly description =
    'A managed browser session on the bridge for services without API/OAuth: navigate, fill, submit, and hand MFA/CAPTCHA back to the user for that step only.';
  readonly auth: ConnectorAuthMethod = 'browser_session';

  getCapabilities(): ConnectorCapability[] {
    return [
      { id: 'session.status', description: 'Session health, current URL, cookie count and sign-in hint', access: 'read' },
      { id: 'page.navigate', description: 'Navigate the managed session to an allowed URL', access: 'read', args: ['url'] },
      { id: 'page.fill', description: 'Fill one field in the managed session', access: 'write', args: ['selector', 'value'], risk_level: 'high' },
      { id: 'page.click', description: 'Click one element in the managed session', access: 'write', args: ['selector'], risk_level: 'high' },
      { id: 'session.open', description: 'Open (or reopen) the browser session at the login URL', access: 'write' },
      { id: 'session.close', description: 'Close the managed browser session', access: 'write' },
    ];
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    runner(ctx);
    const loginUrl = String(ctx.config.login_url ?? '').trim();
    if (!/^https?:\/\//i.test(loginUrl)) throw new ConnectError('invalid_request', 'config.login_url must be an http(s) URL', 400);
    if (ctx.credentials.session_id) {
      const probe = await status(ctx).catch(() => null);
      if (probe?.alive) return { status: 'connected', message: 'existing browser session reused' };
    }
    const opened = await browse(ctx, 'browser_session_open', { login_url: loginUrl, allowed_hosts: allowedHosts(ctx) });
    if (!opened?.session_id) throw new ConnectError('connector_error', 'the bridge did not return a session id', 502);
    return {
      status: 'connected',
      message: `browser session opened at ${String(opened.url ?? loginUrl)}`,
      credentials: { session_id: String(opened.session_id) },
    };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    try {
      const report = await status(ctx);
      if (!report.alive) return { ok: false, message: 'browser session is gone; reopen it to continue the login' };
      const signedIn = report.signed_in === true ? 'signed in' : report.signed_in === false ? 'sign-in not confirmed yet' : 'sign-in state unknown';
      return { ok: true, message: `${String(report.url ?? '')} — ${signedIn} (${Number(report.cookie_count ?? 0)} cookies on the bridge)` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message.slice(0, 300) : 'browser session test failed' };
    }
  }

  async getStatus(ctx: ConnectorContext): Promise<StatusResult> {
    try {
      const report = await status(ctx);
      return {
        status: report.alive ? 'connected' : 'expired',
        details: {
          url: report.url ?? null,
          title: report.title ?? null,
          cookies: report.cookie_count ?? 0,
          signed_in: report.signed_in ?? null,
          authentication_type: 'browser_session',
        },
      };
    } catch (error) {
      return { status: 'error', message: error instanceof Error ? error.message.slice(0, 200) : 'browser session unreachable' };
    }
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    switch (capability) {
      case 'session.status':
        return status(ctx);
      case 'session.open': {
        const loginUrl = String(args.login_url ?? ctx.config.login_url ?? '');
        const opened = await browse(ctx, 'browser_session_open', { login_url: loginUrl, allowed_hosts: allowedHosts(ctx) });
        return opened;
      }
      case 'session.close':
        return browse(ctx, 'browser_session_close', { session_id: ctx.credentials.session_id ?? '' });
      case 'page.navigate': {
        const url = String(args.url ?? '');
        if (!/^https?:\/\//i.test(url)) throw new ConnectError('invalid_request', "'url' must be an http(s) URL", 400);
        return browse(ctx, 'browser_session_navigate', { session_id: sessionId(ctx), url, allowed_hosts: allowedHosts(ctx) });
      }
      case 'page.fill':
      case 'page.click': {
        const selector = String(args.selector ?? '');
        if (!selector) throw new ConnectError('invalid_request', "'selector' is required", 400);
        const report = await browse(ctx, 'browser_session_act', {
          session_id: sessionId(ctx),
          action: capability === 'page.fill' ? 'fill' : 'click',
          selector,
          ...(capability === 'page.fill' ? { value: String(args.value ?? '') } : {}),
        });
        return { ...report, body_text: String(report.body_text ?? '').slice(0, MAX_TEXT) };
      }
      default:
        throw new ConnectError('unknown_capability', `browser has no capability '${capability}'`, 400);
    }
  }
}
