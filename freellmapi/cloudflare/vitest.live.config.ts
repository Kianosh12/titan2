import { defineConfig } from 'vitest/config';

// The live FreePi suite on its own. The default config excludes it because it
// performs real CLI turns on a single serialized bridge and would starve every
// other test that needs a turn; here it is the only file, so it runs alone.
export default defineConfig({
  test: {
    include: [
      'tests/neuromesh-adaptive-live-freepi.test.ts',
      'tests/neuromesh-turncompletion-live.test.ts',
      'tests/neuromesh-session-isolation-live.test.ts',
      'tests/connect-live-github.live.ts',
      'tests/connect-dual-entry.live.ts',
      'tests/neuromesh-stage4-live.live.ts',
    ],
    exclude: ['**/node_modules/**'],
    testTimeout: 120_000,
  },
});
