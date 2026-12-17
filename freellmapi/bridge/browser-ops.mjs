/**
 * Browser Engine — real web automation over the host's headless Chromium via
 * playwright-core. Launches the browser binary at FREEPI_CHROMIUM_PATH (or the
 * bundled Playwright download), navigates, and returns page snapshots, console
 * errors and screenshots. Every run is real: navigation failures, HTTP errors
 * and pageerrors are reported, never swallowed.
 *
 * Ops (all scoped to one short-lived incognito context per call):
 *   browser_navigate {url}         -> title, status, console errors, body text
 *   browser_snapshot  {url}        -> title + 200-char head of visible text
 *   browser_screenshot {url, path} -> PNG written INSIDE the workspace sandbox
 *   browser_close                  -> no-op (contexts are per-call); kept for
 *                                     protocol symmetry with /v1/modules
 *
 * Managed sessions (Phase 4D) keep one browser context alive between calls so
 * a browser-login flow can be driven step by step. Cookies and storage state
 * never leave this process: every session answer reports names/counts only.
 *   browser_session_open   {login_url?, allowed_hosts?} -> {session_id, url, title}
 *   browser_session_status {session_id, expect_selector?} -> {alive, url, title, cookies, signed_in}
 *   browser_session_navigate {session_id, url, allowed_hosts?} -> {http_status, url, title}
 *   browser_session_act    {session_id, action:'fill'|'click'|'press', selector, value?}
 *   browser_session_close  {session_id}
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { WorkspaceAccessError, WORKSPACE_ROOT } from './fs-ops.mjs';
import { redact } from './module-ops.mjs';
import { validateDestination, destinationTextualReason, DestinationError } from '../cloudflare/src/tools/destination-policy.mjs';
import { buildAttachment } from '../cloudflare/src/tools/media-type.mjs';
import { lookup } from 'node:dns/promises';

const CHROMIUM_CANDIDATES = [
  process.env.FREEPI_CHROMIUM_PATH,
  '/vercel/sandbox/.mini/pw-browsers/chromium-1248/chrome-linux64/chrome',
  `${process.env.HOME}/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`,
].filter(Boolean);

export function findChromium() {
  for (const p of CHROMIUM_CANDIDATES) {
    try {
      if (p && existsSync(p)) return p;
    } catch {}
  }
  return null;
}

const NAV_TIMEOUT_MS = 20_000;
const MAX_BODY_CHARS = 20_000;
const SESSION_IDLE_MS = 15 * 60_000;
const MAX_SESSIONS = 20;

/** Managed sessions: id -> {browser, context, page, at}. Never persisted. */
const sessions = new Map();

function sweepSessions() {
  for (const [id, session] of sessions) {
    if (Date.now() - session.at <= SESSION_IDLE_MS) continue;
    sessions.delete(id);
    session.browser.close().catch(() => {});
  }
}

function sessionOf(args) {
  const id = String(args.session_id ?? '');
  const session = sessions.get(id);
  if (!session) throw new WorkspaceAccessError('session_not_found', `browser session '${id}' is not open on this bridge`);
  session.at = Date.now();
  return session;
}

async function withPage(fn) {
  const executablePath = findChromium();
  if (!executablePath) {
    throw new WorkspaceAccessError('missing_runtime', 'No headless Chromium found (set FREEPI_CHROMIUM_PATH)');
  }
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(redact(m.text())); });
    page.on('pageerror', (e) => consoleErrors.push(redact(String(e))));
    const result = await fn(page);
    return { ...result, console_errors: consoleErrors.slice(0, 50) };
  } finally {
    await browser.close().catch(() => {});
  }
}

function allowlist(extra) {
  const list = Array.isArray(extra) ? extra : [extra];
  return [...list.map((h) => String(h ?? '').trim().toLowerCase()), ...String(process.env.FREEPI_ALLOWED_HOSTS ?? '').split(',')]
    .map((h) => h.trim())
    .filter(Boolean);
}

async function goto(page, url, allowed = []) {
  if (!/^https?:\/\//i.test(String(url))) {
    throw new WorkspaceAccessError('invalid_args', `Only http(s) URLs are allowed, got '${url}'`);
  }
  // SSRF gate (Phase 1B): DNS-resolved check before navigation, then a route
  // guard that re-checks every request (redirects, subresources) and aborts
  // any hop to a private/reserved address. Fails closed. In-scope registered
  // resources arrive from the worker's Resource Manager as `allowed_hosts`
  // (the same allowlist the worker's gateway used); FREEPI_ALLOWED_HOSTS stays
  // as the host-level allowlist for local test targets.
  const allowedHosts = allowlist(allowed);
  const check = await validateDestination(String(url), {
    allowedHosts,
    resolve: (hostname) => lookup(hostname, { all: true }).then((rs) => rs.map((r) => r.address)),
  });
  if (!check.ok) throw new DestinationError(check.reason);
  const guard = (route) => {
    const reason = destinationTextualReason(route.request().url(), allowedHosts);
    if (reason) return route.abort('blockedbyclient').then(() => undefined).catch(() => {});
    return route.continue().then(() => undefined).catch(() => {});
  };
  await page.context().route('**/*', guard).catch(() => {});
  try {
    const response = await page.goto(check.url, { timeout: NAV_TIMEOUT_MS, waitUntil: 'domcontentloaded' });
    return response?.status() ?? null;
  } finally {
    await page.context().unroute('**/*', guard).catch(() => {});
  }
}

export const browserOps = {
  async browser_navigate(args = {}) {
    return withPage(async (page) => {
      const status = await goto(page, args.url, args.allowed_hosts);
      return {
        engine: 'browser',
        op: 'browser_navigate',
        url: String(args.url),
        http_status: status,
        title: redact(await page.title()),
        body_text: redact((await page.evaluate(() => document.body?.innerText ?? '')).slice(0, MAX_BODY_CHARS)),
      };
    });
  },

  async browser_eval(args = {}) {
    const script = String(args.script ?? '');
    if (!script || script.length > 20_000) {
      throw new WorkspaceAccessError('invalid_args', "'script' is required (max 20000 chars)");
    }
    return withPage(async (page) => {
      const status = await goto(page, args.url, args.allowed_hosts);
      let result = null;
      try {
        result = JSON.parse(JSON.stringify(await page.evaluate(script)));
      } catch (err) {
        throw new WorkspaceAccessError('invalid_args', `script evaluation failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      return {
        engine: 'browser',
        op: 'browser_eval',
        url: String(args.url),
        http_status: status,
        result: typeof result === 'string' ? redact(result).slice(0, MAX_BODY_CHARS) : result,
      };
    });
  },

  async browser_snapshot(args = {}) {
    return withPage(async (page) => {
      const status = await goto(page, args.url, args.allowed_hosts);
      return {
        engine: 'browser',
        op: 'browser_snapshot',
        url: String(args.url),
        http_status: status,
        title: redact(await page.title()),
        snapshot: redact((await page.evaluate(() => document.body?.innerText ?? '')).slice(0, 400)),
      };
    });
  },

  async browser_screenshot(args = {}) {
    if (typeof args.path !== 'string' || !args.path) {
      throw new WorkspaceAccessError('invalid_args', "'path' is required and must be inside the workspace");
    }
    if (path.isAbsolute(args.path) || args.path.includes('..') || args.path.includes('\0')) {
      throw new WorkspaceAccessError('outside_workspace', 'screenshot path must stay inside the workspace');
    }
    const abs = path.join(WORKSPACE_ROOT, args.path);
    await withPage(async (page) => {
      await goto(page, args.url, args.allowed_hosts);
      await page.screenshot({ path: abs, fullPage: args.full_page === true });
      return {};
    });
    // The screenshot is a real file: hand back a displayable reference (mime,
    // size, dimensions from the bytes) so the UI can render it without the
    // image travelling through the model or through the prompt text.
    const { readFile } = await import('node:fs/promises');
    const bytes = await readFile(abs);
    const attachment = await buildAttachment(args.path, bytes).catch(() => null);
    return { engine: 'browser', op: 'browser_screenshot', path: args.path, ...(attachment ? { attachment } : {}) };
  },

  /**
   * Open one managed session (persistent context) for a browser-login flow.
   * The id is unguessable; the caller keeps it in its own store, never cookies.
   */
  async browser_session_open(args = {}) {
    sweepSessions();
    if (sessions.size >= MAX_SESSIONS) {
      throw new WorkspaceAccessError('too_many_sessions', `at most ${MAX_SESSIONS} browser sessions may be open on one bridge`);
    }
    const executablePath = findChromium();
    if (!executablePath) {
      throw new WorkspaceAccessError('missing_runtime', 'No headless Chromium found (set FREEPI_CHROMIUM_PATH)');
    }
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const context = await browser.newContext();
    const page = await context.newPage();
    const id = randomUUID();
    sessions.set(id, { browser, context, page, at: Date.now() });
    let http_status = null;
    if (args.login_url) http_status = await goto(page, args.login_url, args.allowed_hosts);
    return {
      engine: 'browser',
      op: 'browser_session_open',
      session_id: id,
      http_status,
      url: page.url(),
      title: redact(await page.title().catch(() => '')),
    };
  },

  async browser_session_status(args = {}) {
    const session = sessionOf(args);
    const cookies = await session.context.cookies();
    let signed_in = null;
    if (typeof args.expect_selector === 'string' && args.expect_selector) {
      signed_in = (await session.page.locator(args.expect_selector).count().catch(() => 0)) > 0;
    }
    return {
      engine: 'browser',
      op: 'browser_session_status',
      alive: session.browser.isConnected(),
      url: session.page.url(),
      title: redact(await session.page.title().catch(() => '')),
      cookies: cookies.map((c) => c.name).slice(0, 40),
      cookie_count: cookies.length,
      signed_in,
    };
  },

  async browser_session_navigate(args = {}) {
    const session = sessionOf(args);
    const http_status = await goto(session.page, args.url, args.allowed_hosts);
    return {
      engine: 'browser',
      op: 'browser_session_navigate',
      http_status,
      url: session.page.url(),
      title: redact(await session.page.title().catch(() => '')),
    };
  },

  async browser_session_act(args = {}) {
    const session = sessionOf(args);
    const selector = String(args.selector ?? '');
    if (!selector || selector.length > 400) throw new WorkspaceAccessError('invalid_args', "'selector' is required (max 400 chars)");
    const action = String(args.action ?? '');
    const page = session.page;
    if (action === 'fill') {
      await page.fill(selector, String(args.value ?? ''), { timeout: NAV_TIMEOUT_MS });
    } else if (action === 'click') {
      await page.click(selector, { timeout: NAV_TIMEOUT_MS });
    } else if (action === 'press') {
      await page.press(selector, String(args.value ?? 'Enter'), { timeout: NAV_TIMEOUT_MS });
    } else {
      throw new WorkspaceAccessError('invalid_args', "'action' must be fill, click or press");
    }
    return {
      engine: 'browser',
      op: 'browser_session_act',
      action,
      url: page.url(),
      title: redact(await page.title().catch(() => '')),
      body_text: redact((await page.evaluate(() => document.body?.innerText ?? '').catch(() => '')).slice(0, 2000)),
    };
  },

  async browser_session_close(args = {}) {
    const id = String(args.session_id ?? '');
    const session = sessions.get(id);
    if (!session) return { engine: 'browser', op: 'browser_session_close', closed: false };
    sessions.delete(id);
    await session.browser.close().catch(() => {});
    return { engine: 'browser', op: 'browser_session_close', closed: true };
  },

  async browser_close() {
    return { engine: 'browser', op: 'browser_close', closed: true };
  },
};

for (const [op, fn] of Object.entries(browserOps)) {
  const original = fn.bind(browserOps);
  browserOps[op] = async (args = {}) => {
    const startedAt = Date.now();
    try {
      return await original(args);
    } catch (err) {
      // Navigation/protocol errors keep their message; add engine context.
      if (err instanceof WorkspaceAccessError) throw err;
      throw new Error(`browser engine: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
}

export function chromiumPresent() {
  const p = findChromium();
  if (!p) return { present: false };
  const probe = spawnSync(p, ['--version'], { timeout: 10_000 });
  return { present: probe.status === 0, version: probe.stdout?.toString().trim(), path: p };
}
