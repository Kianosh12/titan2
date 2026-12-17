/**
 * Explorer: a read-only, live projection of the mission hierarchy.
 *
 * It shows only what the runtime produced for the open mission — the authored
 * organization, the committed plan and the stored task states. Team settings,
 * skills and model assignment are edited in the composer menus and are not
 * repeated here.
 */
import { RefreshCw, X } from "lucide-react";
import type { HierarchyNode, NeuromeshHierarchy } from "../../api/neuromesh";

const STATE_LABELS: Record<HierarchyNode["state"], string> = {
  planned: "برنامه‌ریزی‌شده",
  running: "در حال اجرا",
  completed: "تکمیل‌شده",
  failed: "ناموفق",
  blocked: "متوقف",
};

const KIND_LABELS: Record<HierarchyNode["kind"], string> = {
  central_brain: "مغز مرکزی",
  team_brain: "مغز تیم",
  specialist: "متخصص",
};

function Tasks({ node }: { node: HierarchyNode }) {
  if (node.tasks.length === 0) return null;
  return (
    <ul className="nm-members">
      {node.tasks.map((task) => (
        <li key={task.task_id}>
          <span>{task.action}</span>
          <span className="nm-tag">{STATE_LABELS[task.state]}</span>
        </li>
      ))}
    </ul>
  );
}

interface Props {
  open: boolean;
  onClose: () => void;
  hierarchy: NeuromeshHierarchy | null;
  onRefresh: () => void;
}

export function MissionExplorer({ open, onClose, hierarchy, onRefresh }: Props) {
  if (!open) return null;
  const nodes = hierarchy?.nodes ?? [];
  const central = nodes.find((node) => node.kind === "central_brain") ?? null;
  const teams = nodes.filter((node) => node.kind === "team_brain");
  const orphans = nodes.filter((node) => node.kind !== "central_brain" && !nodes.some((parent) => parent.id === node.parent_id));

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="nm-drawer nm-drawer--wide" role="dialog" aria-label="کاوشگر NeuroMesh" onClick={(event) => event.stopPropagation()}>
        <header className="settings__head">
          <h3>کاوشگر NeuroMesh</h3>
          <div className="nm-head__actions">
            <button className="fab" aria-label="به‌روزرسانی" onClick={onRefresh}>
              <RefreshCw size={16} />
            </button>
            <button className="fab" aria-label="بستن" onClick={onClose}>
              <X size={18} />
            </button>
          </div>
        </header>

        <div className="nm-drawer__body">
          {!hierarchy ? (
            <p className="nm-muted">این مأموریت هنوز نقشه‌ای ثبت نکرده است؛ پس چیزی برای نمایش وجود ندارد.</p>
          ) : (
            <>
              {central && (
                <section className="nm-team">
                  <header>
                    <strong>{central.label}</strong>
                    <span className="nm-tag">{STATE_LABELS[central.state]}</span>
                  </header>
                  <Tasks node={central} />
                </section>
              )}
              {teams.length === 0 && orphans.length === 0 && <p className="nm-muted">تیمی در نقشه ثبت نشده است.</p>}
              {teams.map((team) => {
                const members = nodes.filter((node) => node.parent_id === team.id);
                return (
                  <section className="nm-team" key={team.id}>
                    <header>
                      <strong>{team.label}</strong>
                      <span className="nm-tag">{STATE_LABELS[team.state]}</span>
                    </header>
                    <Tasks node={team} />
                    {members.length > 0 && (
                      <ul className="nm-members">
                        {members.map((member) => (
                          <li key={member.id}>
                            <span>{member.label}</span>
                            <span className="nm-tag">{KIND_LABELS[member.kind]}</span>
                            <span className="nm-tag">{STATE_LABELS[member.state]}</span>
                            <Tasks node={member} />
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                );
              })}
              {orphans.length > 0 && (
                <section className="nm-team">
                  <header>
                    <strong>گره‌های بدون والد در نقشه</strong>
                  </header>
                  <ul className="nm-members">
                    {orphans.map((node) => (
                      <li key={node.id}>
                        <span>{node.label}</span>
                        <span className="nm-tag">{KIND_LABELS[node.kind]}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
