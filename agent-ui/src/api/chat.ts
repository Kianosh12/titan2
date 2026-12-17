import { ORCHESTRATOR_URL, UNIFIED_API_KEY } from "../data/mock";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatResult {
  content: string;
  model: string;
}

/** POST /v1/chat/completions against the real worker model pool. */
export async function sendChat(
  messages: ChatMessage[],
  model: string | null,
  signal: AbortSignal,
): Promise<ChatResult> {
  let res: Response;
  try {
    res = await fetch(`${ORCHESTRATOR_URL}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(UNIFIED_API_KEY ? { authorization: `Bearer ${UNIFIED_API_KEY}` } : {}),
      },
      body: JSON.stringify({
        ...(model ? { model } : { model: "auto" }),
        max_tokens: 1024,
        messages,
      }),
      signal,
    });
  } catch (err) {
    throw new Error(
      err instanceof Error && err.name === "AbortError"
        ? "درخواست لغو شد."
        : `اتصال به Backend چت برقرار نشد (${ORCHESTRATOR_URL || "same-origin"}).`,
    );
  }
  const json = (await res.json().catch(() => ({}))) as {
    choices?: { message?: { content?: string }; model?: string }[];
    model?: string;
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(json.error?.message ?? `پاسخ Backend ناموفق بود (HTTP ${res.status}).`);
  }
  const content = json.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error("مدل پاسخی برنگرداند.");
  return { content, model: json.model ?? json.choices?.[0]?.model ?? String(model ?? "auto") };
}
