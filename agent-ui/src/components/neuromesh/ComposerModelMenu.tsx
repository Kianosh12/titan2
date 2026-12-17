/**
 * The general model menu beside the send button.
 *
 * The mission lists the FreePi CLI models only: exactly the models the mission
 * catalog reports for the FreePi provider (Particle-1, DeepSeek V4.1 Flash,
 * GLM 5.3 Flash). Items are disabled while the CLI bridge is disconnected — an
 * unavailable FreePi stays visible, never replaced by another provider's model,
 * and other providers' models are not offered in this menu. When the mission
 * host is running the choice is written to the organization's `default_route`;
 * when the deployment has no mission host (Agent Lite and Chat) it is the D1
 * model catalog from `/v1/models`.
 */
import { Check } from "lucide-react";
import type { CatalogModel } from "../../api/models";
import type { NeuromeshProvider } from "../../api/neuromesh";
import { modelName, useMenuDismiss } from "./composerMenu";

interface Props {
  open: boolean;
  onClose: () => void;
  routes: string[];
  selected: string | null;
  onSelect: (route: string) => void;
  saving?: boolean;
  error?: string | null;
  /** Catalog rows behind `routes`, when the list comes from `/v1/models`. */
  models?: CatalogModel[];
  /** Providers of the mission catalog; FreePi first, with its live state. */
  providers?: NeuromeshProvider[];
}

export function ComposerModelMenu({ open, onClose, routes, selected, onSelect, saving, error, models, providers }: Props) {
  useMenuDismiss(open, onClose);
  if (!open) return null;
  const detail = new Map((models ?? []).map((model) => [model.id, model]));
  // The mission menu lists the FreePi CLI models only; other providers' models
  // are not offered here. A deployment without a CLI provider keeps its list.
  const cliProviders = (providers ?? []).filter((provider) => provider.integration === "cli");
  const shown = cliProviders.length > 0 ? cliProviders : (providers ?? []);
  const fromProviders = shown.length > 0;

  const item = (route: string, label: string, provider: string | null, runnable: boolean) => (
    <button
      key={route}
      type="button"
      role="menuitemradio"
      aria-checked={route === selected}
      aria-disabled={!runnable || undefined}
      className={`tool-menu__item${route === selected ? " is-on" : ""}`}
      disabled={saving || !runnable || route === selected}
      onClick={() => {
        if (!runnable) return;
        onSelect(route);
        onClose();
      }}
    >
      <span className="nm-menu__name">{label}</span>
      {provider && <span className="nm-menu__provider">{provider}</span>}
      {route === selected && <Check size={16} className="tool-menu__check" />}
    </button>
  );

  return (
    <div className="tool-menu nm-menu" role="menu" aria-label="انتخاب مدل مأموریت">
      <p className="tool-menu__title">{fromProviders ? "مدل مأموریت" : "مدل‌های سرویس"}</p>
      {routes.length === 0 && !fromProviders ? (
        <p className="tool-menu__note">هیچ مدلی متصل نیست؛ مأموریت روی مسیر پیش‌فرض اجرا می‌شود.</p>
      ) : fromProviders ? (
        <>
          {shown.map((provider) => (
            <div className="tool-menu__group" key={provider.id} role="group" aria-label={provider.name}>
              <p className="tool-menu__group-label">{provider.name}</p>
              {provider.models.map((route) =>
                item(
                  route,
                  provider.labels?.[route] ?? modelName(route),
                  null,
                  provider.available !== false && routes.includes(route),
                ),
              )}
              {provider.available === false && (
                <p className="tool-menu__note">
                  {provider.integration === "cli"
                    ? "FreePi متصل نیست؛ مدل‌ها تا برقراری اتصال CLI قابل انتخاب نیستند."
                    : `کلید قابل استفاده‌ای برای ${provider.name} وجود ندارد؛ مدل‌هایش تا افزودن کلید قابل انتخاب نیستند.`}
                </p>
              )}
            </div>
          ))}
        </>
      ) : (
        <div className="tool-menu__group">
          {routes.map((route) => {
            const meta = detail.get(route);
            return item(route, meta ? meta.display_name : modelName(route), meta ? meta.provider : null, true);
          })}
        </div>
      )}
      {error && <p className="nm-menu__error" role="alert">{error}</p>}
    </div>
  );
}
