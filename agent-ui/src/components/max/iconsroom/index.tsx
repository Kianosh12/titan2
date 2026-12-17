import { useEffect, useState } from "react";
import { BanknoteIcon } from "./banknote";
import { BellIcon } from "./bell";
import { BoltIcon } from "./bolt";
import { ChatIcon } from "./chat";
import { CrownIcon } from "./crown";
import { EarthIcon } from "./earth";
import { HeadphonesIcon } from "./headphones";
import { HomeIcon } from "./home";
import { InboxIcon } from "./inbox";
import { LeafIcon } from "./leaf";
import { MegaphoneIcon } from "./megaphone";
import { PaletteIcon } from "./palette";
import { ReceiptIcon } from "./receipt";
import { RocketIcon } from "./rocket";
import { ShieldCheckIcon } from "./shield-check";
import { StarIcon } from "./star";
import { TrophyIcon } from "./trophy";
import { UsersIcon } from "./users";

/**
 * Animated 3D icons from IconsRoom v2 (github.com/mdanassaif/Special-IconsRoom-, MIT).
 * Each icon is a self-contained SVG component: layered gradients for the glass body,
 * a contact shadow and pure-CSS keyframes. They play on hover; the "ki-on" class plays
 * them from code, which is how the bot marks below keep moving on touch screens.
 */
export const BOT_ICONS = [
  { id: "crown", label: "تاج", Icon: CrownIcon },
  { id: "bell", label: "زنگ", Icon: BellIcon },
  { id: "inbox", label: "صندوق", Icon: InboxIcon },
  { id: "megaphone", label: "بلندگو", Icon: MegaphoneIcon },
  { id: "users", label: "افراد", Icon: UsersIcon },
  { id: "rocket", label: "موشک", Icon: RocketIcon },
  { id: "headphones", label: "هدفون", Icon: HeadphonesIcon },
  { id: "receipt", label: "رسید", Icon: ReceiptIcon },
  { id: "banknote", label: "اسکناس", Icon: BanknoteIcon },
  { id: "home", label: "خانه", Icon: HomeIcon },
  { id: "star", label: "ستاره", Icon: StarIcon },
  { id: "bolt", label: "صاعقه", Icon: BoltIcon },
  { id: "leaf", label: "برگ", Icon: LeafIcon },
  { id: "palette", label: "پالت", Icon: PaletteIcon },
  { id: "trophy", label: "جام", Icon: TrophyIcon },
  { id: "shield-check", label: "سپر", Icon: ShieldCheckIcon },
  { id: "chat", label: "گفتگو", Icon: ChatIcon },
  { id: "earth", label: "کرهٔ زمین", Icon: EarthIcon },
] as const;

export type BotIconId = (typeof BOT_ICONS)[number]["id"];

export function findBotIcon(id: string | undefined | null) {
  return BOT_ICONS.find((entry) => entry.id === id);
}

/** Hue of a hex colour, or null when it is too grey to tint glass meaningfully. */
export function hueFromColor(color: string): number | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(color.trim());
  if (!match) return null;
  const value = Number.parseInt(match[1], 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  if (saturation < 0.18) return null;
  const sector = max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return Math.round((sector * 60 + 360) % 360);
}

/**
 * One bot's animated icon. `live` replays the character animation on a slow, staggered
 * loop so the marks stay alive without hover; `round` remounts the icon to restart it.
 */
export function BotIcon({
  id,
  size,
  color,
  live = true,
  stagger = 0,
}: {
  id: BotIconId;
  size: number;
  color?: string;
  live?: boolean;
  stagger?: number;
}) {
  const entry = findBotIcon(id);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setRound((value) => value + 1), 2900 + stagger);
    return () => window.clearInterval(timer);
  }, [live, stagger]);

  if (!entry) return null;
  const { Icon } = entry;
  const hue = color ? hueFromColor(color) : null;
  return <Icon key={round} size={size} hue={hue ?? undefined} className="bot3d ki-on" />;
}
