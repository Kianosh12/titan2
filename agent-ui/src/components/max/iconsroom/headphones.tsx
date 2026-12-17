import { useId, type SVGProps } from "react";

// headphones — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function HeadphonesIcon({ size = 32, hue = 185, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-headphones ${className}`}
      style={{ "--h": hue, "--h2": hue, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-headphones{overflow:visible}.ki-headphones *{transform-box:fill-box;transform-origin:center}.ki-headphones [transform]{transform-box:view-box;transform-origin:0 0}.ki-headphones .hp{transform-origin:50% 100%}.ki-headphones .cl{transform-origin:100% 50%}.ki-headphones .cr{transform-origin:0% 50%}.ki-headphones .w1,.ki-headphones .w2{opacity:0}.ki-headphones .w1{transform-origin:100% 50%}.ki-headphones .w2{transform-origin:0% 50%}.ki-headphones:hover .hp,.ki-headphones.ki-on .hp{animation:ki-headphones-hp 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-headphones:hover .cl,.ki-headphones.ki-on .cl{animation:ki-headphones-cup 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-headphones:hover .cr,.ki-headphones.ki-on .cr{animation:ki-headphones-cup 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-headphones:hover .w1,.ki-headphones.ki-on .w1{animation:ki-headphones-wl 550ms cubic-bezier(.22,1,.36,1) 440ms;animation-fill-mode:both}.ki-headphones:hover .w2,.ki-headphones.ki-on .w2{animation:ki-headphones-wr 550ms cubic-bezier(.22,1,.36,1) 440ms;animation-fill-mode:both}.ki-headphones:hover .sh,.ki-headphones.ki-on .sh{animation:ki-headphones-shd 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}@keyframes ki-headphones-hp{0%,100%{transform:none}10%{transform:scale(1.05,.93)}24%{transform:translateY(-6px) scale(.96,1.05)}38%{transform:scale(1.07,.92)}50%{transform:translateY(-3.5px) scale(.98,1.03)}62%{transform:scale(1.05,.95)}76%{transform:translateY(-1px)}88%{transform:scale(1.01,.99)}}@keyframes ki-headphones-cup{0%,30%,100%{transform:none}38%{transform:scale(1.08)}46%{transform:scale(.98)}62%{transform:scale(1.05)}70%{transform:none}}@keyframes ki-headphones-wl{0%{opacity:0;transform:scale(.6)}20%{opacity:1}100%{opacity:0;transform:translateX(-3px) scale(1.15)}}@keyframes ki-headphones-wr{0%{opacity:0;transform:scale(.6)}20%{opacity:1}100%{opacity:0;transform:translateX(3px) scale(1.15)}}@keyframes ki-headphones-shd{0%,100%{transform:none}10%{transform:scaleX(1.06)}24%{transform:scaleX(.8);opacity:.7}38%{transform:scaleX(1.1);opacity:1}50%{transform:scaleX(.9)}62%{transform:scaleX(1.05)}}@media (prefers-reduced-motion:reduce){.ki-headphones *{animation:none!important}}`}</style>
      <defs>
      <radialGradient id={`b${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "oklch(0.97 0.063 var(--h))" }}/>
      <stop offset="0.32" style={{ stopColor: "oklch(0.84 0.144 var(--h))" }}/>
      <stop offset="0.72" style={{ stopColor: "oklch(0.64 0.18 var(--h))" }}/>
      <stop offset="0.9" style={{ stopColor: "oklch(0.55 0.17099999999999999 var(--h))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(0.64 0.153 var(--h))" }}/>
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
      <ellipse cx="33.5" cy="59" rx="22" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="32.8" cy="58.4" rx="11.78" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="w1">
      <path d="M5.5 37.5q-3 5.5 0 11" stroke={`url(#b${uid})`} strokeWidth="2.4" strokeLinecap="round"/>
      <path d="M2 34.5q-4 8.5 0 17" stroke={`url(#b${uid})`} strokeWidth="2" strokeLinecap="round" opacity=".6"/>
      </g>
      <g className="w2">
      <path d="M58.5 37.5q3 5.5 0 11" stroke={`url(#b${uid})`} strokeWidth="2.4" strokeLinecap="round"/>
      <path d="M62 34.5q4 8.5 0 17" stroke={`url(#b${uid})`} strokeWidth="2" strokeLinecap="round" opacity=".6"/>
      </g>
      <g className="hp">
      <path d="M14 33V28a18 18 0 0 1 36 0v5" stroke={`url(#q${uid})`} strokeWidth="6" strokeLinecap="round"/>
      <path d="M15.6 24.5a16.4 16.4 0 0 1 10-11.6" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" opacity=".55"/>
      <path d="M14 25.5h0a2.4 2.4 0 0 1 2.4 2.4v4.2a2.4 2.4 0 0 1 -2.4 2.4h0a2.4 2.4 0 0 1 -2.4 -2.4v-4.2a2.4 2.4 0 0 1 2.4 -2.4Z" fill={`url(#m${uid})`}/>
      <path d="M14 25.5h0a2.4 2.4 0 0 1 2.4 2.4v4.2a2.4 2.4 0 0 1 -2.4 2.4h0a2.4 2.4 0 0 1 -2.4 -2.4v-4.2a2.4 2.4 0 0 1 2.4 -2.4Z" fill={`url(#s${uid})`}/>
      <path d="M14 25.5h0a2.4 2.4 0 0 1 2.4 2.4v4.2a2.4 2.4 0 0 1 -2.4 2.4h0a2.4 2.4 0 0 1 -2.4 -2.4v-4.2a2.4 2.4 0 0 1 2.4 -2.4Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M50 25.5h0a2.4 2.4 0 0 1 2.4 2.4v4.2a2.4 2.4 0 0 1 -2.4 2.4h0a2.4 2.4 0 0 1 -2.4 -2.4v-4.2a2.4 2.4 0 0 1 2.4 -2.4Z" fill={`url(#m${uid})`}/>
      <path d="M50 25.5h0a2.4 2.4 0 0 1 2.4 2.4v4.2a2.4 2.4 0 0 1 -2.4 2.4h0a2.4 2.4 0 0 1 -2.4 -2.4v-4.2a2.4 2.4 0 0 1 2.4 -2.4Z" fill={`url(#s${uid})`}/>
      <path d="M50 25.5h0a2.4 2.4 0 0 1 2.4 2.4v4.2a2.4 2.4 0 0 1 -2.4 2.4h0a2.4 2.4 0 0 1 -2.4 -2.4v-4.2a2.4 2.4 0 0 1 2.4 -2.4Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <g className="cl">
      <path d="M20.5 33h0a3.5 3.5 0 0 1 3.5 3.5v12a3.5 3.5 0 0 1 -3.5 3.5h0a3.5 3.5 0 0 1 -3.5 -3.5v-12a3.5 3.5 0 0 1 3.5 -3.5Z" fill={`url(#q${uid})`}/>
      <path d="M20.5 33h0a3.5 3.5 0 0 1 3.5 3.5v12a3.5 3.5 0 0 1 -3.5 3.5h0a3.5 3.5 0 0 1 -3.5 -3.5v-12a3.5 3.5 0 0 1 3.5 -3.5Z" fill={`url(#s${uid})`}/>
      <path d="M20.5 33h0a3.5 3.5 0 0 1 3.5 3.5v12a3.5 3.5 0 0 1 -3.5 3.5h0a3.5 3.5 0 0 1 -3.5 -3.5v-12a3.5 3.5 0 0 1 3.5 -3.5Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M13.5 31h0a6.5 6.5 0 0 1 6.5 6.5v10a6.5 6.5 0 0 1 -6.5 6.5h0a6.5 6.5 0 0 1 -6.5 -6.5v-10a6.5 6.5 0 0 1 6.5 -6.5Z" fill={`url(#b${uid})`}/>
      <path d="M13.5 31h0a6.5 6.5 0 0 1 6.5 6.5v10a6.5 6.5 0 0 1 -6.5 6.5h0a6.5 6.5 0 0 1 -6.5 -6.5v-10a6.5 6.5 0 0 1 6.5 -6.5Z" fill={`url(#s${uid})`}/>
      <path d="M13.5 31h0a6.5 6.5 0 0 1 6.5 6.5v10a6.5 6.5 0 0 1 -6.5 6.5h0a6.5 6.5 0 0 1 -6.5 -6.5v-10a6.5 6.5 0 0 1 6.5 -6.5Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M11.9 37A1.3 4 0 1 0 9.3 37A1.3 4 0 1 0 11.9 37Z" fill="#fff" opacity="0.75"/>
      <path d="M10.5 42.5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z" fill={`url(#mr${uid})`}/>
      <path d="M10.5 42.5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z" fill={`url(#s${uid})`}/>
      <path d="M10.5 42.5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      </g>
      <g className="cr">
      <path d="M43.5 33h0a3.5 3.5 0 0 1 3.5 3.5v12a3.5 3.5 0 0 1 -3.5 3.5h0a3.5 3.5 0 0 1 -3.5 -3.5v-12a3.5 3.5 0 0 1 3.5 -3.5Z" fill={`url(#q${uid})`}/>
      <path d="M43.5 33h0a3.5 3.5 0 0 1 3.5 3.5v12a3.5 3.5 0 0 1 -3.5 3.5h0a3.5 3.5 0 0 1 -3.5 -3.5v-12a3.5 3.5 0 0 1 3.5 -3.5Z" fill={`url(#s${uid})`}/>
      <path d="M43.5 33h0a3.5 3.5 0 0 1 3.5 3.5v12a3.5 3.5 0 0 1 -3.5 3.5h0a3.5 3.5 0 0 1 -3.5 -3.5v-12a3.5 3.5 0 0 1 3.5 -3.5Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M50.5 31h0a6.5 6.5 0 0 1 6.5 6.5v10a6.5 6.5 0 0 1 -6.5 6.5h0a6.5 6.5 0 0 1 -6.5 -6.5v-10a6.5 6.5 0 0 1 6.5 -6.5Z" fill={`url(#b${uid})`}/>
      <path d="M50.5 31h0a6.5 6.5 0 0 1 6.5 6.5v10a6.5 6.5 0 0 1 -6.5 6.5h0a6.5 6.5 0 0 1 -6.5 -6.5v-10a6.5 6.5 0 0 1 6.5 -6.5Z" fill={`url(#s${uid})`}/>
      <path d="M50.5 31h0a6.5 6.5 0 0 1 6.5 6.5v10a6.5 6.5 0 0 1 -6.5 6.5h0a6.5 6.5 0 0 1 -6.5 -6.5v-10a6.5 6.5 0 0 1 6.5 -6.5Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M48.9 37A1.3 4 0 1 0 46.3 37A1.3 4 0 1 0 48.9 37Z" fill="#fff" opacity="0.6"/>
      <path d="M47.5 42.5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z" fill={`url(#mr${uid})`}/>
      <path d="M47.5 42.5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z" fill={`url(#s${uid})`}/>
      <path d="M47.5 42.5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      </g>
      </g>
    </svg>
  );
}

