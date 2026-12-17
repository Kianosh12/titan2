import { useId, type SVGProps } from "react";

// users — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function UsersIcon({ size = 32, hue = 248, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-users ${className}`}
      style={{ "--h": hue, "--h2": 185, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-users{overflow:visible}.ki-users *{transform-box:fill-box;transform-origin:center}.ki-users [transform]{transform-box:view-box;transform-origin:0 0}.ki-users:hover .back,.ki-users.ki-on .back{animation:ki-users-back 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-users:hover .front,.ki-users.ki-on .front{animation:ki-users-front 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}@keyframes ki-users-back{0%,100%{transform:none}12%{transform:translate(-0.48px,0.32px)}38%{transform:translate(3px,-2px)}58%{transform:translate(2.52px,-1.68px)}78%{transform:translate(-0.27px,0.18px)}}@keyframes ki-users-front{0%,100%{transform:none}12%{transform:translate(0.32px,-0.16px)}38%{transform:translate(-2px,1px)}58%{transform:translate(-1.68px,0.84px)}78%{transform:translate(0.18px,-0.09px)}}@media (prefers-reduced-motion:reduce){.ki-users *{animation:none!important}}`}</style>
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
      <g className="back">
      <path d="M34 20a8 8 0 1 0 16 0a8 8 0 1 0 -16 0Z" fill={`url(#c${uid})`}/>
      <path d="M34 20a8 8 0 1 0 16 0a8 8 0 1 0 -16 0Z" fill={`url(#s${uid})`}/>
      <path d="M34 20a8 8 0 1 0 16 0a8 8 0 1 0 -16 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M28.8 41.6q0-12.4 13.2-12.4t13.2 12.4q-13.2 4-26.4 0Z" fill={`url(#c${uid})`}/>
      <path d="M28.8 41.6q0-12.4 13.2-12.4t13.2 12.4q-13.2 4-26.4 0Z" fill={`url(#s${uid})`}/>
      <path d="M28.8 41.6q0-12.4 13.2-12.4t13.2 12.4q-13.2 4-26.4 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      </g>
      <g className="front">
      <path d="M14 24a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z" fill={`url(#b${uid})`}/>
      <path d="M14 24a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z" fill={`url(#s${uid})`}/>
      <path d="M14 24a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M7.5 51q0-15.5 16.5-15.5t16.5 15.5q-16.5 5-33 0Z" fill={`url(#b${uid})`}/>
      <path d="M7.5 51q0-15.5 16.5-15.5t16.5 15.5q-16.5 5-33 0Z" fill={`url(#s${uid})`}/>
      <path d="M7.5 51q0-15.5 16.5-15.5t16.5 15.5q-16.5 5-33 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      </g>
    </svg>
  );
}

