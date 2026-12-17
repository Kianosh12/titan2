import { Briefcase, Landmark, UsersRound, UserCheck, Flame, Sparkles, X } from "lucide-react";
import { SETTINGS_TOOLS } from "../data/mock";

const ICONS: Record<string, typeof Briefcase> = {
  briefcase: Briefcase,
  landmark: Landmark,
  users_round: UsersRound,
  user_check: UserCheck,
  flame: Flame,
  sparkles: Sparkles,
};

interface Props {
  open: boolean;
  onClose: () => void;
  toggles: Record<string, boolean>;
  onToggle: (id: string) => void;
}

export function SettingsPanel({ open, onClose, toggles, onToggle }: Props) {
  if (!open) return null;
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="settings" role="dialog" aria-label="تنظیمات گفتگو" onClick={(e) => e.stopPropagation()}>
        <header className="settings__head">
          <h3>مهندسان و تیم‌ها</h3>
          <button className="fab" aria-label="بستن تنظیمات" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        <ul className="settings__list">
          {SETTINGS_TOOLS.map((t) => {
            const Icon = ICONS[t.icon] ?? Sparkles;
            return (
              <li key={t.id} className="settings__row">
                <span className="settings__name">
                  <Icon size={20} strokeWidth={1.6} />
                  <span>{t.label}</span>
                </span>
                <button
                  role="switch"
                  aria-checked={!!toggles[t.id]}
                  aria-label={t.label}
                  className={`switch ${toggles[t.id] ? "switch--on" : ""}`}
                  onClick={() => onToggle(t.id)}
                />
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
