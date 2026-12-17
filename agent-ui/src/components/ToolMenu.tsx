import { useEffect, useRef } from "react";
import { FileText, Globe, Code2, Check } from "lucide-react";
import { TOOLS } from "../data/mock";

const ICONS = { file: FileText, globe: Globe, code: Code2 } as const;

interface Props {
  open: boolean;
  onClose: () => void;
  selected: string[];
  onToggle: (id: string) => void;
}

export function ToolMenu({ open, onClose, selected, onToggle }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (open && ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="tool-menu" ref={ref} role="menu">
      <p className="tool-menu__title">تیم‌ها و مهندسان</p>
      {TOOLS.map((t) => {
        const Icon = ICONS[t.icon as keyof typeof ICONS];
        const on = selected.includes(t.id);
        return (
          <button
            key={t.id}
            role="menuitemcheckbox"
            aria-checked={on}
            className={`tool-menu__item ${on ? "is-on" : ""}`}
            onClick={() => onToggle(t.id)}
          >
            <Icon size={18} strokeWidth={1.6} />
            <span>{t.label}</span>
            {on && <Check size={16} className="tool-menu__check" />}
          </button>
        );
      })}
    </div>
  );
}
