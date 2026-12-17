import { Braces, Cloud, GitBranch, Globe, Plug, PlugZap, Send, Server, Terminal } from "lucide-react";

/**
 * Outline mark for a connector. Only brands whose real outline mark exists in
 * the icon set get one; everything else falls back to the generic plug — no
 * invented brand glyphs.
 */
export function connectorIcon(id: string, size = 20) {
  const props = { size, strokeWidth: 1.6 } as const;
  if (id.includes("github")) return <GitBranch {...props} />;
  if (id.includes("cloudflare")) return <Cloud {...props} />;
  if (id.includes("telegram") || id.includes("telebothost")) return <Send {...props} />;
  if (id.includes("ssh")) return <Terminal {...props} />;
  if (id.includes("vercel") || id.includes("render")) return <Server {...props} />;
  if (id.includes("http") || id.includes("openapi")) return <Globe {...props} />;
  if (id.includes("mcp") || id.includes("cli") || id.includes("sdk")) return <Braces {...props} />;
  if (id.includes("telebot")) return <PlugZap {...props} />;
  return <Plug {...props} />;
}
