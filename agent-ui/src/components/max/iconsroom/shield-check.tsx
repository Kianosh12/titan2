import { useId, type SVGProps } from "react";

// shield-check — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function ShieldCheckIcon({ size = 32, hue = 157, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-shield-check ${className}`}
      style={{ "--h": hue, "--h2": hue, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-shield-check{overflow:visible}.ki-shield-check *{transform-box:fill-box;transform-origin:center}.ki-shield-check [transform]{transform-box:view-box;transform-origin:0 0}.ki-shield-check:hover .tick,.ki-shield-check.ki-on .tick{animation:ki-shield-check-tick 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-shield-check:hover .shield,.ki-shield-check.ki-on .shield{animation:ki-shield-check-shield 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}@keyframes ki-shield-check-tick{0%,100%{transform:none}12%{transform:scale(0.92,0.92)}34%{transform:scale(1.23,1.23)}52%{transform:scale(0.96,0.96)}72%{transform:scale(1.03,1.03)}}@keyframes ki-shield-check-shield{0%,100%{transform:none}12%{transform:scale(1.04,0.97)}38%{transform:translate(0px,-3px)}62%{transform:scale(1.04,0.96)}}@media (prefers-reduced-motion:reduce){.ki-shield-check *{animation:none!important}}`}</style>
      <defs>
      <radialGradient id={`b${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "oklch(0.97 0.063 var(--h))" }}/>
      <stop offset="0.32" style={{ stopColor: "oklch(0.84 0.144 var(--h))" }}/>
      <stop offset="0.72" style={{ stopColor: "oklch(0.64 0.18 var(--h))" }}/>
      <stop offset="0.9" style={{ stopColor: "oklch(0.55 0.17099999999999999 var(--h))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(0.64 0.153 var(--h))" }}/>
      </radialGradient>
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
      </defs>
      <g className="sh">
      <ellipse cx="33.5" cy="59" rx="21" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="32.8" cy="58.4" rx="11.16" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="shield">
      <path d="M32 5q12 8 23 9v16q0 16-23 28Q9 46 9 30V14Q21 13 32 5Z" fill={`url(#b${uid})`}/>
      <path d="M32 5q12 8 23 9v16q0 16-23 28Q9 46 9 30V14Q21 13 32 5Z" fill={`url(#s${uid})`}/>
      <path d="M32 5q12 8 23 9v16q0 16-23 28Q9 46 9 30V14Q21 13 32 5Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <g className="tick">
      <path d="M21 31l8 8 15-17" fill="none" stroke="#fff" strokeWidth="5" strokeLinejoin="round" strokeLinecap="round"/>
      </g>
      </g>
    </svg>
  );
}

