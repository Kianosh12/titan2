import { useId, type SVGProps } from "react";

// leaf — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function LeafIcon({ size = 32, hue = 135, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-leaf ${className}`}
      style={{ "--h": hue, "--h2": 95, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-leaf{overflow:visible}.ki-leaf *{transform-box:fill-box;transform-origin:center}.ki-leaf [transform]{transform-box:view-box;transform-origin:0 0}.ki-leaf .lf-lf{transform-box:view-box;transform-origin:16px 50px}.ki-leaf:hover .lf-lf,.ki-leaf.ki-on .lf-lf{animation:ki-leaf-flut 1300ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-leaf:hover .sh,.ki-leaf.ki-on .sh{animation:ki-leaf-shd 1300ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}@keyframes ki-leaf-flut{0%,100%{transform:none}10%{transform:rotate(8deg) scale(1.03,.96)}22%{transform:rotate(-16deg) scale(.93,1.04)}27%{transform:rotate(-11deg) scale(.99,1)}32%{transform:rotate(-15deg) scale(.94,1.03)}37%{transform:rotate(-12deg)}48%{transform:rotate(11deg) scale(1.03,.97)}54%{transform:rotate(7deg)}60%{transform:rotate(10deg)}72%{transform:rotate(-5deg)}84%{transform:rotate(2deg)}}@keyframes ki-leaf-shd{0%,100%{transform:none}10%{transform:translateX(2px)}22%{transform:translateX(-4px) scaleX(.9)}48%{transform:translateX(3px) scaleX(1.05)}72%{transform:translateX(-1px)}}@media (prefers-reduced-motion:reduce){.ki-leaf *{animation:none!important}}`}</style>
      <defs>
      <radialGradient id={`b${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "oklch(0.97 0.063 var(--h))" }}/>
      <stop offset="0.32" style={{ stopColor: "oklch(0.84 0.144 var(--h))" }}/>
      <stop offset="0.72" style={{ stopColor: "oklch(0.64 0.18 var(--h))" }}/>
      <stop offset="0.9" style={{ stopColor: "oklch(0.55 0.17099999999999999 var(--h))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(0.64 0.153 var(--h))" }}/>
      </radialGradient>
      <radialGradient id={`d${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "oklch(0.82 0.0595 var(--h))" }}/>
      <stop offset="0.32" style={{ stopColor: "oklch(0.66 0.136 var(--h))" }}/>
      <stop offset="0.72" style={{ stopColor: "oklch(0.48 0.17 var(--h))" }}/>
      <stop offset="0.9" style={{ stopColor: "oklch(0.4 0.1615 var(--h))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(0.48 0.14450000000000002 var(--h))" }}/>
      </radialGradient>
      <linearGradient id={`o${uid}`} x1="0" y1="0" x2="1" y2=".3">
      <stop offset="0" stopColor="#d9a46c"/>
      <stop offset=".5" stopColor="#b47640"/>
      <stop offset="1" stopColor="#7f4c24"/>
      </linearGradient>
      <radialGradient id={`s${uid}`} cx=".3" cy=".17" r=".42">
      <stop offset="0" stopColor="#fff" stopOpacity=".75"/>
      <stop offset=".6" stopColor="#fff" stopOpacity=".12"/>
      <stop offset="1" stopColor="#fff" stopOpacity="0"/>
      </radialGradient>
      <linearGradient id={`r${uid}`} x1=".15" y1="0" x2=".85" y2="1">
      <stop offset="0" stopColor="#fff" stopOpacity=".95"/>
      <stop offset=".38" stopColor="#fff" stopOpacity="0"/>
      <stop offset=".8" stopColor="#000" stopOpacity="0"/>
      <stop offset="1" stopColor="#000" stopOpacity=".16"/>
      </linearGradient>
      <radialGradient id={`sh${uid}`}>
      <stop offset="0" stopColor="#000" stopOpacity=".22"/>
      <stop offset="1" stopColor="#000" stopOpacity="0"/>
      </radialGradient>
      <radialGradient id={`sk${uid}`}>
      <stop offset="0" stopColor="#000" stopOpacity=".42"/>
      <stop offset=".6" stopColor="#000" stopOpacity=".12"/>
      <stop offset="1" stopColor="#000" stopOpacity="0"/>
      </radialGradient>
      <clipPath id={`cp${uid}`}>
      <path d="M16 50C35.22 52.36 50.82 29.75 52 9C31.58 12.85 11.18 31.24 16 50Z"/>
      </clipPath>
      </defs>
      <g className="sh">
      <ellipse cx="32.5" cy="59" rx="18" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="31.8" cy="58.4" rx="9.3" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="lf-lf">
      <path d="M17 49Q12.5 52.5 10.5 57" stroke={`url(#o${uid})`} strokeWidth="3.2" strokeLinecap="round"/>
      <path d="M16 50C11.18 31.24 31.58 12.85 52 9Z" fill={`url(#b${uid})`}/>
      <path d="M16 50C11.18 31.24 31.58 12.85 52 9Z" fill={`url(#s${uid})`}/>
      <path d="M16 50C11.18 31.24 31.58 12.85 52 9Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M16 50C35.22 52.36 50.82 29.75 52 9Z" fill={`url(#d${uid})`}/>
      <path d="M16 50C35.22 52.36 50.82 29.75 52 9Z" fill={`url(#s${uid})`}/>
      <path d="M16 50C35.22 52.36 50.82 29.75 52 9Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <g clipPath={`url(#cp${uid})`}>
      <path d="M26.08 38.52L24.51 26.97M26.08 38.52L37.73 38.59M34 29.5L32.43 17.95M34 29.5L45.65 29.57M41.92 20.48L40.35 8.93M41.92 20.48L53.57 20.55" style={{ stroke: "oklch(.45 .12 var(--h))" }} strokeOpacity=".35" strokeWidth="1.2" strokeLinecap="round"/>
      </g>
      <path d="M16 50L52 9" style={{ stroke: "oklch(.93 .09 var(--h2))" }} strokeWidth="1.5" strokeLinecap="round" strokeOpacity=".85"/>
      <path d="M28.68 24.91A5.5 1.5 -48 1 0 21.32 33.09A5.5 1.5 -48 1 0 28.68 24.91Z" fill="#fff" opacity="0.75"/>
      <path d="M20.7 41A1.2 1.2 0 1 0 18.3 41A1.2 1.2 0 1 0 20.7 41Z" fill="#fff" opacity="0.5"/>
      </g>
    </svg>
  );
}

