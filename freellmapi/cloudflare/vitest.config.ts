import { defineConfig } from 'vitest/config';

// Keep vitest scoped to this package: without it, vitest walks up and adopts
// the repo-root vite.config.ts (root: 'agent-ui'), so tests/* is never found.
//
// The FreePi live test is excluded from the default run and run on its own
// (`npm run test:live`). It performs real CLI turns through the dev Worker on a
// single serialized bridge; while it is in flight, every other test that needs
// a turn waits, which made three channel tests exceed their budget purely by
// contention. Excluding it keeps this suite deterministic without weakening the
// live assertion — that one still runs, and still fails loudly.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: [
      '**/node_modules/**',
      'tests/neuromesh-adaptive-live-freepi.test.ts',
      'tests/neuromesh-turncompletion-live.test.ts',
      'tests/neuromesh-session-isolation-live.test.ts',
    ],
  },
});
