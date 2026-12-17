/**
 * Bots created on the New Bot page while the Nora host is unreachable.
 * Stored in browser localStorage and mapped to the same screen bot shape as
 * server bots, so they render and open exactly like the existing bots.
 */

import type { Eye, Shape } from "../../components/max/BotMark";
import type { BotIconId } from "../../components/max/iconsroom";
import { lookById } from "../../components/max/boopface/looks";
import type { BotWithId } from "./screenBot";

export interface LocalBotRecord {
  id: string;
  name: string;
  title?: string;
  color: string;
  shape: Shape;
  eyes: Eye;
  icon?: BotIconId;
  lookId?: string;
  createdAt?: string;
}

const LOCAL_BOTS_KEY = "agentmax:local-bots";

function readAll(): LocalBotRecord[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_BOTS_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is LocalBotRecord =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as LocalBotRecord).id === "string" &&
        typeof (entry as LocalBotRecord).name === "string",
    );
  } catch {
    return [];
  }
}

function writeAll(all: LocalBotRecord[]): boolean {
  try {
    window.localStorage.setItem(LOCAL_BOTS_KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

function toScreenBot(record: LocalBotRecord): BotWithId {
  const look = record.lookId !== undefined ? lookById(record.lookId) : undefined;
  return {
    botId: record.id,
    name: record.name,
    note: record.title,
    color: record.color,
    shape: record.shape,
    eyes: record.eyes,
    boop:
      look !== undefined
        ? { ...(look.skin !== undefined && { skin: look.skin }), color: look.color ?? record.color }
        : undefined,
    icon: record.icon,
    isDefault: false,
    createdAt: record.createdAt,
  };
}

export function loadLocalBots(): BotWithId[] {
  return readAll().map(toScreenBot);
}

export function addLocalBot(record: Omit<LocalBotRecord, "id">): BotWithId | null {
  const saved: LocalBotRecord = {
    ...record,
    id: `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
  };
  const all = readAll();
  if (!writeAll([...all, saved])) return null;
  return toScreenBot(saved);
}
