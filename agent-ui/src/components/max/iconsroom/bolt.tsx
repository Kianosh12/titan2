import { useId, type SVGProps } from "react";

// bolt — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function BoltIcon({ size = 32, hue = 85, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-bolt ${className}`}
      style={{ "--h": hue, "--h2": hue, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-bolt{overflow:visible}.ki-bolt *{transform-box:fill-box;transform-origin:center}.ki-bolt [transform]{transform-box:view-box;transform-origin:0 0}.ki-bolt .z1,.ki-bolt .z2{opacity:0}.ki-bolt:hover .bo,.ki-bolt.ki-on .bo{animation:ki-bolt-bo 900ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-bolt:hover .gw,.ki-bolt.ki-on .gw{animation:ki-bolt-gw 900ms linear;animation-fill-mode:both}.ki-bolt:hover .z1,.ki-bolt.ki-on .z1{animation:ki-bolt-z 500ms linear 120ms;animation-fill-mode:both}.ki-bolt:hover .z2,.ki-bolt.ki-on .z2{animation:ki-bolt-z 500ms linear 200ms;animation-fill-mode:both}@keyframes ki-bolt-bo{0%,100%{transform:none}10%{transform:scale(.88)}22%{transform:scale(1.16) rotate(-5deg)}34%{transform:scale(.95) rotate(2deg)}48%{transform:scale(1.04)}62%{transform:none}}@keyframes ki-bolt-gw{0%,100%{opacity:0}14%{opacity:.4}20%{opacity:.05}28%{opacity:.35}40%{opacity:0}}@keyframes ki-bolt-z{0%,100%{opacity:0}10%,30%{opacity:1}20%,45%{opacity:.1}55%{opacity:1}}@media (prefers-reduced-motion:reduce){.ki-bolt *{animation:none!important}}`}</style>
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
      <ellipse cx="31.5" cy="59" rx="16" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="30.8" cy="58.4" rx="8.06" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <path className="gw" d="M8 31a24 24 0 1 0 48 0a24 24 0 1 0 -48 0Z" fill={`url(#b${uid})`} opacity="0"/>
      <g className="bo">
      <path d="M37 4.5 13.3 35.3c-1 1.3 0 3.2 1.6 3.2H28l-4.2 20c-.3 1.6 1.7 2.5 2.7 1.2L50.7 28.6c1-1.3 0-3.2-1.6-3.2H36l3.6-19.6c.3-1.6-1.8-2.5-2.6-1.3z" fill={`url(#b${uid})`}/>
      <path d="M37 4.5 13.3 35.3c-1 1.3 0 3.2 1.6 3.2H28l-4.2 20c-.3 1.6 1.7 2.5 2.7 1.2L50.7 28.6c1-1.3 0-3.2-1.6-3.2H36l3.6-19.6c.3-1.6-1.8-2.5-2.6-1.3z" fill={`url(#s${uid})`}/>
      <path d="M37 4.5 13.3 35.3c-1 1.3 0 3.2 1.6 3.2H28l-4.2 20c-.3 1.6 1.7 2.5 2.7 1.2L50.7 28.6c1-1.3 0-3.2-1.6-3.2H36l3.6-19.6c.3-1.6-1.8-2.5-2.6-1.3z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M26.95 23.74A1.2 7 38 1 0 25.05 22.26A1.2 7 38 1 0 26.95 23.74Z" fill="#fff" opacity="0.8"/>
      </g>
      <g className="z1">
      <path d="M10 12l4 3-2 2 4 3" stroke={`url(#d${uid})`} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      </g>
      <g className="z2">
      <path d="M54 40l-4 2 2 2-4 3" stroke={`url(#d${uid})`} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      </g>
    </svg>
  );
}

