import { ArrowUp, Cable, ChevronDown, Mic, Plus, SlidersHorizontal, UsersRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { ToolsMenuButton } from "../connections/ToolsMenu";
import type { OrganizationController } from "../hooks/useNeuromeshOrganization";
import { ComposerModelMenu } from "./neuromesh/ComposerModelMenu";
import { ComposerTeamSettingsMenu } from "./neuromesh/ComposerTeamSettingsMenu";
import { ComposerUnitsMenu } from "./neuromesh/ComposerUnitsMenu";
import { ModelBrandMark } from "./neuromesh/ModelBrandMark";

interface Props {
  running: boolean;
  /** A stop was requested but the host has not acknowledged it yet: the button stays Stop and swallows submits. */
  stopping?: boolean;
  onSend: (text: string, model: string | null) => void;
  onStop: () => void;
  /** NeuroMesh organization: the model, unit/team switches and team pins. */
  organization: OrganizationController;
  /** Pro missions read and write the stored organization; chat keeps its own route. */
  pro: boolean;
  onOpenConnections?: () => void;
}

export function MessageInput({ running, stopping = false, onSend, onStop, organization, pro, onOpenConnections }: Props) {
  const [text, setText] = useState("");
  const [chatModel, setChatModel] = useState<string | null>(null);
  const [menu, setMenu] = useState<"model" | "units" | "teams" | null>(null);
  const [atDismissed, setAtDismissed] = useState(false);
  const [toolsRequest, setToolsRequest] = useState(0);
  const [dial, setDial] = useState(false);
  /** A send keeps the roomy box it was typed in; the next edit re-decides. */
  const [heldRoomy, setHeldRoomy] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const plusWrapRef = useRef<HTMLDivElement>(null);

  // Pro missions run on the stored default route; chat sends its own pick.
  const selectedModel = pro ? (organization.preferredRoute ?? null) : (chatModel ?? null);
  const selectModel = (route: string) => {
    if (pro) void organization.setDefaultRoute(route);
    else setChatModel(route);
  };
  const close = () => setMenu(null);

  const stopMode = running || stopping;

  // Typing @ opens the composer's own command list: the same icons that sit
  // beside the round send button, minus the model route picker.
  const atQuery = /(^|\s)@([^\s@]*)$/.exec(text)?.[2] ?? null;
  const atActions = [
    { id: "tools" as const, label: "ابزارها و اتصال سرویس‌ها", icon: <Cable size={18} strokeWidth={1.7} /> },
    ...(pro ? [{ id: "units" as const, label: "واحدها و تیم‌ها", icon: <UsersRound size={18} strokeWidth={1.7} /> }] : []),
    { id: "teams" as const, label: "مدل و سطح تحلیل تیم‌ها", icon: <SlidersHorizontal size={18} strokeWidth={1.7} /> },
  ].filter((action) => (atQuery ? action.label.includes(atQuery) : true));
  const atOpen = atQuery !== null && !atDismissed && atActions.length > 0;

  const takeAtToken = () => {
    setText((current) => current.replace(/(^|\s)@([^\s@]*)$/, (_match, lead: string) => lead).trimEnd());
    setAtDismissed(true);
  };

  const runAtAction = (id: "tools" | "units" | "teams") => {
    takeAtToken();
    // The three actions sit beside the plus, so an @ command opens that strip
    // with the requested menu on top.
    setDial(true);
    if (id === "tools") setToolsRequest((count) => count + 1);
    else setMenu(id);
  };

  // Clicking outside the plus closes its action strip together with any menu
  // the strip opened.
  useEffect(() => {
    if (!dial) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (plusWrapRef.current?.contains(target)) return;
      // The tools panel and its connect sheet portal to the body, far from
      // this wrap; touching or scrolling them must not tear the strip down.
      if ((target as HTMLElement).closest?.(".toolsmenu, .connsheet-layer")) return;
      setDial(false);
      setMenu(null);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [dial]);

  // More than five words morphs the floating pill into the roomy stacked box:
  // text on top, every action in one row inside the box, send included.
  // Deleting back below the threshold eases it back to the floating pill.
  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0;
  // Sending clears the text; the box must not jump to the floating pill at
  // that moment, so a send from the roomy box holds the roomy shape until the
  // user edits the text again.
  const expanded = heldRoomy || wordCount > 5;

  const submit = () => {
    // Stop mode is not a submit: an Enter or click during a running mission
    // cancels (or is swallowed while the stop is in flight), never sends text.
    if (!text.trim() || stopMode) return;
    if (expanded) setHeldRoomy(true);
    onSend(text, pro ? selectedModel : chatModel);
    setText("");
  };

  // Auto-grow: the textarea is the only region that changes height; the icon
  // rails around it stay in their fixed slots. Runs from the `text` effect so
  // a programmatic clear (submit) collapses it too, not just typed input.
  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    // A send clears the text while the box stays roomy: freezing the height
    // there means nothing under the finger moves at the moment of sending.
    // The first keystroke afterwards re-measures as usual.
    if (!text && heldRoomy) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 140) + "px";
  }, [text, heldRoomy]);

  return (
    <div className="composer">
      {atOpen && (
        <div className="composer__at" role="menu" aria-label="دستورهای @">
          {atActions.map((action) => (
            <button
              type="button"
              key={action.id}
              role="menuitem"
              className="composer__at-row"
              onClick={() => runAtAction(action.id)}
            >
              <span className="composer__at-icon">{action.icon}</span>
              <span className="composer__at-label">{action.label}</span>
            </button>
          ))}
        </div>
      )}

      <div className={`composer__bar${expanded ? " composer--expanded" : ""}`}>
        {/* Floating state only: the plus with its action column. The roomy
            box spreads the same actions along its own bottom row instead. */}
        {!expanded && (
          <div className="composer__plus-wrap" ref={plusWrapRef}>
            <button
              type="button"
              className={`composer__plus${dial ? " composer__plus--open" : ""}`}
              aria-label="منوی ابزارهای گفتگو"
              aria-expanded={dial}
              onClick={() => {
                setDial((open) => !open);
                setMenu(null);
              }}
            >
              <Plus size={20} strokeWidth={2} className="composer__plus-icon" />
            </button>

            {/* The three chat actions stack above the plus, one by one. */}
            {dial && (
              <div className="composer__actions" aria-label="ابزارهای گفتگو">
                <div className="tool-menu-wrap composer__actions-item" style={{ "--dial-i": 0 } as CSSProperties}>
                  <ToolsMenuButton onOpenConnections={onOpenConnections} openRequest={toolsRequest} />
                </div>
                {pro && (
                  <div className="tool-menu-wrap composer__actions-item" style={{ "--dial-i": 1 } as CSSProperties}>
                    <button
                      type="button"
                      className={`composer__actions-btn${menu === "units" ? " is-active" : ""}`}
                      aria-label="واحدها و تیم‌ها"
                      aria-expanded={menu === "units"}
                      onClick={() => setMenu((current) => (current === "units" ? null : "units"))}
                    >
                      <UsersRound size={20} strokeWidth={1.7} />
                    </button>
                    <ComposerUnitsMenu open={menu === "units"} onClose={close} controller={organization} />
                  </div>
                )}
                <div className="tool-menu-wrap composer__actions-item" style={{ "--dial-i": 2 } as CSSProperties}>
                  <button
                    type="button"
                    className={`composer__actions-btn${menu === "teams" ? " is-active" : ""}`}
                    aria-label="مدل و سطح تحلیل تیم‌ها"
                    aria-expanded={menu === "teams"}
                    onClick={() => setMenu((current) => (current === "teams" ? null : "teams"))}
                  >
                    <SlidersHorizontal size={20} strokeWidth={1.7} />
                  </button>
                  <ComposerTeamSettingsMenu open={menu === "teams"} onClose={close} controller={organization} />
                </div>
              </div>
            )}
          </div>
        )}

        <div className="composer__box">
          <div className="composer__inline">
            {/* Route selection: Pro stores it in the organization; chat keeps its own pick.
                Collapsed, it opens the text row; expanded, it joins the bottom action row. */}
            {!expanded && (
              <div className="tool-menu-wrap composer__model-wrap">
                <button
                  className={`icon-btn icon-btn--model-slot ${selectedModel ? "icon-btn--model" : ""} ${menu === "model" ? "icon-btn--active" : ""}`}
                  aria-label="انتخاب مدل"
                  aria-expanded={menu === "model"}
                  onClick={() => setMenu((current) => (current === "model" ? null : "model"))}
                >
                  <ModelBrandMark route={selectedModel} />
                  <ChevronDown size={16} strokeWidth={1.8} className="composer__model-caret" />
                </button>
                <ComposerModelMenu
                  open={menu === "model"}
                  onClose={close}
                  routes={organization.routes}
                  selected={selectedModel}
                  onSelect={selectModel}
                  saving={organization.saving}
                  error={organization.error}
                  models={organization.models}
                  providers={organization.providers}
                />
              </div>
            )}

            <textarea
              ref={areaRef}
              rows={1}
              value={text}
              aria-placeholder="پیام"
              onChange={(e) => {
                setText(e.target.value);
                setAtDismissed(false);
                setHeldRoomy(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape" && dial) {
                  e.preventDefault();
                  setDial(false);
                  setMenu(null);
                  return;
                }
                if (e.key === "Escape" && atOpen) {
                  e.preventDefault();
                  setAtDismissed(true);
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              aria-label="ورودی پیام"
            />

            {!expanded && (
              <div className="composer__group composer__group--end">
                <button type="button" className="icon-btn" aria-label="میکروفن" onClick={() => areaRef.current?.focus()}>
                  <Mic size={20} strokeWidth={1.6} />
                </button>
              </div>
            )}
          </div>

          {/* Roomy state: text on top, every action in one row under it —
              tools, units & teams, team analysis, model route, mic, and the
              round send at the row's end, all inside the box. */}
          {expanded && (
            <div className="composer__tools">
              <div className="tool-menu-wrap">
                <ToolsMenuButton onOpenConnections={onOpenConnections} openRequest={toolsRequest} />
              </div>
              {pro && (
                <div className="tool-menu-wrap">
                  <button
                    type="button"
                    className={`icon-btn${menu === "units" ? " icon-btn--active" : ""}`}
                    aria-label="واحدها و تیم‌ها"
                    aria-expanded={menu === "units"}
                    onClick={() => setMenu((current) => (current === "units" ? null : "units"))}
                  >
                    <UsersRound size={20} strokeWidth={1.7} />
                  </button>
                  <ComposerUnitsMenu open={menu === "units"} onClose={close} controller={organization} />
                </div>
              )}
              <div className="tool-menu-wrap">
                <button
                  type="button"
                  className={`icon-btn${menu === "teams" ? " icon-btn--active" : ""}`}
                  aria-label="مدل و سطح تحلیل تیم‌ها"
                  aria-expanded={menu === "teams"}
                  onClick={() => setMenu((current) => (current === "teams" ? null : "teams"))}
                >
                  <SlidersHorizontal size={20} strokeWidth={1.7} />
                </button>
                <ComposerTeamSettingsMenu open={menu === "teams"} onClose={close} controller={organization} />
              </div>
              <div className="tool-menu-wrap composer__model-wrap">
                <button
                  className={`icon-btn icon-btn--model-slot ${selectedModel ? "icon-btn--model" : ""} ${menu === "model" ? "icon-btn--active" : ""}`}
                  aria-label="انتخاب مدل"
                  aria-expanded={menu === "model"}
                  onClick={() => setMenu((current) => (current === "model" ? null : "model"))}
                >
                  <ModelBrandMark route={selectedModel} />
                  <ChevronDown size={16} strokeWidth={1.8} className="composer__model-caret" />
                </button>
                <ComposerModelMenu
                  open={menu === "model"}
                  onClose={close}
                  routes={organization.routes}
                  selected={selectedModel}
                  onSelect={selectModel}
                  saving={organization.saving}
                  error={organization.error}
                  models={organization.models}
                  providers={organization.providers}
                />
              </div>
              <button type="button" className="icon-btn" aria-label="میکروفن" onClick={() => areaRef.current?.focus()}>
                <Mic size={20} strokeWidth={1.6} />
              </button>

              <div className="composer__send-wrap">
                <button
                  className={`send-btn ${stopMode ? "send-btn--running" : ""} ${stopping ? "send-btn--stopping" : ""}`}
                  onClick={stopMode ? onStop : submit}
                  aria-busy={stopping || undefined}
                  aria-label={stopMode ? (stopping ? "در حال توقف…" : "توقف عملیات") : "ارسال پیام"}
                >
                  {stopMode ? <span className="send-btn__stop" aria-hidden="true" /> : <ArrowUp size={20} strokeWidth={2} />}
                  <span className="sr-only">{stopMode ? (stopping ? "Stopping" : "Stop") : "Send"}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {!expanded && (
          <div className="composer__send-wrap">
            <button
              className={`send-btn ${stopMode ? "send-btn--running" : ""} ${stopping ? "send-btn--stopping" : ""}`}
              onClick={stopMode ? onStop : submit}
              aria-busy={stopping || undefined}
              aria-label={stopMode ? (stopping ? "در حال توقف…" : "توقف عملیات") : "ارسال پیام"}
            >
              {stopMode ? <span className="send-btn__stop" aria-hidden="true" /> : <ArrowUp size={20} strokeWidth={2} />}
              <span className="sr-only">{stopMode ? (stopping ? "Stopping" : "Stop") : "Send"}</span>
            </button>
          </div>
        )}
      </div>

      <input id="file-input" type="file" hidden />
    </div>
  );
}
