/**
 * Type declarations for preview-ops.mjs (bridge-side preview dev-server
 * manager). Shapes mirror the snapshots the JS module returns.
 */

export interface PreviewOpArgs {
  cwd?: string;
  id?: string;
  base?: string;
  restart?: boolean;
  since?: number;
  [key: string]: unknown;
}

export interface PreviewSnapshot {
  id: string;
  cwd: string;
  state: 'starting' | 'ready' | 'error' | 'stopped';
  port: number | null;
  base: string | null;
  url: string | null;
  error: string | null;
  log_seq: number;
  [key: string]: unknown;
}

export const previewOps: {
  dev_server_start(args?: PreviewOpArgs): Promise<PreviewSnapshot>;
  dev_server_status(args?: PreviewOpArgs): Promise<PreviewSnapshot>;
  dev_server_logs(args?: PreviewOpArgs): Promise<PreviewSnapshot>;
  dev_server_stop(args?: PreviewOpArgs): Promise<PreviewSnapshot>;
  dev_server_diagnostics(args?: PreviewOpArgs): Promise<Record<string, unknown>>;
  dev_server_list(args?: PreviewOpArgs): Promise<PreviewSnapshot[]>;
};

export function stopAllPreviews(): Promise<void>;
