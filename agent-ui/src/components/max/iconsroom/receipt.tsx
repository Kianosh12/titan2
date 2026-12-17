import { useId, type SVGProps } from "react";

// receipt — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function ReceiptIcon({ size = 32, hue = 240, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-receipt ${className}`}
      style={{ "--h": hue, "--h2": 150, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-receipt{overflow:visible}.ki-receipt *{transform-box:fill-box;transform-origin:center}.ki-receipt [transform]{transform-box:view-box;transform-origin:0 0}.ki-receipt .tm{transform-origin:50% 100%}.ki-receipt:hover .pa,.ki-receipt.ki-on .pa{animation:ki-receipt-print 1400ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-receipt:hover .tm,.ki-receipt.ki-on .tm{animation:ki-receipt-tm 1400ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}@keyframes ki-receipt-print{0%,100%{transform:none;opacity:1}8%{transform:translateY(1.5px)}16%{transform:translate(5px,-10px) rotate(9deg);opacity:0}17%{transform:translateY(33px);opacity:0}18%{transform:translateY(33px);opacity:1}30%,34%{transform:translateY(24px)}44%,48%{transform:translateY(16px)}58%,62%{transform:translateY(8px)}74%{transform:translateY(-1.5px)}84%{transform:translateY(.5px)}92%{transform:none}}@keyframes ki-receipt-tm{0%,100%{transform:none}8%{transform:scale(1.03,.96)}16%{transform:none}30%{transform:scale(1.02,.98)}36%{transform:none}44%{transform:scale(1.02,.98)}50%{transform:none}58%{transform:scale(1.02,.98)}64%{transform:none}74%{transform:scale(1.04,.96)}86%{transform:none}}@media (prefers-reduced-motion:reduce){.ki-receipt *{animation:none!important}}`}</style>
      <defs>
      <radialGradient id={`b${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "oklch(0.97 0.063 var(--h))" }}/>
      <stop offset="0.32" style={{ stopColor: "oklch(0.84 0.144 var(--h))" }}/>
      <stop offset="0.72" style={{ stopColor: "oklch(0.64 0.18 var(--h))" }}/>
      <stop offset="0.9" style={{ stopColor: "oklch(0.55 0.17099999999999999 var(--h))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(0.64 0.153 var(--h))" }}/>
      </radialGradient>
      <radialGradient id={`w${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#fff" }}/>
      <stop offset="0.4" style={{ stopColor: "oklch(.97 .008 var(--h))" }}/>
      <stop offset="0.78" style={{ stopColor: "oklch(.82 .025 var(--h))" }}/>
      <stop offset="0.92" style={{ stopColor: "oklch(.76 .03 var(--h))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(.84 .025 var(--h))" }}/>
      </radialGradient>
      <radialGradient id={`k${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#f4f4f6" }}/>
      <stop offset="0.4" style={{ stopColor: "#d9dadf" }}/>
      <stop offset="0.78" style={{ stopColor: "#b3b5bd" }}/>
      <stop offset="0.92" style={{ stopColor: "#a2a4ad" }}/>
      <stop offset="1" style={{ stopColor: "#b8bac2" }}/>
      </radialGradient>
      <radialGradient id={`q${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#5b5d66" }}/>
      <stop offset="0.4" style={{ stopColor: "#34363d" }}/>
      <stop offset="0.8" style={{ stopColor: "#1d1e23" }}/>
      <stop offset="1" style={{ stopColor: "#2c2d33" }}/>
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
      <clipPath id={`cp${uid}`}>
      <path d="M0 0H64V35H0z"/>
      </clipPath>
      </defs>
      <g className="sh">
      <ellipse cx="33.5" cy="59" rx="25" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="32.8" cy="58.4" rx="13.64" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g clipPath={`url(#cp${uid})`}>
      <g className="pa">
      <path d="M17 40V6.5L18.5 4L20 6.5L21.5 4L23 6.5L24.5 4L26 6.5L27.5 4L29 6.5L30.5 4L32 6.5L33.5 4L35 6.5L36.5 4L38 6.5L39.5 4L41 6.5L42.5 4L44 6.5L45.5 4L47 6.5V40Z" fill={`url(#p${uid})`}/>
      <path d="M17 40V6.5L18.5 4L20 6.5L21.5 4L23 6.5L24.5 4L26 6.5L27.5 4L29 6.5L30.5 4L32 6.5L33.5 4L35 6.5L36.5 4L38 6.5L39.5 4L41 6.5L42.5 4L44 6.5L45.5 4L47 6.5V40Z" fill={`url(#s${uid})`}/>
      <path d="M17 40V6.5L18.5 4L20 6.5L21.5 4L23 6.5L24.5 4L26 6.5L27.5 4L29 6.5L30.5 4L32 6.5L33.5 4L35 6.5L36.5 4L38 6.5L39.5 4L41 6.5L42.5 4L44 6.5L45.5 4L47 6.5V40Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M17 40V6.5L18.5 4L20 6.5L21.5 4L23 6.5L24.5 4L26 6.5L27.5 4L29 6.5L30.5 4L32 6.5L33.5 4L35 6.5L36.5 4L38 6.5L39.5 4L41 6.5L42.5 4L44 6.5L45.5 4L47 6.5V40Z" stroke="#d6ccb8" strokeWidth=".8" strokeLinejoin="round"/>
      <path d="M21 12h14M21 16.5h22M21 21h18" stroke="#c4bba9" strokeWidth="1.6" strokeLinecap="round"/>
      <path d="M21 25.5h22" stroke="#c4bba9" strokeWidth="1" strokeDasharray="1.5 1.5"/>
      <path d="M21 30h9M36 30h7" strokeWidth="2" strokeLinecap="round" style={{ stroke: "oklch(.58 .16 var(--h))" }}/>
      </g>
      </g>
      <g className="tm">
      <path d="M15 33h34a7 7 0 0 1 7 7v9a7 7 0 0 1 -7 7h-34a7 7 0 0 1 -7 -7v-9a7 7 0 0 1 7 -7Z" fill={`url(#w${uid})`}/>
      <path d="M15 33h34a7 7 0 0 1 7 7v9a7 7 0 0 1 -7 7h-34a7 7 0 0 1 -7 -7v-9a7 7 0 0 1 7 -7Z" fill={`url(#s${uid})`}/>
      <path d="M15 33h34a7 7 0 0 1 7 7v9a7 7 0 0 1 -7 7h-34a7 7 0 0 1 -7 -7v-9a7 7 0 0 1 7 -7Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M16.3 32.6h31.4a1.8 1.8 0 0 1 1.8 1.8v0a1.8 1.8 0 0 1 -1.8 1.8h-31.4a1.8 1.8 0 0 1 -1.8 -1.8v0a1.8 1.8 0 0 1 1.8 -1.8Z" fill="#2a2b31"/>
      <path d="M15.5 40h15a2.5 2.5 0 0 1 2.5 2.5v5.5a2.5 2.5 0 0 1 -2.5 2.5h-15a2.5 2.5 0 0 1 -2.5 -2.5v-5.5a2.5 2.5 0 0 1 2.5 -2.5Z" fill={`url(#q${uid})`}/>
      <path d="M15.5 40h15a2.5 2.5 0 0 1 2.5 2.5v5.5a2.5 2.5 0 0 1 -2.5 2.5h-15a2.5 2.5 0 0 1 -2.5 -2.5v-5.5a2.5 2.5 0 0 1 2.5 -2.5Z" fill={`url(#s${uid})`}/>
      <path d="M15.5 40h15a2.5 2.5 0 0 1 2.5 2.5v5.5a2.5 2.5 0 0 1 -2.5 2.5h-15a2.5 2.5 0 0 1 -2.5 -2.5v-5.5a2.5 2.5 0 0 1 2.5 -2.5Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M16.5 45.2h9" strokeWidth="1.8" strokeLinecap="round" style={{ stroke: "oklch(.86 .16 var(--h2))" }}/>
      <path d="M38.6 40h2.8a1.6 1.6 0 0 1 1.6 1.6v1.2a1.6 1.6 0 0 1 -1.6 1.6h-2.8a1.6 1.6 0 0 1 -1.6 -1.6v-1.2a1.6 1.6 0 0 1 1.6 -1.6Z" fill={`url(#k${uid})`}/>
      <path d="M38.6 40h2.8a1.6 1.6 0 0 1 1.6 1.6v1.2a1.6 1.6 0 0 1 -1.6 1.6h-2.8a1.6 1.6 0 0 1 -1.6 -1.6v-1.2a1.6 1.6 0 0 1 1.6 -1.6Z" fill={`url(#s${uid})`}/>
      <path d="M38.6 40h2.8a1.6 1.6 0 0 1 1.6 1.6v1.2a1.6 1.6 0 0 1 -1.6 1.6h-2.8a1.6 1.6 0 0 1 -1.6 -1.6v-1.2a1.6 1.6 0 0 1 1.6 -1.6Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M46.6 40h2.8a1.6 1.6 0 0 1 1.6 1.6v1.2a1.6 1.6 0 0 1 -1.6 1.6h-2.8a1.6 1.6 0 0 1 -1.6 -1.6v-1.2a1.6 1.6 0 0 1 1.6 -1.6Z" fill={`url(#k${uid})`}/>
      <path d="M46.6 40h2.8a1.6 1.6 0 0 1 1.6 1.6v1.2a1.6 1.6 0 0 1 -1.6 1.6h-2.8a1.6 1.6 0 0 1 -1.6 -1.6v-1.2a1.6 1.6 0 0 1 1.6 -1.6Z" fill={`url(#s${uid})`}/>
      <path d="M46.6 40h2.8a1.6 1.6 0 0 1 1.6 1.6v1.2a1.6 1.6 0 0 1 -1.6 1.6h-2.8a1.6 1.6 0 0 1 -1.6 -1.6v-1.2a1.6 1.6 0 0 1 1.6 -1.6Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M38.6 46.2h2.8a1.6 1.6 0 0 1 1.6 1.6v1.2a1.6 1.6 0 0 1 -1.6 1.6h-2.8a1.6 1.6 0 0 1 -1.6 -1.6v-1.2a1.6 1.6 0 0 1 1.6 -1.6Z" fill={`url(#k${uid})`}/>
      <path d="M38.6 46.2h2.8a1.6 1.6 0 0 1 1.6 1.6v1.2a1.6 1.6 0 0 1 -1.6 1.6h-2.8a1.6 1.6 0 0 1 -1.6 -1.6v-1.2a1.6 1.6 0 0 1 1.6 -1.6Z" fill={`url(#s${uid})`}/>
      <path d="M38.6 46.2h2.8a1.6 1.6 0 0 1 1.6 1.6v1.2a1.6 1.6 0 0 1 -1.6 1.6h-2.8a1.6 1.6 0 0 1 -1.6 -1.6v-1.2a1.6 1.6 0 0 1 1.6 -1.6Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M46.6 46.2h2.8a1.6 1.6 0 0 1 1.6 1.6v1.2a1.6 1.6 0 0 1 -1.6 1.6h-2.8a1.6 1.6 0 0 1 -1.6 -1.6v-1.2a1.6 1.6 0 0 1 1.6 -1.6Z" fill={`url(#b${uid})`}/>
      <path d="M46.6 46.2h2.8a1.6 1.6 0 0 1 1.6 1.6v1.2a1.6 1.6 0 0 1 -1.6 1.6h-2.8a1.6 1.6 0 0 1 -1.6 -1.6v-1.2a1.6 1.6 0 0 1 1.6 -1.6Z" fill={`url(#s${uid})`}/>
      <path d="M46.6 46.2h2.8a1.6 1.6 0 0 1 1.6 1.6v1.2a1.6 1.6 0 0 1 -1.6 1.6h-2.8a1.6 1.6 0 0 1 -1.6 -1.6v-1.2a1.6 1.6 0 0 1 1.6 -1.6Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M17 38A4 1 0 1 0 9 38A4 1 0 1 0 17 38Z" fill="#fff" opacity="0.8"/>
      </g>
    </svg>
  );
}

