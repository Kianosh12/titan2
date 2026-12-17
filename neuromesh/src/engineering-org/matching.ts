/**
 * Capability matching shared by specialist selection (`runtime.ts`) and team
 * formation (`hierarchy/formation.ts`).
 *
 * The catalog is written in English, but requests arrive in English, Persian or
 * a mix of both. Tokens are therefore Unicode-segmentated, Persian/Arabic
 * character variants are folded for matching only, and a small term lexicon
 * maps Persian request words onto the English concepts the catalog declares.
 * The lexicon is a matching aid, never a second specialty catalog: selection
 * evidence still comes from the specialist's own capability metadata.
 */

export type MatchConfidence = 'high' | 'medium' | 'low' | 'none';

export interface MatchField {
  /** Field name reported as evidence. */
  readonly name: string;
  /** Weight of a matched term in this field; explicit metadata weighs more. */
  readonly weight: number;
  readonly text: string;
  /** Restrict matching to exact stem membership instead of containment. */
  readonly stems?: readonly string[];
}

export interface FieldMatch {
  readonly matched: number;
  readonly score: number;
  readonly matched_terms: string[];
  readonly matched_fields: string[];
}

export interface Confidence {
  readonly level: MatchConfidence;
  readonly value: number;
}

const STOPWORDS = new Set([
  'and', 'the', 'for', 'with', 'from', 'into', 'that', 'this', 'all', 'any', 'are', 'has', 'have',
  'its', 'not', 'our', 'out', 'per', 'run', 'set', 'use', 'via', 'was', 'will', 'you', 'your',
  // Persian/Arabic function words; content words stay meaningful.
  'و', 'در', 'به', 'از', 'که', 'این', 'آن', 'با', 'برای', 'یک', 'را', 'تا', 'بر', 'هم', 'یا',
  'ولی', 'اما', 'اگر', 'باید', 'شود', 'شدن', 'کردن', 'کند', 'کن', 'است', 'بود', 'نیست', 'چه',
  'چرا', 'کجا', 'هر', 'همه', 'من', 'ما', 'تو', 'شما', 'او', 'آنها', 'می', 'نمی', 'های', 'ها',
  'شان', 'مان', 'تان', 'خود', 'دیگر', 'بسیار', 'دارد', 'دارم', 'داریم', 'دارند', 'باشد',
  'باشند', 'خواهم', 'خواهد', 'خواهیم', 'کنید', 'کنم', 'کنیم', 'شده', 'شد', 'را', 'روی',
]);

/**
 * Persian/Arabic request words mapped onto the English concepts the catalog
 * declares. Matching only: the original text is never rewritten for storage.
 */
const TERM_LEXICON: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  // UI / frontend
  ['رابط', ['interface']],
  ['کاربری', ['ui', 'interface']],
  ['صفحه', ['page', 'interface']],
  ['صفحات', ['page', 'interface']],
  ['سایت', ['web', 'website']],
  ['وب', ['web']],
  ['وبسایت', ['web', 'website']],
  ['فرم', ['form', 'interaction', 'interface']],
  ['ورود', ['login', 'authentication']],
  ['ثبت', ['signup', 'form']],
  ['نام', ['name']],
  ['طراحی', ['design', 'ui']],
  ['ظاهر', ['ui', 'design']],
  ['رنگ', ['color', 'design']],
  ['صورتی', ['pink', 'color']],
  ['دکمه', ['button', 'interaction']],
  ['منو', ['navigation', 'menu']],
  ['واکنشگرا', ['responsive']],
  ['دسترسپذیری', ['accessibility']],
  ['دسترس', ['accessibility']],
  ['موبایل', ['mobile']],
  ['گوشی', ['mobile']],
  ['دسکتاپ', ['desktop']],
  ['جاوااسکریپت', ['javascript']],
  ['تایپاسکریپت', ['typescript']],
  ['استایل', ['style', 'css']],
  ['عملکرد', ['performance']],
  ['سرعت', ['performance', 'latency']],
  ['تعامل', ['interaction']],
  ['کاربر', ['user']],
  // Content / domain
  ['مقاله', ['article', 'content']],
  ['مقالات', ['article', 'content']],
  ['محتوا', ['content']],
  ['وبلاگ', ['blog', 'content']],
  ['غذا', ['food', 'recipe']],
  ['غذایی', ['food', 'recipe']],
  ['پخت', ['recipe', 'cooking']],
  ['دستور', ['recipe']],
  ['رستوران', ['restaurant']],
  ['فروشگاه', ['shop', 'store']],
  ['محصول', ['product']],
  ['داده', ['data']],
  ['اطلاعات', ['data', 'information']],
  // Backend / data
  ['بکاند', ['backend']],
  ['سرور', ['server']],
  ['سرویس', ['service']],
  ['ایپی', ['api']],
  ['اپی', ['api']],
  ['رابطبرنامه', ['api']],
  ['پایگاه', ['database']],
  ['دیتابیس', ['database']],
  ['جدول', ['table']],
  ['مهاجرت', ['migration']],
  ['پرسوجو', ['query']],
  ['کوئری', ['query']],
  ['ایندکس', ['index']],
  ['کش', ['cache']],
  ['صف', ['queue']],
  ['پیام', ['message']],
  ['احراز', ['authentication']],
  ['هویت', ['identity', 'authentication']],
  ['مجوز', ['authorization']],
  ['توکن', ['token']],
  ['نشست', ['session']],
  ['رمز', ['secret', 'cryptography']],
  ['رمزنگاری', ['cryptography', 'encryption']],
  ['امنیت', ['security']],
  ['آسیبپذیری', ['vulnerability']],
  // Platforms / operations
  ['شبکه', ['network']],
  ['مسیریابی', ['routing']],
  ['پروتکل', ['protocol']],
  ['سیستم', ['system']],
  ['عامل', ['operating', 'system']],
  ['لینوکس', ['linux']],
  ['هسته', ['kernel']],
  ['حافظه', ['memory']],
  ['فرآیند', ['process']],
  ['فرایند', ['process']],
  ['استقرار', ['deployment']],
  ['انتشار', ['release', 'deployment']],
  ['دیپلوی', ['deploy', 'deployment']],
  ['داکر', ['docker']],
  ['کوبرنتیز', ['kubernetes']],
  ['پایپلاین', ['pipeline']],
  ['خط', ['pipeline']],
  ['لوله', ['pipeline']],
  ['آزمون', ['test']],
  ['تست', ['test']],
  ['واحد', ['unit']],
  ['یکپارچگی', ['integration']],
  ['کیفیت', ['quality']],
  ['بازبینی', ['review']],
  ['استاندارد', ['standard']],
  ['معماری', ['architecture']],
  ['ساختار', ['structure', 'architecture']],
  ['هوش', ['ai', 'intelligence']],
  ['مصنوعی', ['ai']],
  ['مدل', ['model']],
  ['آموزش', ['training', 'learning']],
  ['یادگیری', ['learning']],
  ['استنتاج', ['inference']],
  ['بازیابی', ['retrieval']],
  ['برداری', ['embedding', 'vector']],
  ['اپلیکیشن', ['application']],
  ['اندروید', ['android']],
  ['آیاواس', ['ios', 'iphone']],
  ['تعمیر', ['repair', 'maintenance']],
]);

const CHARACTER_FOLD: ReadonlyMap<string, string> = new Map([
  ['\u064A', '\u06CC'], // ي -> ی
  ['\u0649', '\u06CC'], // ى -> ی
  ['\u0643', '\u06A9'], // ك -> ک
  ['\u0623', '\u0627'], // أ -> ا
  ['\u0625', '\u0627'], // إ -> ا
  ['\u0622', '\u0627'], // آ -> ا
  ['\u0671', '\u0627'], // ٱ -> ا
  ['\u0629', '\u0647'], // ة -> ه
  ['\u06C0', '\u0647'], // ۀ -> ه
]);

const DIACRITICS = /[\u064B-\u0652\u0670\u0640]/g;
const ZERO_WIDTH_JOINERS = /[\u200C\u200D]/g;
const BIDI_AND_INVISIBLES = /[\u200B\u200E\u200F\u202A-\u202E\uFEFF]/g;
const ARABIC_INDIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;
const TOKEN = /[\p{L}\p{M}\p{N}]+/gu;

/** Normalise text for matching only; the caller's text is never mutated. */
export function normalizeForMatching(text: string): string {
  const folded = Array.from(text.normalize('NFC'))
    .map((char) => CHARACTER_FOLD.get(char) ?? char)
    .join('');
  return folded
    .replace(DIACRITICS, '')
    .replace(ZERO_WIDTH_JOINERS, '')
    .replace(BIDI_AND_INVISIBLES, ' ')
    .replace(ARABIC_INDIC_DIGITS, (digit) => {
      const code = digit.charCodeAt(0);
      return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
    });
}

function stemToken(token: string): string | null {
  if (token.length < 3 || STOPWORDS.has(token)) return null;
  if (/^[a-z0-9]+$/.test(token)) return token.endsWith('s') && token.length > 4 ? token.slice(0, -1) : token;
  // Persian plural suffixes: "صفحه‌ها" and "صفحه‌های" reduce to the noun stem.
  if (token.length > 5 && token.endsWith('های')) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith('ها')) return token.slice(0, -2);
  return token;
}

/** Unicode-aware word stems used for capability matching. */
export function matchingStems(text: string): string[] {
  const stems = new Set<string>();
  for (const raw of normalizeForMatching(text).toLowerCase().match(TOKEN) ?? []) {
    const stem = stemToken(raw);
    if (!stem) continue;
    stems.add(stem);
    for (const concept of TERM_LEXICON.get(stem) ?? []) {
      const conceptStem = stemToken(normalizeForMatching(concept).toLowerCase());
      if (conceptStem) stems.add(conceptStem);
    }
  }
  return [...stems];
}

/** Stems of one catalog field, without lexicon expansion (catalog is English). */
export function fieldStems(text: string): Set<string> {
  const stems = new Set<string>();
  for (const raw of normalizeForMatching(text).toLowerCase().match(TOKEN) ?? []) {
    const stem = stemToken(raw);
    if (stem) stems.add(stem);
  }
  return stems;
}

/** Numeric confidence and its level for a match against a query stem count. */
export function confidenceFrom(matched: number, queryCount: number): Confidence {
  if (matched === 0) return { level: 'none', value: 0 };
  const ratio = queryCount > 0 ? Math.min(1, matched / queryCount) : 0;
  const value = Math.round(Math.min(1, 0.5 * Math.min(1, matched / 2) + 0.5 * ratio) * 100) / 100;
  // Confidence follows the number of distinct capability terms, not field
  // weight: one shared word is weak evidence even across heavy fields.
  const level: MatchConfidence = matched >= 3 ? 'high' : matched === 2 ? 'medium' : 'low';
  return { level, value };
}

/**
 * Score a query's stems against weighted catalog fields. Matching is exact stem
 * membership so "front" never matches "frontend" by accident.
 */
export function matchFields(stems: readonly string[], fields: readonly MatchField[]): FieldMatch {
  if (stems.length === 0) return { matched: 0, score: 0, matched_terms: [], matched_fields: [] };
  const compiled = fields.map((field) => ({
    name: field.name,
    weight: field.weight,
    stems: field.stems ? new Set(field.stems) : fieldStems(field.text),
  }));
  const terms = new Set<string>();
  const matchedFields = new Set<string>();
  let score = 0;
  for (const stem of stems) {
    let matched = false;
    for (const field of compiled) {
      if (field.stems.has(stem)) {
        score += field.weight;
        matchedFields.add(field.name);
        matched = true;
      }
    }
    if (matched) terms.add(stem);
  }
  return {
    matched: terms.size,
    score,
    matched_terms: [...terms].sort(),
    matched_fields: [...matchedFields].sort(),
  };
}

export interface CapabilityLike {
  readonly capability_id: string;
  readonly domain?: string | null;
  readonly actions?: readonly string[];
}

export interface CapabilityOverlap {
  readonly matched: boolean;
  readonly capability_id_match: boolean;
  readonly domain_match: boolean;
  readonly matched_actions: string[];
  readonly score: number;
  readonly confidence: Confidence;
}

/**
 * Exact capability evidence shared by formation and selection: a declared
 * capability id and its actions are the evidence, a shared domain is weaker.
 */
export function capabilityOverlap(required: CapabilityLike, candidate: CapabilityLike): CapabilityOverlap {
  const requiredActions = required.actions ?? [];
  const declaredActions = new Set(candidate.actions ?? []);
  const matchedActions = requiredActions.filter((action) => declaredActions.has(action));
  const capabilityIdMatch = candidate.capability_id === required.capability_id;
  const domainMatch =
    typeof required.domain === 'string' && required.domain.length > 0 && candidate.domain === required.domain;
  const score =
    (capabilityIdMatch ? 2 : 0) +
    matchedActions.length * 3 +
    (domainMatch ? 1 : 0);
  const { value, level } = confidenceFrom(
    (capabilityIdMatch ? 1 : 0) + matchedActions.length,
    Math.max(1, requiredActions.length + 1),
  );
  return {
    matched: score > 0,
    capability_id_match: capabilityIdMatch,
    domain_match: domainMatch,
    matched_actions: matchedActions,
    score,
    confidence: { level, value },
  };
}
