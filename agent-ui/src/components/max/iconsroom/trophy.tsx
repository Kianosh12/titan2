import { useId, type SVGProps } from "react";

// trophy — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function TrophyIcon({ size = 32, hue = 78, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-trophy ${className}`}
      style={{ "--h": hue, "--h2": 300, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-trophy{overflow:visible}.ki-trophy *{transform-box:fill-box;transform-origin:center}.ki-trophy [transform]{transform-box:view-box;transform-origin:0 0}.ki-trophy .tp{transform-origin:50% 100%}.ki-trophy .c1,.ki-trophy .c2,.ki-trophy .c3,.ki-trophy .c4,.ki-trophy .s1{opacity:0}.ki-trophy:hover .tp,.ki-trophy.ki-on .tp{animation:ki-trophy-hop 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-trophy:hover .sh,.ki-trophy.ki-on .sh{animation:ki-trophy-shd 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-trophy:hover .c1,.ki-trophy.ki-on .c1{animation:ki-trophy-k1 800ms cubic-bezier(.22,1,.36,1) 320ms;animation-fill-mode:both}.ki-trophy:hover .c2,.ki-trophy.ki-on .c2{animation:ki-trophy-k2 800ms cubic-bezier(.22,1,.36,1) 360ms;animation-fill-mode:both}.ki-trophy:hover .c3,.ki-trophy.ki-on .c3{animation:ki-trophy-k3 800ms cubic-bezier(.22,1,.36,1) 420ms;animation-fill-mode:both}.ki-trophy:hover .c4,.ki-trophy.ki-on .c4{animation:ki-trophy-k4 800ms cubic-bezier(.22,1,.36,1) 400ms;animation-fill-mode:both}.ki-trophy:hover .s1,.ki-trophy.ki-on .s1{animation:ki-trophy-tw 700ms cubic-bezier(.22,1,.36,1) 340ms;animation-fill-mode:both}@keyframes ki-trophy-hop{0%,100%{transform:none}12%{transform:scale(1.08,.9)}32%{transform:translateY(-12px) scale(.95,1.06) rotate(-3deg)}50%{transform:translateY(0) scale(1.1,.9)}62%{transform:translateY(-2.5px) scale(.98,1.02) rotate(1deg)}76%{transform:scale(1.02,.98)}88%{transform:none}}@keyframes ki-trophy-shd{0%,100%{transform:none;opacity:1}12%{transform:scaleX(1.08)}32%{transform:scaleX(.62);opacity:.5}50%{transform:scaleX(1.14);opacity:1}62%{transform:scaleX(.94)}}@keyframes ki-trophy-k1{0%{opacity:0;transform:translate(17px,8px) scale(.3)}25%{opacity:1;transform:translate(2px,-2px) rotate(90deg)}100%{opacity:0;transform:translate(-2px,10px) rotate(260deg)}}@keyframes ki-trophy-k2{0%{opacity:0;transform:translate(-14px,9px) scale(.3)}25%{opacity:1;transform:translate(-1px,-2px) rotate(-90deg)}100%{opacity:0;transform:translate(3px,12px) rotate(-240deg)}}@keyframes ki-trophy-k3{0%{opacity:0;transform:translate(22px,-10px) scale(.3)}25%{opacity:1;transform:translate(2px,-3px) rotate(60deg)}100%{opacity:0;transform:translate(-1px,9px) rotate(200deg)}}@keyframes ki-trophy-k4{0%{opacity:0;transform:translate(-20px,-9px) scale(.3)}25%{opacity:1;transform:translate(-2px,-3px) rotate(-70deg)}100%{opacity:0;transform:translate(2px,10px) rotate(-220deg)}}@keyframes ki-trophy-tw{0%{opacity:0;transform:scale(0) rotate(-45deg)}40%{opacity:1;transform:scale(1.3) rotate(10deg)}100%{opacity:0;transform:scale(.5) rotate(45deg)}}@media (prefers-reduced-motion:reduce){.ki-trophy *{animation:none!important}}`}</style>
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
      <radialGradient id={`q${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "#5b5d66" }}/>
      <stop offset="0.4" style={{ stopColor: "#34363d" }}/>
      <stop offset="0.8" style={{ stopColor: "#1d1e23" }}/>
      <stop offset="1" style={{ stopColor: "#2c2d33" }}/>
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
      <ellipse cx="33.5" cy="59" rx="20" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="32.8" cy="58.4" rx="10.54" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="c1">
      <path d="M14.2 8h0.8a1.2 1.2 0 0 1 1.2 1.2v3.2a1.2 1.2 0 0 1 -1.2 1.2h-0.8a1.2 1.2 0 0 1 -1.2 -1.2v-3.2a1.2 1.2 0 0 1 1.2 -1.2Z" style={{ fill: "oklch(.7 .2 350)" }}/>
      <path d="M14 8h1.2a1 1 0 0 1 1 1v0.52a1 1 0 0 1 -1 1h-1.2a1 1 0 0 1 -1 -1v-0.52a1 1 0 0 1 1 -1Z" fill="#fff" opacity=".35"/>
      </g>
      <g className="c2">
      <path d="M48.2 6h0.8a1.2 1.2 0 0 1 1.2 1.2v3.2a1.2 1.2 0 0 1 -1.2 1.2h-0.8a1.2 1.2 0 0 1 -1.2 -1.2v-3.2a1.2 1.2 0 0 1 1.2 -1.2Z" style={{ fill: "oklch(.7 .2 210)" }}/>
      <path d="M48 6h1.2a1 1 0 0 1 1 1v0.52a1 1 0 0 1 -1 1h-1.2a1 1 0 0 1 -1 -1v-0.52a1 1 0 0 1 1 -1Z" fill="#fff" opacity=".35"/>
      </g>
      <g className="c3">
      <path d="M9.2 24h1.6a1.2 1.2 0 0 1 1.2 1.2v1.6a1.2 1.2 0 0 1 -1.2 1.2h-1.6a1.2 1.2 0 0 1 -1.2 -1.2v-1.6a1.2 1.2 0 0 1 1.2 -1.2Z" style={{ fill: "oklch(.7 .2 150)" }}/>
      <path d="M9 24h2a1 1 0 0 1 1 1v-0.2a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1 -1v0.2a1 1 0 0 1 1 -1Z" fill="#fff" opacity=".35"/>
      </g>
      <g className="c4">
      <path d="M55.2 22h0.8a1.2 1.2 0 0 1 1.2 1.2v3.2a1.2 1.2 0 0 1 -1.2 1.2h-0.8a1.2 1.2 0 0 1 -1.2 -1.2v-3.2a1.2 1.2 0 0 1 1.2 -1.2Z" style={{ fill: "oklch(.7 .2 300)" }}/>
      <path d="M55 22h1.2a1 1 0 0 1 1 1v0.52a1 1 0 0 1 -1 1h-1.2a1 1 0 0 1 -1 -1v-0.52a1 1 0 0 1 1 -1Z" fill="#fff" opacity=".35"/>
      </g>
      <g className="s1">
      <path d="M32 0.1Q32.54 2.96 35.4 3.5Q32.54 4.04 32 6.9Q31.46 4.04 28.6 3.5Q31.46 2.96 32 0.1Z" fill={`url(#c${uid})`}/>
      </g>
      <g className="tp">
      <path d="M16.5 13H11.5a4.6 4.6 0 0 0-.8 9.1l7.8 2.4M47.5 13h5a4.6 4.6 0 0 1 .8 9.1l-7.8 2.4" stroke={`url(#du${uid})`} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M15 9h34v9a17 17 0 0 1-34 0z" fill={`url(#b${uid})`}/>
      <path d="M15 9h34v9a17 17 0 0 1-34 0z" fill={`url(#s${uid})`}/>
      <path d="M15 9h34v9a17 17 0 0 1-34 0z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M15 9a17 3 0 1 0 34 0a17 3 0 1 0 -34 0z" fill={`url(#du${uid})`}/>
      <path d="M15 9a17 3 0 0 0 34 0" stroke="#fff" strokeOpacity=".7" strokeWidth=".8"/>
      <path d="M32 15L33.53 18.9L37.71 19.15L34.47 21.8L35.53 25.85L32 23.6L28.47 25.85L29.53 21.8L26.29 19.15L30.47 18.9Z" fill="#fff" opacity=".85" stroke="#fff" strokeOpacity=".85" strokeWidth="1.2" strokeLinejoin="round"/>
      <path d="M29 34h6l1.6 9h-9.2z" fill={`url(#d${uid})`}/>
      <path d="M29 34h6l1.6 9h-9.2z" fill={`url(#s${uid})`}/>
      <path d="M29 34h6l1.6 9h-9.2z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M25.2 42h13.6a2.2 2.2 0 0 1 2.2 2.2v0.1a2.2 2.2 0 0 1 -2.2 2.2h-13.6a2.2 2.2 0 0 1 -2.2 -2.2v-0.1a2.2 2.2 0 0 1 2.2 -2.2Z" fill={`url(#b${uid})`}/>
      <path d="M25.2 42h13.6a2.2 2.2 0 0 1 2.2 2.2v0.1a2.2 2.2 0 0 1 -2.2 2.2h-13.6a2.2 2.2 0 0 1 -2.2 -2.2v-0.1a2.2 2.2 0 0 1 2.2 -2.2Z" fill={`url(#s${uid})`}/>
      <path d="M25.2 42h13.6a2.2 2.2 0 0 1 2.2 2.2v0.1a2.2 2.2 0 0 1 -2.2 2.2h-13.6a2.2 2.2 0 0 1 -2.2 -2.2v-0.1a2.2 2.2 0 0 1 2.2 -2.2Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M20 46h24a3 3 0 0 1 3 3v4.5a3 3 0 0 1 -3 3h-24a3 3 0 0 1 -3 -3v-4.5a3 3 0 0 1 3 -3Z" fill={`url(#q${uid})`}/>
      <path d="M20 46h24a3 3 0 0 1 3 3v4.5a3 3 0 0 1 -3 3h-24a3 3 0 0 1 -3 -3v-4.5a3 3 0 0 1 3 -3Z" fill={`url(#s${uid})`}/>
      <path d="M20 46h24a3 3 0 0 1 3 3v4.5a3 3 0 0 1 -3 3h-24a3 3 0 0 1 -3 -3v-4.5a3 3 0 0 1 3 -3Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M26.3 49h11.4a1.3 1.3 0 0 1 1.3 1.3v2a1.3 1.3 0 0 1 -1.3 1.3h-11.4a1.3 1.3 0 0 1 -1.3 -1.3v-2a1.3 1.3 0 0 1 1.3 -1.3Z" fill={`url(#b${uid})`}/>
      <path d="M26.3 49h11.4a1.3 1.3 0 0 1 1.3 1.3v2a1.3 1.3 0 0 1 -1.3 1.3h-11.4a1.3 1.3 0 0 1 -1.3 -1.3v-2a1.3 1.3 0 0 1 1.3 -1.3Z" fill={`url(#s${uid})`}/>
      <path d="M26.3 49h11.4a1.3 1.3 0 0 1 1.3 1.3v2a1.3 1.3 0 0 1 -1.3 1.3h-11.4a1.3 1.3 0 0 1 -1.3 -1.3v-2a1.3 1.3 0 0 1 1.3 -1.3Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M21.98 16.26A1.5 5 10 1 0 19.02 15.74A1.5 5 10 1 0 21.98 16.26Z" fill="#fff" opacity="0.75"/>
      <path d="M22 47.8A3 0.7 0 1 0 16 47.8A3 0.7 0 1 0 22 47.8Z" fill="#fff" opacity="0.5"/>
      </g>
    </svg>
  );
}

