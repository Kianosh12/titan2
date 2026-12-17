/**
 * Storm Connect — Telegram personal account over MTProto (Phase 4).
 *
 * A personal account cannot be driven from the Worker: MTProto needs a long-lived
 * socket, an api_id/api_hash pair and a session key that must never leave the
 * runtime. So this connector is a thin, honest proxy: every operation runs in
 * the bridge's `telegram` engine (bridge/telegram-ops.mjs), the session file
 * lives under the bridge workspace with mode 0600, and only non-secret results
 * cross back. If the bridge or the `telegram` library is missing, the connector
 * fails with that reason — it never pretends to be connected.
 *
 * Login is a bootstrap flow: `session.login_start` asks Telegram to send a code,
 * `session.login_code` (and `session.login_password` for 2FA) complete it. Those
 * capabilities are marked `bootstrap` so they may run while the connection is
 * still `pending`; after the session is authorized the connection is validated
 * into `connected`.
 */
import { ConnectError, type AuthResult, type Connector, type ConnectorCapability, type ConnectorContext, type StatusResult, type TestResult } from '../contracts';
import { optionalInt, requireString, sanitize } from './http';

const CAPABILITIES: ConnectorCapability[] = [
  { id: 'session.status', description: 'Whether the stored MTProto session is authorized', access: 'read', bootstrap: true },
  { id: 'session.login_start', description: 'Send a login code to a phone number (bootstrap)', access: 'write', args: ['phone'], bootstrap: true },
  { id: 'session.login_code', description: 'Submit the login code Telegram sent (bootstrap)', access: 'write', args: ['phone', 'code', 'phone_code_hash'], bootstrap: true },
  { id: 'session.login_password', description: 'Submit the two-step verification password (bootstrap)', access: 'write', args: ['password'], bootstrap: true },
  { id: 'session.logout', description: 'Log the session out on Telegram and delete it locally (destructive)', access: 'restricted', bootstrap: true },
  { id: 'dialogs.list', description: 'Recent dialogs of the account', access: 'read', args: ['limit'] },
  { id: 'messages.list', description: 'Recent messages of one peer', access: 'read', args: ['peer', 'limit'] },
  { id: 'messages.send', description: 'Send a text message to one peer', access: 'write', args: ['peer', 'text'] },
];

export class TelegramMtprotoConnector implements Connector {
  readonly id = 'telegram-mtproto';
  readonly label = 'Telegram (personal, MTProto)';
  readonly description =
    'A personal Telegram account through MTProto in the bridge runtime. The session stays on the bridge with 0600 permissions; only message text and dialog metadata cross back. Requires TELEGRAM_API_ID/TELEGRAM_API_HASH in the bridge environment and the `telegram` (GramJS) package.';
  /** Nothing the user types at connect time is stored: the session is bridge-side. */
  readonly auth = 'none' as const;

  getCapabilities(): ConnectorCapability[] {
    return CAPABILITIES.map((capability) => ({ ...capability }));
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    const module = requireModule(ctx);
    const session = sessionName(ctx);
    const status = await module('telegram', 'session.status', { session_name: session });
    if (status && (status as Record<string, unknown>).authorized === true) {
      return {
        status: 'connected',
        message: `MTProto session '${session}' is authorized`,
      };
    }
    return {
      status: 'pending',
      message: `MTProto session '${session}' exists but is not authorized yet: run session.login_start with the phone number`,
    };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    try {
      const module = requireModule(ctx);
      const session = sessionName(ctx);
      const status = sanitize(await module('telegram', 'session.status', { session_name: session })) as Record<string, unknown>;
      if (status.authorized === true) {
        const user = status.user as Record<string, unknown> | undefined;
        return { ok: true, message: `MTProto session works${user?.username ? ` as @${String(user.username)}` : ''}`, details: { session, user: user ?? null } };
      }
      return { ok: false, message: 'MTProto session is not authorized', details: { code: 'authentication', session } };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error), details: { code: 'runtime_unavailable' } };
    }
  }

  async getStatus(ctx: ConnectorContext): Promise<StatusResult> {
    const test = await this.testConnection(ctx);
    return { status: test.ok ? 'connected' : 'pending', message: test.message, details: test.details };
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    const module = requireModule(ctx);
    const session = sessionName(ctx);
    switch (capability) {
      case 'session.status':
        return sanitize(await module('telegram', 'session.status', { session_name: session }));
      case 'session.login_start':
        return sanitize(
          await module('telegram', 'login.start', {
            session_name: session,
            phone: requireString(args, 'phone', { max: 32, pattern: /^\+?\d{6,20}$/ }),
          }),
        );
      case 'session.login_code':
        return sanitize(
          await module('telegram', 'login.code', {
            session_name: session,
            phone: requireString(args, 'phone', { max: 32, pattern: /^\+?\d{6,20}$/ }),
            code: requireString(args, 'code', { max: 16 }),
            phone_code_hash: requireString(args, 'phone_code_hash', { max: 200 }),
          }),
        );
      case 'session.login_password':
        return sanitize(
          await module('telegram', 'login.password', {
            session_name: session,
            password: requireString(args, 'password', { max: 512 }),
          }),
        );
      case 'session.logout':
        return sanitize(await module('telegram', 'logout', { session_name: session }));
      case 'dialogs.list': {
        const limit = optionalInt(args, 'limit', 1, 100) ?? 20;
        return sanitize(await module('telegram', 'dialogs.list', { session_name: session, limit }));
      }
      case 'messages.list': {
        const limit = optionalInt(args, 'limit', 1, 100) ?? 20;
        return sanitize(
          await module('telegram', 'messages.list', {
            session_name: session,
            peer: requireString(args, 'peer', { max: 200 }),
            limit,
          }),
        );
      }
      case 'messages.send':
        return sanitize(
          await module('telegram', 'messages.send', {
            session_name: session,
            peer: requireString(args, 'peer', { max: 200 }),
            text: requireString(args, 'text', { max: 4096 }),
          }),
        );
      default:
        throw new ConnectError('unknown_capability', `Telegram MTProto has no capability '${capability}'`, 404);
    }
  }
}

function requireModule(ctx: ConnectorContext): NonNullable<ConnectorContext['module']> {
  if (!ctx.module) {
    throw new ConnectError(
      'connector_error',
      'the Telegram MTProto runtime is not available: this worker has no bridge module runner configured',
      503,
    );
  }
  return ctx.module;
}

function sessionName(ctx: ConnectorContext): string {
  const raw = ctx.config.session ?? 'main';
  const name = String(raw).trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
    throw new ConnectError('invalid_request', "config 'session' must be 1-64 letters, digits, '-' or '_'", 400);
  }
  return name;
}
