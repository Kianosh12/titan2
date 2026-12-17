import type { BoopFaceSkin } from "boopface";
import { BoopFace } from "boopface/react";

export type { BoopFaceSkin };

/**
 * One BoopFace robot mark. A skin paints the body with a material from the
 * BoopFace library; a plain colour paints it flat.
 */
export function BoopAvatar({
  skin,
  color,
  size,
  calm,
}: {
  skin?: BoopFaceSkin;
  color?: string;
  size: number;
  /** Gallery marks stay still so a screenful of them never jitters. */
  calm?: boolean;
}) {
  return (
    <span className="boop-avatar" style={{ width: size, height: size }}>
      <BoopFace
        size={size}
        view="2d"
        skin={skin}
        color={skin ? undefined : color}
        pointerFollow={false}
        idleGaze={!calm}
        motion={calm ? "reduce" : undefined}
        autoSleep={0}
      />
    </span>
  );
}
