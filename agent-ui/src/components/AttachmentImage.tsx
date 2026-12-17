import { useState } from "react";
import { ImageOff, X } from "lucide-react";
import { attachmentSrc, fetchAttachmentMeta, type MessageAttachment } from "../api/file-outputs";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * One real workspace image attached to a message. The message carries only the
 * reference (path, mime, size, dimensions, id, signed URL) — the bytes are
 * fetched from the worker's attachment route, so nothing large lives in history.
 * A signed URL expires: on load error it is re-issued with the caller's API key
 * for the same workspace path, so a reload after the TTL still renders.
 */
export function AttachmentImage({ attachment }: { attachment: MessageAttachment }) {
  const [src, setSrc] = useState(attachment.src);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    const fresh = await fetchAttachmentMeta(attachment.path, attachment.run_id ?? null);
    setRefreshing(false);
    const next = fresh ? attachmentSrc(fresh) : null;
    if (next) setSrc(next);
    else setFailed(true);
  };

  const dims = attachment.width && attachment.height ? `${attachment.width}×${attachment.height}` : "";
  const meta = [attachment.mime, dims, formatBytes(attachment.size)].filter(Boolean).join(" · ");

  if (failed) {
    return (
      <div className="attach attach--failed">
        <ImageOff size={16} strokeWidth={1.6} />
        <span>تصویر در ورک‌اسپیس در دسترس نیست: {attachment.path}</span>
      </div>
    );
  }

  return (
    <figure className="attach">
      <button className="attach__thumb" onClick={() => setOpen(true)} aria-label={`بازکردن تصویر ${attachment.path}`} title="نمایش اندازه کامل">
        <img src={src} alt={attachment.path} loading="lazy" onError={() => void refresh()} />
      </button>
      <figcaption>
        <span className="attach__name">{attachment.path}</span>
        {meta && <span className="attach__meta">{meta}</span>}
        {attachment.animated && <span className="attach__meta">انیمیشن</span>}
      </figcaption>
      {open && (
        <div className="attach__lightbox" role="dialog" aria-modal="true" aria-label={attachment.path} onClick={() => setOpen(false)}>
          <button className="attach__close" aria-label="بستن" onClick={() => setOpen(false)}>
            <X size={18} />
          </button>
          <img src={src} alt={attachment.path} onClick={(e) => e.stopPropagation()} />
        </div>
      )}
    </figure>
  );
}
