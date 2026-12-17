/**
 * Watchdog read surface for the Storm panel.
 *
 * The watchdog runs on the host next to the Worker/CLI/bridge; this route is
 * a thin authenticated proxy to its loopback status server so the panel never
 * talks to a host port directly and never reads host files.
 */
import { type Env, apiErrorResponse, requireInferenceAuth } from './chat';

const DEFAULT_WATCHDOG_URL = 'http://127.0.0.1:8791';
const TIMEOUT_MS = 5_000;

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

function watchdogUrl(env: Env): string {
  return (env.WATCHDOG_URL || DEFAULT_WATCHDOG_URL).replace(/\/+$/, '');
}

async function fetchWatchdog(env: Env, path: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${watchdogUrl(env)}${path}`, { signal: controller.signal });
    if (!response.ok) {
      return apiErrorResponse(`watchdog answered HTTP ${response.status}`, 'upstream_error', 502);
    }
    const body = await response.json();
    return new Response(JSON.stringify(body), { status: 200, headers: JSON_HEADERS });
  } catch (err) {
    const reason = err instanceof Error && err.name === 'AbortError' ? 'timed out' : 'not reachable';
    return apiErrorResponse(`watchdog is ${reason} at ${watchdogUrl(env)}`, 'watchdog_unavailable', 503);
  } finally {
    clearTimeout(timer);
  }
}

export async function handleWatchdogRoute(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== '/v1/watchdog/status' && url.pathname !== '/v1/watchdog/logs') return null;
  if (request.method !== 'GET') {
    return apiErrorResponse('method not allowed', 'invalid_request_error', 405);
  }
  const denied = requireInferenceAuth(request, env);
  if (denied) return denied;
  if (url.pathname === '/v1/watchdog/logs') {
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 100) || 100, 1), 500);
    return fetchWatchdog(env, `/logs?limit=${limit}`);
  }
  return fetchWatchdog(env, '/status');
}
