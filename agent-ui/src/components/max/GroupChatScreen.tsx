import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCheck, ChevronLeft, Ellipsis, Plus, Search, Send, Smile } from "lucide-react";
import { BotMark, type Bot } from "./BotMark";
import { GroupSettingsScreen, type ResolvedMember } from "./GroupSettingsScreen";
import type { BotGroup } from "../../lib/bots/groupStore";
import { botClient, newRequestId } from "../../lib/bots/botClient";
import type { PersonalBotDto } from "../../lib/bots/noraApi";
import { toScreenBot } from "../../lib/bots/screenBot";
import "./group-chat.css";

/**
 * The group conversation page: the Agent Squad mockup layout — glass header
 * with the member cluster, lavender user bubble, light bot bubbles, typing
 * row and the round composer. Tapping the header opens the group profile.
 * Messages come from the Nora collaboration backend (real sender identity)
 * and group activity rows render in the same timeline.
 */

const SENDER_COLORS = ["#2f7cf6", "#1a9e46", "#f0447e", "#16161a", "#7b4dff", "#e07b1a"];

type Phase = "connecting" | "ready" | "unavailable";

interface BackendMessage {
  readonly id: string;
  readonly senderBotId: string;
  readonly kind: string;
  readonly content: string;
  readonly createdAt: string;
}

interface BackendTask {
  readonly taskId: string;
  readonly title: string;
  readonly status: string;
  readonly assignedBotId?: string;
  readonly resultSummary?: string;
  readonly errorMessage?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

interface BackendEvent {
  readonly eventId: string;
  readonly type: string;
  readonly occurredAt: string;
}

interface SentLine {
  readonly key: string;
  readonly text: string;
  readonly at: number;
}

interface ThreadItem {
  readonly kind: "bot" | "user" | "activity";
  readonly key: string;
  readonly sortAt: number;
  readonly member?: ResolvedMember;
  readonly color?: string;
  readonly text?: string;
  readonly time?: string;
}

const TASK_STATUS_LABELS: Record<string, string> = {
  pending: "در انتظار",
  running: "در حال اجرا",
  completed: "کامل شد",
  failed: "ناموفق",
  cancelled: "لغو شد",
};

function timeOf(createdAt: unknown): string {
  if (typeof createdAt === "string" && createdAt.length > 0) {
    const parsed = new Date(createdAt);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    }
  }
  return "";
}

function timestampOf(value: unknown): number {
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function parseMessage(raw: Record<string, unknown>): BackendMessage | null {
  if (typeof raw["messageId"] !== "string" || typeof raw["senderBotId"] !== "string") return null;
  const content = typeof raw["content"] === "string" ? raw["content"] : "";
  return {
    id: raw["messageId"],
    senderBotId: raw["senderBotId"],
    kind: typeof raw["kind"] === "string" ? raw["kind"] : "note",
    content,
    createdAt: typeof raw["createdAt"] === "string" ? raw["createdAt"] : "",
  };
}

function parseTask(raw: Record<string, unknown>): BackendTask | null {
  if (typeof raw["taskId"] !== "string" || typeof raw["title"] !== "string") return null;
  return {
    taskId: raw["taskId"],
    title: raw["title"],
    status: typeof raw["status"] === "string" ? raw["status"] : "pending",
    ...(typeof raw["assignedBotId"] === "string" && { assignedBotId: raw["assignedBotId"] }),
    ...(typeof raw["resultSummary"] === "string" && { resultSummary: raw["resultSummary"] }),
    ...(typeof raw["errorMessage"] === "string" && { errorMessage: raw["errorMessage"] }),
    ...(typeof raw["createdAt"] === "string" && { createdAt: raw["createdAt"] }),
    ...(typeof raw["updatedAt"] === "string" && { updatedAt: raw["updatedAt"] }),
  };
}

const EVENT_LABELS: Record<string, string> = {
  "execution.started": "اجرا شروع شد",
  "execution.completed": "اجرا کامل شد",
  "execution.failed": "اجرا ناموفق بود",
  "execution.cancelled": "اجرا لغو شد",
  "planning.started": "برنامه‌ریزی شروع شد",
  "planning.completed": "برنامه‌ریزی کامل شد",
  "agent.delegation": "واگذاری به ایجنت",
  "tool.invocation.started": "اجرای ابزار شروع شد",
  "tool.invocation.completed": "اجرای ابزار کامل شد",
  "tool.invocation.failed": "اجرای ابزار ناموفق بود",
  "factory.design": "طراحی تیم",
  "factory.apply": "اعمال Factory",
  "memory.recorded": "ثبت حافظه",
  "skill.recorded": "ثبت مهارت",
  "recovery.resume": "ادامه اجرا پس از بازیابی",
};

function parseEvent(raw: Record<string, unknown>): BackendEvent | null {
  const type = typeof raw["eventType"] === "string" ? raw["eventType"] : typeof raw["type"] === "string" ? raw["type"] : null;
  if (type === null || EVENT_LABELS[type] === undefined) return null;
  const eventId = typeof raw["eventId"] === "string" ? raw["eventId"] : "";
  if (eventId.length === 0) return null;
  return {
    eventId,
    type,
    occurredAt: typeof raw["occurredAt"] === "string" ? raw["occurredAt"] : "",
  };
}

function senderColor(botId: string): string {
  let hash = 0;
  for (const char of botId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return SENDER_COLORS[hash % SENDER_COLORS.length] ?? SENDER_COLORS[0]!;
}

function fallbackMember(botId: string): ResolvedMember {
  const bot: Bot = {
    name: botId,
    color: senderColor(botId),
    shape: { kind: "squircle", rotate: 22 },
    eyes: { x: 34, y: 36, rot: 22, gap: 12, long: 22 },
  };
  return { id: botId, bot, admin: false, muted: false };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The user's round portrait in the mockup, drawn rather than photographed. */
function UserPic() {
  return (
    <span className="gchat__user-pic" aria-hidden="true">
      <svg viewBox="0 0 80 80">
        <defs>
          <linearGradient id="gchat-user-bg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#a7bcc9" />
            <stop offset="1" stopColor="#7e99a9" />
          </linearGradient>
        </defs>
        <circle cx="40" cy="40" r="40" fill="url(#gchat-user-bg)" />
        <path d="M10 80c3-17 14-25 30-25s27 8 30 25z" fill="#1f6f78" />
        <rect x="32" y="45" width="16" height="17" rx="7" fill="#c58d6a" />
        <ellipse cx="40" cy="36" rx="15" ry="18" fill="#d9a27d" />
        <path
          d="M25 38c0 12 6 20 15 20s15-8 15-20c0 3-3 6-6 7-2 3-5 4-9 4s-7-1-9-4c-3-1-6-4-6-7z"
          fill="#2a211c"
        />
        <path
          d="M24 32c-1-12 6-19 16-19s17 7 16 19c-2-5-5-8-9-9-4 2-11 3-16 2-3 2-5 4-7 7z"
          fill="#221a16"
        />
        <circle cx="34" cy="35" r="1.5" fill="#241a13" />
        <circle cx="46" cy="35" r="1.5" fill="#241a13" />
        <path d="M34 44c3 2 9 2 12 0" stroke="#b07a58" strokeWidth="1.6" fill="none" strokeLinecap="round" />
      </svg>
    </span>
  );
}

export function GroupChatScreen({
  group,
  members,
  onBack,
  onUpdateGroup,
}: {
  group: BotGroup;
  members: ResolvedMember[];
  onBack: () => void;
  onUpdateGroup: (group: BotGroup) => void;
}) {
  const [draft, setDraft] = useState("");
  const [sent, setSent] = useState<SentLine[]>([]);
  const [messages, setMessages] = useState<BackendMessage[]>([]);
  const [tasks, setTasks] = useState<BackendTask[]>([]);
  const [events, setEvents] = useState<BackendEvent[]>([]);
  const [serverBots, setServerBots] = useState<ReadonlyMap<string, PersonalBotDto>>(new Map());
  const [phase, setPhase] = useState<Phase>("connecting");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);

  const groupRef = useRef(group);
  groupRef.current = group;
  const membersRef = useRef(members);
  membersRef.current = members;
  const onUpdateGroupRef = useRef(onUpdateGroup);
  onUpdateGroupRef.current = onUpdateGroup;
  const remoteIdRef = useRef<string | null>(group.remoteGroupId ?? null);
  const progressRef = useRef<{
    remoteGroupId: string;
    requesterBotId: string;
    assignedBotId: string;
  } | null>(null);
  const syncRef = useRef<(() => Promise<void>) | null>(null);
  const sendingRef = useRef(false);
  const mountedRef = useRef(true);

  const memberKey = members.map((member) => member.id).join(",");

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    let polling = false;

    const sync = async (): Promise<void> => {
      if (cancelled || polling) return;
      polling = true;
      const currentGroup = groupRef.current;
      const currentMembers = membersRef.current;
      try {
        const client = botClient();
        const bots = await client.listBots();
        const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
        if (cancelled) return;
        setServerBots(botsById);

        const realMemberIds = currentMembers.map((member) => member.id).filter((id) => botsById.has(id));
        if (realMemberIds.length === 0) {
          progressRef.current = null;
          if (!cancelled) {
            setMessages([]);
            setTasks([]);
            setPhase("unavailable");
          }
          return;
        }

        const groups = await client.listGroups();
        if (cancelled) return;
        let remoteId = remoteIdRef.current;
        const exists = remoteId !== null && groups.some((entry) => entry["groupId"] === remoteId);
        if (!exists) {
          const byName = groups.find((entry) => entry["name"] === currentGroup.name && typeof entry["groupId"] === "string");
          if (byName !== undefined && typeof byName["groupId"] === "string") {
            remoteId = byName["groupId"];
          } else {
            const supervisorId = currentGroup.supervisorId;
            const coordinatorBotId =
              supervisorId !== null && realMemberIds.includes(supervisorId) ? supervisorId : realMemberIds[0]!;
            await client.createGroup({ name: currentGroup.name, memberBotIds: realMemberIds, coordinatorBotId });
            const refreshed = await client.listGroups();
            if (cancelled) return;
            const created =
              refreshed.find(
                (entry) =>
                  entry["name"] === currentGroup.name &&
                  typeof entry["groupId"] === "string" &&
                  !groups.some((old) => old["groupId"] === entry["groupId"]),
              ) ?? refreshed.find((entry) => entry["name"] === currentGroup.name && typeof entry["groupId"] === "string");
            remoteId = created !== undefined && typeof created["groupId"] === "string" ? created["groupId"] : null;
          }
          if (remoteId === null) throw new Error("گروه در Backend Nora پیدا نشد");
          remoteIdRef.current = remoteId;
          onUpdateGroupRef.current({ ...groupRef.current, remoteGroupId: remoteId });
        }
        if (remoteId === null) throw new Error("گروه در Backend Nora پیدا نشد");

        const backendMembers = await client.groupMembers(remoteId);
        if (cancelled) return;
        const backendIds = new Set(
          backendMembers.map((entry) => entry["botId"]).filter((value): value is string => typeof value === "string"),
        );
        for (const botId of realMemberIds) {
          if (!backendIds.has(botId)) {
            await client.addGroupMember(remoteId, botId, "member");
            backendIds.add(botId);
          }
        }
        const coordinatorEntry = backendMembers.find((entry) => entry["role"] === "coordinator");
        const coordinatorId =
          coordinatorEntry !== undefined && typeof coordinatorEntry["botId"] === "string" ? coordinatorEntry["botId"] : null;
        const requesterBotId =
          coordinatorId !== null && backendIds.has(coordinatorId) ? coordinatorId : realMemberIds[0]!;
        const supervisorId = currentGroup.supervisorId;
        const assignedBotId =
          supervisorId !== null && backendIds.has(supervisorId) ? supervisorId : requesterBotId;

        const [rawMessages, rawTasks, rawEvents] = await Promise.all([
          client.groupMessages(remoteId, requesterBotId),
          client.groupTasks(remoteId),
          client.listEvents({ limit: 100, groupId: remoteId }),
        ]);
        if (cancelled) return;
        setMessages(rawMessages.map(parseMessage).filter((entry): entry is BackendMessage => entry !== null));
        setTasks(rawTasks.map(parseTask).filter((entry): entry is BackendTask => entry !== null));
        setEvents(rawEvents.map(parseEvent).filter((entry): entry is BackendEvent => entry !== null));
        progressRef.current = { remoteGroupId: remoteId, requesterBotId, assignedBotId };
        setErrorText(null);
        setPhase("ready");
      } catch (error) {
        if (!cancelled) {
          setPhase((previous) => (previous === "ready" ? "ready" : "unavailable"));
          setErrorText(messageOf(error));
        }
      } finally {
        polling = false;
      }
    };

    syncRef.current = sync;
    void sync();

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void sync();
    }, 4000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void sync();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      mountedRef.current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      if (syncRef.current === sync) syncRef.current = null;
    };
  }, [group.id, group.name, group.supervisorId, memberKey]);

  const memberById = useMemo(() => new Map(members.map((member) => [member.id, member] as const)), [members]);

  const resolveSender = useCallback(
    (botId: string): ResolvedMember => {
      const existing = memberById.get(botId);
      if (existing !== undefined) return existing;
      const server = serverBots.get(botId);
      if (server !== undefined) {
        return { id: botId, bot: toScreenBot(server), admin: false, muted: false };
      }
      return fallbackMember(botId);
    },
    [memberById, serverBots],
  );

  const thread = useMemo<ThreadItem[]>(() => {
    const items: ThreadItem[] = [];
    for (const message of messages) {
      if (message.senderBotId === "user") {
        items.push({
          kind: "user",
          key: `msg-${message.id}`,
          sortAt: timestampOf(message.createdAt),
          text: message.content,
          time: timeOf(message.createdAt),
        });
        continue;
      }
      items.push({
        kind: "bot",
        key: `msg-${message.id}`,
        sortAt: timestampOf(message.createdAt),
        member: resolveSender(message.senderBotId),
        color: senderColor(message.senderBotId),
        text: message.content,
        time: timeOf(message.createdAt),
      });
    }
    for (const task of tasks) {
      const statusLabel = TASK_STATUS_LABELS[task.status] ?? task.status;
      const assignee = task.assignedBotId !== undefined ? resolveSender(task.assignedBotId).bot.name : "";
      const suffix = task.status === "failed" && task.errorMessage !== undefined ? ` — ${task.errorMessage}` : "";
      items.push({
        kind: "activity",
        key: `task-${task.taskId}-${task.status}`,
        sortAt: timestampOf(task.updatedAt ?? task.createdAt),
        text: `${statusLabel}: ${task.title}${assignee.length > 0 ? ` (${assignee})` : ""}${suffix}`,
      });
    }
    for (const event of events) {
      items.push({
        kind: "activity",
        key: `event-${event.eventId}`,
        sortAt: timestampOf(event.occurredAt),
        text: EVENT_LABELS[event.type] ?? event.type,
      });
    }
    for (const line of sent) {
      if (messages.some((message) => message.senderBotId === "user" && message.content === line.text)) continue;
      items.push({
        kind: "user",
        key: `sent-${line.key}`,
        sortAt: line.at,
        text: line.text,
        time: timeOf(new Date(line.at).toISOString()),
      });
    }
    return items.sort((a, b) => a.sortAt - b.sortAt);
  }, [messages, tasks, events, sent, resolveSender]);

  if (profileOpen) {
    return (
      <GroupSettingsScreen
        group={group}
        members={members}
        onBack={() => setProfileOpen(false)}
        onUpdate={onUpdateGroup}
      />
    );
  }

  const runningTask = tasks.find((task) => task.status === "running" || task.status === "pending");
  const typingMember =
    runningTask !== undefined && runningTask.assignedBotId !== undefined ? resolveSender(runningTask.assignedBotId) : null;
  const cluster = members.slice(0, 3);

  const send = async () => {
    const text = draft.trim();
    if (!text || sendingRef.current) return;
    const info = progressRef.current;
    if (info === null) {
      setErrorText("این گروه هنوز به Backend Nora متصل نیست؛ برای اتصال حداقل یک Bot واقعی لازم است.");
      return;
    }
    sendingRef.current = true;
    const requestId = newRequestId();
    const at = Date.now();
    try {
      const client = botClient();
      await client.routeGroupMessage({
        groupId: info.remoteGroupId,
        message: text,
        requestId,
        dedupeKey: requestId,
      });
      void client
        .runGroup(info.remoteGroupId)
        .then(() => syncRef.current?.())
        .catch((error: unknown) => {
          if (mountedRef.current) setErrorText(messageOf(error));
          void syncRef.current?.();
        });
      if (mountedRef.current) {
        setSent((list) => [...list, { key: requestId, text, at }]);
        setDraft("");
        setErrorText(null);
      }
      void syncRef.current?.();
    } catch (error) {
      if (mountedRef.current) setErrorText(messageOf(error));
    } finally {
      sendingRef.current = false;
    }
  };

  const notice =
    phase === "connecting"
      ? "در حال اتصال به Group Collaboration Backend..."
      : phase === "unavailable"
        ? "این گروه عضو واقعی Nora ندارد یا سرور در دسترس نیست؛ پیام‌ها ذخیره نمی‌شوند."
        : null;

  return (
    <div className="gchat" dir="ltr">
      <header className="gchat__bar">
        <button
          type="button"
          className="gchat__round"
          onClick={onBack}
          aria-label="بازگشت به فهرست دستیارها"
        >
          <ChevronLeft size={24} strokeWidth={2.4} />
        </button>

        <button
          type="button"
          className="gchat__profile"
          onClick={() => setProfileOpen(true)}
          aria-label="پروفایل و تنظیمات گروه"
        >
          <span className="gchat__cluster" aria-hidden="true">
            {cluster.map((member, index) => (
              <span
                key={member.id}
                className={`gchat__cluster-item gchat__cluster-item--${index}`}
                style={{ zIndex: index === 2 ? 3 : 1 }}
              >
                <BotMark bot={member.bot} size={index === 2 ? 44 : 34} />
              </span>
            ))}
          </span>
          <span className="gchat__title">
            <span className="gchat__title-name">{group.name}</span>
            <span className="gchat__title-members">
              {members.length + 1} members <span className="gchat__online" aria-hidden="true" />
            </span>
          </span>
        </button>

        <span className="gchat__bar-actions">
          <button type="button" className="gchat__round" aria-label="جست‌وجو در گفت‌وگو">
            <Search size={21} strokeWidth={2.3} />
          </button>
          <button
            type="button"
            className="gchat__round"
            aria-label="گزینه‌های بیشتر"
            onClick={() => setProfileOpen(true)}
          >
            <Ellipsis size={22} strokeWidth={2.4} />
          </button>
        </span>
      </header>

      <div className="gchat__scroll">
        <div className="gchat__thread">
          <span className="gchat__today">Today</span>

          {(notice !== null || errorText !== null) && (
            <div className="gchat__msg" role="status">
              <div className="gchat__msg-body">
                <div className="gchat__bubble gchat__bubble--bot">
                  <p className="gchat__bubble-text">{errorText ?? notice}</p>
                </div>
              </div>
            </div>
          )}

          {thread.map((item) => {
            if (item.kind === "activity") {
              return (
                <div key={item.key} className="gchat__msg" data-activity="true">
                  <div className="gchat__msg-body">
                    <div className="gchat__bubble gchat__bubble--bot">
                      <p className="gchat__bubble-text">{item.text}</p>
                    </div>
                  </div>
                </div>
              );
            }
            if (item.kind === "user") {
              return (
                <div key={item.key} className="gchat__msg gchat__msg--user">
                  <span className="gchat__avatar">
                    <UserPic />
                    <span className="gchat__user-online" aria-hidden="true" />
                  </span>
                  <div className="gchat__msg-body">
                    <div className="gchat__bubble">
                      <p className="gchat__bubble-text">{item.text}</p>
                      <span className="gchat__user-meta">
                        <span className="gchat__bubble-time">{item.time}</span>
                        <CheckCheck size={15} strokeWidth={2.4} className="gchat__checks" aria-hidden="true" />
                      </span>
                    </div>
                  </div>
                </div>
              );
            }
            const member = item.member ?? fallbackMember(item.key);
            return (
              <div key={item.key} className="gchat__msg">
                <span className="gchat__avatar">
                  <BotMark bot={member.bot} size={46} />
                </span>
                <div className="gchat__msg-body">
                  <span className="gchat__sender" style={{ color: item.color }}>
                    {member.bot.name} {member.admin && <span aria-hidden="true">👑</span>}
                  </span>
                  <div className="gchat__bubble gchat__bubble--bot">
                    <p className="gchat__bubble-text">{item.text}</p>
                    <span className="gchat__bubble-time">{item.time}</span>
                  </div>
                </div>
              </div>
            );
          })}

          {typingMember && (
            <div className="gchat__typing">
              <span className="gchat__avatar">
                <BotMark bot={typingMember.bot} size={44} />
              </span>
              <div className="gchat__typing-row">
                <span className="gchat__typing-bubble" aria-hidden="true">
                  <span className="gchat__dot" />
                  <span className="gchat__dot" />
                  <span className="gchat__dot" />
                </span>
                <span className="gchat__typing-text">{typingMember.bot.name} is typing...</span>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="gchat__dock">
        <button type="button" className="gchat__plus" aria-label="افزودن">
          <Plus size={22} strokeWidth={2.4} />
        </button>
        <form
          className="gchat__field"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <input
            className="gchat__input"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={`Message to ${group.name}...`}
            aria-label={`پیام به ${group.name}`}
          />
          <button type="button" className="gchat__emoji" aria-label="ایموجی">
            <Smile size={22} strokeWidth={2} />
          </button>
        </form>
        <button type="button" className="gchat__send" aria-label="ارسال پیام" onClick={() => void send()}>
          <Send size={21} strokeWidth={2.2} fill="currentColor" />
        </button>
      </div>
    </div>
  );
}
