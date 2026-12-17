/**
 * Maps a Nora PersonalBot to the drawn Bot mark the Max screens render.
 * Visual identity (look, colour, icon) is product metadata on the bot;
 * the underlying identity is always the stable bot id.
 */

import type { Bot, Eye, Shape } from "../../components/max/BotMark";
import type { BotIconId } from "../../components/max/iconsroom";
import { lookById } from "../../components/max/boopface/looks";
import type { PersonalBotDto } from "./noraApi";

const DEFAULT_SHAPE: Shape = { kind: "blob", radii: [45, 40, 36, 32, 30, 36, 42, 46], rotate: 0 };
const DEFAULT_EYES: Eye = { x: 34, y: 34, rot: 28, gap: 12, long: 21 };

/** Deterministic colour from the stable bot id — same bot, same tone. */
function colorFromId(id: string): string {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 62% 42%)`;
}

function isShape(value: unknown): value is Shape {
  if (typeof value !== "object" || value === null) return false;
  const kind = (value as { kind?: unknown }).kind;
  return kind === "blob" || kind === "flower" || kind === "star4" || kind === "squircle";
}

function isEyes(value: unknown): value is Eye {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (["x", "y", "rot", "gap", "long"] as const).every((key) => typeof candidate[key] === "number");
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export interface BotWithId extends Bot {
  botId: string;
  isDefault: boolean;
  createdAt?: string;
}

export function toScreenBot(bot: PersonalBotDto, overrides?: { time?: string }): BotWithId {
  const metadata = bot.metadata ?? {};
  const icon = typeof metadata.icon === "string" ? (metadata.icon as BotIconId) : undefined;
  const lookId = typeof metadata.lookId === "string" ? metadata.lookId : null;
  const look = lookId !== null ? lookById(lookId) : undefined;
  const color = typeof metadata.color === "string" ? metadata.color : colorFromId(bot.id);
  const parsedShape = typeof metadata.shape === "string" ? parseJson(metadata.shape) : null;
  const parsedEyes = typeof metadata.eyes === "string" ? parseJson(metadata.eyes) : null;
  return {
    botId: bot.id,
    name: bot.displayName,
    note: typeof metadata.note === "string" ? metadata.note : bot.description,
    time: overrides?.time,
    color,
    shape: isShape(parsedShape) ? parsedShape : DEFAULT_SHAPE,
    eyes: isEyes(parsedEyes) ? parsedEyes : DEFAULT_EYES,
    boop: look !== undefined ? { ...(look.skin !== undefined && { skin: look.skin }), color: look.color ?? color } : undefined,
    icon,
    isDefault: bot.isDefault,
    createdAt: bot.createdAt,
  };
}
