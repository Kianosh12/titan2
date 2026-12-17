export type StepStatus = "completed" | "running" | "pending" | "failed" | "skipped" | "blocked";

import type { ToolFileRef } from "../api/file-outputs";

export interface WorkflowStepData {
  id: string;
  title: string;
  icon: string; // lucide icon name handled in component
  status: StepStatus;
  detail?: string;
  output?: string;
}

export interface Workflow {
  id: string;
  title: string;
  steps: WorkflowStepData[];
  progress: number; // 0..100
}

export type ChatMode = "agent" | "chat" | "pro" | "max";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  time: string;
  status?: "streaming" | "done";
  workflowId?: string;
  /** Real read_file/write_file tool outputs attached to the final reply. */
  fileOutputs?: ToolFileRef[];
  /**
   * Real rendered images for this reply — reference only (id/mime/size/path/
   * dimensions plus a signed URL), never base64 bytes. Kept with the message so
   * a reload re-renders the same image from the workspace.
   */
  attachments?: import("../api/file-outputs").MessageAttachment[];
  /**
   * Set on a finished agent run whose events/summary yielded no file refs.
   * Keeps the workspace icon visible and states why the panel has no code —
   * the run may still have written files the tool output did not carry.
   */
  workspaceNote?: string;
  /** Per-task execution evidence from the server (executed / executed_and_verified / …). */
  executionStatus?: string;
  /** Reviewer verdict for this run — independent of execution success. */
  reviewVerdict?: string;
  reviewReasons?: string[];
  /**
   * Inline connector requests this reply is waiting on. Stored with the
   * message (ids only, never credentials) so a refresh re-renders the same
   * cards and their live status comes back from the backend.
   */
  connectionRequests?: ConnectionRequestSnapshot[];
}

export interface ConnectionRequestSnapshot {
  id: string;
  connector_id: string;
  connector_label: string;
  agent_id: string;
  reason: string;
  permissions: string[];
  status: "pending" | "connected" | "denied" | "expired";
  resumeRunId: string | null;
  /** Shared connection protocol fields (Phase 6). */
  provider?: string;
  required_capabilities?: string[];
  authorization?: {
    method: string;
    authorization_url: string | null;
    fields: string[];
  };
}

export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  workflow?: Workflow;
  /** Mission the last team run of this conversation belongs to (real event id). */
  missionId?: string;
  /** Run id of the last team run, from real stream events (never generated). */
  runId?: string;
}

export interface AgentDef {
  id: string;
  name: string;
  icon: string;
}

export const AGENTS: AgentDef[] = [
  { id: "web", name: "توسعه وب‌اپ", icon: "search" },
  { id: "api", name: "ساخت API", icon: "users" },
  { id: "fix", name: "رفع باگ", icon: "map" },
];

export const CHAT_MODES: { id: ChatMode; label: string; hint: string }[] = [
  { id: "agent", label: "ایجنت سبک", hint: "مسیر فعلی Agent Mode" },
  { id: "chat", label: "گفتگوی آزاد", hint: "پاسخ مستقیم مدل" },
  { id: "pro", label: "ایجنت حرفه‌ای", hint: "NeuroMesh Mission Host" },
  { id: "max", label: "ایجنت مکس", hint: "چند دستیار هم‌زمان" },
];

export const TOOLS = [
  { id: "fe", label: "مهندس فرانت‌اند", icon: "code" },
  { id: "be", label: "مهندس بک‌اند", icon: "file" },
  { id: "devops", label: "تیم DevOps", icon: "globe" },
  { id: "mobile", label: "تیم موبایل", icon: "code" },
  { id: "qa", label: "تیم تست و کیفیت", icon: "file" },
  { id: "data", label: "مهندس داده", icon: "globe" },
  { id: "sec", label: "تیم امنیت", icon: "code" },
  { id: "ux", label: "تیم طراحی محصول", icon: "file" },
];

export interface ModelEntry {
  id: string;
  label: string;
  icon: string;
  provider: "openrouter" | "freepi";
}

/** FreePi: CORE/ACTIVE provider, operational through the official free-pi CLI (no public model API). */
export const FREEPI_CLI_NOTE = "FreePi از طریق CLI رسمی فعال است (بدون API عمومی)";
export const MODELS: ModelEntry[] = [
  { id: "qwen/qwen3-coder-next", label: "Qwen3 Coder Next", icon: "cpu", provider: "openrouter" },
  { id: "baidu/ernie-5.5-flash-preview:free", label: "Ernie 5.5 Flash", icon: "sparkles", provider: "openrouter" },
  { id: "nvidia/nemotron-3.5-super-vl:free", label: "Nemotron 3.5 Super", icon: "brain", provider: "openrouter" },
  { id: "freepi:particle", label: "FreePi · Particle", icon: "gem", provider: "freepi" },
  { id: "freepi:deepseek-v4.1-flash", label: "FreePi · DeepSeek V4.1 Flash", icon: "zap", provider: "freepi" },
  { id: "freepi:glm-5.3-flash", label: "FreePi · GLM 5.3 Flash", icon: "feather", provider: "freepi" },
];

export const SETTINGS_TOOLS = [  { id: "fe", label: "مهندس فرانت‌اند", icon: "briefcase" },
  { id: "be", label: "مهندس بک‌اند", icon: "landmark" },
  { id: "devops", label: "تیم DevOps", icon: "users_round" },
  { id: "mobile", label: "تیم موبایل", icon: "user_check" },
  { id: "qa", label: "تیم تست و کیفیت", icon: "file" },
  { id: "data", label: "مهندس داده", icon: "globe" },
  { id: "sec", label: "تیم امنیت", icon: "code" },
  { id: "ux", label: "تیم طراحی محصول", icon: "file" },
];


/* ---------- Execution History (event-based, real backend results) ---------- */

export interface HistoryEvent {
  seq: number;
  type: string;
  at: string;
  task_id: string | null;
  agent_id: string | null;
  model_id: string | null;
  data: Record<string, unknown>;
}

export const EVENT_LABEL: Record<string, string> = {
  run_started: "شروع اجرا",
  model_response: "پاسخ مدل",
  tool_call: "فراخوانی ابزار",
  tool_result: "نتیجه ابزار",
  agent_started: "شروع ایجنت",
  agent_completed: "پایان ایجنت",
  task_reassigned: "واگذاری مجدد وظیفه",
  fallback_parse_error: "خطای تحلیل fallback",
  budget_exceeded: "اتمام بودجه",
  run_completed: "اجرای کامل",
  run_failed: "اجرای ناموفق",
};

/** Backend base URL: set VITE_ORCHESTRATOR_URL in production; default is local dev. */
export const ORCHESTRATOR_URL = (import.meta.env.VITE_ORCHESTRATOR_URL as string | undefined) ?? "";

/**
 * Same-origin "" keeps requests relative so they go through the vite proxy to the worker.
 * The Worker bearer token is attached server-side by the proxy and never exposed to the browser.
 */
export const UNIFIED_API_KEY = "";

export const STARTER_WORKFLOW: Workflow = {
  id: "wf-1",
  title: "توسعه پروژه نرم‌افزاری",
  progress: 0,
  steps: [
    {
      id: "s1",
      title: "در حال تحلیل نیازمندی‌ها",
      icon: "user",
      status: "pending",
      detail: "بررسی نیازمندی‌ها، معماری و انتخاب تکنولوژی‌های پروژه.",
    },
    {
      id: "s2",
      title: "طراحی معماری و دیتابیس",
      icon: "search",
      status: "pending",
      detail: "طراحی ساختار سیستم، اسکیمای دیتابیس و APIها.",
    },
    {
      id: "s3",
      title: "در حال پیاده‌سازی بک‌اند",
      icon: "file",
      status: "pending",
      detail: "نوشتن APIها، منطق کسب‌وکار و اتصال دیتابیس.",
    },
    {
      id: "s4",
      title: "در حال پیاده‌سازی فرانت‌اند",
      icon: "pen",
      status: "pending",
      detail: "ساخت رابط کاربری، اتصال به APIها و ریسپانسیو کردن صفحات.",
    },
    {
      id: "s5",
      title: "تست و استقرار آماده است",
      icon: "check",
      status: "pending",
      detail: "اجرای تست‌ها، رفع باگ‌ها و آماده‌سازی برای انتشار.",
    },
  ],
};

export const ASSISTANT_WELCOME = `سلام! من دستیار برنامه‌نویسی تو هستم. می‌توانم در طراحی، توسعه و استقرار پروژه‌های نرم‌افزاری کمکت کنم. بگو می‌خواهی چه چیزی بسازیم؟`;

export const SUGGESTION_LABELS = ["تکمیل پروفایل", "چت"];

export const STARTER_MESSAGE = `سلام! من دستیار برنامه‌نویسی تو هستم. می‌توانم در طراحی، توسعه و استقرار پروژه‌های نرم‌افزاری کمکت کنم. لطفاً بگو چه پروژه‌ای در ذهن داری تا شروع کنیم.`;
