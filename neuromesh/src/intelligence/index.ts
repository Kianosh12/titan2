/**
 * M2.5 — Model intelligence and adaptive cognitive planning.
 *
 * Public surface of the intelligence layer. Everything here is subordinate to
 * governance: selection produces a recommendation, revisions are bounded and
 * authority-preserving, and no module in this layer talks to a model provider.
 */

export * from './contracts.js';
export * from './policy.js';
export * from './evidence.js';
export * from './registry.js';
export * from './selection.js';
export * from './resources.js';
export * from './plan-authority.js';
export * from './replanning.js';
export * from './runtime.js';
export * from './governance.js';
