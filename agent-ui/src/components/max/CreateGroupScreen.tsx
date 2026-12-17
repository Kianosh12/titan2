import { useState } from "react";
import { BellOff, Check, ChevronLeft, Shield, UsersRound } from "lucide-react";
import { BotMark, type Bot } from "./BotMark";
import { createGroup, type BotGroup } from "../../lib/bots/groupStore";
import "./create-group.css";

export interface GroupMemberOption {
  id: string;
  bot: Bot;
}

/**
 * The "Create Group" page: pick a name, choose members from the same bots
 * shown on the Agent Max home page, and mark any chosen member as admin or
 * muted before creating the group.
 */
export function CreateGroupScreen({
  bots,
  onBack,
  onCreated,
}: {
  bots: GroupMemberOption[];
  onBack: () => void;
  onCreated: (group: BotGroup) => void;
}) {
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [admins, setAdmins] = useState<string[]>([]);
  const [muted, setMuted] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const toggleSelected = (id: string) => {
    setSelected((current) => {
      if (current.includes(id)) {
        setAdmins((list) => list.filter((entry) => entry !== id));
        setMuted((list) => list.filter((entry) => entry !== id));
        return current.filter((entry) => entry !== id);
      }
      return [...current, id];
    });
  };

  const toggleFlag = (list: string[], setList: (next: string[]) => void, id: string) => {
    setList(list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id]);
  };

  const canCreate = name.trim().length > 0 && selected.length > 0 && !saving;

  const create = () => {
    if (!canCreate) return;
    setSaving(true);
    setErrorText(null);
    createGroup({ name: name.trim(), memberIds: selected, adminIds: admins, mutedIds: muted })
      .then((group) => onCreated(group))
      .catch((error: unknown) => {
        setSaving(false);
        setErrorText(
          error instanceof Error && error.message.length > 0
            ? error.message
            : "ساخت گروه در Backend Nora ناموفق بود",
        );
      });
  };

  return (
    <div className="cgroup" dir="ltr">
      <div className="cgroup__col">
        <div className="cgroup__top">
          <button type="button" className="cgroup__round" onClick={onBack} aria-label="بازگشت به فهرست دستیارها">
            <ChevronLeft size={24} strokeWidth={2.2} />
          </button>
          <span className="cgroup__heading">
            <UsersRound size={20} strokeWidth={2.1} aria-hidden="true" />
            Create Group
          </span>
          <span className="cgroup__round cgroup__round--ghost" aria-hidden="true" />
        </div>

        <div className="cgroup__mark" aria-hidden="true">
          <span className="cgroup__cluster">
            {selected.slice(0, 3).map((id, index) => {
              const entry = bots.find((candidate) => candidate.id === id);
              if (!entry) return null;
              return (
                <span key={id} className={`cgroup__cluster-item cgroup__cluster-item--${index}`}>
                  <BotMark bot={entry.bot} size={40} />
                </span>
              );
            })}
            {selected.length === 0 && <UsersRound size={42} strokeWidth={1.8} />}
          </span>
        </div>

        <div className="cgroup__card cgroup__identity">
          <input
            className="cgroup__name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label="نام گروه"
            placeholder="Group name"
          />
        </div>

        {errorText !== null && (
          <p className="cgroup__error" role="alert">
            {errorText}
          </p>
        )}

        <p className="cgroup__label">
          Members <span className="cgroup__count">{selected.length} selected</span>
        </p>

        <ul className="cgroup__members">
          {bots.map((entry) => {
            const on = selected.includes(entry.id);
            const isAdmin = admins.includes(entry.id);
            const isMuted = muted.includes(entry.id);
            return (
              <li key={entry.id} className={`cgroup__member${on ? " cgroup__member--on" : ""}`}>
                <button
                  type="button"
                  className="cgroup__member-main"
                  onClick={() => toggleSelected(entry.id)}
                  aria-pressed={on}
                  aria-label={`${on ? "حذف" : "افزودن"} ${entry.bot.name}`}
                >
                  <BotMark bot={entry.bot} size={42} />
                  <span className="cgroup__member-name">{entry.bot.name}</span>
                  <span className={`cgroup__tick${on ? " cgroup__tick--on" : ""}`} aria-hidden="true">
                    {on && <Check size={16} strokeWidth={3} />}
                  </span>
                </button>
                {on && (
                  <div className="cgroup__flags">
                    <button
                      type="button"
                      className={`cgroup__flag${isAdmin ? " cgroup__flag--on" : ""}`}
                      onClick={() => toggleFlag(admins, setAdmins, entry.id)}
                      aria-pressed={isAdmin}
                      aria-label={`ادمین کردن ${entry.bot.name}`}
                    >
                      <Shield size={15} strokeWidth={2.2} aria-hidden="true" />
                      <span>Admin</span>
                    </button>
                    <button
                      type="button"
                      className={`cgroup__flag${isMuted ? " cgroup__flag--muted" : ""}`}
                      onClick={() => toggleFlag(muted, setMuted, entry.id)}
                      aria-pressed={isMuted}
                      aria-label={`میوت کردن ${entry.bot.name}`}
                    >
                      <BellOff size={15} strokeWidth={2.2} aria-hidden="true" />
                      <span>Mute</span>
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        <div className="cgroup__fabwrap">
          <button
            type="button"
            className="cgroup__fab"
            aria-label="ساخت گروه"
            onClick={create}
            disabled={!canCreate}
          >
            <Check size={24} strokeWidth={2.2} />
          </button>
        </div>
      </div>
    </div>
  );
}
