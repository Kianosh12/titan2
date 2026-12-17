/**
 * Public surface of the engineering-organization evaluation.
 *
 * Additive: nothing here changes an agent, a contract or the organization.
 */
export * from './types.js';
export { buildEvaluationProfile, buildEvaluationProfiles, evaluationProfileFor, distinctiveVocabulary } from './profiles.js';
export { buildScenarios, buildAllScenarios, OUTPUT_CONTRACT } from './scenarios.js';
export { gradeScenario, GRADERS, GRADER_IDS } from './graders.js';
export { scoreAgent, verdictFor, normalizedScore, CRITERION_GRADERS, CRITICAL_GRADERS } from './scoring.js';
export { parseTranscript, extractJsonObject, openRouterInvoker, noInvoker } from './invoker.js';
export type { ModelInvoker, InvokeRequest, InvokeResponse, OpenRouterOptions } from './invoker.js';
export { runEvaluation, renderSystemPrompt, promptFingerprint } from './runner.js';
export type { RunnerOptions, RunnerResult } from './runner.js';
export { evaluateSubAgentsStatically } from './static-eval.js';
export type { StaticSubAgentReport } from './static-eval.js';
export { buildCollaborationCases, gradeCollaboration } from './collaboration.js';
export type { CollaborationCase, CollaborationKind, CollaborationResult, TurnAnswer } from './collaboration.js';
export { buildReport, renderReportMarkdown } from './report.js';
export type { EvaluationReport, GapFinding, GroupSummary, TagSummary, VerdictCounts } from './report.js';
