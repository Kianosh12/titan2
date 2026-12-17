import { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, FileText, Paperclip, Plus, X } from "lucide-react";
import { BotMark, type Bot } from "./BotMark";
import type { BotWithId } from "../../lib/bots/screenBot";
import { botClient } from "../../lib/bots/botClient";
import type { ToolDescriptorDto } from "../../lib/bots/noraApi";
import { useModelCatalog, defaultModelOf } from "../../lib/bots/modelCatalog";
import {
  MODEL_LEVELS,
  defaultBotSettings,
  loadBotSettings,
  saveBotSettings,
  type BotFile,
  type BotSettings,
  type ModelLevel,
} from "../../lib/bots/botSettingsStore";
import "./bot-settings.css";

function botKeyOf(bot: Bot): string {
  return (bot as Partial<BotWithId>).botId ?? bot.name;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The bot settings page opened from the bot chat header: topic, model and
 * model level, attached files and the bot's sub-agents, in the same white /
 * dark surface as the chat and bots screens.
 */
export function BotSettingsScreen({
  bot,
  bots,
  onBack,
}: {
  bot: Bot;
  bots: Bot[];
  onBack: () => void;
}) {
  const key = botKeyOf(bot);
  const catalog = useModelCatalog();
  const [settings, setSettings] = useState<BotSettings>(() =>
    loadBotSettings(key, defaultBotSettings(bot.name, "")),
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const botId = (bot as Partial<BotWithId>).botId;
  const [saveError, setSaveError] = useState<string | null>(null);
  const [tools, setTools] = useState<readonly ToolDescriptorDto[]>([]);
  const [toolsState, setToolsState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [toolError, setToolError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    botClient()
      .listTools()
      .then((list) => {
        if (cancelled) return;
        setTools(list);
        setToolsState(list.length > 0 ? "ready" : "unavailable");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setToolsState("unavailable");
        setToolError(error instanceof Error ? error.message : "فهرست ابزارهای Backend در دسترس نیست");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Hydrate durable model and tool permissions from the backend bot record so
  // the settings screen reflects what the Nora runtime will actually enforce.
  useEffect(() => {
    if (botId === undefined) return;
    let cancelled = false;
    botClient()
      .getBot(botId)
      .then((record) => {
        if (cancelled) return;
        const config = record.configuration;
        if (typeof config !== "object" || config === null) return;
        const raw = config as Record<string, unknown>;
        const permissions = Array.isArray(raw["toolPermissions"]) ? raw["toolPermissions"] : [];
        const allowedToolIds = permissions
          .filter(
            (entry): entry is Record<string, unknown> =>
              typeof entry === "object" &&
              entry !== null &&
              entry["allowed"] === true &&
              typeof entry["toolId"] === "string",
          )
          .map((entry) => entry["toolId"] as string);
        const prefs =
          typeof raw["modelPreferences"] === "object" && raw["modelPreferences"] !== null
            ? (raw["modelPreferences"] as Record<string, unknown>)
            : {};
        const modelId = typeof prefs["preferredModelId"] === "string" ? prefs["preferredModelId"] : undefined;
        const effort =
          typeof prefs["reasoningEffort"] === "string" && MODEL_LEVELS.some((level) => level.id === prefs["reasoningEffort"])
            ? (prefs["reasoningEffort"] as ModelLevel)
            : undefined;
        setSettings((current) =>
          saveBotSettings(key, {
            ...current,
            ...(modelId !== undefined && { modelId }),
            ...(effort !== undefined && { modelLevel: effort }),
            allowedToolIds,
          }),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [botId, key]);

  // Once the real catalog arrives, an unset or stale model id falls back to
  // the catalog default; local settings never define the catalog.
  useEffect(() => {
    if (catalog.state !== "available") return;
    setSettings((current) => {
      if (catalog.models.includes(current.modelId)) return current;
      const next = { ...current, modelId: defaultModelOf(catalog.models) };
      return next;
    });
  }, [catalog]);

  const update = (next: BotSettings) => {
    setSettings(saveBotSettings(key, next));
    // Persist model preferences onto the real PersonalBot when this bot has
    // a durable backend id; the Nora runtime reads them on every execution.
    // A backend/auth failure is shown, never hidden behind local state.
    if (botId !== undefined) {
      void botClient()
        .updateBotConfiguration(botId, {
          modelId: next.modelId,
          reasoningEffort: next.modelLevel,
          ...(toolsState === "ready" && {
            toolPermissions: tools.map((tool) => ({
              toolId: tool.toolId,
              allowed: next.allowedToolIds.includes(tool.toolId),
            })),
          }),
        })
        .then(() => setSaveError(null))
        .catch((error: unknown) => {
          setSaveError(error instanceof Error ? error.message : "ذخیره‌سازی تنظیمات در Backend ناموفق بود");
        });
    }
  };

  const candidates = bots.filter((candidate) => candidate.name !== bot.name);
  const selectedAgents = settings.subAgentIds
    .map((id) => candidates.find((candidate) => botKeyOf(candidate) === id))
    .filter((candidate): candidate is Bot => candidate !== undefined);

  const toggleSubAgent = (id: string) => {
    const subAgentIds = settings.subAgentIds.includes(id)
      ? settings.subAgentIds.filter((entry) => entry !== id)
      : [...settings.subAgentIds, id];
    update({ ...settings, subAgentIds });
  };

  const addFiles = (files: FileList | null) => {
    if (files === null || files.length === 0) return;
    const added: BotFile[] = Array.from(files).map((file, index) => ({
      id: `file_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      size: file.size,
    }));
    update({ ...settings, files: [...settings.files, ...added] });
  };

  const removeFile = (id: string) => {
    update({ ...settings, files: settings.files.filter((file) => file.id !== id) });
  };

  return (
    <div className="bset" dir="ltr">
      <header className="bset__bar">
        <button type="button" className="bset__round" onClick={onBack} aria-label={`بازگشت به گفت‌وگوی ${bot.name}`}>
          <ChevronLeft size={24} strokeWidth={2.4} />
        </button>
        <span className="bset__title">Bot Settings</span>
        <span className="bset__round bset__round--ghost" aria-hidden="true" />
      </header>

      <div className="bset__scroll">
        <div className="bset__col">
          {saveError !== null && (
            <p className="bset__alert" role="alert">
              {saveError}
            </p>
          )}
          <div className="bset__hero">
            <span className="bset__mark">
              <BotMark bot={bot} size={78} />
            </span>
            <input
              className="bset__topic"
              value={settings.topic}
              onChange={(event) => update({ ...settings, topic: event.target.value })}
              placeholder="عنوان موضوع بات"
              aria-label="موضوع بات"
            />
            <span className="bset__sub">{bot.name}</span>
          </div>

          <section className="bset__card">
            <h2 className="bset__card-title">Model</h2>
            <div className="bset__field">
              <label className="bset__field-label" htmlFor="bset-model">Model selection</label>
              <select
                id="bset-model"
                className="bset__select"
                value={settings.modelId}
                onChange={(event) => update({ ...settings, modelId: event.target.value })}
                aria-label="انتخاب مدل"
              >
                {catalog.state === "available"
                  ? catalog.models.map((modelId) => (
                      <option key={modelId} value={modelId}>{modelId}</option>
                    ))
                  : [<option key="loading" value={settings.modelId}>{catalog.state === "loading" ? "در حال دریافت کاتالوگ…" : "کاتالوگ در دسترس نیست"}</option>]}
              </select>
              {catalog.state === "unavailable" && catalog.message !== null && (
                <p className="bset__hint" role="alert">{catalog.message}</p>
              )}
            </div>
            <div className="bset__field">
              <span className="bset__field-label" id="bset-level-label">Model level</span>
              <div className="bset__levels" role="group" aria-labelledby="bset-level-label">
                {MODEL_LEVELS.map((level) => {
                  const active = settings.modelLevel === level.id;
                  return (
                    <button
                      type="button"
                      key={level.id}
                      className={`bset__level${active ? " bset__level--on" : ""}`}
                      onClick={() => update({ ...settings, modelLevel: level.id as ModelLevel })}
                      aria-pressed={active}
                      aria-label={`سطح مدل ${level.label}`}
                    >
                      {level.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          <section className="bset__card" data-testid="bset-tools">
            <h2 className="bset__card-title">Tools</h2>
            {toolsState === "loading" && <p className="bset__empty">در حال دریافت ابزارهای Backend…</p>}
            {toolsState === "unavailable" && (
              <p className="bset__empty" role="alert">
                {toolError ?? "ابزارهای Backend Nora در دسترس نیستند."}
              </p>
            )}
            {toolsState === "ready" && (
              <ul className="bset__agents">
                {tools.map((tool) => {
                  const selected = settings.allowedToolIds.includes(tool.toolId);
                  return (
                    <li key={tool.toolId} className="bset__agent">
                      <span className="bset__agent-name">{tool.toolId}</span>
                      {tool.requiresApproval === true && <span className="bset__agent-badge">approval</span>}
                      <button
                        type="button"
                        className={`bset__toggle${selected ? " bset__toggle--on" : ""}`}
                        onClick={() =>
                          update({
                            ...settings,
                            allowedToolIds: selected
                              ? settings.allowedToolIds.filter((entry) => entry !== tool.toolId)
                              : [...settings.allowedToolIds, tool.toolId],
                          })
                        }
                        aria-pressed={selected}
                        aria-label={selected ? `حذف مجوز ${tool.toolId}` : `افزودن مجوز ${tool.toolId}`}
                      >
                        {selected ? <Check size={16} strokeWidth={2.4} /> : <Plus size={16} strokeWidth={2.4} />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="bset__card">
            <h2 className="bset__card-title">
              Files <span className="bset__card-count">{settings.files.length}</span>
            </h2>
            <button
              type="button"
              className="bset__add"
              onClick={() => fileInputRef.current?.click()}
              aria-label="افزودن فایل"
            >
              <Paperclip size={17} strokeWidth={2.1} aria-hidden="true" />
              <span>Add file</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="bset__file-input"
              onChange={(event) => {
                addFiles(event.target.files);
                event.target.value = "";
              }}
              aria-label="انتخاب فایل"
            />
            {settings.files.length === 0 ? (
              <p className="bset__empty">No files attached yet</p>
            ) : (
              <ul className="bset__files">
                {settings.files.map((file) => (
                  <li key={file.id} className="bset__file">
                    <span className="bset__file-icon" aria-hidden="true">
                      <FileText size={18} strokeWidth={2} />
                    </span>
                    <span className="bset__file-info">
                      <span className="bset__file-name">{file.name}</span>
                      <span className="bset__file-size">{formatSize(file.size)}</span>
                    </span>
                    <button
                      type="button"
                      className="bset__remove"
                      onClick={() => removeFile(file.id)}
                      aria-label={`حذف ${file.name}`}
                    >
                      <X size={16} strokeWidth={2.2} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="bset__card">
            <h2 className="bset__card-title">
              Sub-agents <span className="bset__card-count">{selectedAgents.length}</span>
            </h2>
            {selectedAgents.length === 0 ? (
              <p className="bset__empty">No sub-agents defined yet</p>
            ) : (
              <ul className="bset__agents bset__agents--selected">
                {selectedAgents.map((agent) => {
                  const id = botKeyOf(agent);
                  return (
                    <li key={id} className="bset__agent">
                      <span className="bset__agent-mark">
                        <BotMark bot={agent} size={38} />
                      </span>
                      <span className="bset__agent-name">{agent.name}</span>
                      <span className="bset__agent-badge">Sub-agent</span>
                      <button
                        type="button"
                        className="bset__remove"
                        onClick={() => toggleSubAgent(id)}
                        aria-label={`حذف ساب‌ایجنت ${agent.name}`}
                      >
                        <X size={16} strokeWidth={2.2} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="bset__hint">Add a sub-agent</p>
            <ul className="bset__agents">
              {candidates.map((agent) => {
                const id = botKeyOf(agent);
                const selected = settings.subAgentIds.includes(id);
                return (
                  <li key={id} className="bset__agent">
                    <span className="bset__agent-mark">
                      <BotMark bot={agent} size={34} />
                    </span>
                    <span className="bset__agent-name">{agent.name}</span>
                    <button
                      type="button"
                      className={`bset__toggle${selected ? " bset__toggle--on" : ""}`}
                      onClick={() => toggleSubAgent(id)}
                      aria-pressed={selected}
                      aria-label={selected ? `حذف ${agent.name} از ساب‌ایجنت‌ها` : `افزودن ${agent.name} به ساب‌ایجنت‌ها`}
                    >
                      {selected ? <Check size={16} strokeWidth={2.4} /> : <Plus size={16} strokeWidth={2.4} />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
