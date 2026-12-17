/**
 * Test-only fault injection harness (Stage 3 operational validation).
 *
 * A deterministic decorator around the existing `SpecialistCaller` inference
 * boundary. It fails the first `failTurns` specialist task turns with a
 * controlled transient `SpecialistCallError`, then delegates every later turn —
 * including the recovery attempt — to the real inner caller unchanged.
 *
 * Isolation contract (proven by tests/neuromesh-fault-injection-harness.test.ts):
 * - The harness lives only under `tests/`; no module under `src/` imports it.
 * - It is constructed directly by the test runner and passed through the
 *   existing `TeamRunOptions.specialistCaller` seam. There is no production
 *   HTTP route, request-schema field, organization setting or runtime
 *   configuration that can create or activate it.
 * - Injection is recorded ONLY in this session's marker file (test evidence):
 *   no production model, execution or mission event is fabricated. The fault
 *   surfaces to the run as an ordinary `SpecialistCallError` through the real
 *   failure path (classifySpecialistFailure → attempt failure → evidence).
 * - `dispose()` removes the marker directory, so a test leaves no active fault
 *   state behind. Every test creates its own session with a unique marker id.
 */
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { SpecialistCallError, type SpecialistCaller } from '../../src/agent-core/team-orchestrator';
import type { SpecialistFailureKind } from '../../src/agent-core/team-orchestrator';

export interface FaultScenario {
  /** Number of initial specialist TASK turns (tools present) that fail. Reviewer/prose turns never fail. */
  failTurns: number;
  /** Controlled failure kind; `provider_error` is a transient provider failure. */
  errorKind?: SpecialistFailureKind;
  message?: string;
}

export type HarnessState = 'inactive' | 'fault-injected' | 'clean';

interface MarkerContent {
  marker_id: string;
  task_turns: number;
  total_turns: number;
  faults: number[];
  updated_at: string;
}

const MARKER_PREFIX = 'freepi-fault-harness-';

export interface FaultInjectionSession {
  /** Unique per-session marker id; written only into the test marker file. */
  readonly markerId: string;
  readonly markerPath: string;
  /** The decorated caller to pass as `TeamRunOptions.specialistCaller`. */
  readonly caller: SpecialistCaller;
  /** Reads back the marker evidence; `null` when absent (never written, or disposed). */
  readMarker(): MarkerContent | null;
  state(): HarnessState;
  /** Removes the marker directory: no active fault state survives the test. */
  dispose(): void;
}

export function createFaultInjectionHarness(inner: SpecialistCaller, scenario: FaultScenario): FaultInjectionSession {
  const markerId = `${MARKER_PREFIX}${randomUUID()}`;
  const dir = mkdtempSync(join(tmpdir(), 'freepi-fault-harness-'));
  const markerPath = join(dir, 'marker.json');
  let totalTurns = 0;
  let taskTurns = 0;
  const faults: number[] = [];
  let disposed = false;

  const writeMarker = (): void => {
    if (disposed) return;
    const content: MarkerContent = {
      marker_id: markerId,
      task_turns: taskTurns,
      total_turns: totalTurns,
      faults: [...faults],
      updated_at: new Date().toISOString(),
    };
    writeFileSync(markerPath, JSON.stringify(content, null, 2));
  };

  const caller: SpecialistCaller = {
    call: async (opts) => {
      totalTurns += 1;
      const isTaskTurn = opts.tools.length > 0;
      if (isTaskTurn) {
        taskTurns += 1;
        if (taskTurns <= scenario.failTurns) {
          faults.push(taskTurns);
          writeMarker();
          throw new SpecialistCallError(
            scenario.errorKind ?? 'provider_error',
            scenario.message ?? `injected transient provider error (fault #${taskTurns})`,
          );
        }
        // Evidence of the delegated (unfaulted) turn, so the marker shows the
        // recovery attempt went to the real inner caller.
        writeMarker();
      }
      return inner.call(opts);
    },
  };

  return {
    markerId,
    markerPath,
    caller,
    readMarker(): MarkerContent | null {
      if (!existsSync(markerPath)) return null;
      const parsed = JSON.parse(readFileSync(markerPath, 'utf8')) as MarkerContent;
      // A marker from another session is not this session's evidence.
      return parsed.marker_id === markerId ? parsed : null;
    },
    state(): HarnessState {
      if (disposed) return 'inactive';
      return faults.length > 0 ? 'fault-injected' : 'clean';
    },
    dispose(): void {
      disposed = true;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Marker prefix exported for the production-isolation scan only (tests scan src/ for it). */
export const FAULT_MARKER_PREFIX = MARKER_PREFIX;
