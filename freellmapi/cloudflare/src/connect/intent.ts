/**
 * Storm Connect — connection intent (Phase 7).
 *
 * A user sentence ("connect my GitHub account", "به سرور من وصل شو") becomes a
 * Connection Intent: which registered connector the request names, what the
 * user wants to do, and which mission/run it belongs to.
 *
 * Resolution is data-driven: every connector's id and label are aliases by
 * default, and a service directory adds human aliases per connector. Adding a
 * service never means editing this module — register its connector and, if its
 * name is not what users type, its aliases.
 *
 * Nothing here guesses an auth method and nothing touches credentials: the
 * intent only says *which service*.
 */

import type { ConnectorRegistry } from './registry';

export type ConnectionIntentKind = 'connect_setup' | 'connect_manage' | 'connect_use';

/** Deterministic wording markers per intent kind. Data, not guessing: the first matching kind wins. */
const KIND_MARKERS: { kind: ConnectionIntentKind; markers: string[] }[] = [
  {
    kind: 'connect_manage',
    markers: [
      'مدیریت', 'مدیریت کن', 'بررسی اتصال', 'وضعیت اتصال', 'سلامت', 'تمدید', 'تازه کن', 'قطع کن', 'قطع اتصال', 'حذف اتصال',
      'manage', 'check connection', 'connection status', 'health', 'renew', 'refresh token', 'disconnect', 'revoke',
    ],
  },
  {
    kind: 'connect_use',
    markers: [
      'استفاده کن', 'استفاده از', 'از طریق', 'با اتصال', 'اتصال موجود', 'همین اتصال', 'با همین',
      'use the', 'use my', 'using', 'existing connection', 'with the existing', 'through the connection',
    ],
  },
  {
    kind: 'connect_setup',
    markers: ['متصل کن', 'وصل کن', 'وصل شو', 'اضافه کن', 'اتصال بده', 'اتصال جدید', 'اکانت من', 'اکانتم',
      'connect', 'add connection', 'link my', 'sign in to', 'log in to public'],
  },
];

/**
 * Classifies what the user wants from the connection: set one up, manage an
 * existing one, or use an existing one for an operation. A request that only
 * says "connect my account" is `connect_setup`; it never silently becomes a
 * decision to reuse an existing connection.
 */
export function classifyConnectionIntent(query: string): { kind: ConnectionIntentKind; matched_on: string } {
  const q = normalize(query);
  for (const { kind, markers } of KIND_MARKERS) {
    for (const marker of markers) {
      if (scoreFor(q, normalize(marker)) > 0) return { kind, matched_on: marker };
    }
  }
  return { kind: 'connect_setup', matched_on: '' };
}

export interface ConnectionIntent {
  intent_id: string;
  connector_id: string;
  service_name: string;
  provider: string;
  user_goal: string;
  /** What the user wants from the connection; see classifyConnectionIntent. */
  kind: ConnectionIntentKind;
  /** The wording that decided `kind`, empty when it fell back to connect_setup. */
  kind_matched_on: string;
  requested_capabilities: string[];
  context: Record<string, unknown>;
  mission_id: string | null;
  run_id: string | null;
  /** 0..1 — how specifically the sentence named this connector. */
  confidence: number;
  matched_on: string;
}

export interface IntentCandidate {
  connector_id: string;
  label: string;
  confidence: number;
}

export type IntentResolution =
  | {
      status: 'resolved';
      intent: ConnectionIntent;
      needs_clarification: false;
      question: null;
      candidates: [];
    }
  | {
      status: 'ambiguous' | 'unknown';
      intent: null;
      needs_clarification: true;
      /** Exactly one clarifying question, as the mission requires. */
      question: string;
      candidates: IntentCandidate[];
    };

export interface IntentInput {
  query: string;
  connector_id?: string | null;
  user_goal?: string | null;
  requested_capabilities?: string[];
  mission_id?: string | null;
  run_id?: string | null;
  context?: Record<string, unknown>;
}

interface ServiceEntry {
  connector_id: string;
  aliases: string[];
}

const directory = new Map<string, ServiceEntry>();

/** Registers human aliases for one connector. Idempotent per connector id. */
export function registerServiceAliases(connectorId: string, aliases: string[]): void {
  const id = connectorId.trim().toLowerCase();
  if (!id) return;
  const existing = directory.get(id);
  const merged = new Set([...(existing?.aliases ?? []), ...aliases.map((a) => a.trim().toLowerCase()).filter(Boolean)]);
  directory.set(id, { connector_id: id, aliases: [...merged] });
}

export function serviceAliases(connectorId: string): string[] {
  return directory.get(connectorId.trim().toLowerCase())?.aliases ?? [];
}

// Human spellings for the built-in services. This is data, not logic: a new
// connector works without an entry (its id and label are used).
registerServiceAliases('github', ['git hub', 'git', 'repositories', 'repos', 'گیت‌هاب', 'گیت هاب', 'مخزن']);
registerServiceAliases('cloudflare', ['cloud flare', 'cf', 'workers', 'r2', 'کلاودفلر', 'کلاود فلر']);
registerServiceAliases('telebothost', ['telebot host', 'telebot', 'bot host', 'تلبات']);
// "ربات" alone is what a user calls a Telegram bot, so it belongs to
// telegram-bot; TeleBotHost only keeps its own name.
registerServiceAliases('telegram-bot', ['telegram bot', 'bot api', 'tg bot', 'ربات تلگرام', 'بات تلگرام']);
registerServiceAliases('telegram-mtproto', ['mtproto', 'telegram mtproto', 'tdlib', 'telegram personal', 'حساب تلگرام', 'تلگرام شخصی', 'اکانت تلگرام']);
registerServiceAliases('ssh', ['ssh', 'sftp', 'server', 'remote server', 'vps', 'سرور', 'سرور من', 'اس‌اس‌اچ']);
registerServiceAliases('http', ['rest api', 'rest', 'http api', 'generic rest', 'generic api', 'api', 'http']);
registerServiceAliases('mcp', ['mcp server', 'model context protocol', 'ام‌سی‌پی']);
registerServiceAliases('browser-login', ['browser login', 'browser session', 'ورود مرورگر']);
registerServiceAliases('cli', ['cli', 'command line']);
registerServiceAliases('sdk', ['sdk', 'client library']);
registerServiceAliases('openconnector', ['open connector', 'openconnector']);

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u200c\u200f\u200e]/g, ' ')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreFor(query: string, term: string): number {
  if (!term) return 0;
  if (query === term) return 1;
  // A whole-word hit is a real match; a substring hit is weaker because short
  // aliases ("cf", "api") otherwise match unrelated sentences.
  const boundary = new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
  if (boundary.test(query)) return 0.9;
  if (term.length >= 4 && query.includes(term)) return 0.6;
  return 0;
}

function termsFor(connector: { id: string; label: string }): string[] {
  const terms = new Set<string>([normalize(connector.id), normalize(connector.label)]);
  for (const alias of serviceAliases(connector.id)) terms.add(normalize(alias));
  return [...terms].filter(Boolean);
}

/** Never fabricates an id: it is derived from mission/run when present. */
function intentId(runId: string | null | undefined, connectorId: string): string {
  return `int_${connectorId}_${runId && runId.trim() ? runId.trim() : crypto.randomUUID()}`;
}

export function resolveConnectionIntent(input: IntentInput, registry: ConnectorRegistry): IntentResolution {
  const query = normalize(String(input.query ?? ''));
  const goal = String(input.user_goal ?? input.query ?? '').trim();
  const connectors = registry.list();
  const explicit = input.connector_id
    ? registry.list().find((c) => c.id === String(input.connector_id).trim().toLowerCase())
    : undefined;

  const scored: { connector: { id: string; label: string }; score: number; term: string }[] = [];
  if (explicit) {
    scored.push({ connector: explicit, score: 1, term: 'connector_id' });
  }
  for (const connector of connectors) {
    if (explicit && connector.id === explicit.id) continue;
    let best = { score: 0, term: '' };
    for (const term of termsFor(connector)) {
      const score = scoreFor(query, term);
      if (score > best.score) best = { score, term };
    }
    if (best.score > 0) scored.push({ connector, score: best.score, term: best.term });
  }
  scored.sort((a, b) => b.score - a.score);

  const top = scored[0];
  if (!top) {
    return {
      status: 'unknown',
      intent: null,
      needs_clarification: true,
      question: `کدام سرویس را متصل کنم؟ یکی از این‌ها را بنویسید: ${connectors.map((c) => c.label).join('، ')}.`,
      candidates: [],
    };
  }

  const tied = scored.filter((s) => s.score === top.score);
  if (tied.length > 1) {
    // Only a genuine tie is ambiguous; a stronger hit wins outright.
    return {
      status: 'ambiguous',
      intent: null,
      needs_clarification: true,
      question: `منظور شما کدام سرویس است: ${tied.map((t) => t.connector.label).join(' یا ')}؟`,
      candidates: tied.map((t) => ({ connector_id: t.connector.id, label: t.connector.label, confidence: t.score })),
    };
  }

  const classification = classifyConnectionIntent(query);
  const intent: ConnectionIntent = {
    intent_id: intentId(input.run_id, top.connector.id),
    connector_id: top.connector.id,
    service_name: top.connector.id,
    provider: top.connector.label,
    user_goal: goal,
    kind: classification.kind,
    kind_matched_on: classification.matched_on,
    requested_capabilities: (input.requested_capabilities ?? []).map(String),
    context: input.context ?? {},
    mission_id: input.mission_id ?? null,
    run_id: input.run_id ?? null,
    confidence: top.score,
    matched_on: top.term,
  };
  return { status: 'resolved', intent, needs_clarification: false, question: null, candidates: [] };
}
