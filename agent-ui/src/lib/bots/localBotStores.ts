/**
 * Durable browser storage for Personal Bots on localStorage — the SPA's
 * persistence layer behind the Nora store contracts. Same owner-scoping
 * rules as the SQLite adapter: a bot under another owner is unreadable
 * and unlistable here. Data survives refreshes the same way chat history
 * already does in this app.
 */

import type { AgentDefinition } from '../../../../agent-max/domain/agents/agent-definition.js'
import type { PersonalBot } from '../../../../agent-max/domain/bots/personal-bot.js'
import type {
  AgentId,
  BotId,
  ConversationId,
  OwnerId,
} from '../../../../agent-max/domain/identifiers.js'
import {
  AgentIdOf,
  BotIdOf,
  ConversationIdOf,
  OwnerIdOf,
} from '../../../../agent-max/domain/identifiers.js'
import { assertValidAgentDefinition } from '../../../../agent-max/domain/agents/agent-definition.js'
import { assertValidPersonalBot } from '../../../../agent-max/domain/bots/personal-bot.js'
import { NoraError } from '../../../../agent-max/domain/errors.js'
import type { AgentStore, PersonalBotRecord, PersonalBotStore } from '../../../../agent-max/engine/contracts/stores.js'

const BOTS_KEY = 'agentmax:personal-bots'
const BINDINGS_KEY = 'agentmax:bot-conversations'
const DEFINITIONS_KEY = 'agentmax:agent-definitions'

function readJson<T>(key: string, fallback: T): T {
  const raw = window.localStorage.getItem(key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  window.localStorage.setItem(key, JSON.stringify(value));
}

interface BotRow {
  bot: PersonalBot;
  conversationIds: ConversationId[];
}

interface DefinitionRow {
  agentId: string;
  ownerId: string;
  version: number;
  definition: AgentDefinition;
}

export class LocalStorageAgentStore implements AgentStore {
  async save(definition: AgentDefinition): Promise<void> {
    assertValidAgentDefinition(definition);
    const rows = readJson<DefinitionRow[]>(DEFINITIONS_KEY, []);
    const without = rows.filter((row) => !(row.agentId === definition.id && row.version === definition.version));
    if (without.length !== rows.length - 1 && without.length !== rows.length) {
      throw new NoraError({ category: 'internal_engine_error', message: 'agent definition version conflict' });
    }
    without.push({ agentId: definition.id, ownerId: definition.ownerId, version: definition.version, definition });
    writeJson(DEFINITIONS_KEY, without);
  }

  private rows(): DefinitionRow[] {
    return readJson<DefinitionRow[]>(DEFINITIONS_KEY, []);
  }

  async get(agentId: AgentId, ownerId: OwnerId): Promise<AgentDefinition | null> {
    const versions = await this.listVersions(agentId, ownerId);
    return versions.at(-1) ?? null;
  }

  async listVersions(agentId: AgentId, ownerId: OwnerId): Promise<readonly AgentDefinition[]> {
    return this.rows()
      .filter((row) => row.agentId === agentId && row.ownerId === ownerId)
      .sort((a, b) => a.version - b.version)
      .map((row) => row.definition);
  }

  async list(ownerId: OwnerId): Promise<readonly AgentDefinition[]> {
    const latest = new Map<string, AgentDefinition>();
    for (const row of this.rows()) {
      if (row.ownerId !== ownerId) continue;
      const current = latest.get(row.agentId);
      if (!current || current.version < row.version) latest.set(row.agentId, row.definition);
    }
    return [...latest.values()];
  }
}

export class LocalStoragePersonalBotStore implements PersonalBotStore {
  private all(): BotRow[] {
    return readJson<BotRow[]>(BOTS_KEY, []);
  }

  private persist(rows: BotRow[]): void {
    writeJson(BOTS_KEY, rows);
  }

  async save(record: PersonalBotRecord): Promise<void> {
    assertValidPersonalBot(record.bot);
    if (record.bot.isDefault) {
      const otherDefault = this.all().find(
        (row) =>
          row.bot.ownerId === record.bot.ownerId &&
          row.bot.isDefault &&
          row.bot.id !== record.bot.id,
      );
      if (otherDefault) {
        throw new NoraError({
          category: 'validation',
          message: `owner already has a default personal bot ("${otherDefault.bot.id}")`,
        });
      }
    }
    const rows = this.all().filter((row) => row.bot.id !== record.bot.id || row.bot.ownerId !== record.bot.ownerId);
    rows.push({ bot: record.bot, conversationIds: [...record.conversationIds] });
    this.persist(rows);
  }

  async get(botId: BotId, ownerId: OwnerId): Promise<PersonalBotRecord | null> {
    const row = this.all().find((candidate) => candidate.bot.id === botId && candidate.bot.ownerId === ownerId);
    if (!row) return null;
    return { bot: row.bot, conversationIds: [...row.conversationIds] };
  }

  async list(ownerId: OwnerId): Promise<readonly PersonalBotRecord[]> {
    return this.all()
      .filter((row) => row.bot.ownerId === ownerId)
      .sort((a, b) => a.bot.createdAt.localeCompare(b.bot.createdAt))
      .map((row) => ({ bot: row.bot, conversationIds: [...row.conversationIds] }));
  }

  async update(bot: PersonalBot): Promise<PersonalBot> {
    assertValidPersonalBot(bot);
    const rows = this.all();
    const index = rows.findIndex((candidate) => candidate.bot.id === bot.id && candidate.bot.ownerId === bot.ownerId);
    if (index === -1) {
      throw new NoraError({ category: 'agent_not_found', message: `personal bot "${bot.id}" does not exist for this owner` });
    }
    const row = rows[index];
    if (!row) throw new NoraError({ category: 'agent_not_found', message: 'personal bot row missing' });
    rows[index] = { ...row, bot };
    this.persist(rows);
    return bot;
  }

  async bindConversation(botId: BotId, ownerId: OwnerId, conversationId: ConversationId): Promise<void> {
    const rows = this.all();
    const index = rows.findIndex((candidate) => candidate.bot.id === botId && candidate.bot.ownerId === ownerId);
    if (index === -1) {
      throw new NoraError({ category: 'agent_not_found', message: `personal bot "${botId}" does not exist for this owner` });
    }
    const row = rows[index];
    if (!row) throw new NoraError({ category: 'agent_not_found', message: 'personal bot row missing' });
    if (!row.conversationIds.includes(conversationId)) {
      rows[index] = { ...row, conversationIds: [...row.conversationIds, conversationId] };
      this.persist(rows);
      return;
    }
    const bindings = readJson<Record<string, string[]>>(BINDINGS_KEY, {});
    bindings[`${ownerId}:${botId}`] = row.conversationIds;
    writeJson(BINDINGS_KEY, bindings);
  }

  async listConversations(botId: BotId, ownerId: OwnerId): Promise<readonly ConversationId[]> {
    const row = this.all().find((candidate) => candidate.bot.id === botId && candidate.bot.ownerId === ownerId);
    if (!row) {
      throw new NoraError({ category: 'agent_not_found', message: `personal bot "${botId}" does not exist for this owner` });
    }
    return row.conversationIds.map((id) => ConversationIdOf.of(id));
  }

  async hasDefault(ownerId: OwnerId): Promise<boolean> {
    return this.all().some((row) => row.bot.ownerId === ownerId && row.bot.isDefault);
  }

  async delete(botId: BotId, ownerId: OwnerId): Promise<void> {
    this.persist(this.all().filter((row) => !(row.bot.id === botId && row.bot.ownerId === ownerId)));
  }
}

/** The browser's stable owner identity — resolved once, persisted forever. */
export function resolveOwner(): OwnerId {
  const key = 'agentmax:owner-id';
  const existing = window.localStorage.getItem(key);
  if (existing !== null) return OwnerIdOf.of(existing);
  const created = OwnerIdOf.create();
  window.localStorage.setItem(key, created);
  return created;
}

export { AgentIdOf, BotIdOf, ConversationIdOf, OwnerIdOf };
