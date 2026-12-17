/**
 * Dock for the Live Activity Sheet: it owns the one-second clock, builds the
 * mission projection from the controller's real data and opens the same task
 * drawer and artifact viewer the conversation uses.
 *
 * Rendered directly above the composer in Agent Pro mode only.
 */

import { useMemo, useState } from "react";
import type { NeuromeshController } from "../../hooks/useNeuromeshMission";
import { useNowTick } from "../../hooks/useNowTick";
import { buildMissionTimeline, type TimelineArtifact } from "../../lib/missionTimeline";
import { AgentActivitySheet } from "./AgentActivitySheet";
import { ArtifactViewer } from "./ArtifactViewer";
import { TaskDetailsPanel } from "./TaskDetailsPanel";

const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

interface Props {
  controller: NeuromeshController;
}

export function AgentActivityDock({ controller }: Props) {
  const { mission, events, hierarchy, result, connection } = controller;
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [openArtifact, setOpenArtifact] = useState<TimelineArtifact | null>(null);

  const live = mission !== null && !TERMINAL_STATUSES.has(mission.status);
  const now = useNowTick(live);
  const timeline = useMemo(
    () => buildMissionTimeline({ mission, events, hierarchy, result, now }),
    [mission, events, hierarchy, result, now],
  );

  if (!mission) return null;

  const openTask = openTaskId ? timeline.tasks.find((task) => task.taskId === openTaskId) ?? null : null;

  return (
    <div className="las-dock">
      <AgentActivitySheet
        timeline={timeline}
        events={events}
        connection={connection}
        onOpenTask={setOpenTaskId}
        onOpenArtifact={setOpenArtifact}
      />
      <TaskDetailsPanel task={openTask} tasks={timeline.tasks} onClose={() => setOpenTaskId(null)} onOpenArtifact={setOpenArtifact} />
      <ArtifactViewer artifact={openArtifact} onClose={() => setOpenArtifact(null)} />
    </div>
  );
}
