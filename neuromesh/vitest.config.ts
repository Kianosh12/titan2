import { defineConfig } from 'vitest/config';

// NeuroMesh keeps its own Vitest root on purpose. The workspace root vite.config.ts
// sets `root: "agent-ui"`, so running Vitest from there would never discover these tests.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    pool: 'threads',
    reporters: ['default'],
  },
});
