import { useEffect, useRef, useState } from "react";
import { ChatHeader } from "./components/ChatHeader";
import { ChatMessages } from "./components/ChatMessages";
import { StartScreen } from "./components/StartScreen";
import { MessageInput } from "./components/MessageInput";
import { Sidebar } from "./components/Sidebar";
import { WorkspaceApp } from "./workspace/WorkspaceApp";
import { MaxBotsScreen } from "./components/max/MaxBotsScreen";
import { ConnectionsApp } from "./connections/ConnectionsApp";
import { ServicesPanel } from "./services/ServicesPanel";
import { RuntimePanel } from "./runtime/RuntimePanel";
import { NeuromeshConversation } from "./components/neuromesh/NeuromeshConversation";
import { AgentActivityDock } from "./components/neuromesh/AgentActivityDock";
import { MissionExplorer } from "./components/neuromesh/MissionExplorer";
import { useChatEngine } from "./hooks/useChatEngine";
import { useNeuromeshMission } from "./hooks/useNeuromeshMission";
import { useNeuromeshOrganization } from "./hooks/useNeuromeshOrganization";
import { TERMINAL_STATUSES } from "./api/neuromesh";
import { CHAT_MODES, type ChatMode } from "./data/mock";

const MODE_KEY = "agent-ui.mode";
const THEME_KEY = "agent-ui.theme";

function loadMode(): ChatMode {
  if (typeof localStorage === "undefined") return "agent";
  const stored = localStorage.getItem(MODE_KEY);
  return CHAT_MODES.some((entry) => entry.id === stored) ? (stored as ChatMode) : "agent";
}

function loadDark(): boolean {
  if (typeof localStorage === "undefined") return false;
  return localStorage.getItem(THEME_KEY) === "dark";
}

export default function App() {
  const engine = useChatEngine();
  const neuromesh = useNeuromeshMission();
  const organization = useNeuromeshOrganization();
  const [mode, setMode] = useState<ChatMode>(loadMode);
  /** One light/dark surface for every path (free chat, lite, pro and max). */
  const [appDark, setAppDark] = useState<boolean>(loadDark);
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(
    () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(min-width: 1200px)").matches,
  );
  const [ideOpen, setIdeOpen] = useState(false);
  /** A file named in a chat answer: the IDE opens on it (each click is a new request). */
  const [ideFile, setIdeFile] = useState<{ path: string; at: number } | null>(null);
  const openWorkspaceFile = (path: string) => {
    setIdeFile({ path, at: Date.now() });
    setIdeOpen(true);
  };
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [servicesOpen, setServicesOpen] = useState(false);
  const [runtimeOpen, setRuntimeOpen] = useState(false);
  const [maxImmersive, setMaxImmersive] = useState(false);
  /** The model picked for this conversation: retried replies reuse it. */
  const [pickedModel, setPickedModel] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLElement>(null);

  const hasMessages = engine.active.messages.length > 0;
  const proBusy = neuromesh.mission
    ? !TERMINAL_STATUSES.has(neuromesh.mission.status) && neuromesh.mission.status !== "paused"
    : neuromesh.connection === "creating";

  useEffect(() => {
    if (typeof localStorage !== "undefined") localStorage.setItem(MODE_KEY, mode);
  }, [mode]);

  useEffect(() => {
    // Scroll the message column itself, never the page: scrollIntoView also
    // scrolls every ancestor that can move, which on a phone nudges the whole
    // shell (composer included) up and down as each message lands.
    const body = bodyRef.current;
    if (body) body.scrollTo({ top: body.scrollHeight, behavior: "smooth" });
  }, [engine.active.messages, neuromesh.events]);

  useEffect(() => {
    document.documentElement.dataset.theme = appDark ? "dark" : "light";
  }, [appDark]);

  const toggleTheme = () => {
    setAppDark((current) => {
      const next = !current;
      if (typeof localStorage !== "undefined") localStorage.setItem(THEME_KEY, next ? "dark" : "light");
      return next;
    });
  };

  return (
    <div className={`app app--${appDark ? "dark" : "light"}${ideOpen || connectionsOpen || servicesOpen || runtimeOpen ? " app--covered" : ""}${sidebarOpen ? " app--sidebar" : ""}${mode === "max" ? (appDark ? " app--max app--max-dark" : " app--max") : ""}`}>
      {!(mode === "max" && maxImmersive) && (
        <ChatHeader
          mode={mode}
          dark={appDark}
          onToggleTheme={toggleTheme}
          onModeChange={setMode}
          onOpenSidebar={() => setSidebarOpen(true)}
          onNewChat={() => {
            if (mode === "pro") neuromesh.forget();
            else engine.newChat();
          }}
        />
      )}

      <main ref={bodyRef} className={`chat-body${mode === "max" ? " chat-body--bots" : ""}${mode === "max" && maxImmersive ? " chat-body--immersive" : ""}`}>
        {mode === "max" ? (
          <MaxBotsScreen dark={appDark} onToggleTheme={toggleTheme} onImmersiveChange={setMaxImmersive} />
        ) : mode === "pro" ? (
          <NeuromeshConversation controller={neuromesh} onOpenExplorer={() => setExplorerOpen(true)} />
        ) : !hasMessages ? (
          <StartScreen />
        ) : (
          <ChatMessages
            messages={engine.active.messages}
            workflow={engine.active.workflow}
            running={engine.running}
            history={engine.history}
            typewriter={mode === "chat"}
            onOpenWorkspace={() => setIdeOpen(true)}
            onOpenFile={openWorkspaceFile}
            onRetry={(messageId) => {
              // Re-send the request that produced this reply: the latest user
              // message above it, with the model picked for this conversation.
              const all = engine.active.messages;
              const idx = all.findIndex((mm) => mm.id === messageId);
              const prompt = [...all.slice(0, idx)].reverse().find((mm) => mm.role === "user");
              if (prompt) engine.send(prompt.content, mode === "agent", pickedModel);
            }}
            onConnectionResolved={engine.handleConnectionResolved}
            onConnectionDenied={engine.handleConnectionDenied}
          />
        )}
        <div ref={bottomRef} />
      </main>

      {mode !== "max" && (
        <footer className="chat-footer">
          {mode === "pro" && <AgentActivityDock controller={neuromesh} />}
          <MessageInput
            running={mode === "pro" ? neuromesh.busy || proBusy : engine.running}
            stopping={mode === "pro" && neuromesh.stopState === "requested"}
            onSend={(t, model) => {
              setPickedModel(model);
              if (mode === "pro") void neuromesh.start({ objective: t, mode: "pro", model_route: model ?? undefined });
              else engine.send(t, mode === "agent", model);
            }}
            onStop={mode === "pro" ? () => void neuromesh.cancel() : engine.stop}
            organization={organization}
            pro={mode === "pro"}
            onOpenConnections={() => setConnectionsOpen(true)}
          />
        </footer>
      )}

      <Sidebar
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        conversations={
          mode === "pro"
            ? neuromesh.missions.map((entry) => ({ id: entry.id, title: entry.title }))
            : mode === "max"
              ? []
              : engine.conversations.filter((entry) => entry.messages.length > 0)
        }
        activeId={mode === "pro" ? neuromesh.mission?.id ?? "" : mode === "max" ? "" : engine.activeId}
        onSelect={(id) => {
          if (mode === "pro") void neuromesh.openMission(id);
          else if (mode !== "max") engine.setActiveId(id);
        }}
        emptyLabel={
          mode === "pro"
            ? "هنوز مأموریتی در مسیر ایجنت حرفه‌ای نیست"
            : mode === "max"
              ? "تاریخچهٔ گفتگوهای ایجنت مکس داخل هر Bot و گروه نمایش داده می‌شود"
              : "هنوز گفتگویی در مسیر ایجنت سبک نیست"
        }
        onOpenConnections={() => setConnectionsOpen(true)}
        onOpenServices={() => setServicesOpen(true)}
        onOpenMax={() => setMode("max")}
        onOpenWorkspace={() => setIdeOpen(true)}
        onOpenRuntime={() => setRuntimeOpen(true)}
        onOpenExplorer={() => setExplorerOpen(true)}
        dark={appDark}
        onToggleTheme={toggleTheme}
      />

      <WorkspaceApp open={ideOpen} initialFile={ideFile} onClose={() => setIdeOpen(false)} />
      <ConnectionsApp open={connectionsOpen} onClose={() => setConnectionsOpen(false)} />
      <ServicesPanel open={servicesOpen} onClose={() => setServicesOpen(false)} />
      <RuntimePanel open={runtimeOpen} onClose={() => setRuntimeOpen(false)} />

      <MissionExplorer
        open={explorerOpen}
        onClose={() => setExplorerOpen(false)}
        hierarchy={neuromesh.hierarchy}
        onRefresh={() => void neuromesh.refreshHierarchy()}
      />
    </div>
  );
}
