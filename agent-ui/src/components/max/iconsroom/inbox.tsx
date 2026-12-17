import { useId, type SVGProps } from "react";

// inbox — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function InboxIcon({ size = 32, hue = 172, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-inbox ${className}`}
      style={{ "--h": hue, "--h2": 12, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-inbox{overflow:visible}.ki-inbox *{transform-box:fill-box;transform-origin:center}.ki-inbox [transform]{transform-box:view-box;transform-origin:0 0}.ki-inbox .tr{transform-origin:50% 100%}.ki-inbox .nl{opacity:0}.ki-inbox .bg{transform-origin:50% 50%}.ki-inbox:hover .tr,.ki-inbox.ki-on .tr{animation:ki-inbox-tr 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-inbox:hover .nl,.ki-inbox.ki-on .nl{animation:ki-inbox-nl 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-inbox:hover .ol,.ki-inbox.ki-on .ol{animation:ki-inbox-ol 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-inbox:hover .bg,.ki-inbox.ki-on .bg{animation:ki-inbox-bg 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-inbox:hover .sh,.ki-inbox.ki-on .sh{animation:ki-inbox-shd 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}@keyframes ki-inbox-tr{0%,100%{transform:none}10%{transform:scale(.98,1.03)}34%{transform:scale(1.07,.88)}46%{transform:scale(.97,1.04)}58%{transform:scale(1.02,.98)}70%{transform:none}}@keyframes ki-inbox-nl{0%{opacity:0;transform:translateY(-18px) scale(.96,1.04)}12%{opacity:1;transform:translateY(-20px) scale(.97,1.05)}34%{opacity:1;transform:translateY(2px) scale(1.05,.9)}46%{opacity:1;transform:translateY(-3px) scale(.98,1.03)}58%{opacity:1;transform:none}100%{opacity:1;transform:none}}@keyframes ki-inbox-ol{0%,30%,100%{transform:none}36%{transform:translateY(2px)}50%{transform:none}}@keyframes ki-inbox-bg{0%,36%,100%{transform:none}48%{transform:scale(1.4)}60%{transform:scale(.88)}72%{transform:scale(1.06)}84%{transform:none}}@keyframes ki-inbox-shd{0%,100%{transform:none}34%{transform:scaleX(1.1)}46%{transform:scaleX(.96)}}@media (prefers-reduced-motion:reduce){.ki-inbox *{animation:none!important}}`}</style>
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
      <ellipse cx="33.5" cy="59" rx="25" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="32.8" cy="58.4" rx="13.64" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="tr">
      <path d="M9 28h46l-3 24.4a4 4 0 0 1-4 3.6H16a4 4 0 0 1-4-3.6z" fill={`url(#d${uid})`}/>
      <path d="M9 28h46l-3 24.4a4 4 0 0 1-4 3.6H16a4 4 0 0 1-4-3.6z" fill={`url(#s${uid})`}/>
      <path d="M9 28h46l-3 24.4a4 4 0 0 1-4 3.6H16a4 4 0 0 1-4-3.6z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <g className="ol">
      <path d="M18.5 20h27a2.5 2.5 0 0 1 2.5 2.5v21a2.5 2.5 0 0 1 -2.5 2.5h-27a2.5 2.5 0 0 1 -2.5 -2.5v-21a2.5 2.5 0 0 1 2.5 -2.5Z" fill={`url(#p${uid})`}/>
      <path d="M18.5 20h27a2.5 2.5 0 0 1 2.5 2.5v21a2.5 2.5 0 0 1 -2.5 2.5h-27a2.5 2.5 0 0 1 -2.5 -2.5v-21a2.5 2.5 0 0 1 2.5 -2.5Z" fill={`url(#s${uid})`}/>
      <path d="M18.5 20h27a2.5 2.5 0 0 1 2.5 2.5v21a2.5 2.5 0 0 1 -2.5 2.5h-27a2.5 2.5 0 0 1 -2.5 -2.5v-21a2.5 2.5 0 0 1 2.5 -2.5Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M21 26h16M21 30.5h22" style={{ stroke: "#cfc7b6" }} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
      </g>
      <g className="nl">
      <path d="M18.5 20h27a2.5 2.5 0 0 1 2.5 2.5v21a2.5 2.5 0 0 1 -2.5 2.5h-27a2.5 2.5 0 0 1 -2.5 -2.5v-21a2.5 2.5 0 0 1 2.5 -2.5Z" fill={`url(#p${uid})`}/>
      <path d="M18.5 20h27a2.5 2.5 0 0 1 2.5 2.5v21a2.5 2.5 0 0 1 -2.5 2.5h-27a2.5 2.5 0 0 1 -2.5 -2.5v-21a2.5 2.5 0 0 1 2.5 -2.5Z" fill={`url(#s${uid})`}/>
      <path d="M18.5 20h27a2.5 2.5 0 0 1 2.5 2.5v21a2.5 2.5 0 0 1 -2.5 2.5h-27a2.5 2.5 0 0 1 -2.5 -2.5v-21a2.5 2.5 0 0 1 2.5 -2.5Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M21 26h16M21 30.5h22" style={{ stroke: "#cfc7b6" }} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M23 22.5A3 0.8 0 1 0 17 22.5A3 0.8 0 1 0 23 22.5Z" fill="#fff" opacity="0.7"/>
      </g>
      <path d="M6 36h17c.6 3.4 4.2 5.4 9 5.4s8.4-2 9-5.4h17l-3.3 16.6a4.3 4.3 0 0 1-4.2 3.4H13.5a4.3 4.3 0 0 1-4.2-3.4z" fill={`url(#b${uid})`}/>
      <path d="M6 36h17c.6 3.4 4.2 5.4 9 5.4s8.4-2 9-5.4h17l-3.3 16.6a4.3 4.3 0 0 1-4.2 3.4H13.5a4.3 4.3 0 0 1-4.2-3.4z" fill={`url(#s${uid})`}/>
      <path d="M6 36h17c.6 3.4 4.2 5.4 9 5.4s8.4-2 9-5.4h17l-3.3 16.6a4.3 4.3 0 0 1-4.2 3.4H13.5a4.3 4.3 0 0 1-4.2-3.4z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M14.47 39.51A3.5 1.1 -8 1 0 7.53 40.49A3.5 1.1 -8 1 0 14.47 39.51Z" fill="#fff" opacity="0.75"/>
      </g>
      <g className="bg">
      <path d="M45.4 21a5.6 5.6 0 1 0 11.2 0a5.6 5.6 0 1 0 -11.2 0Z" fill={`url(#c${uid})`}/>
      <path d="M45.4 21a5.6 5.6 0 1 0 11.2 0a5.6 5.6 0 1 0 -11.2 0Z" fill={`url(#s${uid})`}/>
      <path d="M45.4 21a5.6 5.6 0 1 0 11.2 0a5.6 5.6 0 1 0 -11.2 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M49.6 19.4l1.8-1.4v6.4" style={{ stroke: "#fff" }} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M50.39 17.8A1.6 0.9 -30 1 0 47.61 19.4A1.6 0.9 -30 1 0 50.39 17.8Z" fill="#fff" opacity="0.7"/>
      </g>
    </svg>
  );
}

