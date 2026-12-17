import { useEffect, useState } from "react";
import { BellOff, ChevronLeft, Crown, Shield, ShieldCheck, UsersRound } from "lucide-react";
import { BotMark, type Bot } from "./BotMark";
import { botClient } from "../../lib/bots/botClient";
import type { BotGroup } from "../../lib/bots/groupStore";
import { MODEL_LEVELS } from "../../lib/bots/botSettingsStore";
import "./group-settings.css";

export interface ResolvedMember {
  id: string;
  bot: Bot;
  admin: boolean;
  muted: boolean;
}

/**
 * The group profile page opened from the group chat header: the group's
 * identity and settings plus its member list, with admin and mute controls.
 * Keeps the same lavender glass theme as the group conversation.
 */
export function GroupSettingsScreen({
  group,
  members,
  onBack,
  onUpdate,
}: {
  group: BotGroup;
  members: ResolvedMember[];
  onBack: () => void;
  onUpdate: (group: BotGroup) => void;
}) {
  const [catalogModels, setCatalogModels] = useState<readonly string[]>([]);

  useEffect(() => {
    let cancelled = false;
    botClient()
      .getModelCatalog()
      .then((catalog) => {
        if (!cancelled) setCatalogModels(catalog.models);
      })
      .catch(() => {
        if (!cancelled) setCatalogModels([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const modelOptions: readonly string[] =
    catalogModels.length > 0
      ? catalogModels
      : [group.modelId, ...Object.values(group.memberModels)].filter(
          (id, index, all) => id.length > 0 && all.indexOf(id) === index,
        );

  const setName = (value: string) => {
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed === group.name) return;
    onUpdate({ ...group, name: trimmed });
  };

  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id];

  const toggleAdmin = (id: string) => {
    const adminIds = toggle(group.adminIds, id);
    const mutedIds = adminIds.includes(id) ? group.mutedIds.filter((entry) => entry !== id) : group.mutedIds;
    onUpdate({ ...group, adminIds, mutedIds });
  };

  const toggleMute = (id: string) => {
    const mutedIds = toggle(group.mutedIds, id);
    const adminIds = mutedIds.includes(id) ? group.adminIds.filter((entry) => entry !== id) : group.adminIds;
    onUpdate({ ...group, adminIds, mutedIds });
  };

  const setSetting = (key: keyof BotGroup["settings"], value: boolean) => {
    onUpdate({ ...group, settings: { ...group.settings, [key]: value } });
  };

  const setModel = (modelId: string) => {
    onUpdate({ ...group, modelId });
  };

  const setModelLevel = (modelLevel: BotGroup["modelLevel"]) => {
    onUpdate({ ...group, modelLevel });
  };

  const setSupervisor = (id: string) => {
    onUpdate({ ...group, supervisorId: group.supervisorId === id ? null : id });
  };

  const setMemberModel = (id: string, modelId: string) => {
    onUpdate({ ...group, memberModels: { ...group.memberModels, [id]: modelId } });
  };

  return (
    <div className="gset" dir="ltr">
      <header className="gset__bar">
        <button type="button" className="gset__round" onClick={onBack} aria-label="بازگشت به گفت‌وگوی گروه">
          <ChevronLeft size={24} strokeWidth={2.4} />
        </button>
        <span className="gset__title">Group Profile</span>
        <span className="gset__round gset__round--ghost" aria-hidden="true" />
      </header>

      <div className="gset__scroll">
        <div className="gset__col">
          <div className="gset__hero">
            <span className="gset__cluster" aria-hidden="true">
              {members.slice(0, 3).map((member, index) => (
                <span key={member.id} className={`gset__cluster-item gset__cluster-item--${index}`}>
                  <BotMark bot={member.bot} size={38} />
                </span>
              ))}
              {members.length === 0 && <UsersRound size={38} strokeWidth={1.9} />}
            </span>
            <input
              className="gset__name"
              defaultValue={group.name}
              key={group.id}
              onBlur={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              aria-label="نام گروه"
            />
            <span className="gset__sub">
              {members.length + 1} members <span className="gset__online" aria-hidden="true" />
            </span>
          </div>

          <section className="gset__card">
            <h2 className="gset__card-title">Group settings</h2>
            <label className="gset__row">
              <span className="gset__row-main">
                <BellOff size={18} strokeWidth={2} aria-hidden="true" />
                <span>Mute notifications</span>
              </span>
              <input
                type="checkbox"
                className="gset__switch"
                checked={group.settings.muteNotifications}
                onChange={(event) => setSetting("muteNotifications", event.target.checked)}
                aria-label="بی‌صدا کردن اعلان‌های گروه"
              />
            </label>
            <label className="gset__row">
              <span className="gset__row-main">
                <ShieldCheck size={18} strokeWidth={2} aria-hidden="true" />
                <span>Only admins can add members</span>
              </span>
              <input
                type="checkbox"
                className="gset__switch"
                checked={group.settings.onlyAdminsAdd}
                onChange={(event) => setSetting("onlyAdminsAdd", event.target.checked)}
                aria-label="فقط ادمین‌ها عضو اضافه کنند"
              />
            </label>
          </section>

          <section className="gset__card">
            <h2 className="gset__card-title">Model</h2>
            <div className="gset__field">
              <label className="gset__field-label" htmlFor="gset-model">Model selection</label>
              <select
                id="gset-model"
                className="gset__select"
                value={group.modelId}
                onChange={(event) => setModel(event.target.value)}
                aria-label="انتخاب مدل گروه"
              >
                {modelOptions.map((modelId) => (
                  <option key={modelId} value={modelId}>{modelId}</option>
                ))}
              </select>
            </div>
            <div className="gset__field">
              <span className="gset__field-label" id="gset-level-label">Model level</span>
              <div className="gset__levels" role="group" aria-labelledby="gset-level-label">
                {MODEL_LEVELS.map((level) => {
                  const active = group.modelLevel === level.id;
                  return (
                    <button
                      type="button"
                      key={level.id}
                      className={`gset__level${active ? " gset__level--on" : ""}`}
                      onClick={() => setModelLevel(level.id)}
                      aria-pressed={active}
                      aria-label={`سطح مدل ${level.label}`}
                    >
                      {level.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          <section className="gset__card">
            <h2 className="gset__card-title">
              Supervisor &amp; team <span className="gset__card-count">{members.length}</span>
            </h2>
            {members.length === 0 ? (
              <p className="gset__empty">No members in this group yet</p>
            ) : (
              <ul className="gset__team">
                {members.map((member) => {
                  const supervisor = group.supervisorId === member.id;
                  const memberModel = group.memberModels[member.id] ?? group.modelId;
                  return (
                    <li key={member.id} className="gset__team-member">
                      <div className="gset__team-head">
                        <span className="gset__member-avatar">
                          <BotMark bot={member.bot} size={38} />
                        </span>
                        <span className="gset__member-info">
                          <span className="gset__member-name">{member.bot.name}</span>
                          {supervisor && <span className="gset__badge gset__badge--supervisor">Supervisor</span>}
                        </span>
                        <button
                          type="button"
                          className={`gset__act${supervisor ? " gset__act--supervisor" : ""}`}
                          onClick={() => setSupervisor(member.id)}
                          aria-pressed={supervisor}
                          aria-label={
                            supervisor
                              ? `برداشتن نقش سوپروایزر از ${member.bot.name}`
                              : `تعیین ${member.bot.name} به عنوان سوپروایزر`
                          }
                        >
                          <Crown size={16} strokeWidth={2.1} aria-hidden="true" />
                        </button>
                      </div>
                      <select
                        className="gset__select gset__select--member"
                        value={memberModel}
                        onChange={(event) => setMemberModel(member.id, event.target.value)}
                        aria-label={`مدل ${member.bot.name}`}
                      >
                        {modelOptions.map((modelId) => (
                          <option key={modelId} value={modelId}>{modelId}</option>
                        ))}
                      </select>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="gset__card">
            <h2 className="gset__card-title">
              Members <span className="gset__card-count">{members.length}</span>
            </h2>
            <ul className="gset__members">
              {members.map((member) => (
                <li key={member.id} className="gset__member">
                  <span className="gset__member-avatar">
                    <BotMark bot={member.bot} size={40} />
                  </span>
                  <span className="gset__member-info">
                    <span className="gset__member-name">{member.bot.name}</span>
                    <span className="gset__badges">
                      {member.admin && <span className="gset__badge gset__badge--admin">Admin</span>}
                      {member.muted && <span className="gset__badge gset__badge--muted">Muted</span>}
                    </span>
                  </span>
                  <span className="gset__member-actions">
                    <button
                      type="button"
                      className={`gset__act${member.admin ? " gset__act--on" : ""}`}
                      onClick={() => toggleAdmin(member.id)}
                      aria-pressed={member.admin}
                      aria-label={`ادمین کردن ${member.bot.name}`}
                    >
                      <Shield size={16} strokeWidth={2.1} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={`gset__act${member.muted ? " gset__act--muted" : ""}`}
                      onClick={() => toggleMute(member.id)}
                      aria-pressed={member.muted}
                      aria-label={`میوت کردن ${member.bot.name}`}
                    >
                      <BellOff size={16} strokeWidth={2.1} aria-hidden="true" />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
