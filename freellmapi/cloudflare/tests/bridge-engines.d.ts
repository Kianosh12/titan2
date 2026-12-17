// Ambient declarations for the bridge's plain-JS engine modules, imported by
// the integration tests. The engines are real CommonJS/ESM JS; these describe
// the surface the tests use.
declare module '../../bridge/module-ops.mjs' {
  export function runModuleOp(engine: string, op: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  export function moduleAudit(): Array<Record<string, unknown>>;
  export function redact(text: string): string;
  export const moduleOps: Record<string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>>;
}
declare module '../../bridge/browser-ops.mjs' {
  export const browserOps: Record<string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>>;
  export function chromiumPresent(): { present: boolean; version?: string; path?: string };
}
