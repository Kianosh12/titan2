import { useEffect, useRef, useState } from "react";

export function AssistantOrb({ active = false }: { active?: boolean }) {
  const [dots] = useState(() =>
    Array.from({ length: 7 }, (_, i) => ({
      angle: (i / 7) * Math.PI * 2,
      r: 74 + (i % 3) * 16,
      size: 3 + (i % 3),
      delay: i * 0.7,
      teal: i % 3 !== 1,
    })),
  );
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.classList.toggle("orb--active", active);
  }, [active]);

  return (
    <div className="orb-wrap" ref={ref} aria-hidden="true">
      <div className="orb">
        <div className="orb__inner" />
        <div className="orb__shine" />
        <span className="orb__pause">
          <i />
          <i />
        </span>
      </div>
      {dots.map((d, i) => (
        <span
          key={i}
          className="orb__dot"
          style={{
            width: d.size,
            height: d.size,
            background: d.teal ? "var(--accent)" : "var(--running)",
            animationDelay: `${d.delay}s`,
            ["--dx" as string]: `${Math.cos(d.angle) * d.r}px`,
            ["--dy" as string]: `${Math.sin(d.angle) * d.r}px`,
          }}
        />
      ))}
    </div>
  );
}
