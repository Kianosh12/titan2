import { useEffect, useState } from "react";

/**
 * A one-second clock for live mission timers. It only ticks while `active`;
 * once the mission settles the projection's final durations are frozen, so the
 * last value simply stops advancing.
 */
export function useNowTick(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}
