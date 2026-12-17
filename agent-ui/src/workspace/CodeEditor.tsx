import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { detectLanguage, highlight, languageBadge, LANGUAGE_LABEL } from "./syntax";
import { IconButton, Spinner } from "./ui";

interface Props {
  path: string;
  content: string;
  loading: boolean;
  error: string | null;
  dirty: boolean;
  onChange: (content: string) => void;
  onSave: () => void;
  onClose?: () => void;
}

const INDENT = "  ";

export function CodeEditor({ path, content, loading, error, dirty, onChange, onSave }: Props) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [selectionCount, setSelectionCount] = useState(0);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const scrollTopRef = useRef(0);

  const language = detectLanguage(path);
  const deferred = useDeferredValue(content);
  const lines = useMemo(() => highlight(deferred, language), [deferred, language]);
  const lineCount = useMemo(() => content.split("\n").length, [content]);

  const updateCursor = () => {
    const el = textareaRef.current;
    if (!el) return;
    const upto = el.value.slice(0, el.selectionStart);
    const line = upto.split("\n").length;
    const col = upto.length - upto.lastIndexOf("\n");
    setCursor({ line, col });
    setSelectionCount(el.selectionEnd - el.selectionStart);
  };

  const syncScroll = () => {
    const el = textareaRef.current;
    if (!el) return;
    scrollTopRef.current = el.scrollTop;
    if (highlightRef.current) {
      highlightRef.current.style.transform = `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`;
    }
    if (gutterRef.current) gutterRef.current.style.transform = `translateY(${-el.scrollTop}px)`;
  };

  useEffect(() => {
    // Keep the caret visible after switching files.
    if (textareaRef.current) {
      textareaRef.current.scrollTop = 0;
      textareaRef.current.scrollLeft = 0;
      syncScroll();
    }
    setFindOpen(false);
    setFindQuery("");
    setFindIndex(0);
  }, [path]);

  useEffect(() => {
    const el = textareaRef.current;
    if (el) el.style.height = `${Math.max(lineCount, 1) * 22 + 32}px`;
  }, [lineCount]);

  const insertText = (text: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const next = el.value.slice(0, start) + text + el.value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      el.selectionStart = el.selectionEnd = start + text.length;
      updateCursor();
    });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      onSave();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      setFindOpen(true);
      return;
    }
    if (e.key === "Escape" && findOpen) {
      setFindOpen(false);
      el.focus();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      if (e.shiftKey) {
        const before = el.value.slice(0, el.selectionStart);
        const lineStart = before.lastIndexOf("\n") + 1;
        if (el.value.startsWith(INDENT, lineStart)) {
          const next = el.value.slice(0, lineStart) + el.value.slice(lineStart + INDENT.length);
          onChange(next);
          requestAnimationFrame(() => {
            el.selectionStart = el.selectionEnd = Math.max(lineStart, el.selectionStart - INDENT.length);
          });
        }
        return;
      }
      insertText(INDENT);
      return;
    }
    if (e.key === "Enter") {
      const before = el.value.slice(0, el.selectionStart);
      const lineStart = before.lastIndexOf("\n") + 1;
      const indent = /^[ \t]*/.exec(el.value.slice(lineStart))?.[0] ?? "";
      const prevChar = before.slice(-1);
      const extra = /[{([]$/.test(prevChar) ? INDENT : "";
      if (indent || extra) {
        e.preventDefault();
        insertText(`\n${indent}${extra}`);
      }
    }
  };

  // Cmd/Ctrl+S works even before the textarea is focused.
  useEffect(() => {
    const onDocKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        const target = e.target as HTMLElement | null;
        if (target && /INPUT|TEXTAREA/.test(target.tagName) && target !== textareaRef.current) return;
        e.preventDefault();
        onSave();
      }
    };
    document.addEventListener("keydown", onDocKey);
    return () => document.removeEventListener("keydown", onDocKey);
  }, [onSave]);

  const findMatches = useMemo(() => {
    if (!findQuery) return [] as number[];
    const out: number[] = [];
    const haystack = content.toLowerCase();
    const needle = findQuery.toLowerCase();
    let idx = haystack.indexOf(needle);
    while (idx !== -1 && out.length < 500) {
      out.push(idx);
      idx = haystack.indexOf(needle, idx + Math.max(needle.length, 1));
    }
    return out;
  }, [content, findQuery]);

  const jumpTo = (index: number) => {
    const el = textareaRef.current;
    if (!el || findMatches.length === 0) return;
    const pos = findMatches[(index + findMatches.length) % findMatches.length];
    el.focus();
    el.setSelectionRange(pos, pos + findQuery.length);
    updateCursor();
  };

  return (
    <div className={`wsx-editor ${error ? "has-error" : ""}`}>
      {findOpen && (
        <div className="wsx-find" role="search">
          <Search size={15} strokeWidth={1.8} />
          <input
            autoFocus
            value={findQuery}
            placeholder="جست‌وجو در فایل"
            onChange={(e) => {
              setFindQuery(e.target.value);
              setFindIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                const next = e.shiftKey ? findIndex - 1 : findIndex + 1;
                setFindIndex(next);
                jumpTo(next);
              }
            }}
          />
          <span className="wsx-find-count" aria-live="polite">
            {findQuery ? `${findMatches.length === 0 ? 0 : ((findIndex % findMatches.length) + findMatches.length) % findMatches.length + 1}/${findMatches.length}` : ""}
          </span>
          <IconButton label="مورد قبلی" onClick={() => { const n = findIndex - 1; setFindIndex(n); jumpTo(n); }}>
            <ChevronUp size={16} strokeWidth={1.8} />
          </IconButton>
          <IconButton label="مورد بعدی" onClick={() => { const n = findIndex + 1; setFindIndex(n); jumpTo(n); }}>
            <ChevronDown size={16} strokeWidth={1.8} />
          </IconButton>
          <IconButton label="بستن جست‌وجو" onClick={() => setFindOpen(false)}>
            <X size={16} strokeWidth={1.8} />
          </IconButton>
        </div>
      )}

      {loading ? (
        <div className="wsx-editor-state">
          <Spinner />
          <span>در حال خواندن {path}…</span>
        </div>
      ) : error ? (
        <div className="wsx-editor-state wsx-editor-state--error">
          <strong>این فایل باز نشد</strong>
          <p>{error}</p>
        </div>
      ) : (
        <div className="wsx-editor-body">
          <div className="wsx-gutter" aria-hidden="true">
            <div ref={gutterRef} className="wsx-gutter-inner">
              {Array.from({ length: lineCount }, (_, i) => (
                <span key={i} className={i + 1 === cursor.line ? "is-current" : undefined}>
                  {i + 1}
                </span>
              ))}
            </div>
          </div>
          <div className="wsx-code">
            <pre ref={highlightRef} className="wsx-highlight" aria-hidden="true" dir="ltr">
              {lines.map((line, i) => (
                <span className="wsx-line" key={i} dangerouslySetInnerHTML={{ __html: line === "" ? " " : line }} />
              ))}
            </pre>
            <textarea
              ref={textareaRef}
              className="wsx-textarea"
              dir="ltr"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-label={`ویرایش ${path}`}
              value={content}
              onChange={(e) => {
                onChange(e.target.value);
                updateCursor();
              }}
              onScroll={syncScroll}
              onKeyDown={onKeyDown}
              onKeyUp={updateCursor}
              onClick={updateCursor}
              onSelect={updateCursor}
              onBlur={() => setSelectionCount((n) => n)}
            />
          </div>
        </div>
      )}

      <div className="wsx-statusbar">
        <span className="wsx-lang">
          <span className="wsx-lang-badge" aria-hidden="true">{languageBadge(language)}</span>
          {LANGUAGE_LABEL[language]}
          <ChevronDown size={13} strokeWidth={1.8} />
        </span>
        <span className="wsx-status-meta" dir="ltr">
          Ln {cursor.line}, Col {cursor.col}
          {selectionCount > 0 ? ` (${selectionCount} selected)` : ""}
        </span>
        <span className="wsx-status-meta">Spaces: 2</span>
        <span className={`wsx-status-meta wsx-saveflag ${dirty ? "is-dirty" : ""}`}>
          {error ? "خطا" : loading ? "…" : dirty ? "ذخیره‌نشده" : "ذخیره‌شده"}
        </span>
      </div>
    </div>
  );
}
