/**
 * The organic bot marks used by the Agent Max screens: one drawn shape per bot
 * (blob, cloud, four-point star or rounded square) with the white eye slashes.
 */

import { BotIcon, type BotIconId } from "./iconsroom";
import { BoopAvatar, type BoopFaceSkin } from "./boopface";

export type Eye = { x: number; y: number; rot: number; gap: number; long: number };

export type Shape =
  | { kind: "blob"; radii: number[]; rotate?: number }
  | { kind: "flower"; lobes: number; outer: number; inner: number; rotate?: number }
  | { kind: "star4"; rotate?: number }
  | { kind: "squircle"; rotate?: number };

export interface Bot {
  name: string;
  /** One-line status under the name; the featured row shows the name only. */
  note?: string;
  time?: string;
  color: string;
  shape: Shape;
  eyes: Eye;
  badge?: boolean;
  /** Animated 3D icon from the IconsRoom set; replaces the drawn mark when set. */
  icon?: BotIconId;
  /** BoopFace robot mark, painted with a BoopFace material skin. */
  boop?: { skin?: BoopFaceSkin; color?: string };
}

/** Closed Catmull-Rom through the spoke points, so every mark is one smooth blob. */
export function blobPath(radii: number[], rotation = 0): string {
  const cx = 50;
  const cy = 50;
  const points = radii.map((radius, index) => {
    const angle = (index / radii.length) * Math.PI * 2 + (rotation * Math.PI) / 180;
    return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius] as const;
  });
  const at = (index: number) => points[(index + points.length) % points.length];
  let path = `M${points[0][0].toFixed(2)},${points[0][1].toFixed(2)}`;
  for (let index = 0; index < points.length; index += 1) {
    const [x0, y0] = at(index - 1);
    const [x1, y1] = at(index);
    const [x2, y2] = at(index + 1);
    const [x3, y3] = at(index + 2);
    const c1x = x1 + (x2 - x0) / 6;
    const c1y = y1 + (y2 - y0) / 6;
    const c2x = x2 - (x3 - x1) / 6;
    const c2y = y2 - (y3 - y1) / 6;
    path += ` C${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${x2.toFixed(2)},${y2.toFixed(2)}`;
  }
  return `${path} Z`;
}

/** A cloud: alternating outer/inner spokes keep the lobes round, never spiked. */
function flowerPath({ lobes, outer, inner, rotate = 0 }: Extract<Shape, { kind: "flower" }>): string {
  const radii = Array.from({ length: lobes * 2 }, (_, index) => (index % 2 === 0 ? outer : inner));
  return blobPath(radii, rotate);
}

const STAR4 = "M50,8 C56,34 66,44 92,50 C66,56 56,66 50,92 C44,66 34,56 8,50 C34,44 44,34 50,8 Z";

function BotShape({ shape, color }: { shape: Shape; color: string }) {
  if (shape.kind === "blob") {
    return <path d={blobPath(shape.radii, shape.rotate)} fill={color} />;
  }
  if (shape.kind === "star4") {
    return (
      <g transform={`rotate(${shape.rotate ?? 0} 50 50)`}>
        <path d={STAR4} fill={color} />
      </g>
    );
  }
  if (shape.kind === "squircle") {
    return (
      <g transform={`rotate(${shape.rotate ?? 0} 50 50)`}>
        <rect x="11" y="11" width="78" height="78" rx="25" fill={color} />
      </g>
    );
  }
  return <path d={flowerPath(shape)} fill={color} />;
}

export function BotMark({ bot, size }: { bot: Bot; size: number }) {
  const { eyes } = bot;
  return (
    <span className="bots__mark" style={{ width: size, height: size }}>
      {bot.boop ? (
        <BoopAvatar skin={bot.boop.skin} color={bot.boop.color} size={size} />
      ) : bot.icon ? (
        <BotIcon id={bot.icon} size={size} color={bot.color} stagger={size * 37} />
      ) : (
        <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden="true">
          <BotShape shape={bot.shape} color={bot.color} />
          <g transform={`rotate(${eyes.rot} ${eyes.x + eyes.gap / 2} ${eyes.y})`}>
            <rect x={eyes.x} y={eyes.y} width={9} height={eyes.long - 4} rx={4.5} fill="#fff" opacity={0.96} />
            <rect x={eyes.x + eyes.gap} y={eyes.y + 3} width={9} height={eyes.long} rx={4.5} fill="#fff" opacity={0.96} />
          </g>
        </svg>
      )}
      {bot.badge && (
        <span className="bots__badge" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="13" height="13">
            <path
              d="M12 3.2l2.3 4.9 5.4.7-4 3.7 1.1 5.3-4.8-2.6-4.8 2.6 1.1-5.3-4-3.7 5.4-.7z"
              fill="#fff"
            />
          </svg>
        </span>
      )}
    </span>
  );
}
