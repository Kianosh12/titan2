/**
 * Storm Connect — Telegram Bot API connector (Phase 4 universal integration).
 *
 * Real calls to `https://api.telegram.org/bot<token>/<method>` with the token
 * issued by @BotFather. A bot token is a bearer credential embedded in the URL,
 * so every error this class raises is scrubbed of the token before it can reach
 * a log, an audit row or the chat. It reaches only bots — a personal account is
 * a different connector (`telegram-mtproto`).
 */
import { ConnectError, type AuthResult, type Connector, type ConnectorCapability, type ConnectorContext, type StatusResult, type TestResult } from '../contracts';
import { asConnectError } from './failure';
import { httpCall, optionalBoolean, optionalInt, optionalString, requireString, sanitize } from './http';

const API_BASE = 'https://api.telegram.org';

const CAPABILITIES: ConnectorCapability[] = [
  { id: 'bot.me', description: 'Identity of the bot behind the token', access: 'read' },
  { id: 'bot.updates', description: 'Pending updates for a bot without a webhook', access: 'read', args: ['offset', 'limit', 'timeout'] },
  { id: 'bot.webhook', description: 'Current webhook of the bot', access: 'read' },
  { id: 'bot.webhook.set', description: 'Point the bot at a webhook URL (destructive)', access: 'restricted', args: ['url', 'secret_token', 'drop_pending_updates'] },
  { id: 'bot.webhook.delete', description: 'Remove the webhook so polling works again', access: 'write', args: ['drop_pending_updates'] },
  { id: 'chat.get', description: 'One chat by id or @username', access: 'read', args: ['chat_id'] },
  { id: 'chat.member', description: 'One member of a chat', access: 'read', args: ['chat_id', 'user_id'] },
  { id: 'message.send', description: 'Send a text message', access: 'write', args: ['chat_id', 'text', 'parse_mode'] },
  { id: 'file.get', description: 'Resolve a file_id to its size and path metadata', access: 'read', args: ['file_id'] },
];

const TOKEN_PATTERN = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;

export class TelegramBotConnector implements Connector {
  readonly id = 'telegram-bot';
  readonly label = 'Telegram Bot API';
  readonly description =
    'Bots created with @BotFather: identity, updates, webhook, chat members and messages through the Bot API. The token stays in the Vault; only the bot it belongs to is shown.';
  readonly auth = 'api_token' as const;

  getCapabilities(): ConnectorCapability[] {
    return CAPABILITIES.map((capability) => ({ ...capability }));
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    requiredToken(ctx);
    return {
      status: 'connected',
      message: 'Telegram bot token accepted for storage; the bot behind it is proven by the connection test.',
    };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    try {
      const me = await this.call(ctx, 'getMe', {});
      return {
        ok: true,
        message: `Telegram bot works${me.username ? ` as @${String(me.username)}` : ''}`,
        details: { bot_id: me.id ?? null, username: me.username ?? null, http_status: 200 },
      };
    } catch (error) {
      const failure = asConnectError(error, 'Telegram Bot API');
      return { ok: false, message: failure.message, details: { http_status: statusOf(failure), code: 'unauthorized' } };
    }
  }

  async getStatus(ctx: ConnectorContext): Promise<StatusResult> {
    const test = await this.testConnection(ctx);
    return { status: test.ok ? 'connected' : 'error', message: test.message, details: test.details };
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    try {
      switch (capability) {
        case 'bot.me':
          return sanitize(await this.call(ctx, 'getMe', {}));
        case 'bot.updates': {
          const payload: Record<string, unknown> = {};
          const offset = optionalInt(args, 'offset', 0, 2_147_483_647);
          if (offset !== undefined) payload.offset = offset;
          const limit = optionalInt(args, 'limit', 1, 100);
          if (limit !== undefined) payload.limit = limit;
          const timeout = optionalInt(args, 'timeout', 0, 50);
          if (timeout !== undefined) payload.timeout = timeout;
          return sanitize(await this.call(ctx, 'getUpdates', payload));
        }
        case 'bot.webhook':
          return sanitize(await this.call(ctx, 'getWebhookInfo', {}));
        case 'bot.webhook.set': {
          const url = requireString(args, 'url', { max: 2000 });
          if (!/^https:\/\//.test(url)) throw new ConnectError('invalid_request', "'url' must be an https URL", 400);
          const payload: Record<string, unknown> = { url };
          const secret = optionalString(args, 'secret_token', { max: 256 });
          if (secret) payload.secret_token = secret;
          const drop = optionalBoolean(args, 'drop_pending_updates');
          if (drop !== undefined) payload.drop_pending_updates = drop;
          return sanitize(await this.call(ctx, 'setWebhook', payload));
        }
        case 'bot.webhook.delete': {
          const drop = optionalBoolean(args, 'drop_pending_updates');
          return sanitize(await this.call(ctx, 'deleteWebhook', drop === undefined ? {} : { drop_pending_updates: drop }));
        }
        case 'chat.get':
          return sanitize(await this.call(ctx, 'getChat', { chat_id: chatArg(args) }));
        case 'chat.member':
          return sanitize(
            await this.call(ctx, 'getChatMember', {
              chat_id: chatArg(args),
              user_id: requireString(args, 'user_id', { max: 30, pattern: /^-?\d+$/ }),
            }),
          );
        case 'message.send': {
          const payload: Record<string, unknown> = {
            chat_id: chatArg(args),
            text: requireString(args, 'text', { max: 4096 }),
          };
          const parseMode = optionalString(args, 'parse_mode', { max: 20 });
          if (parseMode) payload.parse_mode = parseMode;
          return sanitize(await this.call(ctx, 'sendMessage', payload));
        }
        case 'file.get':
          return sanitize(await this.call(ctx, 'getFile', { file_id: requireString(args, 'file_id', { max: 200 }) }));
        default:
          throw new ConnectError('unknown_capability', `Telegram Bot API has no capability '${capability}'`, 404);
      }
    } catch (error) {
      throw asConnectError(error, `Telegram Bot API ${capability}`);
    }
  }

  /** One Bot API call; the token is in the path, so every failure is scrubbed. */
  private async call(ctx: ConnectorContext, method: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const token = requiredToken(ctx);
    let result;
    try {
      result = await httpCall({
        fetchImpl: ctx.fetchImpl,
        method: 'POST',
        url: `${API_BASE}/bot${token}/${method}`,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
        acceptStatus: [400, 401, 403, 404, 409, 429],
        label: `Telegram Bot API ${method}`,
      });
    } catch (error) {
      throw scrubbed(error, token);
    }
    const body = (result.json ?? {}) as { ok?: boolean; result?: unknown; description?: string; error_code?: number };
    if (body.ok !== true) {
      const message = typeof body.description === 'string' ? body.description : `Telegram answered HTTP ${result.status}`;
      throw new ConnectError('connector_error', scrubText(message, token), body.error_code ?? result.status);
    }
    return (body.result ?? {}) as Record<string, unknown>;
  }
}

function requiredToken(ctx: ConnectorContext): string {
  const token = typeof ctx.credentials.token === 'string' ? ctx.credentials.token.trim() : '';
  if (!token) throw new ConnectError('invalid_request', "credential 'token' is required for Telegram Bot API", 400);
  if (!TOKEN_PATTERN.test(token)) {
    throw new ConnectError('invalid_request', 'Telegram bot token must look like "123456789:AA…" from @BotFather', 400);
  }
  return token;
}

function chatArg(args: Record<string, unknown>): string {
  return requireString(args, 'chat_id', { max: 200 });
}

function scrubText(text: string, token: string): string {
  return text.split(token).join('[redacted]');
}

function scrubbed(error: unknown, token: string): Error {
  if (error instanceof Error) {
    const clean = scrubText(error.message, token);
    if (clean !== error.message) return new Error(clean);
    return error;
  }
  return new Error('Telegram Bot API call failed');
}

function statusOf(error: Error): number | null {
  return error instanceof ConnectError ? error.status : null;
}
