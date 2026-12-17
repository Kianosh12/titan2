import { useId, type SVGProps } from "react";

// earth — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function EarthIcon({ size = 32, hue = 235, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-earth ${className}`}
      style={{ "--h": hue, "--h2": 140, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-earth{overflow:visible}.ki-earth *{transform-box:fill-box;transform-origin:center}.ki-earth [transform]{transform-box:view-box;transform-origin:0 0}.ki-earth .ea-gb{transform-origin:50% 55%}.ki-earth:hover .ea-ct,.ki-earth.ki-on .ea-ct{animation:ki-earth-turn 1500ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-earth:hover .ea-cd,.ki-earth.ki-on .ea-cd{animation:ki-earth-drift 1500ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-earth:hover .ea-gb,.ki-earth.ki-on .ea-gb{animation:ki-earth-tilt 1500ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-earth:hover .sh,.ki-earth.ki-on .sh{animation:ki-earth-shd 1500ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}@keyframes ki-earth-turn{0%{transform:none}12%{transform:translateX(3px)}70%{transform:translateX(-51px)}83%{transform:translateX(-46.5px)}93%{transform:translateX(-48.6px)}100%{transform:translateX(-48px)}}@keyframes ki-earth-drift{0%{transform:none}16%{transform:translateX(2px)}76%{transform:translateX(-53px)}88%{transform:translateX(-46.5px)}100%{transform:translateX(-48px)}}@keyframes ki-earth-tilt{0%,100%{transform:none}12%{transform:rotate(-5deg) scale(.96)}40%{transform:rotate(4deg) scale(1.03)}62%{transform:rotate(-2deg)}80%{transform:rotate(.6deg)}}@keyframes ki-earth-shd{0%,100%{transform:none}12%{transform:scaleX(.94)}40%{transform:scaleX(1.05)}}@media (prefers-reduced-motion:reduce){.ki-earth *{animation:none!important}}`}</style>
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
      <path d="M9 30a23 23 0 1 0 46 0a23 23 0 1 0 -46 0Z"/>
      </clipPath>
      <radialGradient id={`edge${uid}`} cx=".4" cy=".36" r=".68">
      <stop offset=".55" stopColor="#001040" stopOpacity="0"/>
      <stop offset="1" stopColor="#001040" stopOpacity=".38"/>
      </radialGradient>
      </defs>
      <g className="sh">
      <ellipse cx="33.5" cy="59" rx="18" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="32.8" cy="58.4" rx="9.3" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="ea-gb">
      <path d="M9 30a23 23 0 1 0 46 0a23 23 0 1 0 -46 0Z" fill={`url(#b${uid})`}/>
      <g clipPath={`url(#cp${uid})`}>
      <g className="ea-ct">
      <path d="M14 15C19 11 26 13 27 18C28 22 24 24 23 28C22.5 32 27 34 28 39C29 44 26 49 23 50C21 45 21 40 18 36C15 32 11 29 12 23C12.5 19 12 17 14 15Z" fill={`url(#c${uid})`}/>
      <path d="M14 15C19 11 26 13 27 18C28 22 24 24 23 28C22.5 32 27 34 28 39C29 44 26 49 23 50C21 45 21 40 18 36C15 32 11 29 12 23C12.5 19 12 17 14 15Z" fill={`url(#s${uid})`}/>
      <path d="M14 15C19 11 26 13 27 18C28 22 24 24 23 28C22.5 32 27 34 28 39C29 44 26 49 23 50C21 45 21 40 18 36C15 32 11 29 12 23C12.5 19 12 17 14 15Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M36 13C41 10 50 11 54 15C56 18 53 21 49 21C46 21 46 24 48 27C50 31 47 37 44 40C42 42 40 39 39 35C38 31 34 29 34 24C34 20 33 16 36 13Z" fill={`url(#c${uid})`}/>
      <path d="M36 13C41 10 50 11 54 15C56 18 53 21 49 21C46 21 46 24 48 27C50 31 47 37 44 40C42 42 40 39 39 35C38 31 34 29 34 24C34 20 33 16 36 13Z" fill={`url(#s${uid})`}/>
      <path d="M36 13C41 10 50 11 54 15C56 18 53 21 49 21C46 21 46 24 48 27C50 31 47 37 44 40C42 42 40 39 39 35C38 31 34 29 34 24C34 20 33 16 36 13Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M45 45C48 43.5 52 44.5 52 47C52 49 48 49.5 46 48.5C44.5 47.8 44 46 45 45Z" fill={`url(#c${uid})`}/>
      <path d="M45 45C48 43.5 52 44.5 52 47C52 49 48 49.5 46 48.5C44.5 47.8 44 46 45 45Z" fill={`url(#s${uid})`}/>
      <path d="M45 45C48 43.5 52 44.5 52 47C52 49 48 49.5 46 48.5C44.5 47.8 44 46 45 45Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M62 15C67 11 74 13 75 18C76 22 72 24 71 28C70.5 32 75 34 76 39C77 44 74 49 71 50C69 45 69 40 66 36C63 32 59 29 60 23C60.5 19 60 17 62 15Z" fill={`url(#c${uid})`}/>
      <path d="M62 15C67 11 74 13 75 18C76 22 72 24 71 28C70.5 32 75 34 76 39C77 44 74 49 71 50C69 45 69 40 66 36C63 32 59 29 60 23C60.5 19 60 17 62 15Z" fill={`url(#s${uid})`}/>
      <path d="M62 15C67 11 74 13 75 18C76 22 72 24 71 28C70.5 32 75 34 76 39C77 44 74 49 71 50C69 45 69 40 66 36C63 32 59 29 60 23C60.5 19 60 17 62 15Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M84 13C89 10 98 11 102 15C104 18 101 21 97 21C94 21 94 24 96 27C98 31 95 37 92 40C90 42 88 39 87 35C86 31 82 29 82 24C82 20 81 16 84 13Z" fill={`url(#c${uid})`}/>
      <path d="M84 13C89 10 98 11 102 15C104 18 101 21 97 21C94 21 94 24 96 27C98 31 95 37 92 40C90 42 88 39 87 35C86 31 82 29 82 24C82 20 81 16 84 13Z" fill={`url(#s${uid})`}/>
      <path d="M84 13C89 10 98 11 102 15C104 18 101 21 97 21C94 21 94 24 96 27C98 31 95 37 92 40C90 42 88 39 87 35C86 31 82 29 82 24C82 20 81 16 84 13Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M93 45C96 43.5 100 44.5 100 47C100 49 96 49.5 94 48.5C92.5 47.8 92 46 93 45Z" fill={`url(#c${uid})`}/>
      <path d="M93 45C96 43.5 100 44.5 100 47C100 49 96 49.5 94 48.5C92.5 47.8 92 46 93 45Z" fill={`url(#s${uid})`}/>
      <path d="M93 45C96 43.5 100 44.5 100 47C100 49 96 49.5 94 48.5C92.5 47.8 92 46 93 45Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      </g>
      <path d="M20 6.5a12 4.5 0 1 0 24 0a12 4.5 0 1 0 -24 0Z" fill={`url(#w${uid})`}/>
      <path d="M22 54a10 3.5 0 1 0 20 0a10 3.5 0 1 0 -20 0Z" fill={`url(#w${uid})`}/>
      <g className="ea-cd">
      <path d="M15 25.7L24 25.7A1.7 1.7 0 0 0 24 22.3L15 22.3A1.7 1.7 0 0 0 15 25.7Z" fill={`url(#w${uid})`} opacity=".92"/>
      <path d="M19 28.9L25 28.9A1.4 1.4 0 0 0 25 26.1L19 26.1A1.4 1.4 0 0 0 19 28.9Z" fill={`url(#w${uid})`} opacity=".92"/>
      <path d="M36 42.7L46 42.7A1.7 1.7 0 0 0 46 39.3L36 39.3A1.7 1.7 0 0 0 36 42.7Z" fill={`url(#w${uid})`} opacity=".92"/>
      <path d="M40 14.3L46 14.3A1.3 1.3 0 0 0 46 11.7L40 11.7A1.3 1.3 0 0 0 40 14.3Z" fill={`url(#w${uid})`} opacity=".92"/>
      <path d="M63 25.7L72 25.7A49.7 1.7 48 0 1 24 22.3L63 22.3A49.7 1.7 48 0 1 15 25.7Z" fill={`url(#w${uid})`} opacity=".92"/>
      <path d="M67 28.9L73 28.9A49.4 1.4 48 0 1 25 26.1L67 26.1A49.4 1.4 48 0 1 19 28.9Z" fill={`url(#w${uid})`} opacity=".92"/>
      <path d="M84 42.7L94 42.7A49.7 1.7 48 0 1 46 39.3L84 39.3A49.7 1.7 48 0 1 36 42.7Z" fill={`url(#w${uid})`} opacity=".92"/>
      <path d="M88 14.3L94 14.3A49.3 1.3 48 0 1 46 11.7L88 11.7A49.3 1.3 48 0 1 40 14.3Z" fill={`url(#w${uid})`} opacity=".92"/>
      </g>
      </g>
      <path d="M9 30a23 23 0 1 0 46 0a23 23 0 1 0 -46 0Z" fill={`url(#edge${uid})`}/>
      <path d="M9 30a23 23 0 1 0 46 0a23 23 0 1 0 -46 0Z" fill={`url(#s${uid})`}/>
      <path d="M9 30a23 23 0 1 0 46 0a23 23 0 1 0 -46 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M25.09 13.32A5.5 2.4 -42 1 0 16.91 20.68A5.5 2.4 -42 1 0 25.09 13.32Z" fill="#fff" opacity="0.7"/>
      <path d="M16.8 26A1.3 1.3 0 1 0 14.2 26A1.3 1.3 0 1 0 16.8 26Z" fill="#fff" opacity="0.5"/>
      </g>
    </svg>
  );
}

