/**
 * Telegram MTProto engine for the bridge (Phase 4).
 *
 * Why here: a personal Telegram account needs a long-lived MTProto session. The
 * session key is a credential, so it must never enter the Cloudflare Worker, a
 * log line or an SSE event. It lives in the bridge workspace:
 *
 *   <FREEPI_WORKSPACE_ROOT>/.telegram/sessions/<name>.session   (mode 0600)
 *   <FREEPI_WORKSPACE_ROOT>/.telegram/sessions/<name>.meta.json (mode 0600)
 *
 * and only non-secret summaries (`{ authorized, user }`, message text) are sent
 * back over the socket. api_id/api_hash come from the bridge environment
 * (TELEGRAM_API_ID / TELEGRAM_API_HASH) — never from the Worker.
 *
 * The GramJS package is loaded lazily: without it every op answers a structured
 * `telegram_runtime_missing` instead of pretending to work.
 */
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SESSION_DIR = '.telegram/sessions';
const MAX_LIMIT = 100;

function root() {
  const value = process.env.FREEPI_WORKSPACE_ROOT;
  if (!value) throw failure('telegram_runtime_missing', 'FREEPI_WORKSPACE_ROOT is not set on the bridge');
  return value;
}

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function sessionPaths(name) {
  const safe = String(name ?? '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(safe)) throw failure('invalid_args', 'session_name must be 1-64 letters, digits, - or _');
  const dir = path.join(root(), SESSION_DIR);
  return { dir, file: path.join(dir, `${safe}.session`), meta: path.join(dir, `${safe}.meta.json`) };
}

async function ensureDir(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});
}

async function readSession(paths) {
  try {
    const value = (await readFile(paths.file, 'utf8')).trim();
    return value || null;
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeSecret(file, value) {
  await writeFile(file, value, { mode: 0o600 });
  await chmod(file, 0o600).catch(() => {});
}

async function readMeta(paths) {
  try {
    return JSON.parse(await readFile(paths.meta, 'utf8'));
  } catch {
    return {};
  }
}

async function credentials() {
  const apiId = Number(process.env.TELEGRAM_API_ID ?? '');
  const apiHash = String(process.env.TELEGRAM_API_HASH ?? '');
  if (!Number.isInteger(apiId) || apiId <= 0 || apiHash.length < 16) {
    throw failure(
      'telegram_runtime_missing',
      'TELEGRAM_API_ID and TELEGRAM_API_HASH must be set on the bridge (create an app at https://my.telegram.org/apps)',
    );
  }
  return { apiId, apiHash };
}

let clientFactory = null;

/** Tests inject a GramJS-shaped fake; production loads the real package. */
export function setClientFactory(factory) {
  clientFactory = factory;
}

async function makeClient(sessionString, apiId) {
  if (clientFactory) return clientFactory(sessionString, apiId);
  let telegram;
  try {
    telegram = await import('telegram');
  } catch {
    throw failure('telegram_runtime_missing', "the 'telegram' (GramJS) package is not installed on the bridge: run npm install in bridge/");
  }
  const { TelegramClient } = telegram;
  const { StringSession } = await import('telegram/sessions/index.js');
  return new TelegramClient(new StringSession(sessionString ?? ''), apiId, process.env.TELEGRAM_API_HASH, {
    connectionRetries: 2,
    useWSS: true,
    deviceModel: 'Storm Connect',
    langCode: 'en',
  });
}

function userView(me) {
  if (!me) return null;
  return {
    id: typeof me.id === 'bigint' ? me.id.toString() : me.id,
    username: me.username ?? null,
    first_name: me.firstName ?? null,
    phone: me.phone ? `…${String(me.phone).slice(-4)}` : null,
  };
}

async function withClient(sessionName, fn, options = {}) {
  const { apiId } = await credentials();
  const paths = sessionPaths(sessionName);
  await ensureDir(paths.dir);
  const session = await readSession(paths);
  if (!session && options.requireSession !== false) {
    throw failure('telegram_auth_required', `no MTProto session named '${sessionName}': run login.start first`);
  }
  const client = await makeClient(session, apiId);
  await client.connect();
  try {
    return await fn(client, paths);
  } finally {
    await client.disconnect().catch(() => {});
  }
}

async function saveSession(client, paths) {
  const value = client.session?.save?.() ?? '';
  if (!value) throw failure('telegram_session_failed', 'the client produced no session string');
  await writeSecret(paths.file, value);
  return true;
}

const ops = {
  async 'session.status'(args) {
    const paths = sessionPaths(args.session_name);
    const session = await readSession(paths);
    if (!session) return { session: args.session_name, authorized: false };
    const result = await withClient(args.session_name, async (client) => {
      const me = await client.getMe().catch(() => null);
      return { authorized: Boolean(me), user: userView(me) };
    });
    return { session: args.session_name, ...result };
  },

  async 'login.start'(args) {
    const phone = String(args.phone ?? '');
    if (!/^\+?\d{6,20}$/.test(phone)) throw failure('invalid_args', 'phone must be an international number');
    const meta = await readMeta(sessionPaths(args.session_name));
    return withClient(
      args.session_name,
      async (client, paths) => {
        const { apiId, apiHash } = await credentials();
        const sent = await client.sendCode({ apiId, apiHash }, phone);
        await saveSession(client, paths);
        await writeSecret(
          paths.meta,
          JSON.stringify({ phone, phone_code_hash: sent.phoneCodeHash, stage: 'code', created_at: new Date().toISOString() }),
        );
        return { session: args.session_name, code_sent: true, phone_code_hash: sent.phoneCodeHash, is_code_via_app: Boolean(sent.isCodeViaApp) };
      },
      { requireSession: false },
    );
  },

  async 'login.code'(args) {
    const phone = String(args.phone ?? '');
    const code = String(args.code ?? '');
    const phoneCodeHash = String(args.phone_code_hash ?? '');
    if (!code) throw failure('invalid_args', 'code is required');
    if (!phoneCodeHash) throw failure('invalid_args', 'phone_code_hash is required (from login.start)');
    return withClient(args.session_name, async (client, paths) => {
      try {
        await client.signIn({ phoneNumber: phone, phoneCode: code, phoneCodeHash });
        await saveSession(client, paths);
        const me = await client.getMe().catch(() => null);
        await writeSecret(paths.meta, JSON.stringify({ phone, stage: 'authorized', authorized_at: new Date().toISOString() }));
        return { session: args.session_name, authorized: true, user: userView(me) };
      } catch (error) {
        const name = error?.errorMessage ?? error?.message ?? '';
        if (String(name).includes('SESSION_PASSWORD_NEEDED') || String(error?.code) === 'SESSION_PASSWORD_NEEDED') {
          await saveSession(client, paths);
          return { session: args.session_name, authorized: false, needs_password: true };
        }
        throw failure('telegram_code_invalid', String(name) || 'Telegram rejected the login code');
      }
    });
  },

  async 'login.password'(args) {
    const password = String(args.password ?? '');
    if (!password) throw failure('invalid_args', 'password is required');
    return withClient(args.session_name, async (client, paths) => {
      try {
        const { computeCheck } = await import('telegram/Password.js');
        const telegram = await import('telegram');
        const passwordInfo = await client.invoke(new telegram.Api.account.GetPassword());
        await client.invoke(new telegram.Api.auth.CheckPassword({ password: await computeCheck(passwordInfo, password) }));
        await saveSession(client, paths);
        const me = await client.getMe().catch(() => null);
        await writeSecret(paths.meta, JSON.stringify({ stage: 'authorized', authorized_at: new Date().toISOString() }));
        return { session: args.session_name, authorized: true, user: userView(me) };
      } catch (error) {
        throw failure('telegram_password_invalid', error?.errorMessage ?? error?.message ?? 'Telegram rejected the password');
      }
    });
  },

  async logout(args) {
    const paths = sessionPaths(args.session_name);
    const session = await readSession(paths);
    if (!session) return { session: args.session_name, logged_out: true };
    const result = await withClient(args.session_name, async (client) => {
      await client.invoke(new (await import('telegram')).Api.auth.LogOut()).catch(() => null);
      return { logged_out: true };
    });
    await rm(paths.file, { force: true });
    await rm(paths.meta, { force: true });
    return { session: args.session_name, ...result };
  },

  async 'dialogs.list'(args) {
    const limit = Math.min(Math.max(Number(args.limit) || 20, 1), MAX_LIMIT);
    return withClient(args.session_name, async (client) => {
      const dialogs = await client.getDialogs({ limit });
      return {
        dialogs: dialogs.map((dialog) => ({
          id: dialog.id ? String(dialog.id) : null,
          title: dialog.title ?? null,
          is_user: Boolean(dialog.isUser),
          is_group: Boolean(dialog.isGroup),
          is_channel: Boolean(dialog.isChannel),
          unread_count: dialog.unreadCount ?? 0,
        })),
      };
    });
  },

  async 'messages.list'(args) {
    const limit = Math.min(Math.max(Number(args.limit) || 20, 1), MAX_LIMIT);
    return withClient(args.session_name, async (client) => {
      const messages = await client.getMessages(String(args.peer ?? ''), { limit });
      return {
        messages: messages.map((message) => ({
          id: message.id,
          date: message.date ? new Date(message.date * 1000).toISOString() : null,
          text: typeof message.message === 'string' ? message.message : '',
          out: Boolean(message.out),
        })),
      };
    });
  },

  async 'messages.send'(args) {
    const text = String(args.text ?? '');
    if (!text) throw failure('invalid_args', 'text is required');
    return withClient(args.session_name, async (client) => {
      const sent = await client.sendMessage(String(args.peer ?? ''), { message: text });
      return { sent: true, message_id: sent?.id ?? null, date: sent?.date ? new Date(sent.date * 1000).toISOString() : null };
    });
  },
};

export async function runTelegramOp(op, args = {}, context = {}) {
  const handler = ops[op];
  if (!handler) throw failure('telegram_runtime_missing', `unknown telegram op '${op}'`);
  try {
    return await handler({ ...args, workspaceRoot: context.workspaceRoot });
  } catch (error) {
    if (error?.code) throw error;
    throw failure('telegram_error', error instanceof Error ? error.message : String(error));
  }
}

export { ops };
