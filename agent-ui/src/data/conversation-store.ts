import type { Conversation } from "./mock";

/**
 * Chat history store — conversations survive a refresh through localStorage.
 * Only references are stored (file paths, image attachment references with a
 * signed URL); image bytes and base64 never enter history. A streaming reply is
 * dropped on save so a reload never resumes a half-written message.
 */
const KEY = "freellmapi.agent-ui.conversations.v1";

export function loadConversations(): Conversation[] | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const valid = parsed.filter(
      (c): c is Conversation =>
        Boolean(c) && typeof c === "object" && typeof (c as Conversation).id === "string" && Array.isArray((c as Conversation).messages),
    );
    return valid.length ? valid : null;
  } catch {
    return null;
  }
}

export function saveConversations(conversations: Conversation[]): void {
  try {
    const safe = conversations.map((c) => ({ ...c, messages: c.messages.filter((m) => m.status !== "streaming") }));
    localStorage.setItem(KEY, JSON.stringify(safe));
  } catch {
    // Storage full or blocked: history stays in memory, nothing else breaks.
  }
}
