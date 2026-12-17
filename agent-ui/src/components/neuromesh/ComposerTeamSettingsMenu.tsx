/**
 * Per-team model and analysis level, beside the send button.
 *
 * Each team row opens its own small panel; opening one never touches another.
 * Both fields are written to that team in the stored organization, and the host
 * stamps them on the team's model calls when the next mission is created.
 */
import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import type { AnalysisLevel } from "../../api/neuromesh";
import type { OrganizationController } from "../../hooks/useNeuromeshOrganization";
import { ANALYSIS_LABELS, ANALYSIS_LEVELS, modelName, useMenuDismiss } from "./composerMenu";

interface Props {
  open: boolean;
  onClose: () => void;
  controller: OrganizationController;
}

export function ComposerTeamSettingsMenu({ open, onClose, controller }: Props) {
  // One panel at a time: on a phone two stacked panels push the menu off screen.
  // Each panel always renders that team's own stored values, so opening one team
  // never changes another team's settings.
  const [expanded, setExpanded] = useState<string | null>(null);
  useMenuDismiss(open, onClose);
  if (!open) return null;
  const { organization, routes, modelLabels, loading, saving, error, setTeamSettings } = controller;

  return (
    <div className="tool-menu nm-menu nm-menu--scroll" role="dialog" aria-label="مدل و سطح تحلیل تیم‌ها">
      <p className="tool-menu__title">مدل و سطح تحلیل تیم‌ها</p>
      {!organization ? (
        <p className="tool-menu__note">{loading ? "در حال خواندن سازمان…" : "سازمان خوانده نشد."}</p>
      ) : (
        organization.units.map((unit) => (
          <section className="nm-menu__unit" key={unit.unit_id}>
            <p className="tool-menu__group-label">{unit.title}</p>
            {unit.teams.map((team) => {
              const isOpen = expanded === team.domain;
              const pinnedRouteMissing = team.route !== null && !routes.includes(team.route);
              return (
                <div className="nm-menu__team" key={team.domain}>
                  <div className="nm-menu__row">
                    <span className={`nm-menu__name${team.enabled ? "" : " nm-menu__name--off"}`}>{team.title}</span>
                    <button
                      type="button"
                      className={`icon-btn icon-btn--small${isOpen ? " icon-btn--active" : ""}`}
                      aria-expanded={isOpen}
                      aria-label={`تنظیمات ${team.title}`}
                      onClick={() => setExpanded(isOpen ? null : team.domain)}
                    >
                      <SlidersHorizontal size={16} strokeWidth={1.6} />
                    </button>
                  </div>
                  {isOpen && (
                    <div className="nm-menu__panel">
                      <label className="nm-menu__field">
                        <span>مدل</span>
                        <select
                          value={pinnedRouteMissing ? "" : (team.route ?? "")}
                          disabled={saving}
                          onChange={(event) => void setTeamSettings(team.domain, { route: event.target.value || null })}
                        >
                          <option value="">مسیر مأموریت</option>
                          {routes.map((route) => (
                            <option key={route} value={route}>
                              {modelLabels[route] ?? modelName(route)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="nm-menu__field">
                        <span>سطح تحلیل</span>
                        <select
                          value={team.analysis_level ?? ""}
                          disabled={saving}
                          onChange={(event) =>
                            void setTeamSettings(team.domain, {
                              analysis_level: (event.target.value || null) as AnalysisLevel | null,
                            })
                          }
                        >
                          <option value="">پیش‌فرض مأموریت</option>
                          {ANALYSIS_LEVELS.map((level) => (
                            <option key={level} value={level}>
                              {ANALYSIS_LABELS[level]}
                            </option>
                          ))}
                        </select>
                      </label>
                      {pinnedRouteMissing && (
                        <p className="nm-menu__note">مدل ذخیره‌شده دیگر متصل نیست؛ تیم روی مسیر مأموریت اجرا می‌شود.</p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        ))
      )}
      {error && <p className="nm-menu__error" role="alert">{error}</p>}
    </div>
  );
}
