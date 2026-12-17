import { useId, type SVGProps } from "react";

// palette — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function PaletteIcon({ size = 32, hue = 48, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-palette ${className}`}
      style={{ "--h": hue, "--h2": 215, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-palette{overflow:visible}.ki-palette *{transform-box:fill-box;transform-origin:center}.ki-palette [transform]{transform-box:view-box;transform-origin:0 0}.ki-palette .palette{transform-box:view-box;transform-origin:29px 44px}.ki-palette:hover .palette,.ki-palette.ki-on .palette{animation:ki-palette-palette 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}@keyframes ki-palette-palette{0%,100%{transform:none}12%{transform:rotate(1.8deg)}36%{transform:rotate(-12deg)}54%{transform:rotate(-8.16deg)}74%{transform:rotate(1.44deg)}88%{transform:rotate(-0.48deg)}}@media (prefers-reduced-motion:reduce){.ki-palette *{animation:none!important}}`}</style>
      <defs>
      <radialGradient id={`b${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "oklch(0.97 0.063 var(--h))" }}/>
      <stop offset="0.32" style={{ stopColor: "oklch(0.84 0.144 var(--h))" }}/>
      <stop offset="0.72" style={{ stopColor: "oklch(0.64 0.18 var(--h))" }}/>
      <stop offset="0.9" style={{ stopColor: "oklch(0.55 0.17099999999999999 var(--h))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(0.64 0.153 var(--h))" }}/>
      </radialGradient>
      <radialGradient id={`c${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "oklch(0.98 0.0595 var(--h2))" }}/>
      <stop offset="0.32" style={{ stopColor: "oklch(0.87 0.136 var(--h2))" }}/>
      <stop offset="0.72" style={{ stopColor: "oklch(0.68 0.17 var(--h2))" }}/>
      <stop offset="0.9" style={{ stopColor: "oklch(0.6 0.1615 var(--h2))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(0.68 0.14450000000000002 var(--h2))" }}/>
      </radialGradient>
      <radialGradient id={`w${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#fff" }}/>
      <stop offset="0.4" style={{ stopColor: "oklch(.97 .008 var(--h))" }}/>
      <stop offset="0.78" style={{ stopColor: "oklch(.82 .025 var(--h))" }}/>
      <stop offset="0.92" style={{ stopColor: "oklch(.76 .03 var(--h))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(.84 .025 var(--h))" }}/>
      </radialGradient>
      <radialGradient id={`q${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#5b5d66" }}/>
      <stop offset="0.4" style={{ stopColor: "#34363d" }}/>
      <stop offset="0.8" style={{ stopColor: "#1d1e23" }}/>
      <stop offset="1" style={{ stopColor: "#2c2d33" }}/>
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
      </defs>
      <g className="sh">
      <ellipse cx="33.5" cy="59" rx="21" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="32.8" cy="58.4" rx="11.16" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="palette">
      <path d="M53 34c-9 0-13 2-10 8 5 11-6 16-16 12C5 49 2 28 15 15c15-16 40-9 43 9 1 6-1 10-5 10Z" fill={`url(#o${uid})`}/>
      <path d="M53 34c-9 0-13 2-10 8 5 11-6 16-16 12C5 49 2 28 15 15c15-16 40-9 43 9 1 6-1 10-5 10Z" fill={`url(#s${uid})`}/>
      <path d="M53 34c-9 0-13 2-10 8 5 11-6 16-16 12C5 49 2 28 15 15c15-16 40-9 43 9 1 6-1 10-5 10Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M14 31a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" fill={`url(#w${uid})`}/>
      <path d="M14 31a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" fill={`url(#s${uid})`}/>
      <path d="M14 31a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M18 19a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" fill={`url(#b${uid})`}/>
      <path d="M18 19a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" fill={`url(#s${uid})`}/>
      <path d="M18 19a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M31 15a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" fill={`url(#c${uid})`}/>
      <path d="M31 15a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" fill={`url(#s${uid})`}/>
      <path d="M31 15a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M43 21a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" fill={`url(#w${uid})`}/>
      <path d="M43 21a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" fill={`url(#s${uid})`}/>
      <path d="M43 21a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M25 45a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" fill={`url(#q${uid})`}/>
      <path d="M25 45a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" fill={`url(#s${uid})`}/>
      <path d="M25 45a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      </g>
    </svg>
  );
}

