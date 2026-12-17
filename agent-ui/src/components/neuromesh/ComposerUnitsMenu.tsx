/**
 * Units and teams, each with a switch, beside the send button.
 *
 * A unit switch writes the unit and all of its teams in one document write; a
 * team switch writes only that team. Both land in the stored organization, and
 * the mission host reads them when it is created: a disabled team never runs.
 */
import type { OrganizationController } from "../../hooks/useNeuromeshOrganization";
import { Switch, useMenuDismiss } from "./composerMenu";

interface Props {
  open: boolean;
  onClose: () => void;
  controller: OrganizationController;
}

export function ComposerUnitsMenu({ open, onClose, controller }: Props) {
  useMenuDismiss(open, onClose);
  if (!open) return null;
  const { organization, loading, saving, error, setUnitEnabled, setTeamEnabled } = controller;

  return (
    <div className="tool-menu nm-menu nm-menu--scroll" role="menu" aria-label="واحدها و تیم‌ها">
      <p className="tool-menu__title">واحدها و تیم‌ها</p>
      {!organization ? (
        <p className="tool-menu__note">{loading ? "در حال خواندن سازمان…" : "سازمان خوانده نشد."}</p>
      ) : (
        organization.units.map((unit) => (
          <section className="nm-menu__unit" key={unit.unit_id}>
            <div className="nm-menu__row">
              <span className="nm-menu__name nm-menu__name--unit">{unit.title}</span>
              <Switch
                checked={unit.enabled}
                disabled={saving}
                label={`فعال‌سازی ${unit.title}`}
                onChange={(checked) => void setUnitEnabled(unit.unit_id, checked)}
              />
            </div>
            {unit.teams.map((team) => (
              <div className="nm-menu__row nm-menu__row--team" key={team.domain}>
                <span className="nm-menu__name">{team.title}</span>
                <Switch
                  checked={team.enabled}
                  disabled={saving || !unit.enabled}
                  label={`فعال‌سازی ${team.title}`}
                  onChange={(checked) => void setTeamEnabled(team.domain, checked)}
                />
              </div>
            ))}
          </section>
        ))
      )}
      {error && <p className="nm-menu__error" role="alert">{error}</p>}
    </div>
  );
}
