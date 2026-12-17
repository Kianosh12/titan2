import { useId, type SVGProps } from "react";

// rocket — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function RocketIcon({ size = 32, hue = 18, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-rocket ${className}`}
      style={{ "--h": hue, "--h2": 220, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-rocket{overflow:visible}.ki-rocket *{transform-box:fill-box;transform-origin:center}.ki-rocket [transform]{transform-box:view-box;transform-origin:0 0}.ki-rocket .fl{transform-origin:50% 0;transform:scaleY(.55)}.ki-rocket:hover .rk,.ki-rocket.ki-on .rk{animation:ki-rocket-go 1500ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-rocket:hover .fl,.ki-rocket.ki-on .fl{animation:ki-rocket-fire 1500ms linear;animation-fill-mode:both}.ki-rocket:hover .sh,.ki-rocket.ki-on .sh{animation:ki-rocket-shd 1500ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}@keyframes ki-rocket-go{0%,100%{transform:none;opacity:1}5%{transform:translate(-.8px,.4px)}10%{transform:translate(.8px,-.4px)}15%{transform:translate(-.6px,.3px)}20%{transform:translate(.6px,0)}28%{transform:translateY(3px) scale(1.04,.95)}50%{transform:translateY(-46px) scale(.94,1.08);opacity:1}54%{transform:translateY(-62px);opacity:0}55%{transform:translateY(34px);opacity:0}80%{transform:translateY(-3px) scale(.98,1.03);opacity:1}90%{transform:translateY(1px) scale(1.02,.98)}}@keyframes ki-rocket-fire{0%{transform:scaleY(.6)}8%{transform:scaleY(.9)}16%{transform:scaleY(.7)}24%{transform:scaleY(1)}30%{transform:scaleY(1.7)}50%{transform:scaleY(1.9)}54%,100%{transform:scaleY(.55)}}@keyframes ki-rocket-shd{0%,100%{transform:none;opacity:1}28%{transform:scaleX(1.12)}50%{transform:scaleX(.3);opacity:.2}55%{opacity:0}80%{transform:scaleX(1.05);opacity:1}}@media (prefers-reduced-motion:reduce){.ki-rocket *{animation:none!important}}`}</style>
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
      <radialGradient id={`w${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#fff" }}/>
      <stop offset="0.4" style={{ stopColor: "oklch(.97 .008 var(--h))" }}/>
      <stop offset="0.78" style={{ stopColor: "oklch(.82 .025 var(--h))" }}/>
      <stop offset="0.92" style={{ stopColor: "oklch(.76 .03 var(--h))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(.84 .025 var(--h))" }}/>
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
      <filter id={`g${uid}`} x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="2"/>
      <feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9"/>
      </filter>
      </defs>
      <g className="sh">
      <ellipse cx="33.5" cy="59" rx="16" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="32.8" cy="58.4" rx="8.06" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="rk">
      <g className="fl" filter={`url(#g${uid})`}>
      <path d="M26 45h12c0 6-2.5 10.5-6 14.5-3.5-4-6-8.5-6-14.5z" style={{ fill: "oklch(.78 .18 55)" }}/>
      <path d="M28.5 45h7c0 4-1.5 7-3.5 9.5-2-2.5-3.5-5.5-3.5-9.5z" style={{ fill: "oklch(.93 .14 90)" }}/>
      </g>
      <path d="M20 33l-7.5 9.5v7.5l7.5-4.5z" fill={`url(#b${uid})`}/>
      <path d="M20 33l-7.5 9.5v7.5l7.5-4.5z" fill={`url(#s${uid})`}/>
      <path d="M20 33l-7.5 9.5v7.5l7.5-4.5z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M44 33l7.5 9.5v7.5L44 45.5z" fill={`url(#b${uid})`}/>
      <path d="M44 33l7.5 9.5v7.5L44 45.5z" fill={`url(#s${uid})`}/>
      <path d="M44 33l7.5 9.5v7.5L44 45.5z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M32 5c8.3 6.3 12.5 15.6 12.5 26v15h-25V31C19.5 20.6 23.7 11.3 32 5z" fill={`url(#w${uid})`}/>
      <path d="M32 5c8.3 6.3 12.5 15.6 12.5 26v15h-25V31C19.5 20.6 23.7 11.3 32 5z" fill={`url(#s${uid})`}/>
      <path d="M32 5c8.3 6.3 12.5 15.6 12.5 26v15h-25V31C19.5 20.6 23.7 11.3 32 5z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M32 5c4 3 7 7 9.2 11.5H22.8C25 12 28 8 32 5z" fill={`url(#b${uid})`}/>
      <path d="M32 5c4 3 7 7 9.2 11.5H22.8C25 12 28 8 32 5z" fill={`url(#s${uid})`}/>
      <path d="M32 5c4 3 7 7 9.2 11.5H22.8C25 12 28 8 32 5z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M27 44h10a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v0a2 2 0 0 1 2 -2Z" fill={`url(#d${uid})`}/>
      <path d="M27 44h10a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v0a2 2 0 0 1 2 -2Z" fill={`url(#s${uid})`}/>
      <path d="M27 44h10a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v0a2 2 0 0 1 2 -2Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M24.8 28a7.2 7.2 0 1 0 14.4 0a7.2 7.2 0 1 0 -14.4 0Z" fill={`url(#mr${uid})`}/>
      <path d="M24.8 28a7.2 7.2 0 1 0 14.4 0a7.2 7.2 0 1 0 -14.4 0Z" fill={`url(#s${uid})`}/>
      <path d="M24.8 28a7.2 7.2 0 1 0 14.4 0a7.2 7.2 0 1 0 -14.4 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M26.8 28a5.2 5.2 0 1 0 10.4 0a5.2 5.2 0 1 0 -10.4 0Z" fill={`url(#c${uid})`}/>
      <path d="M26.8 28a5.2 5.2 0 1 0 10.4 0a5.2 5.2 0 1 0 -10.4 0Z" fill={`url(#s${uid})`}/>
      <path d="M26.8 28a5.2 5.2 0 1 0 10.4 0a5.2 5.2 0 1 0 -10.4 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M31.73 25A2 1.2 -30 1 0 28.27 27A2 1.2 -30 1 0 31.73 25Z" fill="#fff" opacity="0.9"/>
      <path d="M25.69 27.13A1.2 6 6 1 0 23.31 26.87A1.2 6 6 1 0 25.69 27.13Z" fill="#fff" opacity="0.5"/>
      </g>
    </svg>
  );
}

