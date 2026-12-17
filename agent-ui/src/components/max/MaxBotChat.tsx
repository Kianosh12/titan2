import { useEffect, useRef, useState } from "react";
import { ArrowUp, ChevronLeft, Mic, Moon, Plus, Sun } from "lucide-react";
import { BotMark, type Bot } from "./BotMark";
import { BotSettingsScreen } from "./BotSettingsScreen";
import {
  botClient,
  failureMessageOf,
  newRequestId,
  type ConversationMessageDto,
} from "../../lib/bots/botClient";
import type { BotWithId } from "../../lib/bots/screenBot";
import "./max-bot-chat.css";

/**
 * The conversation screen a bot opens into: the mockup's page copied as-is —
 * floating glass header with the bot's own mark, grey bot bubbles, black user
 * bubbles and a composer. Messages and executions come from the Nora backend.
 */

type ChatItem = {
  id: string;
  kind: "bot" | "user" | "error" | "activity";
  text: string;
};

/** Real Nora execution-event kinds rendered as activity rows in the timeline. */
const ACTIVITY_LABELS: Record<string, string> = {
  "execution.started": "اجرا شروع شد",
  "execution.completed": "اجرا کامل شد",
  "execution.failed": "اجرا ناموفق بود",
  "execution.cancelled": "اجرا لغو شد",
  "planning.started": "برنامه‌ریزی شروع شد",
  "planning.completed": "برنامه‌ریزی کامل شد",
  "planning.checkpoint": "نقطه بازبینی برنامه",
  "agent.delegation": "واگذاری به ایجنت",
  "tool.invocation.started": "اجرای ابزار شروع شد",
  "tool.invocation.completed": "اجرای ابزار کامل شد",
  "tool.invocation.failed": "اجرای ابزار ناموفق بود",
  "factory.design": "طراحی تیم",
  "factory.validation": "اعتبارسنجی Factory",
  "factory.apply": "اعمال Factory",
  "memory.recorded": "ثبت حافظه",
  "skill.recorded": "ثبت مهارت",
  "recovery.resume": "ادامه اجرا پس از بازیابی",
};

function activityTextOf(event: Record<string, unknown>): string | null {
  const type = typeof event["eventType"] === "string" ? event["eventType"] : typeof event["type"] === "string" ? event["type"] : null;
  if (type === null) return null;
  const label = ACTIVITY_LABELS[type];
  if (label === undefined) return null;
  const summary = typeof event["summary"] === "string" ? event["summary"] : "";
  return summary.length > 0 ? `${label}: ${summary}` : label;
}

function mapMessage(message: ConversationMessageDto): ChatItem {
  return {
    id: message.id,
    kind: message.role === "user" ? "user" : "bot",
    text: message.content,
  };
}

function mapMessages(messages: readonly ConversationMessageDto[]): ChatItem[] {
  return [...messages].sort((a, b) => a.sequence - b.sequence).map(mapMessage);
}

function appendUnique(items: ChatItem[], next: ChatItem): ChatItem[] {
  if (items.some((item) => item.id === next.id)) return items;
  return [...items, next];
}

/** Prompt shapes the Factory path handles ("یک تیم بساز…", "build a team…"). */
const FACTORY_PROMPT = /\b(یک تیم بساز|تیم بساز|ساخت تیم|build (me )?a team|create (a )?team)\b/i;

function isFactoryPrompt(text: string): boolean {
  return FACTORY_PROMPT.test(text);
}

export function MaxBotChat({
  bot,
  bots,
  onBack,
  dark,
  onToggleTheme,
}: {
  bot: Bot;
  bots: Bot[];
  onBack: () => void;
  dark: boolean;
  onToggleTheme: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [items, setItems] = useState<ChatItem[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const sendingRef = useRef(false);
  const pendingRetryRef = useRef<{ text: string; requestId: string } | null>(null);

  // The bot id is the stable key — never the display name. The latest
  // server-persisted conversation and its messages are loaded on open.
  const botId = (bot as Partial<BotWithId>).botId ?? null;
  useEffect(() => {
    if (botId === null) {
      setItems([]);
      setConversationId(null);
      return;
    }
    let cancelled = false;
    setItems([]);
    setConversationId(null);
    pendingRetryRef.current = null;
    botClient()
      .openConversation(botId)
      .then(async (conversation) => {
        if (cancelled) return;
        setConversationId(conversation.id);
        const messages = await botClient().listMessages(conversation.id);
        if (cancelled) return;
        // Activity stream merged into the same timeline: real persisted
        // execution events from the Nora event store, newest last.
        const activities: ChatItem[] = [];
        try {
          const events = await botClient().listEvents({ limit: 100, botId });
          for (const event of events) {
            const text = activityTextOf(event);
            if (text !== null && event["eventId"] !== undefined) {
              activities.push({ id: `activity_${String(event["eventId"])}`, kind: "activity", text });
            }
          }
        } catch {
          // Event stream is supplementary; chat history still loads.
        }
        if (!cancelled) setItems([...activities, ...mapMessages(messages)]);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        setItems([{ id: `load_error_${Date.now()}`, kind: "error", text: `خطا: ${message}` }]);
      });
    return () => {
      cancelled = true;
    };
  }, [botId]);

  const mentionQuery = /(^|\s)@([^\s@]*)$/.exec(draft)?.[2] ?? null;

  /** Runs the real Agent Factory pipeline and reports the outcome in this chat. */
  const runFactoryRequest = async (prompt: string, requestId: string) => {
    const client = botClient();
    const snapshot = (await client.createFactoryRequest({ prompt, idempotencyKey: requestId })) as {
      execution?: { factoryExecutionId?: string; status?: string };
      replayed?: boolean;
    };
    const factoryExecutionId = snapshot.execution?.factoryExecutionId;
    setItems((current) =>
      appendUnique(current, {
        id: `factory_created_${factoryExecutionId ?? requestId}`,
        kind: "activity",
        text: snapshot.replayed === true ? "Factory: درخواست تکراری — نتیجه قبلی بازیابی شد" : "Factory: تحلیل نیازمندی و طراحی تیم انجام شد",
      }),
    );
    if (typeof factoryExecutionId !== "string" || factoryExecutionId.length === 0) {
      throw new Error("factory execution id missing from Nora response");
    }
    const validated = (await client.validateFactoryExecution(factoryExecutionId)) as { valid?: boolean };
    setItems((current) =>
      appendUnique(current, {
        id: `factory_validated_${factoryExecutionId}`,
        kind: "activity",
        text: validated.valid === false ? "Factory: اعتبارسنجی ناموفق" : "Factory: اعتبارسنجی موفق",
      }),
    );
    if (validated.valid === false) {
      setItems((current) =>
        appendUnique(current, { id: `factory_failed_${factoryExecutionId}`, kind: "error", text: "خطا: Factory اعتبارسنجی را رد کرد" }),
      );
      return;
    }
    const applied = (await client.applyFactoryExecution(factoryExecutionId)) as { applied?: boolean; createdBotIds?: readonly string[] };
    const created = Array.isArray(applied.createdBotIds) ? applied.createdBotIds.length : 0;
    setItems((current) =>
      appendUnique(current, {
        id: `factory_applied_${factoryExecutionId}`,
        kind: "activity",
        text: applied.applied === false ? "Factory: اعمال انجام نشد" : `Factory: اعمال شد — ${created} بات ساخته/به‌روزرسانی شد`,
      }),
    );
  };

  const mentionList =
    mentionQuery === null || mentionDismissed
      ? []
      : bots.filter((candidate) => candidate.name.toLowerCase().includes(mentionQuery.toLowerCase()));

  const pickMention = (name: string) => {
    setDraft((current) => current.replace(/(^|\s)@([^\s@]*)$/, (_match, lead: string) => `${lead}@${name} `));
    setMentionDismissed(true);
    inputRef.current?.focus();
  };

  const send = async (text: string) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setDraft("");
    setMentionDismissed(false);

    const retry = pendingRetryRef.current;
    const requestId = retry !== null && retry.text === text ? retry.requestId : newRequestId();
    pendingRetryRef.current = { text, requestId };

    const localId = `local_${requestId}`;
    setItems((current) => appendUnique(current, { id: localId, kind: "user", text }));

    if (botId === null) {
      pendingRetryRef.current = null;
      sendingRef.current = false;
      setSending(false);
      return;
    }

    try {
      if (isFactoryPrompt(text)) {
        await runFactoryRequest(text, requestId);
        pendingRetryRef.current = null;
        return;
      }
      let activeConversationId = conversationId;
      if (activeConversationId === null) {
        const conversation = await botClient().openConversation(botId);
        activeConversationId = conversation.id;
        setConversationId(activeConversationId);
      }
      const submitted = await botClient().submitMessage({
        botId,
        conversationId: activeConversationId,
        message: text,
        requestId,
      });
      setConversationId(submitted.conversationId);
      setItems((current) => {
        const kept = current.filter((item) => item.id !== localId);
        return appendUnique(kept, mapMessage(submitted.userMessage));
      });
      const result = await botClient().waitForExecution(submitted.execution.executionId);
      if (result.status === "completed") {
        if (result.content !== null) {
          setItems((current) =>
            appendUnique(current, {
              id: `assistant_${result.executionId}`,
              kind: "bot",
              text: result.content as string,
            }),
          );
        } else {
          const messages = await botClient().listMessages(submitted.conversationId);
          setItems(mapMessages(messages));
        }
      } else {
        const reason = failureMessageOf(result.failure) ?? result.status;
        setItems((current) =>
          appendUnique(current, {
            id: `error_${result.executionId}`,
            kind: "error",
            text: `خطا: ${reason}`,
          }),
        );
      }
      pendingRetryRef.current = null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setItems((current) =>
        appendUnique(current, {
          id: `error_${requestId}`,
          kind: "error",
          text: `خطا: ${message}`,
        }),
      );
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  if (settingsOpen) {
    return <BotSettingsScreen bot={bot} bots={bots} onBack={() => setSettingsOpen(false)} />;
  }

  return (
    <div className="botchat" dir="ltr">
      <header className="botchat__bar">
        <button type="button" className="botchat__glass botchat__back" onClick={onBack} aria-label="بازگشت به فهرست دستیارها">
          <ChevronLeft size={24} strokeWidth={2.4} />
        </button>
        <button
          type="button"
          className="botchat__glass botchat__who"
          onClick={() => setSettingsOpen(true)}
          aria-label={`تنظیمات ${bot.name}`}
          title={`تنظیمات ${bot.name}`}
        >
          <BotMark bot={bot} size={38} />
          <span className="botchat__who-name">{bot.name}</span>
        </button>
        <button
          type="button"
          className="botchat__glass botchat__device"
          onClick={onToggleTheme}
          aria-label={dark ? "حالت روشن" : "حالت تیره"}
          title={dark ? "حالت روشن" : "حالت تیره"}
        >
          {dark ? <Sun size={21} strokeWidth={2} /> : <Moon size={21} strokeWidth={2} />}
        </button>

      </header>

      <div className="botchat__scroll">
        <div className="botchat__thread">
          {items.map((item) => {
            if (item.kind === "activity") {
              return (
                <p key={item.id} className="botchat__activity" data-activity="true">{item.text}</p>
              );
            }
            if (item.kind === "user") {
              return (
                <p key={item.id} className="botchat__bubble botchat__bubble--user">{item.text}</p>
              );
            }
            if (item.kind === "error") {
              return (
                <p key={item.id} role="alert" className="botchat__bubble">{item.text}</p>
              );
            }
            return <p key={item.id} className="botchat__bubble">{item.text}</p>;
          })}
        </div>
      </div>

      <div className="botchat__dock">
        {mentionList.length > 0 && (
          <div className="botchat__mentions" role="listbox" aria-label="دستیارها">
            {mentionList.map((candidate) => (
              <button
                type="button"
                key={candidate.name}
                role="option"
                aria-selected={false}
                className="botchat__mention"
                onClick={() => pickMention(candidate.name)}
              >
                <BotMark bot={candidate} size={26} />
                <span className="botchat__mention-name">{candidate.name}</span>
              </button>
            ))}
          </div>
        )}

        <div className="botchat__composer">
          <button type="button" className="botchat__plus" aria-label="افزودن">
            <Plus size={22} strokeWidth={2.4} />
          </button>
          <form
            className="botchat__field"
            aria-busy={sending}
            onSubmit={(event) => {
              event.preventDefault();
              const text = draft.trim();
              if (!text) return;
              void send(text);
            }}
          >
            <input
              ref={inputRef}
              className="botchat__input"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setMentionDismissed(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && mentionList.length > 0) {
                  event.preventDefault();
                  setMentionDismissed(true);
                }
              }}
              placeholder={`Ask ${bot.name}`}
              aria-label={`پیام به ${bot.name}`}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={mentionList.length > 0}
            />
            <button
              type="submit"
              className="botchat__send"
              aria-label="ارسال پیام"
              disabled={draft.trim().length === 0 || sending}
            >
              <ArrowUp size={19} strokeWidth={2.4} />
            </button>
            <button type="button" className="botchat__mic" aria-label="ضبط صدا">
              <Mic size={19} strokeWidth={2} />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
