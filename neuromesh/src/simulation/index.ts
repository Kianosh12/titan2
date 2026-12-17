/**
 * Stage 5 P3 — simulation, one entry point.
 *
 * The Library half of the layer: contracts, scenarios, the engine, the paired
 * comparison and the validator. The Worker half lives alongside the API worker
 * and persists runs through the existing simulation store and routes.
 */
export {
  DIMENSION_DIRECTION,
  EVALUATION_PROTOCOL_VERSION,
  EXECUTION_KINDS,
  METRIC_DIMENSIONS,
  SCENARIO_CONTRACT_VERSION,
  SCENARIO_KINDS,
  SCENARIO_SPLITS,
  SIMULATION_CONTRACT_VERSION,
  SIMULATION_DIMENSIONS,
  SIMULATION_NEVER_ACTIVATES,
  SimulationError,
  assertNoHoldoutLeakage,
  assertProtocolDeclaredFirst,
  assertScenario,
  isScenarioKind,
  isScenarioSplit,
  protocolDigestInput,
  runSucceeded,
  type Arm,
  type DimensionComparison,
  type DimensionRule,
  type EvaluationProtocol,
  type ExecutionKind,
  type MetricId,
  type MetricObservation,
  type ObservationSource,
  type OrganizationArm,
  type PairedComparison,
  type ScenarioCriterion,
  type ScenarioEvidenceSource,
  type ScenarioKind,
  type ScenarioRequirement,
  type ScenarioSet,
  type ScenarioSplit,
  type SeriesSummary,
  type SimulationDimension,
  type SimulationEvidence,
  type SimulationRun,
  type SimulationRunDraft,
  type SimulationRunStatus,
  type SimulationScenario,
  type SimulationTrial,
  type ValidationDecision,
  type ValidationFinding,
  type ValidationReport,
} from './contracts.js';
export {
  CAPABILITY_SPECIALTIES,
  capabilityCoverage,
  collaborationOverhead,
  droppedTeams,
  lostCapabilities,
  readOrganization,
  routeReach,
  specialtyCoverage,
  type OrganizationView,
  type TeamView,
} from './organization.js';
export {
  benchmarkScenario,
  defineScenarioSet,
  groupByMission,
  judgingScenarios,
  missionScenario,
  syntheticScenario,
  type BenchmarkScenarioInput,
  type MissionScenarioOptions,
  type SyntheticScenarioInput,
} from './scenarios.js';
export {
  NeuromeshScenarioExecutor,
  failedOutcome,
  type ScenarioExecutionInput,
  type ScenarioExecutor,
  type TrialOutcome,
} from './executors.js';
export {
  SimulationControl,
  deriveSeed,
  runSimulation,
  trialId,
  type RunSimulationInput,
  type SimulationOutcome,
  type SimulationSink,
} from './engine.js';
export { compareRun, mulberry32, summarize, type CompareInput } from './comparison.js';
export { validateRun, type ValidateInput, type ValidationOutcome } from './validation.js';
