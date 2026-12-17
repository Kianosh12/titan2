import type { BoopFaceSkin } from "boopface";

/**
 * The BoopFace avatars shown in the New bot gallery, in the order of the
 * BoopFace catalog page: the eight plain colours first, then the material
 * skins the page shows next to them.
 */
export type BotLook = {
  id: string;
  label: string;
  skin?: BoopFaceSkin;
  color?: string;
};

export const BOT_LOOKS: BotLook[] = [
  { id: "color-terracotta", label: "آجری", color: "#D97757" },
  { id: "color-emerald", label: "زمرد", color: "#0FA578" },
  { id: "color-neon-yellow", label: "نئون زرد", color: "#F2FF59" },
  { id: "color-pure-red", label: "قرمز خالص", color: "#FF0000" },
  { id: "color-bright-green", label: "سبز روشن", color: "#1ED760" },
  { id: "color-deep-purple", label: "بنفش تیره", color: "#552583" },
  { id: "color-gold", label: "طلایی", color: "#FFC72C" },
  { id: "color-rose", label: "رز", color: "#EA4C89" },
  { id: "skin-1507", label: "پوست پرتقالی", skin: "1507" },
  { id: "skin-705", label: "گرادیان آب‌نباتی", skin: "705" },
  { id: "skin-2109", label: "پوست کورگی", skin: "2109" },
  { id: "skin-1810", label: "گلینتر مشکی‌طلایی", skin: "1810" },
  { id: "skin-1523", label: "پوست انگور سبز", skin: "1523" },
  { id: "skin-1909", label: "اسیلوسکوپ سبز", skin: "1909" },
  { id: "skin-2105", label: "پوست گربه رگدال", skin: "2105" },
  { id: "skin-1801", label: "گلینتر قرمز", skin: "1801" },
  { id: "skin-1516", label: "پوست پرتقالی شیرین", skin: "1516" },
  { id: "skin-102", label: "لعاب آبی", skin: "102" },
  { id: "skin-1505", label: "پوست کیوی", skin: "1505" },
  { id: "skin-1401", label: "پارچه جین", skin: "1401" },
  { id: "skin-1503", label: "پوست هندوانه", skin: "1503" },
  { id: "skin-101", label: "لعاب مشکی", skin: "101" },
  { id: "skin-2107", label: "پوست شیبا اینو", skin: "2107" },
  { id: "skin-611", label: "ژله آسمانی", skin: "611" },
  { id: "skin-1409", label: "مخمل کبریتی", skin: "1409" },
  { id: "skin-310", label: "گامی فیروزه‌ای", skin: "310" },
  { id: "skin-510", label: "اکریلیک بنفش شفاف", skin: "510" },
  { id: "skin-1008", label: "سنگ اُبسیدین", skin: "1008" },
  { id: "skin-302", label: "گامی قرمز", skin: "302" },
  { id: "skin-906", label: "فلز نارنجی کیهانی", skin: "906" },
  { id: "skin-403", label: "شیشه آب‌نباتی سبز", skin: "403" },
  { id: "skin-1102", label: "چوب بلوط", skin: "1102" },
];

export function lookById(id: string | null | undefined): BotLook | undefined {
  return id ? BOT_LOOKS.find((entry) => entry.id === id) : undefined;
}
