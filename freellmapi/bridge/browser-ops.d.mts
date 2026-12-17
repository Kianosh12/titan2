/**
 * Type declarations for browser-ops.mjs (bridge-side Browser Engine on real
 * headless Chromium via Playwright). Shapes mirror the JS module's results.
 */

export interface BrowserOpArgs {
  url?: unknown;
  path?: unknown;
  full_page?: unknown;
  [key: string]: unknown;
}

export interface NavigateResult {
  [key: string]: unknown;
  engine: 'browser';
  op: 'browser_navigate' | 'browser_snapshot';
  url: string;
  http_status: number | null;
  title: string;
  body_text?: string;
  snapshot?: string;
}

export interface ScreenshotResult {
  [key: string]: unknown;
  engine: 'browser';
  op: 'browser_screenshot';
  path: string;
}

export interface CloseResult {
  [key: string]: unknown;
  engine: 'browser';
  op: 'browser_close';
  closed: boolean;
}

export type BrowserOpResult = NavigateResult | ScreenshotResult | CloseResult;

export const browserOps: Record<string, (args?: BrowserOpArgs) => Promise<BrowserOpResult>>;

export interface ChromiumInfo {
  present: boolean;
  version?: string;
  path?: string;
}

export function findChromium(): string | null;
export function chromiumPresent(): ChromiumInfo;
