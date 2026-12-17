import { useEffect, useRef, useState } from "react";
import { Check, Cpu, Sparkles, Feather, Brain, Gem, Zap } from "lucide-react";
import { MODELS, FREEPI_CLI_NOTE, ORCHESTRATOR_URL } from "../data/mock";

const MODEL_ICONS = { cpu: Cpu, sparkles: Sparkles, feather: Feather, brain: Brain, gem: Gem, zap: Zap } as const;

interface Props {
  open: boolean;
  onClose: () => void;
  selected: string | null;
  onSelect: (id: string) => void;
}

/** Live CLI-bridge status for the FreePi group (real worker endpoint). */
function useBridgeStatus(open: boolean): boolean {
  const [online, setOnline] = useState(false);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetch(`${ORCHESTRATOR_URL}/v1/freepi/bridge/status`)
      .then((r) => (r.ok ? r.json() : { connected: false }))
      .then((d: { connected?: boolean }) => {
        if (alive) setOnline(!!d.connected);
      })
      .catch(() => {
        if (alive) setOnline(false);
      });
    return () => {
      alive = false;
    };
  }, [open]);
  return online;
}

export function ModelMenu({ open, onClose, selected, onSelect }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const bridgeOnline = useBridgeStatus(open);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="tool-menu" ref={ref} role="menu">
      <p className="tool-menu__title">مدل زبانی</p>
      {(["openrouter", "freepi"] as const).map((provider) => {
        const models = MODELS.filter((m) => m.provider === provider);
        if (models.length === 0) return null;
        return (
          <div key={provider} className="tool-menu__group">
            <p className="tool-menu__group-label">
              {provider === "freepi" ? "FreePi" : "OpenRouter"}
              {provider === "freepi" && (
                <span className={`tool-menu__badge ${bridgeOnline ? "is-live" : ""}`}>
                  CORE · ACTIVE · CLI {bridgeOnline ? "متصل" : "قطع"}
                </span>
              )}
            </p>
            {models.map((m) => {
              const on = selected === m.id;
              const Icon = MODEL_ICONS[m.icon as keyof typeof MODEL_ICONS] ?? Cpu;
              return (
                <button
                  key={m.id}
                  role="menuitemradio"
                  aria-checked={on}
                  className={`tool-menu__item ${on ? "is-on" : ""}`}
                  onClick={() => {
                    onSelect(m.id);
                    onClose();
                  }}
                >
                  <Icon size={18} strokeWidth={1.6} className="tool-menu__icon" />
                  <span>{m.label}</span>
                  {on && <Check size={16} className="tool-menu__check tool-menu__check--emerald" />}
                </button>
              );
            })}
            {provider === "freepi" && <p className="tool-menu__note">{FREEPI_CLI_NOTE}</p>}
          </div>
        );
      })}
    </div>
  );
}
