/**
 * Small, dependency-free syntax highlighter for artifact previews.
 *
 * The output is escaped HTML with only our own token spans, so an artifact can
 * never inject markup into the page. If a language is unknown the code is shown
 * as escaped plain text.
 */

export type CodeLanguage = "html" | "css" | "javascript" | "json" | "markdown" | "text";

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function span(kind: string, text: string): string {
  return `<span class="tok tok-${kind}">${escapeHtml(text)}</span>`;
}

function tokenize(
  code: string,
  pattern: RegExp,
  classify: (match: RegExpExecArray) => [string, string] | null,
): string {
  let output = "";
  let last = 0;
  let match: RegExpExecArray | null;
  pattern.lastIndex = 0;
  while ((match = pattern.exec(code)) !== null) {
    if (match.index > last) output += escapeHtml(code.slice(last, match.index));
    const token = classify(match);
    output += token ? span(token[0], token[1]) : escapeHtml(match[0]);
    last = match.index + match[0].length;
    if (match[0].length === 0) pattern.lastIndex += 1;
  }
  output += escapeHtml(code.slice(last));
  return output;
}

const JS_PATTERN =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(const|let|var|function|return|if|else|for|while|new|class|extends|import|export|from|await|async|try|catch|finally|throw|typeof|instanceof|interface|type|implements|public|private|readonly|as|of|in|switch|case|break|continue|default|null|undefined|true|false)\b|\b(\d+(?:\.\d+)?)\b/g;

function highlightJs(code: string): string {
  return tokenize(code, JS_PATTERN, (match) => {
    if (match[1]) return ["comment", match[1]];
    if (match[2]) return ["string", match[2]];
    if (match[3]) return ["keyword", match[3]];
    if (match[4]) return ["number", match[4]];
    return null;
  });
}

const JSON_PATTERN =
  /("(?:[^"\\]|\\.)*")(?=\s*:)|("(?:[^"\\]|\\.)*")|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

function highlightJson(code: string): string {
  return tokenize(code, JSON_PATTERN, (match) => {
    if (match[1]) return ["key", match[1]];
    if (match[2]) return ["string", match[2]];
    if (match[3]) return ["keyword", match[3]];
    if (match[4]) return ["number", match[4]];
    return null;
  });
}

const CSS_PATTERN =
  /(\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([a-zA-Z-]+)(?=\s*:)|(#[0-9a-fA-F]{3,8}\b)|(-?\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms|fr)?)/g;

function highlightCss(code: string): string {
  return tokenize(code, CSS_PATTERN, (match) => {
    if (match[1]) return ["comment", match[1]];
    if (match[2]) return ["string", match[2]];
    if (match[3]) return ["property", match[3]];
    if (match[4]) return ["number", match[4]];
    if (match[5]) return ["number", match[5]];
    return null;
  });
}

function highlightTag(tag: string): string {
  const parsed = /^(<\/?)([a-zA-Z][\w:-]*)([\s\S]*?)(\/?>)$/.exec(tag);
  if (!parsed) return escapeHtml(tag);
  const [, open, name, attrs, close] = parsed;
  const attributePattern = /([a-zA-Z_:@][\w:.-]*)(\s*=\s*)("[^"]*"|'[^']*')/g;
  const highlighted = attrs.replace(attributePattern, (_all, attr: string, equals: string, value: string) =>
    `${span("attr", attr)}${escapeHtml(equals)}${span("string", value)}`,
  );
  return `${escapeHtml(open)}${span("tag", name)}${highlighted}${escapeHtml(close)}`;
}

function highlightHtml(code: string): string {
  let output = "";
  const pattern = /<!--[\s\S]*?-->|<[^>]*>|[^<]+/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(code)) !== null) {
    const chunk = match[0];
    if (chunk.startsWith("<!--")) output += span("comment", chunk);
    else if (chunk.startsWith("<")) output += highlightTag(chunk);
    else output += escapeHtml(chunk);
  }
  return output;
}

function highlightMarkdown(code: string): string {
  const lines = code.split("\n");
  return lines
    .map((line) => {
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) return `<span class="tok tok-heading">${escapeHtml(heading[1])} ${escapeHtml(heading[2])}</span>`;
      let escaped = escapeHtml(line);
      escaped = escaped.replace(/`([^`]+)`/g, (_all, inner: string) => span("string", inner));
      escaped = escaped.replace(/\*\*([^*]+)\*\*/g, (_all, inner: string) => span("keyword", inner));
      escaped = escaped.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_all, text: string, url: string) =>
        `${span("link", text)}${escapeHtml(`(${url})`)}`,
      );
      return escaped;
    })
    .join("\n");
}

export function codeLanguageOf(extension: string): CodeLanguage {
  switch (extension) {
    case ".html":
      return "html";
    case ".css":
      return "css";
    case ".js":
      return "javascript";
    case ".json":
      return "json";
    case ".md":
      return "markdown";
    default:
      return "text";
  }
}

export function highlightCode(code: string, language: CodeLanguage): string {
  switch (language) {
    case "html":
      return highlightHtml(code);
    case "css":
      return highlightCss(code);
    case "javascript":
      return highlightJs(code);
    case "json":
      return highlightJson(code);
    case "markdown":
      return highlightMarkdown(code);
    default:
      return escapeHtml(code);
  }
}
