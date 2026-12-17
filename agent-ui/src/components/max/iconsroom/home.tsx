import { useId, type SVGProps } from "react";

// home — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function HomeIcon({ size = 32, hue = 28, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-home ${className}`}
      style={{ "--h": hue, "--h2": 85, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-home{overflow:visible}.ki-home *{transform-box:fill-box;transform-origin:center}.ki-home [transform]{transform-box:view-box;transform-origin:0 0}.ki-home .wl{transform-origin:50% 100%}.ki-home .wn{opacity:.25}.ki-home:hover .rf,.ki-home.ki-on .rf{animation:ki-home-rf 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-home:hover .wl,.ki-home.ki-on .wl{animation:ki-home-wl 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-home:hover .wn,.ki-home.ki-on .wn{animation:ki-home-wn 500ms ease-out 550ms;animation-fill-mode:both}@keyframes ki-home-rf{0%,100%{transform:none}12%{transform:translateY(1px)}30%{transform:translateY(-10px) rotate(-4deg)}48%{transform:translateY(1px) scale(1.04,.94)}62%{transform:translateY(-1.5px) rotate(1deg)}78%{transform:none}}@keyframes ki-home-wl{0%,44%,100%{transform:none}50%{transform:scale(1.05,.93)}64%{transform:scale(.99,1.02)}}@keyframes ki-home-wn{0%{opacity:.25}40%{opacity:1;filter:brightness(1.3)}100%{opacity:1}}@media (prefers-reduced-motion:reduce){.ki-home *{animation:none!important}}`}</style>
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
      <radialGradient id={`c${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "oklch(0.98 0.0595 var(--h2))" }}/>
      <stop offset="0.32" style={{ stopColor: "oklch(0.87 0.136 var(--h2))" }}/>
      <stop offset="0.72" style={{ stopColor: "oklch(0.68 0.17 var(--h2))" }}/>
      <stop offset="0.9" style={{ stopColor: "oklch(0.6 0.1615 var(--h2))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(0.68 0.14450000000000002 var(--h2))" }}/>
      </radialGradient>
      <radialGradient id={`mr${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#ffffff" }}/>
      <stop offset="0.25" style={{ stopColor: "#e3e6ea" }}/>
      <stop offset="0.5" style={{ stopColor: "#9aa0a9" }}/>
      <stop offset="0.7" style={{ stopColor: "#eef0f3" }}/>
      <stop offset="0.88" style={{ stopColor: "#6b717b" }}/>
      <stop offset="1" style={{ stopColor: "#9ca2ab" }}/>
      </radialGradient>
      <radialGradient id={`p${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#fffefb" }}/>
      <stop offset="0.5" style={{ stopColor: "#f6f1e7" }}/>
      <stop offset="0.85" style={{ stopColor: "#ddd5c5" }}/>
      <stop offset="1" style={{ stopColor: "#e8e1d3" }}/>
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
      <ellipse cx="33.5" cy="59" rx="25" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="32.8" cy="58.4" rx="13.64" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="wl">
      <path d="M19 28h26a5 5 0 0 1 5 5v18a5 5 0 0 1 -5 5h-26a5 5 0 0 1 -5 -5v-18a5 5 0 0 1 5 -5Z" fill={`url(#p${uid})`}/>
      <path d="M19 28h26a5 5 0 0 1 5 5v18a5 5 0 0 1 -5 5h-26a5 5 0 0 1 -5 -5v-18a5 5 0 0 1 5 -5Z" fill={`url(#s${uid})`}/>
      <path d="M19 28h26a5 5 0 0 1 5 5v18a5 5 0 0 1 -5 5h-26a5 5 0 0 1 -5 -5v-18a5 5 0 0 1 5 -5Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M30 40h4a3 3 0 0 1 3 3v10a3 3 0 0 1 -3 3h-4a3 3 0 0 1 -3 -3v-10a3 3 0 0 1 3 -3Z" fill={`url(#o${uid})`}/>
      <path d="M30 40h4a3 3 0 0 1 3 3v10a3 3 0 0 1 -3 3h-4a3 3 0 0 1 -3 -3v-10a3 3 0 0 1 3 -3Z" fill={`url(#s${uid})`}/>
      <path d="M30 40h4a3 3 0 0 1 3 3v10a3 3 0 0 1 -3 3h-4a3 3 0 0 1 -3 -3v-10a3 3 0 0 1 3 -3Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M33.7 48.5a0.9 0.9 0 1 0 1.8 0a0.9 0.9 0 1 0 -1.8 0Z" fill={`url(#mr${uid})`}/>
      <path d="M33.7 48.5a0.9 0.9 0 1 0 1.8 0a0.9 0.9 0 1 0 -1.8 0Z" fill={`url(#s${uid})`}/>
      <path d="M33.7 48.5a0.9 0.9 0 1 0 1.8 0a0.9 0.9 0 1 0 -1.8 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <g className="wn">
      <path d="M19 36h3a2 2 0 0 1 2 2v3a2 2 0 0 1 -2 2h-3a2 2 0 0 1 -2 -2v-3a2 2 0 0 1 2 -2Z" fill={`url(#c${uid})`}/>
      </g>
      <path d="M42 36h3a2 2 0 0 1 2 2v3a2 2 0 0 1 -2 2h-3a2 2 0 0 1 -2 -2v-3a2 2 0 0 1 2 -2Z" style={{ fill: "oklch(.82 .04 var(--h))" }}/>
      </g>
      <g className="rf">
      <path d="M42 11h2.5a2 2 0 0 1 2 2v9a2 2 0 0 1 -2 2h-2.5a2 2 0 0 1 -2 -2v-9a2 2 0 0 1 2 -2Z" fill={`url(#d${uid})`}/>
      <path d="M42 11h2.5a2 2 0 0 1 2 2v9a2 2 0 0 1 -2 2h-2.5a2 2 0 0 1 -2 -2v-9a2 2 0 0 1 2 -2Z" fill={`url(#s${uid})`}/>
      <path d="M42 11h2.5a2 2 0 0 1 2 2v9a2 2 0 0 1 -2 2h-2.5a2 2 0 0 1 -2 -2v-9a2 2 0 0 1 2 -2Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M8.4 30.2 29.4 11.4a4 4 0 0 1 5.2 0l21 18.8c2.1 1.9.8 5.3-2 5.3H10.4c-2.8 0-4.1-3.4-2-5.3z" fill={`url(#b${uid})`}/>
      <path d="M8.4 30.2 29.4 11.4a4 4 0 0 1 5.2 0l21 18.8c2.1 1.9.8 5.3-2 5.3H10.4c-2.8 0-4.1-3.4-2-5.3z" fill={`url(#s${uid})`}/>
      <path d="M8.4 30.2 29.4 11.4a4 4 0 0 1 5.2 0l21 18.8c2.1 1.9.8 5.3-2 5.3H10.4c-2.8 0-4.1-3.4-2-5.3z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M26.46 17.99A6 1.4 -42 1 0 17.54 26.01A6 1.4 -42 1 0 26.46 17.99Z" fill="#fff" opacity="0.75"/>
      </g>
    </svg>
  );
}

