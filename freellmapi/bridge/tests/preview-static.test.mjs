import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Real HTTP checks for the static preview server: request paths must resolve
 * inside the previewed project (never the host root), and two projects must
 * get separate servers, ports and content.
 */
test('static preview serves project files and keeps projects separate', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'freepi-preview-'));
  await mkdir(path.join(root, 'alpha'), { recursive: true });
  await mkdir(path.join(root, 'beta'), { recursive: true });
  await writeFile(path.join(root, 'alpha', 'index.html'), '<title>alpha</title>');
  await writeFile(path.join(root, 'alpha', 'style.css'), 'body{color:red}');
  await writeFile(path.join(root, 'beta', 'index.html'), '<title>beta</title>');

  process.env.FREEPI_WORKSPACE_ROOT = root;
  const { previewOps } = await import('../preview-ops.mjs');

  const started = [];
  t.after(async () => {
    for (const cwd of started) await previewOps.dev_server_stop({ cwd });
    await rm(root, { recursive: true, force: true });
  });

  const waitReady = async (cwd) => {
    const deadline = Date.now() + 15000;
    for (;;) {
      const status = await previewOps.dev_server_status({ cwd });
      if (status.state === 'ready') return status;
      if (status.state === 'error' || status.state === 'stopped') return status;
      if (Date.now() > deadline) return status;
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  const get = (url) => fetch(url, { headers: { connection: 'close' } });

  await previewOps.dev_server_start({ cwd: 'alpha' });
  started.push('alpha');
  const alpha = await waitReady('alpha');
  assert.equal(alpha.state, 'ready', alpha.error ?? 'alpha should be ready');

  const page = await get(`http://127.0.0.1:${alpha.port}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /alpha/);

  const css = await get(`http://127.0.0.1:${alpha.port}/style.css`);
  assert.equal(css.status, 200);
  assert.match(await css.text(), /color:red/);

  const traversal = await get(`http://127.0.0.1:${alpha.port}/..%2f..%2fetc%2fpasswd`);
  assert.equal(traversal.status, 400, 'encoded traversal outside the project must be refused');
  await traversal.text();

  const hostFile = await get(`http://127.0.0.1:${alpha.port}/etc/passwd`);
  assert.equal(hostFile.status, 404, 'host paths never resolve outside the project');
  assert.doesNotMatch(await hostFile.text(), /root:/);

  await previewOps.dev_server_start({ cwd: 'beta' });
  started.push('beta');
  const beta = await waitReady('beta');
  assert.equal(beta.state, 'ready', beta.error ?? 'beta should be ready');
  assert.notEqual(beta.port, alpha.port, 'each project gets its own port');

  const betaPage = await get(`http://127.0.0.1:${beta.port}/`);
  assert.match(await betaPage.text(), /beta/);
  const alphaStill = await get(`http://127.0.0.1:${alpha.port}/`);
  assert.match(await alphaStill.text(), /alpha/, 'alpha keeps its own server');
});
