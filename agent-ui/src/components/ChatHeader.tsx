import { useEffect, useRef, useState } from "react";
import { ChevronDown, Moon, PanelRightOpen, SquarePen, Sun } from "lucide-react";
import { CHAT_MODES, type ChatMode } from "../data/mock";

interface Props {
  mode: ChatMode;
  dark: boolean;
  onToggleTheme: () => void;
  onModeChange: (m: ChatMode) => void;
  onOpenSidebar: () => void;
  onNewChat: () => void;
}

export function ChatHeader({ mode, dark, onToggleTheme, onModeChange, onOpenSidebar, onNewChat }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const active = CHAT_MODES.find((entry) => entry.id === mode) ?? CHAT_MODES[0];

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  return (
    <header className="chat-header">
      <button className="icon-btn" aria-label="باز کردن پنل کناری" onClick={onOpenSidebar}>
        <PanelRightOpen size={22} strokeWidth={1.6} />
      </button>
      <div className="mode-menu" ref={menuRef}>
        <button
          className={`mode-select mode-select--${mode}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={`حالت اجرا: ${active.label}`}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span>{active.label}</span>
          <ChevronDown size={16} strokeWidth={1.6} />
        </button>
        <ul
          className={`mode-menu__list ${menuOpen ? "mode-menu__list--open" : ""}`}
          role="menu"
          aria-label="حالت اجرا"
          aria-hidden={!menuOpen}
        >
          {CHAT_MODES.map((entry) => (
            <li key={entry.id} role="none">
              <button
                role="menuitemradio"
                aria-checked={entry.id === mode}
                tabIndex={menuOpen ? 0 : -1}
                className={`mode-menu__item ${entry.id === mode ? "mode-menu__item--on" : ""}`}
                onClick={() => {
                  onModeChange(entry.id);
                  setMenuOpen(false);
                }}
              >
                <span>{entry.label}</span>
                <small>{entry.hint}</small>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="chat-header__end">
        {mode !== "max" && (
          <button className="icon-btn" aria-label={dark ? "حالت روشن" : "حالت تیره"} onClick={onToggleTheme}>
            {dark ? <Sun size={22} strokeWidth={1.6} /> : <Moon size={22} strokeWidth={1.6} />}
          </button>
        )}
        <button className="icon-btn" aria-label="گفتگوی جدید" onClick={onNewChat}>
          <SquarePen size={22} strokeWidth={1.6} />
        </button>
      </div>
    </header>
  );
}
