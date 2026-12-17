/**
 * Shared pieces of the three composer menus.
 *
 * A menu closes on Escape or on a click outside the composer's menu wrappers;
 * the click on the trigger itself is inside the wrapper, so the trigger keeps
 * owning its own open/close toggle.
 */
import { useEffect } from "react";
import type { AnalysisLevel } from "../../api/neuromesh";

export function useMenuDismiss(open: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".tool-menu-wrap")) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);
}

/** `freepi:particle` reads as `particle`: the provider prefix is not the user's concern. */
export function modelName(route: string): string {
  const separator = route.indexOf(":");
  return separator === -1 ? route : route.slice(separator + 1);
}

export const ANALYSIS_LEVELS: AnalysisLevel[] = ["LOW", "MEDIUM", "HIGH", "XHIGH"];

export const ANALYSIS_LABELS: Record<AnalysisLevel, string> = {
  LOW: "کم",
  MEDIUM: "متوسط",
  HIGH: "زیاد",
  XHIGH: "حداکثر",
};

/** A 34×18 switch button that reports its state to assistive tech. */
export function Switch(props: { checked: boolean; disabled?: boolean; label: string; onChange: (checked: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      className={`nm-switch${props.checked ? " nm-switch--on" : ""}`}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}
    >
      <span className="nm-switch__knob" />
    </button>
  );
}
