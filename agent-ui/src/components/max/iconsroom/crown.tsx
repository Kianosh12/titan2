import { useId, type SVGProps } from "react";

// crown — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function CrownIcon({ size = 32, hue = 86, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-crown ${className}`}
      style={{ "--h": hue, "--h2": 352, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-crown{overflow:visible}.ki-crown *{transform-box:fill-box;transform-origin:center}.ki-crown [transform]{transform-box:view-box;transform-origin:0 0}.ki-crown .cr{transform-origin:50% 100%}.ki-crown .sp,.ki-crown .s2{opacity:0}.ki-crown:hover .cr,.ki-crown.ki-on .cr{animation:ki-crown-crown 1250ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-crown:hover .sh,.ki-crown.ki-on .sh{animation:ki-crown-shd 1250ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-crown:hover .sp,.ki-crown.ki-on .sp{animation:ki-crown-tw 650ms cubic-bezier(.22,1,.36,1) 500ms;animation-fill-mode:both}.ki-crown:hover .s2,.ki-crown.ki-on .s2{animation:ki-crown-tw 600ms cubic-bezier(.22,1,.36,1) 620ms;animation-fill-mode:both}@keyframes ki-crown-crown{0%,100%{transform:none}10%{transform:scale(1.06,.92)}30%{transform:translateY(-11px) rotate(-9deg) scale(.96,1.05)}46%{transform:translateY(0) rotate(5deg) scale(1.08,.93)}60%{transform:rotate(-4deg)}74%{transform:rotate(2deg)}88%{transform:rotate(-.6deg)}}@keyframes ki-crown-shd{0%,100%{transform:none;opacity:1}10%{transform:scaleX(1.06)}30%{transform:scaleX(.65);opacity:.5}46%{transform:scaleX(1.12);opacity:1}60%{transform:translateX(-1.5px)}74%{transform:translateX(1px)}}@keyframes ki-crown-tw{0%{opacity:0;transform:scale(0) rotate(-45deg)}40%{opacity:1;transform:scale(1.3) rotate(10deg)}100%{opacity:0;transform:scale(.5) rotate(45deg)}}@media (prefers-reduced-motion:reduce){.ki-crown *{animation:none!important}}`}</style>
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
      <linearGradient id={`du${uid}`} gradientUnits="userSpaceOnUse" x1="14" y1="6" x2="50" y2="58">
      <stop offset="0" style={{ stopColor: "oklch(.78 .15 var(--h))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(.48 .17 var(--h))" }}/>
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
      <ellipse cx="33.5" cy="59" rx="22" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="32.8" cy="58.4" rx="11.78" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="cr">
      <path d="M10 21L21 33L32 14L43 33L54 21L50.5 44L13.5 44Z" stroke={`url(#du${uid})`} strokeWidth="3.4" strokeLinejoin="round" fill={`url(#du${uid})`}/>
      <path d="M10 21L21 33L32 14L43 33L54 21L50.5 44L13.5 44Z" fill={`url(#b${uid})`}/>
      <path d="M10 21L21 33L32 14L43 33L54 21L50.5 44L13.5 44Z" fill={`url(#s${uid})`}/>
      <path d="M10 21L21 33L32 14L43 33L54 21L50.5 44L13.5 44Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M21 33 24 43M43 33l-3 10" stroke="#fff" strokeOpacity=".3" strokeWidth="1" strokeLinecap="round"/>
      <path d="M32 26L36.5 31.5L32 37L27.5 31.5Z" fill={`url(#c${uid})`}/>
      <path d="M32 26L36.5 31.5L32 37L27.5 31.5Z" fill={`url(#s${uid})`}/>
      <path d="M32 26L36.5 31.5L32 37L27.5 31.5Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M31.45 28.75A1.2 0.7 -45 1 0 29.75 30.45A1.2 0.7 -45 1 0 31.45 28.75Z" fill="#fff" opacity="0.9"/>
      <path d="M15.5 42h33a4.5 4.5 0 0 1 4.5 4.5v2a4.5 4.5 0 0 1 -4.5 4.5h-33a4.5 4.5 0 0 1 -4.5 -4.5v-2a4.5 4.5 0 0 1 4.5 -4.5Z" fill={`url(#d${uid})`}/>
      <path d="M15.5 42h33a4.5 4.5 0 0 1 4.5 4.5v2a4.5 4.5 0 0 1 -4.5 4.5h-33a4.5 4.5 0 0 1 -4.5 -4.5v-2a4.5 4.5 0 0 1 4.5 -4.5Z" fill={`url(#s${uid})`}/>
      <path d="M15.5 42h33a4.5 4.5 0 0 1 4.5 4.5v2a4.5 4.5 0 0 1 -4.5 4.5h-33a4.5 4.5 0 0 1 -4.5 -4.5v-2a4.5 4.5 0 0 1 4.5 -4.5Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M14 44.6h36" stroke="#fff" strokeOpacity=".5" strokeWidth="1" strokeLinecap="round"/>
      <path d="M18.7 47.5a2.3 2.3 0 1 0 4.6 0a2.3 2.3 0 1 0 -4.6 0Z" fill={`url(#c${uid})`}/>
      <path d="M18.7 47.5a2.3 2.3 0 1 0 4.6 0a2.3 2.3 0 1 0 -4.6 0Z" fill={`url(#s${uid})`}/>
      <path d="M18.7 47.5a2.3 2.3 0 1 0 4.6 0a2.3 2.3 0 1 0 -4.6 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M20.8 46.19A0.8 0.46 -40 1 0 19.59 47.2A0.8 0.46 -40 1 0 20.8 46.19Z" fill="#fff" opacity="0.95"/>
      <path d="M29 47.5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z" fill={`url(#c${uid})`}/>
      <path d="M29 47.5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z" fill={`url(#s${uid})`}/>
      <path d="M29 47.5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M31.75 45.78A1.05 0.6 -40 1 0 30.15 47.12A1.05 0.6 -40 1 0 31.75 45.78Z" fill="#fff" opacity="0.95"/>
      <path d="M40.7 47.5a2.3 2.3 0 1 0 4.6 0a2.3 2.3 0 1 0 -4.6 0Z" fill={`url(#c${uid})`}/>
      <path d="M40.7 47.5a2.3 2.3 0 1 0 4.6 0a2.3 2.3 0 1 0 -4.6 0Z" fill={`url(#s${uid})`}/>
      <path d="M40.7 47.5a2.3 2.3 0 1 0 4.6 0a2.3 2.3 0 1 0 -4.6 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M42.8 46.19A0.8 0.46 -40 1 0 41.59 47.2A0.8 0.46 -40 1 0 42.8 46.19Z" fill="#fff" opacity="0.95"/>
      <path d="M6.7 20a3.3 3.3 0 1 0 6.6 0a3.3 3.3 0 1 0 -6.6 0Z" fill={`url(#w${uid})`}/>
      <path d="M6.7 20a3.3 3.3 0 1 0 6.6 0a3.3 3.3 0 1 0 -6.6 0Z" fill={`url(#s${uid})`}/>
      <path d="M6.7 20a3.3 3.3 0 1 0 6.6 0a3.3 3.3 0 1 0 -6.6 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M28.3 12.5a3.7 3.7 0 1 0 7.4 0a3.7 3.7 0 1 0 -7.4 0Z" fill={`url(#w${uid})`}/>
      <path d="M28.3 12.5a3.7 3.7 0 1 0 7.4 0a3.7 3.7 0 1 0 -7.4 0Z" fill={`url(#s${uid})`}/>
      <path d="M28.3 12.5a3.7 3.7 0 1 0 7.4 0a3.7 3.7 0 1 0 -7.4 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M50.7 20a3.3 3.3 0 1 0 6.6 0a3.3 3.3 0 1 0 -6.6 0Z" fill={`url(#w${uid})`}/>
      <path d="M50.7 20a3.3 3.3 0 1 0 6.6 0a3.3 3.3 0 1 0 -6.6 0Z" fill={`url(#s${uid})`}/>
      <path d="M50.7 20a3.3 3.3 0 1 0 6.6 0a3.3 3.3 0 1 0 -6.6 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M17.77 26.36A1 3.6 -40 1 0 16.23 27.64A1 3.6 -40 1 0 17.77 26.36Z" fill="#fff" opacity="0.55"/>
      <path d="M32 10.36A1.3 0.8 -40 1 0 30 12.04A1.3 0.8 -40 1 0 32 10.36Z" fill="#fff" opacity="0.95"/>
      </g>
      <g className="sp">
      <path d="M46 5Q46.64 8.36 50 9Q46.64 9.64 46 13Q45.36 9.64 42 9Q45.36 8.36 46 5Z" fill={`url(#c${uid})`}/>
      </g>
      <g className="s2">
      <path d="M14 31.2Q14.45 33.55 16.8 34Q14.45 34.45 14 36.8Q13.55 34.45 11.2 34Q13.55 33.55 14 31.2Z" fill="#fff"/>
      </g>
    </svg>
  );
}

