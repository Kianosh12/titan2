import { useId, type SVGProps } from "react";

// star — IconsRoom v2 (MIT). Plays on hover; add the class "ki-on" to play it from code.
// `hue` recolours the glass (0–360).
export function StarIcon({ size = 32, hue = 70, className = "", style, ...props }: SVGProps<SVGSVGElement> & { size?: number; hue?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`ki-star ${className}`}
      style={{ "--h": hue, "--h2": 55, ...style } as React.CSSProperties}
      aria-hidden="true"
      {...props}
    >
      <style>{`.ki-star{overflow:visible}.ki-star *{transform-box:fill-box;transform-origin:center}.ki-star [transform]{transform-box:view-box;transform-origin:0 0}.ki-star .sp1,.ki-star .sp2,.ki-star .sp3{opacity:0}.ki-star:hover .st,.ki-star.ki-on .st{animation:ki-star-twirl 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-star:hover .sh,.ki-star.ki-on .sh{animation:ki-star-shd 1100ms cubic-bezier(.45,0,.25,1);animation-fill-mode:both}.ki-star:hover .sp1,.ki-star.ki-on .sp1{animation:ki-star-tw 700ms cubic-bezier(.22,1,.36,1) 350ms;animation-fill-mode:both}.ki-star:hover .sp2,.ki-star.ki-on .sp2{animation:ki-star-tw 700ms cubic-bezier(.22,1,.36,1) 450ms;animation-fill-mode:both}.ki-star:hover .sp3,.ki-star.ki-on .sp3{animation:ki-star-tw 700ms cubic-bezier(.22,1,.36,1) 550ms;animation-fill-mode:both}@keyframes ki-star-twirl{0%{transform:none}14%{transform:rotate(-14deg) scale(.86)}52%{transform:rotate(84deg) scale(1.14)}70%{transform:rotate(68deg) scale(.97)}86%{transform:rotate(73deg) scale(1.01)}100%{transform:rotate(72deg)}}@keyframes ki-star-shd{0%,100%{transform:none}14%{transform:scaleX(.9)}52%{transform:scaleX(1.12)}}@keyframes ki-star-tw{0%{opacity:0;transform:scale(0) rotate(-45deg)}40%{opacity:1;transform:scale(1.3) rotate(10deg)}100%{opacity:0;transform:scale(.6) rotate(45deg)}}@media (prefers-reduced-motion:reduce){.ki-star *{animation:none!important}}`}</style>
      <defs>
      <radialGradient id={`c${uid}`} cx=".42" cy=".36" r=".8" fx="0.3" fy="0.2">
      <stop offset="0" style={{ stopColor: "oklch(0.98 0.0595 var(--h2))" }}/>
      <stop offset="0.32" style={{ stopColor: "oklch(0.87 0.136 var(--h2))" }}/>
      <stop offset="0.72" style={{ stopColor: "oklch(0.68 0.17 var(--h2))" }}/>
      <stop offset="0.9" style={{ stopColor: "oklch(0.6 0.1615 var(--h2))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(0.68 0.14450000000000002 var(--h2))" }}/>
      </radialGradient>
      <linearGradient id={`bu${uid}`} gradientUnits="userSpaceOnUse" x1="14" y1="6" x2="50" y2="58">
      <stop offset="0" style={{ stopColor: "oklch(.95 .08 var(--h))" }}/>
      <stop offset=".5" style={{ stopColor: "oklch(.8 .16 var(--h))" }}/>
      <stop offset="1" style={{ stopColor: "oklch(.58 .18 var(--h))" }}/>
      </linearGradient>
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
      <ellipse cx="33.5" cy="59" rx="18" ry="4" fill={`url(#sh${uid})`}/>
      <ellipse cx="32.8" cy="58.4" rx="9.3" ry="1.9" fill={`url(#sk${uid})`}/>
      </g>
      <g className="sp1">
      <path d="M53 7.5Q53.72 11.28 57.5 12Q53.72 12.72 53 16.5Q52.28 12.72 48.5 12Q52.28 11.28 53 7.5Z" fill={`url(#c${uid})`}/>
      </g>
      <g className="sp2">
      <path d="M10 14.5Q10.56 17.44 13.5 18Q10.56 18.56 10 21.5Q9.44 18.56 6.5 18Q9.44 17.44 10 14.5Z" fill={`url(#c${uid})`}/>
      </g>
      <g className="sp3">
      <path d="M52 43Q52.48 45.52 55 46Q52.48 46.48 52 49Q51.52 46.48 49 46Q51.52 45.52 52 43Z" fill={`url(#c${uid})`}/>
      </g>
      <g className="st">
      <path d="M32 7L38.47 23.1L55.78 24.27L42.46 35.4L46.69 52.23L32 43L17.31 52.23L21.54 35.4L8.22 24.27L25.53 23.1Z" stroke={`url(#du${uid})`} strokeWidth="4.5" strokeLinejoin="round" fill={`url(#du${uid})`}/>
      <path d="M32 32L32 7L38.47 23.1Z" fill={`url(#du${uid})`}/>
      <path d="M32 32L38.47 23.1L55.78 24.27Z" fill={`url(#bu${uid})`}/>
      <path d="M32 32L55.78 24.27L42.46 35.4Z" fill={`url(#du${uid})`}/>
      <path d="M32 32L42.46 35.4L46.69 52.23Z" fill={`url(#bu${uid})`}/>
      <path d="M32 32L46.69 52.23L32 43Z" fill={`url(#du${uid})`}/>
      <path d="M32 32L32 43L17.31 52.23Z" fill={`url(#bu${uid})`}/>
      <path d="M32 32L17.31 52.23L21.54 35.4Z" fill={`url(#du${uid})`}/>
      <path d="M32 32L21.54 35.4L8.22 24.27Z" fill={`url(#bu${uid})`}/>
      <path d="M32 32L8.22 24.27L25.53 23.1Z" fill={`url(#du${uid})`}/>
      <path d="M32 32L25.53 23.1L32 7Z" fill={`url(#bu${uid})`}/>
      <path d="M32 7L38.47 23.1L55.78 24.27L42.46 35.4L46.69 52.23L32 43L17.31 52.23L21.54 35.4L8.22 24.27L25.53 23.1Z" fill={`url(#s${uid})`} opacity=".7"/>
      <path d="M32 7L38.47 23.1L55.78 24.27L42.46 35.4L46.69 52.23L32 43L17.31 52.23L21.54 35.4L8.22 24.27L25.53 23.1Z" stroke={`url(#r${uid})`} strokeWidth="1" strokeLinejoin="round"/>
      </g>
    </svg>
  );
}

