import { useId, type SVGProps } from "react";

// chat — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function ChatIcon({ size = 32, hue = 290, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-chat ${className}`}
      style={{ "--h": hue, "--h2": hue, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-chat{overflow:visible}.ki-chat *{transform-box:fill-box;transform-origin:center}.ki-chat [transform]{transform-box:view-box;transform-origin:0 0}.ki-chat .bb{transform-origin:20% 100%}.ki-chat:hover .bb,.ki-chat.ki-on .bb{animation:ki-chat-bb 1200ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-chat:hover .t1,.ki-chat.ki-on .t1{animation:ki-chat-hop 500ms cubic-bezier(.45,0,.25,1) 250ms;animation-fill-mode:both}.ki-chat:hover .t2,.ki-chat.ki-on .t2{animation:ki-chat-hop 500ms cubic-bezier(.45,0,.25,1) 370ms;animation-fill-mode:both}.ki-chat:hover .t3,.ki-chat.ki-on .t3{animation:ki-chat-hop 500ms cubic-bezier(.45,0,.25,1) 490ms;animation-fill-mode:both}@keyframes ki-chat-bb{0%,100%{transform:none}10%{transform:scale(.9,.94)}28%{transform:scale(1.07)}44%{transform:scale(.98)}60%{transform:none}}@keyframes ki-chat-hop{0%,100%{transform:none}35%{transform:translateY(-6px) scale(.9,1.1)}60%{transform:translateY(0) scale(1.15,.88)}80%{transform:scale(.98,1.02)}}@media (prefers-reduced-motion:reduce){.ki-chat *{animation:none!important}}`}</style>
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
      <ellipse cx="31.5" cy="59" rx="21" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="30.8" cy="58.4" rx="11.16" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="bb">
      <path d="M15 9h34a9 9 0 0 1 9 9v19a9 9 0 0 1-9 9H29.5l-10 8.4c-1.3 1.1-3.3.2-3.3-1.5V46H15a9 9 0 0 1-9-9V18a9 9 0 0 1 9-9z" fill={`url(#b${uid})`}/>
      <path d="M15 9h34a9 9 0 0 1 9 9v19a9 9 0 0 1-9 9H29.5l-10 8.4c-1.3 1.1-3.3.2-3.3-1.5V46H15a9 9 0 0 1-9-9V18a9 9 0 0 1 9-9z" fill={`url(#s${uid})`}/>
      <path d="M15 9h34a9 9 0 0 1 9 9v19a9 9 0 0 1-9 9H29.5l-10 8.4c-1.3 1.1-3.3.2-3.3-1.5V46H15a9 9 0 0 1-9-9V18a9 9 0 0 1 9-9z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      <path d="M17.46 15A4 1.6 -30 1 0 10.54 19A4 1.6 -30 1 0 17.46 15Z" fill="#fff" opacity="0.8"/>
      <g className="t1">
      <path d="M18.2 27.5a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0Z" fill={`url(#w${uid})`}/>
      <path d="M18.2 27.5a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0Z" fill={`url(#s${uid})`}/>
      <path d="M18.2 27.5a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      </g>
      <g className="t2">
      <path d="M28.2 27.5a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0Z" fill={`url(#w${uid})`}/>
      <path d="M28.2 27.5a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0Z" fill={`url(#s${uid})`}/>
      <path d="M28.2 27.5a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      </g>
      <g className="t3">
      <path d="M38.2 27.5a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0Z" fill={`url(#w${uid})`}/>
      <path d="M38.2 27.5a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0Z" fill={`url(#s${uid})`}/>
      <path d="M38.2 27.5a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0Z" stroke={`url(#r${uid})`} strokeWidth="1"/>
      </g>
      </g>
    </svg>
  );
}

