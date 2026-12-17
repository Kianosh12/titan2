import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Bot as BotGlyph, Plus, Search, UsersRound } from "lucide-react";
import { BotMark, type Bot } from "./BotMark";
import { CreateGroupScreen } from "./CreateGroupScreen";
import { GroupChatScreen } from "./GroupChatScreen";
import type { ResolvedMember } from "./GroupSettingsScreen";
import { MaxBotChat } from "./MaxBotChat";
import { NewBotScreen } from "./NewBotScreen";
import { botClient, NoraApiError } from "../../lib/bots/botClient";
import { toScreenBot, type BotWithId } from "../../lib/bots/screenBot";
import { loadGroups, updateGroup, type BotGroup } from "../../lib/bots/groupStore";
import { loadBotOrder, reconcileBotOrder, saveBotOrder } from "../../lib/bots/botOrderStore";
import "./max-bots.css";

/**
 * The "many bots" screen: a row of favourite bots, then every bot with its
 * latest result. Tapping any of them opens that bot's conversation page.
 */

type BotListRow =
  | { key: string; kind: "bot"; bot: Bot }
  | { key: string; kind: "group"; group: BotGroup };

interface PressState {
  key: string;
  pointerId: number;
  startX: number;
  startY: number;
  lastY: number;
  timer: number;
  active: boolean;
  selectedAtStart: boolean;
  moved: boolean;
  raf: number | null;
  element: HTMLButtonElement;
  onMove: (event: PointerEvent) => void;
  onEnd: (event: PointerEvent) => void;
  onTouchMove: (event: TouchEvent) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}

/** The round face in the mockup's top-left corner, drawn rather than photographed. */
export function MaxBotsScreen({
  dark,
  onToggleTheme,
  onImmersiveChange,
}: {
  dark: boolean;
  onToggleTheme: () => void;
  onImmersiveChange?: (immersive: boolean) => void;
}) {
  const [openBot, setOpenBot] = useState<Bot | null>(null);
  const [creating, setCreating] = useState(false);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [openGroup, setOpenGroup] = useState<BotGroup | null>(null);
  const [savedBots, setSavedBots] = useState<BotWithId[]>([]);
  const [botsLoaded, setBotsLoaded] = useState(false);
  const [groups, setGroups] = useState<BotGroup[]>([]);
  useEffect(() => {
    let cancelled = false;
    loadGroups().then((loaded) => {
      if (!cancelled) setGroups(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const plusRef = useRef<HTMLDivElement>(null);
  const immersive = creating || creatingGroup || openGroup !== null || openBot !== null;

  const refreshBots = useCallback(() => {
    botClient()
      .ensureDefaultBot()
      .then(() => botClient().listBots())
      .then((list) => {
        setBackendError(null);
        setSavedBots(list.map((bot) => toScreenBot(bot)));
        setBotsLoaded(true);
      })
      .catch((error: unknown) => {
        setBotsLoaded(true);
        const isAuthError = error instanceof NoraApiError && (error.status === 401 || error.status === 403);
        const detail = error instanceof Error ? error.message.trim() : "";
        if (isAuthError) {
          setBackendError(
            detail.length > 0
              ? `احراز هویت Backend Nora ناموفق بود — ${detail}`
              : "احراز هویت Backend Nora ناموفق بود",
          );
          return;
        }
        // Keep whatever bots are already on screen when the Nora API is unavailable,
        // but surface the backend failure instead of hiding it behind local bots.
        setBackendError(detail.length > 0 ? `اتصال به Backend Nora برقرار نشد — ${detail}` : "اتصال به Backend Nora برقرار نشد");
      });
  }, []);

  useEffect(() => {
    refreshBots();
  }, [refreshBots]);

  const allBots: Bot[] = savedBots;
  const memberOptions = savedBots.map((bot) => ({ id: bot.botId, bot }));
  const resolveMembers = (group: BotGroup): ResolvedMember[] =>
    group.memberIds
      .map((id) => memberOptions.find((option) => option.id === id))
      .filter((option): option is { id: string; bot: BotWithId } => option !== undefined)
      .map(({ id, bot }) => ({
        id,
        bot,
        admin: group.adminIds.includes(id),
        muted: group.mutedIds.includes(id),
      }));

  useEffect(() => {
    onImmersiveChange?.(immersive);
  }, [immersive, onImmersiveChange]);

  useEffect(() => () => onImmersiveChange?.(false), [onImmersiveChange]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!plusRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const [orderKeys, setOrderKeys] = useState<string[]>(() => loadBotOrder());
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selectedKeyRef = useRef<string | null>(null);
  selectedKeyRef.current = selectedKey;
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const dragStateRef = useRef<PressState | null>(null);
  const suppressClickRef = useRef(false);

  const dynamicEntries = [
    ...savedBots
      .filter((bot) => !bot.isDefault)
      .map((bot) => ({
        key: `bot:${bot.botId}`,
        createdAt: bot.createdAt ?? "",
        row: { key: `bot:${bot.botId}`, kind: "bot" as const, bot },
      })),
    ...groups.map((group) => ({
      key: `group:${group.id}`,
      createdAt: group.createdAt ?? "",
      row: { key: `group:${group.id}`, kind: "group" as const, group },
    })),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const rowByKey = new Map<string, BotListRow>();
  for (const entry of dynamicEntries) rowByKey.set(entry.key, entry.row);
  const baseKeys = dynamicEntries.map((entry) => entry.key);
  const effectiveKeys = reconcileBotOrder(orderKeys, baseKeys);
  const visibleKeys = effectiveKeys.filter((key) => rowByKey.has(key));
  const orderedRows = visibleKeys
    .map((key) => rowByKey.get(key))
    .filter((row): row is BotListRow => row !== undefined);
  const orderRef = useRef<string[]>([]);
  orderRef.current = visibleKeys;
  const effectiveSignature = effectiveKeys.join("\u0000");

  useEffect(() => {
    if (!botsLoaded) return;
    if (orderKeys.join("\u0000") !== effectiveSignature) setOrderKeys(effectiveKeys);
    saveBotOrder(effectiveKeys);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveSignature, botsLoaded]);

  const updateDragTarget = useCallback((clientY: number) => {
    const state = dragStateRef.current;
    if (state === null || !state.active) return;
    const order = orderRef.current;
    const others = order.filter((key) => key !== state.key);
    let insertAt = others.length;
    for (let index = 0; index < others.length; index += 1) {
      const element = rowRefs.current.get(others[index]);
      if (element === undefined) continue;
      const rect = element.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        insertAt = index;
        break;
      }
    }
    const next = [...others.slice(0, insertAt), state.key, ...others.slice(insertAt)];
    if (next.join("\u0000") === order.join("\u0000")) return;
    orderRef.current = next;
    setOrderKeys(next);
    saveBotOrder(next);
  }, []);

  const stopDrag = useCallback(() => {
    const state = dragStateRef.current;
    if (state === null) return;
    dragStateRef.current = null;
    window.clearTimeout(state.timer);
    window.removeEventListener("pointermove", state.onMove);
    window.removeEventListener("pointerup", state.onEnd);
    window.removeEventListener("pointercancel", state.onEnd);
    window.removeEventListener("keydown", state.onKeyDown);
    document.removeEventListener("touchmove", state.onTouchMove);
    if (state.raf !== null) window.cancelAnimationFrame(state.raf);
    if (state.active) {
      try {
        state.element.releasePointerCapture(state.pointerId);
      } catch {
        // Pointer capture may already be released by the browser.
      }
      setDraggingKey(null);
      if (state.selectedAtStart && !state.moved) {
        setSelectedKey(null);
      }
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    }
  }, []);

  const moveSelectedToRow = useCallback((selected: string, targetKey: string) => {
    const order = orderRef.current;
    const fromIndex = order.indexOf(selected);
    const targetIndex = order.indexOf(targetKey);
    if (fromIndex < 0 || targetIndex < 0 || fromIndex === targetIndex) return;
    const others = order.filter((key) => key !== selected);
    const insertAt = Math.min(targetIndex, others.length);
    const next = [...others.slice(0, insertAt), selected, ...others.slice(insertAt)];
    orderRef.current = next;
    setOrderKeys(next);
    saveBotOrder(next);
  }, []);

  const beginPress = useCallback(
    (key: string, event: ReactPointerEvent<HTMLButtonElement>) => {
      if (dragStateRef.current !== null) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const element = event.currentTarget;
      const state: PressState = {
        key,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastY: event.clientY,
        timer: 0,
        active: false,
        selectedAtStart: selectedKeyRef.current === key,
        moved: false,
        raf: null,
        element,
        onMove: () => undefined,
        onEnd: () => undefined,
        onTouchMove: () => undefined,
        onKeyDown: () => undefined,
      };
      state.onMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== state.pointerId) return;
        state.lastY = moveEvent.clientY;
        if (!state.active) {
          const dx = moveEvent.clientX - state.startX;
          const dy = moveEvent.clientY - state.startY;
          if (dx * dx + dy * dy > 100) stopDrag();
          return;
        }
        const dx = moveEvent.clientX - state.startX;
        const dy = moveEvent.clientY - state.startY;
        if (dx * dx + dy * dy > 16) state.moved = true;
        moveEvent.preventDefault();
        if (state.moved) updateDragTarget(moveEvent.clientY);
      };
      state.onEnd = (endEvent: PointerEvent) => {
        if (endEvent.pointerId === state.pointerId) stopDrag();
      };
      state.onTouchMove = (touchEvent: TouchEvent) => {
        if (!state.active) return;
        touchEvent.preventDefault();
        const touch = touchEvent.touches[0];
        if (touch !== undefined) {
          state.lastY = touch.clientY;
          state.moved = true;
          updateDragTarget(touch.clientY);
        }
      };
      state.onKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === "Escape") {
          stopDrag();
          setSelectedKey(null);
        }
      };
      const activate = () => {
        if (dragStateRef.current !== state) return;
        state.active = true;
        if (!state.selectedAtStart) setSelectedKey(state.key);
        setDraggingKey(state.key);
        try {
          element.setPointerCapture(state.pointerId);
        } catch {
          // Window listeners still follow the pointer when capture is refused.
        }
        document.addEventListener("touchmove", state.onTouchMove, { passive: false });
        const tick = () => {
          if (dragStateRef.current !== state) return;
          const container = scrollRef.current;
          if (container !== null) {
            const rect = container.getBoundingClientRect();
            const edge = 64;
            let delta = 0;
            if (state.lastY < rect.top + edge) delta = -14;
            else if (state.lastY > rect.bottom - edge) delta = 14;
            if (delta !== 0) {
              const before = container.scrollTop;
              container.scrollTop = Math.max(0, before + delta);
              if (container.scrollTop !== before && state.moved) updateDragTarget(state.lastY);
            }
          }
          state.raf = window.requestAnimationFrame(tick);
        };
        state.raf = window.requestAnimationFrame(tick);
      };
      dragStateRef.current = state;
      window.addEventListener("pointermove", state.onMove, { passive: false });
      window.addEventListener("pointerup", state.onEnd);
      window.addEventListener("pointercancel", state.onEnd);
      window.addEventListener("keydown", state.onKeyDown);
      if (state.selectedAtStart) {
        activate();
      } else {
        state.timer = window.setTimeout(activate, 1000);
      }
    },
    [stopDrag, updateDragTarget],
  );

  useEffect(() => () => stopDrag(), [stopDrag]);

  useEffect(() => {
    if (selectedKey === null) return;
    const onKey = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === "Escape") setSelectedKey(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && scrollRef.current !== null && !scrollRef.current.contains(target)) {
        setSelectedKey(null);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [selectedKey]);

  const openRow = (key: string, action: () => void) => {
    if (suppressClickRef.current) return;
    const selected = selectedKeyRef.current;
    if (selected !== null && selected !== key) {
      moveSelectedToRow(selected, key);
      return;
    }
    if (selected === key) {
      setSelectedKey(null);
      return;
    }
    action();
  };

  const rowRef = (key: string) => (element: HTMLLIElement | null) => {
    if (element === null) rowRefs.current.delete(key);
    else rowRefs.current.set(key, element);
  };

  if (creatingGroup) {
    return (
      <CreateGroupScreen
        bots={memberOptions}
        onBack={() => setCreatingGroup(false)}
        onCreated={() => {
          loadGroups().then((loaded) => setGroups(loaded));
          setCreatingGroup(false);
        }}
      />
    );
  }

  if (openGroup) {
    return (
      <GroupChatScreen
        group={openGroup}
        members={resolveMembers(openGroup)}
        onBack={() => {
          setOpenGroup(null);
          loadGroups().then((loaded) => setGroups(loaded));
        }}
        onUpdateGroup={(next) => {
          void updateGroup(next).then(() => loadGroups().then((loaded) => setGroups(loaded)));
          setOpenGroup(next);
        }}
      />
    );
  }

  if (creating) {
    return (
      <NewBotScreen
        onBack={() => {
          setCreating(false);
          refreshBots();
        }}
        onCreated={() => {
          refreshBots();
        }}
        dark={dark}
        onToggleTheme={onToggleTheme}
      />
    );
  }

  if (openBot) {
    return (
      <MaxBotChat
        bot={openBot}
        bots={allBots}
        onBack={() => setOpenBot(null)}
        dark={dark}
        onToggleTheme={onToggleTheme}
      />
    );
  }

  return (
    <div
      className={`bots${draggingKey !== null ? " bots--reordering" : ""}${selectedKey !== null ? " bots--selecting" : ""}`}
      dir="ltr"
      ref={scrollRef}
    >
      <div className="bots__top">
        <span className="bots__top-spacer" aria-hidden="true" />
        <div className="bots__actions">
          <button type="button" className="bots__round" aria-label="جست‌وجوی دستیارها">
            <Search size={20} strokeWidth={2.2} />
          </button>
          <div className="bots__plus-wrap" ref={plusRef}>
            <button
              type="button"
              className="bots__round"
              aria-label="دستیار جدید یا ساخت گروه"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <Plus size={20} strokeWidth={2.2} />
            </button>
            {menuOpen && (
              <div className="bots__menu" role="menu" aria-label="ایجاد">
                <button
                  type="button"
                  role="menuitem"
                  className="bots__menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    setCreating(true);
                  }}
                >
                  <BotGlyph size={18} strokeWidth={2} aria-hidden="true" />
                  <span>New Bot</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="bots__menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    setCreatingGroup(true);
                  }}
                >
                  <UsersRound size={18} strokeWidth={2} aria-hidden="true" />
                  <span>Create Group</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {backendError !== null && (
        <div className="bots__alert" role="alert">
          {backendError}
        </div>
      )}

      <div className="bots__featured">
        {savedBots
          .filter((bot) => bot.isDefault)
          .map((bot) => (
            <button type="button" key={bot.botId} className="bots__fav" onClick={() => setOpenBot(bot)}>
              <BotMark bot={bot} size={92} />
              <span className="bots__fav-name">{bot.name}</span>
            </button>
          ))}
      </div>

      <ul className="bots__list">
        {orderedRows.map((row) => {
          const dragging = draggingKey === row.key;
          const selected = selectedKey === row.key;
          if (row.kind === "group") {
            const group = row.group;
            const members = resolveMembers(group);
            const lead = members.find((member) => member.id === group.supervisorId) ?? members[0];
            return (
              <li key={row.key} ref={rowRef(row.key)}>
                <button
                  type="button"
                  className={`bots__row${selected ? " bots__row--selected" : ""}${dragging ? " bots__row--dragging" : ""}`}
                  onPointerDown={(event) => beginPress(row.key, event)}
                  onContextMenu={(event) => event.preventDefault()}
                  onClick={() => openRow(row.key, () => setOpenGroup(group))}
                  aria-label={`باز کردن گروه ${group.name}`}
                  aria-pressed={selected}
                >
                  <span className="bots__grouprow-mark" aria-hidden="true">
                    {lead !== undefined ? (
                      <BotMark bot={lead.bot} size={44} />
                    ) : (
                      <span className="bots__grouprow-empty">
                        <UsersRound size={22} strokeWidth={2} />
                      </span>
                    )}
                    <span className="bots__groupbadge bots__groupbadge--sm">
                      <UsersRound size={9} strokeWidth={2.6} />
                    </span>
                  </span>
                  <span className="bots__text">
                    <span className="bots__head">
                      <span className="bots__name">{group.name}</span>
                      <span className="bots__time">Group</span>
                    </span>
                    <span className="bots__note">
                      {members.length === 0 ? "No members yet" : `${members.length} member${members.length === 1 ? "" : "s"}`}
                    </span>
                  </span>
                </button>
              </li>
            );
          }
          const bot = row.bot;
          return (
            <li key={row.key} ref={rowRef(row.key)}>
              <button
                type="button"
                className={`bots__row${selected ? " bots__row--selected" : ""}${dragging ? " bots__row--dragging" : ""}`}
                onPointerDown={(event) => beginPress(row.key, event)}
                onContextMenu={(event) => event.preventDefault()}
                onClick={() => openRow(row.key, () => setOpenBot(bot))}
                aria-pressed={selected}
              >
                <BotMark bot={bot} size={44} />
                <span className="bots__text">
                  <span className="bots__head">
                    <span className="bots__name">{bot.name}</span>
                    <span className="bots__time">{bot.time}</span>
                  </span>
                  <span className="bots__note">{bot.note}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
