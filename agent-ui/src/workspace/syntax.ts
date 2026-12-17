/**
 * Minimal, dependency-free syntax highlighting for the code editor.
 *
 * The editor keeps the real <textarea> as the input (selection, IME, RTL-safe
 * caret) and paints the tokenised copy underneath. Everything is escaped before
 * it reaches the DOM, so file content can never inject markup.
 */

export type Language = "tsx" | "ts" | "jsx" | "js" | "css" | "scss" | "json" | "html" | "md" | "text";

const EXT_LANGUAGE: Record<string, Language> = {
  tsx: "tsx",
  ts: "ts",
  mts: "ts",
  cts: "ts",
  jsx: "jsx",
  js: "js",
  mjs: "js",
  cjs: "js",
  css: "css",
  scss: "scss",
  json: "json",
  html: "html",
  htm: "html",
  md: "md",
  markdown: "md",
};

export const LANGUAGE_LABEL: Record<Language, string> = {
  tsx: "TypeScript React",
  ts: "TypeScript",
  jsx: "JavaScript React",
  js: "JavaScript",
  css: "CSS",
  scss: "SCSS",
  json: "JSON",
  html: "HTML",
  md: "Markdown",
  text: "Plain text",
};

export function detectLanguage(path: string): Language {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (EXT_LANGUAGE[ext]) return EXT_LANGUAGE[ext];
  if (/^dockerfile/i.test(path)) return "text";
  return "text";
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const span = (cls: string, text: string): string => `<span class="${cls}">${escapeHtml(text)}</span>`;

const KEYWORDS = new Set(
  ("import export from default as const let var function return if else for while do switch case break continue " +
    "new class extends super this typeof instanceof in of try catch finally throw async await yield delete void " +
    "interface type enum implements public private protected readonly static get set null undefined true false " +
    "string number boolean any unknown never void").split(/\s+/),
);

interface HighlightSpec {
  lineComment?: RegExp;
  blockComment?: RegExp;
  strings: RegExp[];
  keywords?: boolean;
  numbers?: RegExp;
  jsx?: boolean;
  cssPatterns?: Array<{ cls: string; re: RegExp }>;
}

const JS_SPEC: HighlightSpec = {
  strings: [/`(?:\\[\s\S]|[^`\\])*`/y, /"(?:\\.|[^"\\\n])*"/y, /'(?:\\.|[^'\\\n])*'/y],
  keywords: true,
  numbers: /\b(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/y,
  jsx: true,
};

const CSS_SPEC: HighlightSpec = {
  strings: [/"(?:\\.|[^"\\\n])*"/y, /'(?:\\.|[^'\\\n])*'/y],
  numbers: /\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms|fr|deg)?\b/y,
  cssPatterns: [
    { cls: "tk-k", re: /@[a-zA-Z-]+/y },
    { cls: "tk-type", re: /\.[a-zA-Z_-][\w-]*|#[a-zA-Z_-][\w-]*/y },
    { cls: "tk-tag", re: /--[a-zA-Z-][\w-]*/y },
    { cls: "tk-s", re: /#[0-9a-fA-F]{3,8}\b/y },
    { cls: "tk-k", re: /!important\b/y },
    { cls: "tk-type", re: /[a-zA-Z-]+(?=\s*:)/y },
  ],
};

const HTML_SPEC: HighlightSpec = {
  strings: [/"(?:\\.|[^"\\\n])*"/y, /'(?:\\.|[^'\\\n])*'/y],
  keywords: false,
  cssPatterns: [
    { cls: "tk-k", re: /<!?\/?[a-zA-Z][\w:-]*|\/?>/y },
    { cls: "tk-type", re: /[a-zA-Z:-]+(?==)/y },
  ],
};

const JSON_SPEC: HighlightSpec = {
  strings: [/"(?:\\.|[^"\\\n])*"/y],
  numbers: /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/y,
  keywords: true,
};

function highlightJsLine(line: string, spec: HighlightSpec): string {
  let out = "";
  let i = 0;
  const jsxTag = /<\/?[A-Za-z][\w.:-]*|\/?>/y;
  const ident = /[A-Za-z_$][\w$]*/y;

  while (i < line.length) {
    // comments
    if (line.startsWith("//", i)) {
      out += span("tk-c", line.slice(i));
      break;
    }
    if (line.startsWith("/*", i)) {
      const end = line.indexOf("*/", i + 2);
      const stop = end === -1 ? line.length : end + 2;
      out += span("tk-c", line.slice(i, stop));
      i = stop;
      continue;
    }
    // strings
    let matched = false;
    for (const re of spec.strings) {
      re.lastIndex = i;
      const m = re.exec(line);
      if (m) {
        out += span("tk-s", m[0]);
        i += m[0].length;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    // jsx tags
    if (spec.jsx) {
      jsxTag.lastIndex = i;
      const tag = jsxTag.exec(line);
      if (tag) {
        out += span("tk-tag", tag[0]);
        i += tag[0].length;
        continue;
      }
    }
    // css/html custom patterns
    if (spec.cssPatterns) {
      let done = false;
      for (const pattern of spec.cssPatterns) {
        pattern.re.lastIndex = i;
        const m = pattern.re.exec(line);
        if (m) {
          out += span(pattern.cls, m[0]);
          i += m[0].length;
          done = true;
          break;
        }
      }
      if (done) continue;
    }
    // numbers
    if (spec.numbers) {
      spec.numbers.lastIndex = i;
      const num = spec.numbers.exec(line);
      if (num) {
        out += span("tk-n", num[0]);
        i += num[0].length;
        continue;
      }
    }
    // identifiers / keywords / types
    ident.lastIndex = i;
    const id = ident.exec(line);
    if (id) {
      const word = id[0];
      if (spec.keywords && KEYWORDS.has(word)) out += span("tk-k", word);
      else if (/^[A-Z]/.test(word)) out += span("tk-type", word);
      else if (line[i + word.length] === "(") out += span("tk-fn", word);
      else out += escapeHtml(word);
      i += word.length;
      continue;
    }
    // everything else: one char, keep operators visible
    const ch = line[i];
    if ("{}()[]<>=+-*/%!&|?:;,.".includes(ch)) out += span("tk-p", ch);
    else out += escapeHtml(ch);
    i += 1;
  }
  return out;
}

export interface TokenLine {
  html: string;
}

/** Tokenise a whole document; returns one HTML string per line. */
export function highlight(code: string, language: Language): string[] {
  const lines = code.split("\n");
  if (language === "text" || language === "md") {
    return lines.map((line) =>
      language === "md" && /^#{1,6}\s/.test(line) ? span("tk-k", line) : escapeHtml(line),
    );
  }
  const spec =
    language === "css" || language === "scss" ? CSS_SPEC
      : language === "html" ? HTML_SPEC
        : language === "json" ? JSON_SPEC
          : JS_SPEC;

  let inBlockComment = false;
  return lines.map((line) => {
    if (inBlockComment) {
      const end = line.indexOf("*/");
      if (end === -1) return span("tk-c", line);
      inBlockComment = false;
      return span("tk-c", line.slice(0, end + 2)) + highlightJsLine(line.slice(end + 2), spec);
    }
    // A block comment opening on this line may not close before the next line.
    const open = line.lastIndexOf("/*");
    const close = line.lastIndexOf("*/");
    if (open !== -1 && (close === -1 || close < open)) {
      inBlockComment = true;
      return highlightJsLine(line.slice(0, open), spec) + span("tk-c", line.slice(open));
    }
    return highlightJsLine(line, spec);
  });
}

export function languageBadge(language: Language): string {
  switch (language) {
    case "tsx":
    case "ts":
      return "TS";
    case "jsx":
    case "js":
      return "JS";
    case "css":
    case "scss":
      return "CSS";
    case "json":
      return "{}";
    case "html":
      return "<>";
    case "md":
      return "MD";
    default:
      return "TXT";
  }
}
