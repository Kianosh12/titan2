import { useId, type SVGProps } from "react";

// bell — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function BellIcon({ size = 32, hue = 78, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-bell ${className}`}
      style={{ "--h": hue, "--h2": hue, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-bell{overflow:visible}.ki-bell *{transform-box:fill-box;transform-origin:center}.ki-bell [transform]{transform-box:view-box;transform-origin:0 0}.ki-bell .sw{transform-origin:50% 0}.ki-bell .cl{transform-origin:50% -60%}.ki-bell:hover .sw,.ki-bell.ki-on .sw{animation:ki-bell-ring 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-bell:hover .cl,.ki-bell.ki-on .cl{animation:ki-bell-clap 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-bell:hover .sh,.ki-bell.ki-on .sh{animation:ki-bell-shd 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}@keyframes ki-bell-ring{0%,100%{transform:rotate(0)}10%{transform:rotate(-7deg)}26%{transform:rotate(17deg)}42%{transform:rotate(-13deg)}57%{transform:rotate(8deg)}72%{transform:rotate(-4deg)}86%{transform:rotate(1.5deg)}}@keyframes ki-bell-clap{0%,100%{transform:rotate(0)}14%{transform:rotate(10deg)}30%{transform:rotate(-20deg)}46%{transform:rotate(16deg)}61%{transform:rotate(-9deg)}76%{transform:rotate(4deg)}}@keyframes ki-bell-shd{0%,100%{transform:none}26%{transform:translateX(3px) scaleX(.92)}42%{transform:translateX(-2.5px) scaleX(.94)}57%{transform:translateX(1.5px)}}@media (prefers-reduced-motion:reduce){.ki-bell *{animation:none!important}}`}</style>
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
      <radialGradient id={`mr${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#ffffff" }}/>
      <stop offset="0.25" style={{ stopColor: "#e3e6ea" }}/>
      <stop offset="0.5" style={{ stopColor: "#9aa0a9" }}/>
      <stop offset="0.7" style={{ stopColor: "#eef0f3" }}/>
      <stop offset="0.88" style={{ stopColor: "#6b717b" }}/>
      <stop offset="1" style={{ stopColor: "#9ca2ab" }}/>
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
      <ellipse cx="33.5" cy="59" rx="18" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="32.8" cy="58.4" rx="9.3" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="sw">
      <path d="M28.6 8.5a3.4 3.4 0 1 0 6.8 0a3.4 3.4 0 1 0 -6.8 0Z" fill={`url(#mr${uid})`}/>
      <path d="M28.6 8.5a3.4 3.4 0 1 0 6.8 0a3.4 3.4 0 1 0 -6.8 0Z" fill={`url(#s${uid})`}/>
      <path d="M28.6 8.5a3.4 3.4 0 1 0 6.8 0a3.4 3.4 0 1 0 -6.8 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <g className="cl">
      <path d="M27 50.5a5 5 0 1 0 10 0a5 5 0 1 0 -10 0Z" fill={`url(#mr${uid})`}/>
      <path d="M27 50.5a5 5 0 1 0 10 0a5 5 0 1 0 -10 0Z" fill={`url(#s${uid})`}/>
      <path d="M27 50.5a5 5 0 1 0 10 0a5 5 0 1 0 -10 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      </g>
      <path d="M32 9c-9.6 0-15.5 7.4-15.5 16.4v9.4c0 2.3-1 4.5-2.7 6l-2.3 2.1c-1.2 1.1-.4 3.1 1.2 3.1h38.6c1.6 0 2.4-2 1.2-3.1l-2.3-2.1c-1.7-1.5-2.7-3.7-2.7-6v-9.4C47.5 16.4 41.6 9 32 9z" fill={`url(#b${uid})`}/>
      <path d="M32 9c-9.6 0-15.5 7.4-15.5 16.4v9.4c0 2.3-1 4.5-2.7 6l-2.3 2.1c-1.2 1.1-.4 3.1 1.2 3.1h38.6c1.6 0 2.4-2 1.2-3.1l-2.3-2.1c-1.7-1.5-2.7-3.7-2.7-6v-9.4C47.5 16.4 41.6 9 32 9z" fill={`url(#s${uid})`}/>
      <path d="M32 9c-9.6 0-15.5 7.4-15.5 16.4v9.4c0 2.3-1 4.5-2.7 6l-2.3 2.1c-1.2 1.1-.4 3.1 1.2 3.1h38.6c1.6 0 2.4-2 1.2-3.1l-2.3-2.1c-1.7-1.5-2.7-3.7-2.7-6v-9.4C47.5 16.4 41.6 9 32 9z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M14.2 44.2c0-1.6 8-2.6 17.8-2.6s17.8 1 17.8 2.6-8 2.4-17.8 2.4-17.8-.8-17.8-2.4z" fill={`url(#d${uid})`} opacity=".55"/>
      <path d="M26.29 15.72A4 2.2 -55 1 0 21.71 22.28A4 2.2 -55 1 0 26.29 15.72Z" fill="#fff" opacity="0.75"/>
      <path d="M21.8 30A1.3 5 0 1 0 19.2 30A1.3 5 0 1 0 21.8 30Z" fill="#fff" opacity="0.5"/>
      </g>
    </svg>
  );
}

