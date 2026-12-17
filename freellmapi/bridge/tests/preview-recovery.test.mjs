import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

/**
 * Live Preview across a real bridge restart.
 *
 * A separate node process starts three previews (one static, two with a real
 * dev script), then is SIGKILLed exactly like a bridge that dies without
 * cleanup: the in-process static server disappears, the detached dev servers
 * keep running. A fresh module instance must re-verify every recorded preview
 * against its real port instead of trusting the saved state, recover the ones
 * that really answer, and let the IDE restart a dead one without touching the
 * others.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const bridgeDir = path.join(here, '..');
const previewOpsUrl = pathToFileURL(path.join(bridgeDir, 'preview-ops.mjs')).href;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function http(url) {
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(4000) });
  const text = await res.text();
  return { status: res.status, text };
}

/** Does this URL still serve `marker`? A refusal or another server's page is not it. */
async function serves(url, marker) {
  try {
    const res = await http(url);
    return res.status === 200 && res.text.includes(marker);
  } catch {
    return false;
  }
}

async function waitFor(fn, ms = 20_000) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await wait(150);
  }
  return last;
}

const DEV_SERVER = `const http = require('node:http');
const name = require('node:path').basename(process.cwd());
const port = Number(process.env.PORT || 3000);
http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><title>' + name + '</title><h1>' + name + '</h1>');
}).listen(port, '0.0.0.0');
`;

// stdio is ignored and the ports go to a file: a dev server inherits the
// child's stdio, so a piped descriptor would outlive the SIGKILL and stall the
// test runner.
const CHILD = `
import { writeFileSync } from 'node:fs';
import { previewOps } from ${JSON.stringify(previewOpsUrl)};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function up(cwd, base) {
  await previewOps.dev_server_start({ cwd, base });
  for (let i = 0; i < 250; i += 1) {
    const s = await previewOps.dev_server_status({ cwd });
    if (s.state === 'ready') return s;
    if (s.state === 'error' || s.state === 'stopped') throw new Error(cwd + ' ' + s.state + ' ' + (s.error ?? ''));
    await wait(120);
  }
  throw new Error('timeout waiting for ' + cwd);
}
try {
  const gamma = await up('gamma-static', '/g/t/1.sig/');
  const alpha = await up('alpha-dev', '/a/t/1.sig/');
  const beta = await up('beta-dev', '/b/t/1.sig/');
  await wait(800);
  writeFileSync(process.env.PORTS_FILE, JSON.stringify({
    gamma: gamma.port, alpha: alpha.port, beta: beta.port, gammaUrl: gamma.url,
  }));
} catch (err) {
  writeFileSync(process.env.PORTS_FILE, JSON.stringify({ error: String(err) }));
}
setInterval(() => {}, 1000);
`;

async function makeProject(root, name, kind) {
  const dir = path.join(root, name);
  await mkdir(dir, { recursive: true });
  if (kind === 'static') {
    await writeFile(path.join(dir, 'index.html'), `<!doctype html><title>${name}</title><h1>${name}</h1>`);
    return dir;
  }
  await mkdir(path.join(dir, 'node_modules'), { recursive: true });
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name, private: true, scripts: { dev: 'node server.js' } }));
  await writeFile(path.join(dir, 'server.js'), DEV_SERVER);
  return dir;
}

test('static preview has a real URL and previews survive a bridge restart truthfully', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'preview-recovery-'));
  const stateFile = path.join(root, '..', `${path.basename(root)}-previews.json`);
  const childScript = path.join(root, '..', `${path.basename(root)}-child.mjs`);
  const portsFile = path.join(root, '..', `${path.basename(root)}-ports.json`);
  let child;
  let ops;

  t.after(async () => {
    ops?.stopAllPreviews?.();
    child?.kill('SIGKILL');
    await rm(root, { recursive: true, force: true });
    await rm(stateFile, { force: true });
    await rm(childScript, { force: true });
    await rm(portsFile, { force: true });
  });

  await makeProject(root, 'gamma-static', 'static');
  await makeProject(root, 'alpha-dev', 'dev');
  await makeProject(root, 'beta-dev', 'dev');
  await writeFile(childScript, CHILD);

  const env = {
    ...process.env,
    FREEPI_WORKSPACE_ROOT: root,
    FREEPI_PREVIEW_STATE: stateFile,
    PORTS_FILE: portsFile,
  };

  // --- process 1: a real bridge-like owner of three previews -----------------
  child = spawn(process.execPath, [childScript], { env, stdio: 'ignore' });

  const ports = await waitFor(async () => {
    const raw = await readFile(portsFile, 'utf8').catch(() => '');
    return raw ? JSON.parse(raw) : null;
  }, 60_000);
  assert.ok(ports && !ports.error, `child could not start the previews: ${JSON.stringify(ports)}`);
  assert.ok(await serves(`http://127.0.0.1:${ports.alpha}/a/t/1.sig/`, 'alpha-dev'), 'alpha dev server should answer before the restart');

  // The static branch used to leave entry.url null, so Browser navigate got the
  // literal 'undefined'; a static preview must report a real URL.
  assert.match(ports.gammaUrl, /^http:\/\/127\.0\.0\.1:\d+\//, `static preview url was ${ports.gammaUrl}`);

  const saved = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(saved.servers.length, 3, 'all three previews must be recorded');
  assert.equal(saved.servers.find((s) => s.key === 'gamma-static').pid, null, 'a static preview has no child pid');
  assert.ok(saved.servers.find((s) => s.key === 'alpha-dev').pid, 'a dev preview must record its process id');

  // --- kill like a dying bridge: no cleanup, no stopAllPreviews --------------
  child.kill('SIGKILL');
  await wait(500);
  assert.equal(await serves(`http://127.0.0.1:${ports.gamma}/g/t/1.sig/`, 'gamma-static'), false, 'the in-process static server should be gone');
  assert.ok(await serves(`http://127.0.0.1:${ports.alpha}/a/t/1.sig/`, 'alpha-dev'), 'detached dev server should survive the kill');

  // --- process 2: a fresh preview-ops instance (this process) ---------------
  process.env.FREEPI_WORKSPACE_ROOT = root;
  process.env.FREEPI_PREVIEW_STATE = stateFile;
  ops = await import(previewOpsUrl);
  const previewOps = ops.previewOps;

  const alpha = await previewOps.dev_server_status({ cwd: 'alpha-dev' });
  assert.equal(alpha.state, 'ready', 'a preview whose port answers must be recovered as ready');
  assert.equal(alpha.port, ports.alpha, 'the recovered preview must keep its real port');
  assert.equal(alpha.base, '/a/t/1.sig/', 'the recovered preview must keep the base the proxy addresses');
  assert.match(alpha.url, /^http:\/\/127\.0\.0\.1:\d+\/a\/t\/1\.sig\/$/);
  assert.match((await http(alpha.url)).text, /alpha-dev/);

  const beta = await previewOps.dev_server_status({ cwd: 'beta-dev' });
  assert.equal(beta.state, 'ready');
  assert.equal(beta.port, ports.beta, 'each project keeps its own port');
  assert.match((await http(beta.url)).text, /beta-dev/, 'each preview must serve its own project');

  // Honesty check: the saved state said gamma was ready, but its server died.
  const gamma = await previewOps.dev_server_status({ cwd: 'gamma-static' });
  assert.equal(gamma.state, 'stopped', 'a preview whose server died must not be reported ready');

  // Restart from the IDE path must recover a stopped preview — and must not
  // take capacity away from the other running projects.
  const restarted = await previewOps.dev_server_start({ cwd: 'gamma-static', base: '/g2/t/1.sig/', restart: true });
  assert.ok(restarted.port, 'restart must allocate a port');
  const gammaReady = await waitFor(async () => {
    const s = await previewOps.dev_server_status({ cwd: 'gamma-static' });
    return s.state === 'ready' ? s : null;
  });
  assert.ok(gammaReady, 'restarted static preview should become ready');
  assert.match(gammaReady.url, /^http:\/\/127\.0\.0\.1:\d+\/g2\/t\/1\.sig\/$/, 'restarted preview must expose a real URL');
  const page = await http(gammaReady.url);
  assert.equal(page.status, 200);
  assert.match(page.text, /gamma-static/);
  assert.ok(await serves(beta.url, 'beta-dev'), 'restarting one project must not stop another');
  assert.ok(await serves(alpha.url, 'alpha-dev'), 'restarting one project must not stop a recovered one');

  // Stopping one recovered preview must kill it and leave the others alone.
  await previewOps.dev_server_stop({ cwd: 'alpha-dev' });
  const alphaGone = await waitFor(async () => !(await serves(`http://127.0.0.1:${ports.alpha}/a/t/1.sig/`, 'alpha-dev')));
  assert.equal(alphaGone, true, 'stopping a recovered preview must stop the real server');
  assert.ok(await serves(beta.url, 'beta-dev'), 'stopping one project must not stop the others');

  const list = await previewOps.dev_server_list();
  assert.equal(list.servers.find((s) => s.id === 'alpha-dev'), undefined, 'a stopped preview leaves the live list');
  assert.equal(list.servers.find((s) => s.id === 'beta-dev')?.state, 'ready');

  ops.stopAllPreviews();
});
