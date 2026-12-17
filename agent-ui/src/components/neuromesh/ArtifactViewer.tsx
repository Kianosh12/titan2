/**
 * Artifact-first delivery viewer: preview the real file, read its code with
 * highlighting, copy it or download it. Content is the persisted artifact body,
 * not a summary.
 */

import { Check, Code2, Copy, Download, Eye, FileText, X } from "lucide-react";
import { useEffect, useState } from "react";
import { copyText } from "../../api/copy-text";
import { codeLanguageOf, highlightCode } from "../../lib/highlight";
import { type TimelineArtifact } from "../../lib/missionTimeline";

interface Props {
  artifact: TimelineArtifact | null;
  onClose: () => void;
}

const MIME: Record<string, string> = {
  ".html": "text/html;charset=utf-8",
  ".css": "text/css;charset=utf-8",
  ".js": "text/javascript;charset=utf-8",
  ".json": "application/json;charset=utf-8",
  ".md": "text/markdown;charset=utf-8",
};

export function ArtifactViewer({ artifact, onClose }: Props) {
  const [tab, setTab] = useState<"preview" | "code">("preview");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
    if (!artifact) return;
    setTab(artifact.kind === "html" ? "preview" : "code");
  }, [artifact]);

  useEffect(() => {
    if (!artifact) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [artifact, onClose]);

  if (!artifact) return null;

  const isImage = artifact.kind === "text" && /^data:image\//.test(artifact.body.trim());
  const canPreview = artifact.kind === "html" || isImage;
  const heavy = artifact.body.length > 120_000;

  const download = () => {
    const blob = new Blob([artifact.body], { type: MIME[artifact.extension] ?? "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = artifact.filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const copy = async () => {
    const ok = await copyText(artifact.body);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <div className="artifact" role="dialog" aria-modal="true" aria-label={`خروجی ${artifact.filename}`} onClick={onClose}>
      <div className="artifact__panel" onClick={(event) => event.stopPropagation()}>
        <header className="artifact__head">
          <div className="artifact__title">
            <FileText size={16} aria-hidden="true" />
            <div>
              <strong>{artifact.filename}</strong>
              <span className="artifact__meta" dir="ltr">
                {artifact.extension.slice(1).toUpperCase() || "TEXT"} · {artifact.chars} chars
                {artifact.sha256 ? ` · ${artifact.sha256.slice(0, 10)}…` : ""}
              </span>
            </div>
          </div>
          <div className="artifact__actions">
            {canPreview && (
              <div className="artifact__tabs" role="tablist" aria-label="نمای خروجی">
                <button type="button" role="tab" aria-selected={tab === "preview"} className={tab === "preview" ? "is-active" : ""} onClick={() => setTab("preview")}>
                  <Eye size={14} /> پیش‌نمایش
                </button>
                <button type="button" role="tab" aria-selected={tab === "code"} className={tab === "code" ? "is-active" : ""} onClick={() => setTab("code")}>
                  <Code2 size={14} /> کد
                </button>
              </div>
            )}
            <button type="button" className="artifact__icon" onClick={() => void copy()} aria-label="کپی خروجی">
              {copied ? <Check size={16} /> : <Copy size={16} />}
            </button>
            <button type="button" className="artifact__icon" onClick={download} aria-label="دانلود خروجی">
              <Download size={16} />
            </button>
            <button type="button" className="artifact__icon" onClick={onClose} aria-label="بستن خروجی">
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="artifact__body">
          {canPreview && tab === "preview" ? (
            isImage ? (
              <img className="artifact__image" src={artifact.body.trim()} alt={`پیش‌نمایش ${artifact.filename}`} />
            ) : (
              <iframe className="artifact__frame" title={`پیش‌نمایش ${artifact.filename}`} sandbox="" srcDoc={artifact.body} />
            )
          ) : (
            <div className="artifact__code-wrap">
              {heavy && <p className="artifact__note">خروجی بزرگ است ({artifact.chars} کاراکتر)؛ رنگ‌آمیزی برای سرعت خواندن اعمال نشد.</p>}
              {heavy ? (
                <pre className="artifact__code" tabIndex={0} aria-label="محتوای خروجی">
                  <code>{artifact.body}</code>
                </pre>
              ) : (
                <pre className="artifact__code" tabIndex={0} aria-label="محتوای خروجی">
                  <code
                    dangerouslySetInnerHTML={{
                      __html: highlightCode(artifact.body, artifact.kind),
                    }}
                  />
                </pre>
              )}
            </div>
          )}
        </div>

        <footer className="artifact__foot">
          {artifact.storagePath && <span dir="ltr">{artifact.storagePath}</span>}
          {artifact.modelId && <span dir="ltr">{artifact.modelId}</span>}
          {artifact.producedAt && (
            <span dir="rtl">ثبت: {new Date(artifact.producedAt).toLocaleTimeString("fa-IR", { hour12: false })}</span>
          )}
        </footer>
      </div>
    </div>
  );
}

/** Small inline artifact chip reused by messages and task rows. */
export function artifactKindLabel(artifact: TimelineArtifact): string {
  const language = codeLanguageOf(artifact.extension);
  if (language === "html") return "HTML";
  if (language === "css") return "CSS";
  if (language === "javascript") return "JS";
  if (language === "json") return "JSON";
  if (language === "markdown") return "MD";
  return "TEXT";
}
