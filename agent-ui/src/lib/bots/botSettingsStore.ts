/**
 * Per-bot settings edited on the bot settings page (topic, model, model
 * level, attached files and sub-agents). Stored in browser localStorage
 * keyed by the bot's stable id (or its name for the static bots).
 */

export type ModelLevel = "low" | "medium" | "high" | "max";

export interface BotFile {
  id: string;
  name: string;
  size: number;
}

export interface BotSettings {
  topic: string;
  modelId: string;
  modelLevel: ModelLevel;
  files: BotFile[];
  subAgentIds: string[];
  allowedToolIds: string[];
}

const SETTINGS_KEY = "agentmax:bot-settings";

export const MODEL_LEVELS: { id: ModelLevel; label: string }[] = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "max", label: "Max" },
];

function readAll(): Record<string, BotSettings> {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, BotSettings>;
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, BotSettings>): void {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(all));
  } catch {
    // Storage unavailable: settings stay in memory for this session only.
  }
}

export function defaultBotSettings(botName: string, defaultModelId: string): BotSettings {
  return {
    topic: botName,
    modelId: defaultModelId,
    modelLevel: "medium",
    files: [],
    subAgentIds: [],
    allowedToolIds: [],
  };
}

export function loadBotSettings(key: string, fallback: BotSettings): BotSettings {
  const stored = readAll()[key];
  if (stored === undefined || typeof stored !== "object" || stored === null) return fallback;
  return {
    topic: typeof stored.topic === "string" ? stored.topic : fallback.topic,
    modelId: typeof stored.modelId === "string" ? stored.modelId : fallback.modelId,
    modelLevel: MODEL_LEVELS.some((entry) => entry.id === stored.modelLevel) ? stored.modelLevel : fallback.modelLevel,
    files: Array.isArray(stored.files) ? stored.files : [],
    subAgentIds: Array.isArray(stored.subAgentIds) ? stored.subAgentIds : [],
    allowedToolIds: Array.isArray(stored.allowedToolIds) ? stored.allowedToolIds : [],
  };
}

export function saveBotSettings(key: string, settings: BotSettings): BotSettings {
  writeAll({ ...readAll(), [key]: settings });
  return settings;
}
