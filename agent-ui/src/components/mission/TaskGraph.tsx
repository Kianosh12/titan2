import { useState } from "react";
import type { TaskNode } from "./mission-view";
import { statusTone, taskLabel } from "./mission-view";

/**
 * Phase G3 — the task graph drawn from the stored plan: one node per plan task,
 * one edge per `depends_on` entry that names another task of the same plan.
 * Levels are the longest dependency chains, so nothing is scheduled that waits
 * for a task below it. RTL: the first level sits on the right.
 */
export interface TaskGraphProps {
  nodes: TaskNode[];
  onSelect?: (taskId: string) => void;
}

const NODE_W = 132;
const NODE_H = 46;
const COL_GAP = 40;
const ROW_GAP = 18;
const PAD = 12;

export function TaskGraph({ nodes, onSelect }: TaskGraphProps) {
  const [hover, setHover] = useState<string | null>(null);
  if (!nodes.length) return null;

  const levels = nodes.map((node) => node.level);
  const maxLevel = Math.max(...levels);
  const columns = new Map<number, TaskNode[]>();
  for (const node of nodes) {
    const bucket = columns.get(node.level) ?? [];
    bucket.push(node);
    columns.set(node.level, bucket);
  }
  const rowCount = Math.max(...[...columns.values()].map((bucket) => bucket.length));
  const width = (maxLevel + 1) * (NODE_W + COL_GAP) - COL_GAP + PAD * 2;
  const height = rowCount * (NODE_H + ROW_GAP) - ROW_GAP + PAD * 2;

  const position = new Map<string, { x: number; y: number }>();
  for (const [level, bucket] of columns) {
    bucket.forEach((node, index) => {
      position.set(node.task_id, {
        x: PAD + (maxLevel - level) * (NODE_W + COL_GAP),
        y: PAD + index * (NODE_H + ROW_GAP),
      });
    });
  }

  const edges: { from: string; to: string; x1: number; y1: number; x2: number; y2: number }[] = [];
  for (const node of nodes) {
    const to = position.get(node.task_id);
    if (!to) continue;
    for (const dep of node.depends_on) {
      const from = position.get(dep);
      if (!from) continue;
      edges.push({
        from: dep,
        to: node.task_id,
        x1: from.x,
        y1: from.y + NODE_H / 2,
        x2: to.x + NODE_W,
        y2: to.y + NODE_H / 2,
      });
    }
  }

  return (
    <div className="task-graph-wrap" dir="rtl">
      <svg
        className="task-graph"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="گراف وابستگی تسک‌ها"
        preserveAspectRatio="xMidYMin meet"
      >
        {edges.map((edge) => (
          <path
            key={`${edge.from}->${edge.to}`}
            data-edge={`${edge.from}->${edge.to}`}
            d={`M ${edge.x1} ${edge.y1} C ${edge.x1 - COL_GAP / 2} ${edge.y1}, ${edge.x2 + COL_GAP / 2} ${edge.y2}, ${edge.x2} ${edge.y2}`}
            className={
              hover === edge.from || hover === edge.to ? "tg-edge tg-edge-active" : "tg-edge"
            }
          />
        ))}
        {nodes.map((node) => {
          const at = position.get(node.task_id);
          if (!at) return null;
          const status = node.view?.status ?? null;
          const tone = statusTone(status);
          return (
            <g
              key={node.task_id}
              className={`tg-node tg-${tone}`}
              transform={`translate(${at.x}, ${at.y})`}
              onMouseEnter={() => setHover(node.task_id)}
              onMouseLeave={() => setHover(null)}
              onClick={() => onSelect?.(node.task_id)}
              role="button"
              tabIndex={0}
              aria-label={`${node.task_id} — ${taskLabel(status)}`}
              data-task={node.task_id}
              data-status={status ?? "unknown"}
            >
              <rect width={NODE_W} height={NODE_H} rx={10} />
              <text x={NODE_W - 10} y={19} textAnchor="end" className="tg-id">
                {node.task_id.length > 16 ? `${node.task_id.slice(0, 15)}…` : node.task_id}
              </text>
              <foreignObject x={8} y={22} width={NODE_W - 16} height={20}>
                <div className="tg-status" title={taskLabel(status)}>
                  {taskLabel(status)}
                </div>
              </foreignObject>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
