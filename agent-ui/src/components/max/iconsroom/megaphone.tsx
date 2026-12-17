import { useId, type SVGProps } from "react";

// megaphone — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function MegaphoneIcon({ size = 32, hue = 38, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-megaphone ${className}`}
      style={{ "--h": hue, "--h2": hue, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-megaphone{overflow:visible}.ki-megaphone *{transform-box:fill-box;transform-origin:center}.ki-megaphone [transform]{transform-box:view-box;transform-origin:0 0}.ki-megaphone .mg{transform-origin:20% 60%}.ki-megaphone .r1,.ki-megaphone .r2,.ki-megaphone .r3{opacity:0;transform-origin:0 50%}.ki-megaphone:hover .mg,.ki-megaphone.ki-on .mg{animation:ki-megaphone-mg 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-megaphone:hover .r1,.ki-megaphone.ki-on .r1{animation:ki-megaphone-rg 700ms cubic-bezier(.22,1,.36,1) 300ms;animation-fill-mode:both}.ki-megaphone:hover .r2,.ki-megaphone.ki-on .r2{animation:ki-megaphone-rg 700ms cubic-bezier(.22,1,.36,1) 440ms;animation-fill-mode:both}.ki-megaphone:hover .r3,.ki-megaphone.ki-on .r3{animation:ki-megaphone-rg 700ms cubic-bezier(.22,1,.36,1) 580ms;animation-fill-mode:both}.ki-megaphone:hover .sh,.ki-megaphone.ki-on .sh{animation:ki-megaphone-shd 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}@keyframes ki-megaphone-mg{0%,100%{transform:none}12%{transform:translateX(2px) rotate(3deg) scale(.95)}26%{transform:translateX(-2px) rotate(-4deg) scale(1.07)}34%{transform:rotate(-3deg) scale(.99)}40%{transform:translateX(-1.5px) rotate(-4deg) scale(1.05)}48%{transform:rotate(-3deg) scale(.99)}54%{transform:translateX(-1px) rotate(-3.5deg) scale(1.04)}66%{transform:rotate(-1deg)}80%{transform:rotate(.8deg)}90%{transform:rotate(-.3deg)}}@keyframes ki-megaphone-rg{0%{opacity:0;transform:translateX(-5px) scale(.6)}25%{opacity:1}60%{opacity:.85}100%{opacity:0;transform:translateX(4px) scale(1.15)}}@keyframes ki-megaphone-shd{0%,100%{transform:none}12%{transform:scaleX(.94)}26%{transform:translateX(-1.5px) scaleX(1.06)}}@media (prefers-reduced-motion:reduce){.ki-megaphone *{animation:none!important}}`}</style>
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
      <radialGradient id={`q${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#5b5d66" }}/>
      <stop offset="0.4" style={{ stopColor: "#34363d" }}/>
      <stop offset="0.8" style={{ stopColor: "#1d1e23" }}/>
      <stop offset="1" style={{ stopColor: "#2c2d33" }}/>
      </radialGradient>
      <radialGradient id={`mr${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#ffffff" }}/>
      <stop offset="0.25" style={{ stopColor: "#e3e6ea" }}/>
      <stop offset="0.5" style={{ stopColor: "#9aa0a9" }}/>
      <stop offset="0.7" style={{ stopColor: "#eef0f3" }}/>
      <stop offset="0.88" style={{ stopColor: "#6b717b" }}/>
      <stop offset="1" style={{ stopColor: "#9ca2ab" }}/>
      </radialGradient>
      <linearGradient id={`m${uid}`} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stopColor="#fbfcfd"/>
      <stop offset=".3" stopColor="#c3c8d0"/>
      <stop offset=".48" stopColor="#f1f3f6"/>
      <stop offset=".78" stopColor="#8d939d"/>
      <stop offset="1" stopColor="#5a606a"/>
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
      <ellipse cx="29.5" cy="59" rx="21" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="28.8" cy="58.4" rx="11.16" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="r1">
      <path d="M48.89 24.21A9 9 0 0 1 48.89 35.79" style={{ stroke: "oklch(.72 .17 var(--h))" }} strokeWidth="3" strokeLinecap="round"/>
      </g>
      <g className="r2">
      <path d="M51.96 21.64A13 13 0 0 1 51.96 38.36" style={{ stroke: "oklch(.72 .17 var(--h))" }} strokeWidth="3" strokeLinecap="round"/>
      </g>
      <g className="r3">
      <path d="M55.02 19.07A17 17 0 0 1 55.02 40.93" style={{ stroke: "oklch(.72 .17 var(--h))" }} strokeWidth="3" strokeLinecap="round"/>
      </g>
      <g className="mg">
      <path d="M19 33.5l6-1.8V47a3 3 0 0 1-6 0z" fill={`url(#q${uid})`}/>
      <path d="M19 33.5l6-1.8V47a3 3 0 0 1-6 0z" fill={`url(#s${uid})`}/>
      <path d="M19 33.5l6-1.8V47a3 3 0 0 1-6 0z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M8 24.5h3a3 3 0 0 1 3 3v5a3 3 0 0 1 -3 3h-3a3 3 0 0 1 -3 -3v-5a3 3 0 0 1 3 -3Z" fill={`url(#q${uid})`}/>
      <path d="M8 24.5h3a3 3 0 0 1 3 3v5a3 3 0 0 1 -3 3h-3a3 3 0 0 1 -3 -3v-5a3 3 0 0 1 3 -3Z" fill={`url(#s${uid})`}/>
      <path d="M8 24.5h3a3 3 0 0 1 3 3v5a3 3 0 0 1 -3 3h-3a3 3 0 0 1 -3 -3v-5a3 3 0 0 1 3 -3Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M12 25.5 42 14v32L12 34.5z" fill={`url(#b${uid})`}/>
      <path d="M12 25.5 42 14v32L12 34.5z" fill={`url(#s${uid})`}/>
      <path d="M12 25.5 42 14v32L12 34.5z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M15 24.35 18 23.2V36.8L15 35.65z" fill={`url(#m${uid})`}/>
      <path d="M15 24.35 18 23.2V36.8L15 35.65z" fill={`url(#s${uid})`}/>
      <path d="M15 24.35 18 23.2V36.8L15 35.65z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M28 19.37 32 17.83V42.17L28 40.63z" fill={`url(#w${uid})`}/>
      <path d="M28 19.37 32 17.83V42.17L28 40.63z" fill={`url(#s${uid})`}/>
      <path d="M28 19.37 32 17.83V42.17L28 40.63z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M27.6 20.45A6 1 -21 1 0 16.4 24.75A6 1 -21 1 0 27.6 20.45Z" fill="#fff" opacity="0.75"/>
      <path d="M37.4 30a4.6 16.4 0 1 0 9.2 0a4.6 16.4 0 1 0 -9.2 0Z" fill={`url(#mr${uid})`}/>
      <path d="M37.4 30a4.6 16.4 0 1 0 9.2 0a4.6 16.4 0 1 0 -9.2 0Z" fill={`url(#s${uid})`}/>
      <path d="M37.4 30a4.6 16.4 0 1 0 9.2 0a4.6 16.4 0 1 0 -9.2 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M40 30a2.8 13.8 0 1 0 5.6 0a2.8 13.8 0 1 0 -5.6 0Z" fill={`url(#d${uid})`}/>
      <path d="M40 30a2.8 13.8 0 1 0 5.6 0a2.8 13.8 0 1 0 -5.6 0Z" fill={`url(#s${uid})`}/>
      <path d="M40 30a2.8 13.8 0 1 0 5.6 0a2.8 13.8 0 1 0 -5.6 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M41.37 18.26A1 2.2 15 1 0 39.43 17.74A1 2.2 15 1 0 41.37 18.26Z" fill="#fff" opacity="0.85"/>
      </g>
    </svg>
  );
}

