/**
 * The Node implementation of the evaluation driver's filesystem port.
 *
 * It lives outside `src/` on purpose: the isolation contract forbids Node
 * builtins in the bundled core, and the driver is an offline harness that gets
 * its filesystem injected (`DriverFs` in `src/engineering-org/evaluation/driver.ts`).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DriverFs } from '../src/engineering-org/evaluation/driver.js';

export const nodeDriverFs: DriverFs = {
  join: (...parts: string[]) => join(...parts),
  dirname: (path: string) => dirname(path),
  ensureDir: (path: string) => {
    mkdirSync(path, { recursive: true });
  },
  readText: (path: string) => readFileSync(path, 'utf8'),
  writeText: (path: string, text: string) => {
    writeFileSync(path, text, 'utf8');
  },
};
