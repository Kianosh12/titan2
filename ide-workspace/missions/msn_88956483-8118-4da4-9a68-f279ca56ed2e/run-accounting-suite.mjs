// Mission-workspace entry point for the t6 accounting suite.
//
// The project lives at /tmp/freepi-workspace, which is outside this mission
// workspace, so the runtime test runner cannot use it as `cwd`. This shim only
// changes the working directory and hands control to the real suite; it adds no
// assertions and no test logic of its own.
import { spawnSync } from 'node:child_process';

const PROJECT = '/tmp/freepi-workspace';

const child = spawnSync(process.execPath, ['scripts/accounting-suite.mjs'], {
  cwd: PROJECT,
  stdio: 'inherit',
  env: process.env,
});

process.exit(child.status === null ? 1 : child.status);
