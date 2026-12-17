import { describe, expect, it } from 'vitest';
import {
  AdaptiveModelRouter,
  DEFAULT_ROUTING_POLICY,
  type RouteAttempt,
} from '../src/execution/routing.js';

const T0 = '2026-12-10T00:00:00.000Z';
const T1 = '2026-12-10T00:00:30.000Z';
const T2 = '2026-12-10T00:02:00.000Z';

function attempt(model: string, outcome: RouteAttempt['outcome'], at = T0): RouteAttempt {
  return { model_id: model, provider: 'freepi', outcome, latency_ms: 1200, at };
}

describe('adaptive model routing', () => {
  it('keeps the requested route while it is healthy', () => {
    const router = new AdaptiveModelRouter();
    const decision = router.decide({
      requested: 'freepi:particle',
      candidates: [
        { model_id: 'freepi:particle', provider: 'freepi' },
        { model_id: 'freepi:deepseek', provider: 'freepi' },
      ],
      now: T0,
    });
    expect(decision.model_id).toBe('freepi:particle');
    expect(decision.switched).toBe(false);
  });

  it('switches only after measured, repeated failure', () => {
    const router = new AdaptiveModelRouter();
    const candidates = [
      { model_id: 'freepi:particle', provider: 'freepi' },
      { model_id: 'freepi:deepseek', provider: 'freepi' },
    ];
    router.observe(attempt('freepi:particle', 'failure', T0));
    const firstFailure = router.decide({ requested: 'freepi:particle', candidates, now: T1 });
    expect(firstFailure.switched).toBe(false);
    expect(firstFailure.reason).toBe('requested_route_healthy');

    router.observe(attempt('freepi:particle', 'timeout', T1));
    const afterThreshold = router.decide({ requested: 'freepi:particle', candidates, now: T1 });
    expect(afterThreshold.switched).toBe(true);
    expect(afterThreshold.model_id).toBe('freepi:deepseek');
    expect(afterThreshold.reason).toContain('route_failover');
    expect(router.reliability('freepi:particle')?.consecutive_failures).toBe(
      DEFAULT_ROUTING_POLICY.failure_threshold,
    );
  });

  it('does not switch on a declared capability claim alone', () => {
    const router = new AdaptiveModelRouter();
    const decision = router.decide({
      requested: 'freepi:particle',
      candidates: [
        { model_id: 'freepi:particle', provider: 'freepi' },
        { model_id: 'freepi:claimed', provider: 'freepi', capabilities: ['reasoning', 'code'] },
      ],
      now: T0,
    });
    expect(decision.model_id).toBe('freepi:particle');
    expect(decision.switched).toBe(false);
  });

  it('never invents a model when every route is unhealthy', () => {
    const router = new AdaptiveModelRouter();
    router.observe(attempt('freepi:particle', 'failure', T0));
    router.observe(attempt('freepi:particle', 'failure', T0));
    const decision = router.decide({ requested: 'freepi:particle', candidates: [], now: T1 });
    expect(decision.model_id).toBe('freepi:particle');
    expect(decision.switched).toBe(false);
    expect(decision.reason).toBe('no_healthy_candidate');
  });

  it('re-admits a route once its cooldown expires', () => {
    const router = new AdaptiveModelRouter();
    router.observe(attempt('freepi:particle', 'failure', T0));
    router.observe(attempt('freepi:particle', 'failure', T0));
    expect(router.healthy('freepi:particle', T1)).toBe(false);
    expect(router.healthy('freepi:particle', T2)).toBe(true);
    const decision = router.decide({
      requested: 'freepi:particle',
      candidates: [
        { model_id: 'freepi:particle', provider: 'freepi' },
        { model_id: 'freepi:deepseek', provider: 'freepi' },
      ],
      now: T2,
    });
    expect(decision.model_id).toBe('freepi:particle');
    expect(decision.switched).toBe(false);
  });

  it('prefers a proven candidate over an unmeasured one', () => {
    const router = new AdaptiveModelRouter();
    router.observe(attempt('freepi:particle', 'failure', T0));
    router.observe(attempt('freepi:particle', 'failure', T0));
    router.observe(attempt('freepi:deepseek', 'success', T0));
    const decision = router.decide({
      requested: 'freepi:particle',
      candidates: [
        { model_id: 'freepi:unmeasured', provider: 'freepi' },
        { model_id: 'freepi:deepseek', provider: 'freepi' },
      ],
      now: T1,
    });
    expect(decision.model_id).toBe('freepi:deepseek');
  });

  it('records every decision for attribution', () => {
    const router = new AdaptiveModelRouter();
    router.decide({ requested: null, candidates: [{ model_id: 'freepi:particle', provider: 'freepi' }], now: T0 });
    expect(router.history()).toHaveLength(1);
    expect(router.history()[0]?.requested_model_id).toBeNull();
  });
});
