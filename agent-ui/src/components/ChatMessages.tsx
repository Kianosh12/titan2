import { Check, Copy, RotateCcw, User, Search, FileText, PenLine, CircleCheck, Send, FolderCode } from "lucide-react";

import { useEffect, useRef, useState } from "react";
import { copyText } from "../api/copy-text";
import type { ChatMessage as Msg, Workflow, HistoryEvent } from "../data/mock";
import { ActivityStream } from "./neuromesh/ActivityStream";
import { buildWorkflowStream } from "../lib/workflowStream";
import { AttachmentImage } from "./AttachmentImage";
import { MarkdownText } from "./mission/MarkdownText";
import { ConnectionRequestCard } from "../connections/ConnectionRequestCard";
import { TwinOrbit } from "./TwinOrbit";

const STEP_ICONS = { user: User, search: Search, file: FileText, pen: PenLine, check: CircleCheck, send: Send } as const;

interface Props {
  messages: Msg[];
  workflow?: Workflow;
  running: boolean;
  history?: HistoryEvent[];
  /** Free chat: the answer arrives whole, so reveal it with a calm typing effect. */
  typewriter?: boolean;
  onOpenWorkspace: () => void;
  /** A file named in an answer: open that file in the workspace editor. */
  onOpenFile?: (path: string) => void;
  /** Re-run the request that produced an assistant reply (its Retry button). */
  onRetry?: (messageId: string) => void;
  /** A card was connected: resume the parked run with its own id. */
  onConnectionResolved?: (messageId: string, requestId: string, resumeRunId: string) => void;
  /** The user refused the connector: the agent is told and continues without it. */
  onConnectionDenied?: (messageId: string, requestId: string, resumeRunId?: string | null) => void;
}

/** Icon box that opens the workspace holding the real files this message produced. */
function WorkspaceButton({ count, note, onOpen }: { count: number; note?: string; onOpen: () => void }) {
  return (
    <button className="ws-open" onClick={onOpen} aria-label="باز کردن ورک‌اسپیس" title={note}>
      <span className="ws-open__box"><FolderCode size={18} strokeWidth={1.6} /></span>
      <span className="ws-open__label">ورک‌اسپیس</span>
      <span className="ws-open__count">{count > 0 ? `${count} فایل` : note ? "خروجی فایل یافت نشد" : "باز کردن"}</span>
    </button>
  );
}

function MessageActions({ content, id, onRetry }: { content: string; id: string; onRetry?: (messageId: string) => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="msg__actions">
      <time>۰۴:۵۹</time>
      <span className="msg__sep" />
      <button aria-label="کپی پاسخ" onClick={() => { void copyText(content).then(setCopied); setTimeout(() => setCopied(false), 1200); }}>
        {copied ? <Check size={16} /> : <Copy size={16} strokeWidth={1.6} />}
      </button>
      <button aria-label="تلاش مجدد" onClick={() => onRetry?.(id)}>{<RotateCcw size={16} strokeWidth={1.6} />}</button>
    </div>
  );
}

/**
 * Assistant body. In free chat the answer lands in one piece with status
 * `done`, so the typewriter is started here on the first fill and the caret
 * stays up until the reveal finishes.
 */
function AssistantBody({
  content,
  streaming,
  typewriter,
  onOpenFile,
}: {
  content: string;
  streaming: boolean;
  typewriter: boolean;
  onOpenFile?: (path: string) => void;
}) {
  const [typing, setTyping] = useState(false);
  const awaitingFill = useRef(typewriter && content.length === 0);

  useEffect(() => {
    if (!awaitingFill.current || content.length === 0) return;
    awaitingFill.current = false;
    setTyping(true);
  }, [content]);

  // The activity stream carries the run's progress and the article shows the
  // waiting loader, so the body itself stays empty until text arrives.
  if (content.length === 0) return null;

  return (
    <div className="msg__body">
      <MarkdownText
        content={content}
        streaming={streaming}
        typewriter={typing}
        onRevealed={() => setTyping(false)}
        onOpenFile={onOpenFile}
      />
      {(streaming || typing) && <span className="msg__caret" />}
    </div>
  );
}

export function ChatMessages({ messages, workflow, running, history = [], typewriter = false, onOpenWorkspace, onOpenFile, onRetry, onConnectionResolved, onConnectionDenied }: Props) {
  return (
    <div className="messages">
      {messages.map((m) => (
        <article key={m.id} className={`msg msg--${m.role}`} dir="rtl">
          {m.role === "assistant" && m.workflowId && workflow && (
            <ActivityStream
              stream={buildWorkflowStream(workflow, history, running)}
              onOpenArtifact={onOpenWorkspace}
            />
          )}
          {m.role === "assistant" && m.content.length > 0 && <h3 className="msg__title">دستیار هوشمند</h3>}
          {m.role === "assistant" ? (
            <AssistantBody content={m.content} streaming={m.status === "streaming"} typewriter={typewriter} onOpenFile={onOpenFile} />
          ) : (
            <p>{m.content}</p>
          )}
          {m.role === "assistant" && m.status === "streaming" && m.content.length === 0 && (
            <div className="msg__waiting" data-testid={`msg-waiting-${m.id}`}>
              <TwinOrbit duration="1.1s" />
            </div>
          )}
          {m.attachments && m.attachments.length > 0 && (
            <div className="msg__attachments">
              {m.attachments.map((a) => (
                <AttachmentImage key={`${a.path}:${a.id}`} attachment={a} />
              ))}
            </div>
          )}
          {((m.fileOutputs && m.fileOutputs.length > 0) ||
            (m.attachments && m.attachments.length > 0) ||
            m.workspaceNote ||
            (m.role === "assistant" && m.workflowId && workflow && m.status === "done")) && (
            <WorkspaceButton
              count={(m.fileOutputs?.length ?? 0) + (m.attachments?.length ?? 0)}
              note={m.workspaceNote}
              onOpen={onOpenWorkspace}
            />
          )}
          {m.connectionRequests && m.connectionRequests.length > 0 && (
            <div className="msg__connections">
              {m.connectionRequests.map((r) => (
                <ConnectionRequestCard
                  key={r.id}
                  request={{
                    id: r.id,
                    connector_id: r.connector_id,
                    connector_label: r.connector_label,
                    agent_id: r.agent_id,
                    reason: r.reason,
                    permissions: r.permissions,
                    status: r.status,
                    resume_run_id: r.resumeRunId,
                  }}
                  onConnected={(runId) => onConnectionResolved?.(m.id, r.id, runId)}
                  onDenied={(runId) => onConnectionDenied?.(m.id, r.id, runId)}
                />
              ))}
            </div>
          )}
          {m.role === "assistant" && m.status === "done" && <MessageActions content={m.content} id={m.id} onRetry={onRetry} />}
        </article>
      ))}
    </div>
  );
}

export { STEP_ICONS };
export function SuggestionPills({ labels, onPick }: { labels: string[]; onPick: (l: string) => void }) {
  return (
    <div className="pills">
      {labels.map((l) => (
        <button key={l} className="pill" onClick={() => onPick(l)}>
          <span>{l}</span>
        </button>
      ))}
    </div>
  );
}
