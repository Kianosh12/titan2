import { useEffect, useRef, useState } from "react";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { GENTLE_TICK_MS, gentleStep, prefersReducedMotion, revealStep } from "./reveal";
import { isWorkspacePath, pathWithoutLine, remarkWorkspaceFiles } from "../../lib/fileLinks";

/**
 * Phase G3 — the answer is rendered as Markdown (headings, lists, tables, code)
 * while Persian stays RTL, and code, links and URLs are LTR islands so mixed
 * content does not scramble the line direction.
 *
 * The typewriter is a display layer over text that already arrived: it only
 * changes the pace of the reveal, never the content. The moment streaming stops
 * (finished, cancelled or dropped) the whole received text is shown, so a stop
 * never loses what was on screen.
 */
const WORKSPACE_SCHEME = "workspace:";

/** remark plugins are module-level so a typewriter tick never rebuilds them. */
const REMARK_PLUGINS = [remarkGfm, remarkWorkspaceFiles];

/**
 * A file named in an answer. With a handler it is a real jump into the IDE;
 * without one (mission surfaces that have no IDE open) it stays plain text.
 */
function FileMention({ path, label, onOpenFile }: { path: string; label: string; onOpenFile?: (path: string) => void }) {
  if (!onOpenFile) {
    return (
      <code className="md__file md__file--static" dir="ltr">
        {label}
      </code>
    );
  }
  return (
    <button
      type="button"
      dir="ltr"
      className="md__file"
      title={`باز کردن ${path} در ورک‌اسپیس`}
      aria-label={`باز کردن ${path} در ورک‌اسپیس`}
      onClick={() => onOpenFile(path)}
    >
      {label}
    </button>
  );
}

export interface MarkdownTextProps {
  content: string;
  /** Live stream: text is revealed progressively, then settles to the full text. */
  streaming?: boolean;
  /** An answer that arrived whole (free chat): reveal it at a calm typing pace. */
  typewriter?: boolean;
  /** Fired once when the calm reveal reaches the end of the text. */
  onRevealed?: () => void;
  /** Test/override hook; defaults to the OS reduced-motion preference. */
  reducedMotion?: boolean;
  /** A file named in the answer: open it in the workspace (free chat, agent paths). */
  onOpenFile?: (path: string) => void;
}

export function MarkdownText({ content, streaming = false, typewriter = false, onRevealed, reducedMotion, onOpenFile }: MarkdownTextProps) {
  const reduced = reducedMotion ?? prefersReducedMotion();
  const active = streaming || typewriter;
  const settled = !active || reduced;
  const gentle = typewriter && !streaming;
  const [revealed, setRevealed] = useState(0);
  const reported = useRef(false);

  useEffect(() => {
    if (settled || revealed >= content.length) return;
    const timer = window.setTimeout(() => {
      setRevealed((current) =>
        Math.min(content.length, current + (gentle ? gentleStep(content.length - current) : revealStep(content.length - current))),
      );
    }, gentle ? GENTLE_TICK_MS : 16);
    return () => window.clearTimeout(timer);
  }, [settled, revealed, content.length, gentle]);

  useEffect(() => {
    if (!typewriter || settled || reported.current) return;
    if (content.length > 0 && revealed >= content.length) {
      reported.current = true;
      onRevealed?.();
    }
  }, [typewriter, settled, revealed, content.length, onRevealed]);

  const source = settled ? content : content.slice(0, Math.min(revealed, content.length));

  return (
    <div
      className="md"
      dir="auto"
      data-typewriter={!settled && revealed < content.length ? "typing" : "done"}
    >
      <Markdown
        remarkPlugins={REMARK_PLUGINS}
        urlTransform={(url) => (url.startsWith(WORKSPACE_SCHEME) ? url : defaultUrlTransform(url))}
        components={{
          a: ({ children, href }) => {
            if (href?.startsWith(WORKSPACE_SCHEME)) {
              const path = pathWithoutLine(decodeURIComponent(href.slice(WORKSPACE_SCHEME.length)));
              return <FileMention path={path} label={typeof children === "string" ? children : path} onOpenFile={onOpenFile} />;
            }
            return (
              <a href={href} dir="ltr" target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            );
          },
          code: ({ children, className, ...rest }) => {
            // Inline code that is exactly a file path: the same jump to the IDE.
            const inline = !className;
            if (inline && typeof children === "string" && isWorkspacePath(children)) {
              return <FileMention path={pathWithoutLine(children.trim())} label={children.trim()} onOpenFile={onOpenFile} />;
            }
            return (
              <code {...rest} className={className} dir="ltr">
                {children}
              </code>
            );
          },
          pre: ({ children, ...rest }) => (
            <pre {...rest} dir="ltr">
              {children}
            </pre>
          ),
          table: ({ children, ...rest }) => (
            <div className="md-table" dir="auto">
              <table {...rest}>{children}</table>
            </div>
          ),
        }}
      >
        {source}
      </Markdown>
    </div>
  );
}
