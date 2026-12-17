import { useEffect, useState } from "react";
import { Check, Copy, FileCode, TriangleAlert, X } from "lucide-react";
import { languageForPath } from "../api/file-outputs";
import { copyText } from "../api/copy-text";
import type { ToolFileRef } from "../api/file-outputs";

interface Props {
  open: boolean;
  onClose: () => void;
  files: ToolFileRef[];
  /** Why the finished run yielded no file refs — shown instead of hiding the panel. */
  note?: string;
}

function FileView({ file }: { file: ToolFileRef }) {
  const [copied, setCopied] = useState(false);
  const lang = languageForPath(file.path);
  const copy = () => {
    if (file.content === null) return;
    void copyText(file.content).then((ok) => {
      if (ok) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      }
    });
  };
  return (
    <div className="ws__view">
      <header className="ws__viewhead">
        <code dir="ltr">{file.path}</code>
        {file.content !== null && (
          <button className="ws__copy" onClick={copy} aria-label="کپی کد">
            {copied ? <Check size={14} /> : <><Copy size={14} /> کپی کد</>}
          </button>
        )}
      </header>
      {file.content === null ? (
        <p className="ws__notice">
          <TriangleAlert size={14} strokeWidth={1.6} /> محتوای واقعی این فایل در خروجی ابزار موجود نبود؛ فقط مسیر و علت اعلام می‌شود و کد از روی توضیحات بازسازی نشده است.
        </p>
      ) : (
        <>
          <pre className="ws__code" dir="ltr">
            <code data-lang={lang}>{file.content}</code>
          </pre>
          {!file.complete && (
            <p className="ws__hint">
              {file.partial
                ? `این بخش واقعی خطوط ${file.partial.startLine} تا ${file.partial.endLine} از ${file.partial.totalLines} خط است — خروجی کامل نیست.`
                : "خروجی ابزار ناقص است — محتوای کامل نیست."}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Workspace drawer: every real file the agent created or read, shown as code. */
export function WorkspacePanel({ open, onClose, files, note }: Props) {
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    if (open && files.length && (!selected || !files.some((f) => f.path === selected))) {
      setSelected(files[files.length - 1].path);
    }
  }, [open, files, selected]);

  if (!open) return null;
  const current = files.find((f) => f.path === selected) ?? files[files.length - 1];
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="ws" role="dialog" aria-label="ورک‌اسپیس" onClick={(e) => e.stopPropagation()}>
        <header className="ws__head">
          <h3><FileCode size={18} strokeWidth={1.6} /> ورک‌اسپیس</h3>
          <button className="fab" aria-label="بستن ورک‌اسپیس" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        {files.length === 0 ? (
          <div className="ws__empty">
            <p>هنوز فایلی ساخته یا خوانده نشده است.</p>
            {note && (
              <p className="ws__notice">
                <TriangleAlert size={14} strokeWidth={1.6} /> {note}
              </p>
            )}
          </div>
        ) : (
          <div className="ws__body">
            <ul className="ws__list">
              {files.map((f) => (
                <li key={f.callId}>
                  <button
                    className={`ws__file ${current?.path === f.path ? "ws__file--active" : ""}`}
                    onClick={() => setSelected(f.path)}
                    dir="ltr"
                  >
                    <FileCode size={14} strokeWidth={1.6} />
                    <span>{f.path}</span>
                  </button>
                </li>
              ))}
            </ul>
            {current && <FileView file={current} />}
          </div>
        )}
      </div>
    </div>
  );
}
