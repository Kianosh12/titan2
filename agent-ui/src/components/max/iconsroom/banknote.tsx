import { useId, type SVGProps } from "react";

// banknote — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function BanknoteIcon({ size = 32, hue = 151, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-banknote ${className}`}
      style={{ "--h": hue, "--h2": hue, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-banknote{overflow:visible}.ki-banknote *{transform-box:fill-box;transform-origin:center}.ki-banknote [transform]{transform-box:view-box;transform-origin:0 0}.ki-banknote:hover .note,.ki-banknote.ki-on .note{animation:ki-banknote-note 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}@keyframes ki-banknote-note{0%,100%{transform:none}12%{transform:rotate(-3deg)}32%{transform:translate(0px,-4px) skewY(-6deg)}52%{transform:skewY(5deg)}74%{transform:skewY(-2deg)}}@media (prefers-reduced-motion:reduce){.ki-banknote *{animation:none!important}}`}</style>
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
      <radialGradient id={`w${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#fff" }}/>
      <stop offset="0.4" style={{ stopColor: "oklch(.97 .008 var(--h))" }}/>
      <stop offset="0.78" style={{ stopColor: "oklch(.82 .025 var(--h))" }}/>
      <stop offset="0.92" style={{ stopColor: "oklch(.76 .03 var(--h))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(.84 .025 var(--h))" }}/>
      </radialGradient>
      <radialGradient id={`p${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#fffefb" }}/>
      <stop offset="0.5" style={{ stopColor: "#f6f1e7" }}/>
      <stop offset="0.85" style={{ stopColor: "#ddd5c5" }}/>
      <stop offset="1" style={{ stopColor: "#e8e1d3" }}/>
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
      <g className="note">
      <path d="M9 16h46a4 4 0 0 1 4 4v25a4 4 0 0 1 -4 4h-46a4 4 0 0 1 -4 -4v-25a4 4 0 0 1 4 -4Z" fill={`url(#b${uid})`}/>
      <path d="M9 16h46a4 4 0 0 1 4 4v25a4 4 0 0 1 -4 4h-46a4 4 0 0 1 -4 -4v-25a4 4 0 0 1 4 -4Z" fill={`url(#s${uid})`}/>
      <path d="M9 16h46a4 4 0 0 1 4 4v25a4 4 0 0 1 -4 4h-46a4 4 0 0 1 -4 -4v-25a4 4 0 0 1 4 -4Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M13 20h38a3 3 0 0 1 3 3v19a3 3 0 0 1 -3 3h-38a3 3 0 0 1 -3 -3v-19a3 3 0 0 1 3 -3Z" fill={`url(#d${uid})`}/>
      <path d="M13 20h38a3 3 0 0 1 3 3v19a3 3 0 0 1 -3 3h-38a3 3 0 0 1 -3 -3v-19a3 3 0 0 1 3 -3Z" fill={`url(#s${uid})`}/>
      <path d="M13 20h38a3 3 0 0 1 3 3v19a3 3 0 0 1 -3 3h-38a3 3 0 0 1 -3 -3v-19a3 3 0 0 1 3 -3Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M23 32a9 9 0 1 0 18 0a9 9 0 1 0 -18 0Z" fill={`url(#p${uid})`}/>
      <path d="M23 32a9 9 0 1 0 18 0a9 9 0 1 0 -18 0Z" fill={`url(#s${uid})`}/>
      <path d="M23 32a9 9 0 1 0 18 0a9 9 0 1 0 -18 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M32 27v10" fill="none" stroke="#73946e" strokeWidth="2.6" strokeLinejoin="round" strokeLinecap="round"/>
      <path d="M13.8 32a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0 -4.4 0Z" fill={`url(#w${uid})`}/>
      <path d="M13.8 32a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0 -4.4 0Z" fill={`url(#s${uid})`}/>
      <path d="M13.8 32a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0 -4.4 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M45.8 32a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0 -4.4 0Z" fill={`url(#w${uid})`}/>
      <path d="M45.8 32a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0 -4.4 0Z" fill={`url(#s${uid})`}/>
      <path d="M45.8 32a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0 -4.4 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      </g>
    </svg>
  );
}

