import type { ButtonHTMLAttributes, ReactNode } from "react";
import { X } from "lucide-react";

export function IconButton({
  label,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button type="button" className={`wsx-iconbtn ${className}`} aria-label={label} title={label} {...rest}>
      {children}
    </button>
  );
}

export function Glass({ className = "", children }: { className?: string; children: ReactNode }) {
  return <div className={`wsx-glass ${className}`}>{children}</div>;
}

export function Spinner({ small = false }: { small?: boolean }) {
  return <span className={`wsx-spin ${small ? "wsx-spin--sm" : ""}`} aria-hidden="true" />;
}

export function StatusDot({ tone }: { tone: "green" | "purple" | "amber" | "red" | "dim" }) {
  return <span className={`wsx-dot wsx-dot--${tone}`} aria-hidden="true" />;
}

export function Sheet({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="wsx-sheet-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="wsx-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="wsx-sheet-head">
          <h2>{title}</h2>
          <IconButton label="بستن" onClick={onClose}>
            <X size={18} strokeWidth={1.7} />
          </IconButton>
        </div>
        {children}
      </div>
    </div>
  );
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="wsx-empty">
      <div className="wsx-empty-icon">{icon}</div>
      <h3>{title}</h3>
      <p>{body}</p>
      {action}
    </div>
  );
}
