import type { ComponentProps, CSSProperties } from "react";
import "./twin-orbit.css";

interface Props extends ComponentProps<"span"> {
  /** One full orbit, as a CSS time value. */
  duration?: string;
}

/**
 * Two dots orbiting a core dot: the "model is answering" loader. The box is the
 * orbit itself, so it never spills over the text above it. Colour comes from
 * the parent's `currentColor`.
 */
export function TwinOrbit({ className, duration = "1s", style, ...props }: Props) {
  return (
    <span
      role="status"
      className={className ? `twin-orbit ${className}` : "twin-orbit"}
      style={{ "--twin-orbit-duration": duration, ...style } as CSSProperties}
      {...props}
    >
      <span className="twin-orbit__core" aria-hidden="true" />
      <span className="twin-orbit__moon twin-orbit__moon--a" aria-hidden="true" />
      <span className="twin-orbit__moon twin-orbit__moon--b" aria-hidden="true" />
      <span className="sr-only">در انتظار پاسخ مدل</span>
    </span>
  );
}
