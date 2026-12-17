/**
 * Storm watchdog state machine.
 *
 * Pure and dependency-injected: probes, recovery actions, the clock and the
 * sleep function are supplied by the caller, so every branch below is covered
 * by deterministic tests without touching a real Worker, tmux or bridge.
 *
 * Rules encoded here:
 *  - every service is probed on its own; one failure never stops another
 *    service from being checked or recovered;
 *  - recovery runs detached from the probe cycle, so a slow restart (a Worker
 *    booting for 40 s) never delays the checks of the other services;
 *  - a restart is attempted immediately on the first failed probe, then again
 *    only after an exponential backoff, up to `maxAttempts` consecutive
 *    attempts; after that the service is `failed` until a probe succeeds;
 *  - a service is declared `ready` only when a probe passes after recovery;
 *  - a service whose requirement is down (bridge needs the Worker) waits
 *    instead of restarting in a loop;
 *  - after the CLI is recovered its dependents (the bridge) are re-probed and
 *    reconnected only if they are not healthy.
 */
import { createRing, errorText, withTimeout } from './util.mjs';

export const DEFAULT_POLICY = {
  intervalMs: 15_000,
  baseDelayMs: 15_000,
  maxDelayMs: 10 * 60_000,
  maxAttempts: 5,
  actionTimeoutMs: 150_000,
  probeTimeoutMs: 20_000,
  logLimit: 200,
};

export function backoffDelay(attempt, { baseDelayMs, maxDelayMs }) {
  const exponent = Math.max(0, attempt - 1);
  return Math.min(baseDelayMs * 2 ** exponent, maxDelayMs);
}

const iso = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);

export function createWatchdog(options) {
  const {
    services,
    probes,
    recover,
    requires = {},
    dependents = {},
    policy: overrides = {},
    now = () => Date.now(),
    redact = (text) => text,
    onLog = () => {},
    workspaceRoot = null,
    host = null,
  } = options;

  if (!Array.isArray(services) || services.length === 0) throw new Error('createWatchdog: services are required');
  for (const service of services) {
    if (typeof probes[service.name] !== 'function') throw new Error(`createWatchdog: missing probe for ${service.name}`);
    if (typeof recover[service.name] !== 'function') throw new Error(`createWatchdog: missing recover for ${service.name}`);
  }

  const policy = { ...DEFAULT_POLICY, ...overrides };
  const log = createRing(policy.logLimit);
  const state = new Map();
  for (const service of services) {
    state.set(service.name, {
      name: service.name,
      label: service.label ?? service.name,
      status: 'unknown',
      ok: false,
      detail: null,
      restarts: 0,
      failures: 0,
      attempts: 0,
      last_restart_at: null,
      last_error: null,
      next_attempt_at: null,
      checked_at: null,
      inflight: false,
    });
  }

  const tasks = new Set();
  let busy = false;
  let lastTickAt = null;

  function emit(level, service, event, message) {
    const entry = {
      ts: iso(now()),
      level,
      service,
      event,
      message: redact(String(message ?? '')).slice(0, 500),
    };
    log.push(entry);
    try {
      onLog(entry);
    } catch {
      /* a failing log sink must never break health checking */
    }
    return entry;
  }

  async function safeProbe(name) {
    try {
      const result = await withTimeout(Promise.resolve(probes[name]()), policy.probeTimeoutMs, `${name} probe`);
      return result && typeof result === 'object'
        ? { ok: Boolean(result.ok), detail: result.detail ? String(result.detail) : null }
        : { ok: Boolean(result), detail: null };
    } catch (err) {
      return { ok: false, detail: errorText(err) };
    }
  }

  function blockingRequirement(name) {
    for (const requirement of requires[name] ?? []) {
      const required = state.get(requirement);
      if (!required) continue;
      if (required.status !== 'ready') return requirement;
    }
    return null;
  }

  function markReady(service, detail) {
    service.ok = true;
    service.status = 'ready';
    service.detail = detail;
    service.attempts = 0;
    service.failures = 0;
    service.next_attempt_at = null;
    service.last_error = null;
    emit('info', service.name, 'ready', `healthy${detail ? `: ${detail}` : ''}`);
  }

  async function reconnectDependents(name) {
    for (const dependent of dependents[name] ?? []) {
      const service = state.get(dependent);
      if (!service || service.status === 'failed') continue;
      const probe = await safeProbe(dependent);
      if (probe.ok) {
        if (service.status !== 'ready') markReady(service, probe.detail);
        else {
          service.ok = true;
          service.detail = probe.detail;
        }
        continue;
      }
      service.ok = false;
      service.detail = probe.detail;
      service.last_error = probe.detail ?? `disconnected after ${name} restart`;
      service.status = 'restarting';
      service.attempts = 0;
      service.next_attempt_at = 0;
      emit('warn', dependent, 'probe', `reconnecting after ${name} recovery: ${service.last_error}`);
      if (blockingRequirement(dependent)) continue;
      scheduleRestart(dependent, `${name} recovered`);
    }
  }

  function scheduleRestart(name, cause) {
    const service = state.get(name);
    if (service.inflight) return null;
    if (service.attempts >= policy.maxAttempts) {
      service.status = 'failed';
      service.next_attempt_at = null;
      emit('error', name, 'give_up', `giving up after ${service.attempts} attempts: ${service.last_error ?? cause}`);
      return null;
    }
    service.attempts += 1;
    const attempt = service.attempts;
    service.inflight = true;
    emit('warn', name, 'restart', `attempt ${attempt}/${policy.maxAttempts}: ${service.last_error ?? cause}`);

    const task = (async () => {
      try {
        const result = await withTimeout(
          Promise.resolve(recover[name]({ reason: service.last_error ?? cause, attempt, policy })),
          policy.actionTimeoutMs,
          `${name} recovery`,
        );
        service.last_restart_at = iso(now());
        service.restarts += 1;
        emit('info', name, 'restart', `recovery finished${result?.detail ? `: ${result.detail}` : ''}`);
        // Readiness is decided by a health check, never by the action's return.
        const check = await safeProbe(name);
        if (check.ok) {
          markReady(service, check.detail);
          await reconnectDependents(name);
        } else {
          service.ok = false;
          service.detail = check.detail;
          service.last_error = check.detail ?? 'health check failed after restart';
          service.next_attempt_at = now() + backoffDelay(attempt, policy);
          service.status = attempt >= policy.maxAttempts ? 'failed' : 'restarting';
          if (service.status === 'failed') {
            emit('error', name, 'give_up', `still unhealthy after ${attempt} attempts: ${service.last_error}`);
          } else {
            emit('warn', name, 'probe', `not ready after restart: ${service.last_error}`);
          }
        }
      } catch (err) {
        service.ok = false;
        service.last_error = errorText(err);
        service.detail = service.last_error;
        service.next_attempt_at = now() + backoffDelay(attempt, policy);
        service.status = attempt >= policy.maxAttempts ? 'failed' : 'restarting';
        emit('error', name, 'restart', `recovery failed: ${service.last_error}`);
        if (service.status === 'failed') {
          emit('error', name, 'give_up', `giving up after ${attempt} attempts: ${service.last_error}`);
        }
      } finally {
        service.inflight = false;
      }
    })();
    tasks.add(task);
    task.finally(() => tasks.delete(task));
    return task;
  }

  function apply(name, probe) {
    const service = state.get(name);
    service.checked_at = iso(now());
    service.detail = probe.detail;
    if (probe.ok) {
      if (service.status !== 'ready') {
        markReady(service, probe.detail);
      } else {
        service.ok = true;
        service.failures = 0;
      }
      return;
    }

    service.ok = false;
    service.failures += 1;
    service.last_error = probe.detail ?? 'health check failed';
    if (service.status === 'ready' || service.status === 'unknown') {
      service.status = 'restarting';
      service.attempts = 0;
      service.next_attempt_at = 0;
      emit('warn', name, 'probe', `unhealthy: ${service.last_error}`);
    }
    if (service.status === 'failed') return;

    const blocked = blockingRequirement(name);
    if (blocked) {
      service.detail = `${service.last_error} (waiting for ${blocked})`;
      return;
    }
    if (service.inflight) return;
    if (now() < (service.next_attempt_at ?? 0)) return;
    scheduleRestart(name, 'probe failed');
  }

  async function tick() {
    if (busy) return snapshot();
    busy = true;
    try {
      // Probed and applied in order: a dependent recovered during this tick
      // (the bridge after a CLI restart) is seen by its own fresh probe, never
      // by a result captured before the recovery. Recovery itself is detached
      // (see scheduleRestart), so a slow restart never stalls this loop.
      for (const service of services) {
        const probe = await safeProbe(service.name);
        apply(service.name, probe);
      }
      lastTickAt = iso(now());
    } finally {
      busy = false;
    }
    return snapshot();
  }

  /** Waits for every in-flight recovery, including ones started meanwhile. */
  async function settle() {
    for (;;) {
      const pending = Array.from(tasks);
      if (pending.length === 0) return;
      await Promise.allSettled(pending);
    }
  }

  async function step() {
    await tick();
    await settle();
    return snapshot();
  }

  function snapshot() {
    return {
      object: 'watchdog',
      generated_at: iso(now()),
      last_tick_at: lastTickAt,
      interval_ms: policy.intervalMs,
      workspace_root: workspaceRoot,
      host,
      services: services.map((service) => {
        const entry = state.get(service.name);
        return {
          name: entry.name,
          label: entry.label,
          status: entry.status,
          ok: entry.ok,
          detail: redact(entry.detail ?? ''),
          restarts: entry.restarts,
          failures: entry.failures,
          last_restart_at: entry.last_restart_at,
          last_error: entry.last_error ? redact(entry.last_error) : null,
          next_attempt_at: iso(entry.next_attempt_at),
          checked_at: entry.checked_at,
        };
      }),
      log: log.toArray().slice(-policy.logLimit),
    };
  }

  return {
    tick,
    settle,
    step,
    snapshot,
    policy,
    services: () => services.map((service) => service.name),
  };
}
