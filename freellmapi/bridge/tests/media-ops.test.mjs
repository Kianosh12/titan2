/**
 * Attachment probes on the bridge side: real files in a real temporary
 * workspace. read_media returns the display reference inputs (mime from bytes,
 * size, dimensions, animation) plus base64 bytes; read_bytes is the raw path.
 * Run: node --test tests/media-ops.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, realpathSync, existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const WORKSPACE = realpathSync(mkdtempSync(path.join(tmpdir(), 'freepi-media-')));
process.env.FREEPI_WORKSPACE_ROOT = WORKSPACE;

const { runFsOp, WorkspaceAccessError } = await import('../fs-ops.mjs');

const REAL_SCREENSHOT = '/tmp/freepi-workspace/screenshots/calculator-focus-360.png';
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

mkdirSync(path.join(WORKSPACE, 'screenshots'), { recursive: true });
const png = existsSync(REAL_SCREENSHOT) ? readFileSync(REAL_SCREENSHOT) : PNG_1X1;
writeFileSync(path.join(WORKSPACE, 'screenshots', 'calculator-focus.png'), png);
writeFileSync(path.join(WORKSPACE, 'notes.txt'), 'plain text\n');
writeFileSync(
  path.join(WORKSPACE, 'active.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" onload="alert(1)"><script>alert(2)</script><rect/></svg>',
);
writeFileSync(path.join(WORKSPACE, 'fake.png'), '<!doctype html><html><body>not an image</body></html>');

test.after(() => {
  try { rmSync(WORKSPACE, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('read_media detects a PNG by content and returns a reference without losing bytes', async () => {
  const r = await runFsOp('read_media', { path: 'screenshots/calculator-focus.png' });
  assert.equal(r.mime, 'image/png');
  assert.equal(r.size, png.length);
  const expectWide = existsSync(REAL_SCREENSHOT);
  assert.equal(r.width, expectWide ? 360 : 1);
  assert.ok(expectWide ? r.height > 100 : r.height === 1);
  assert.equal(r.converted, false);
  const bytes = Buffer.from(r.data_base64, 'base64');
  assert.equal(bytes.length, png.length);
  assert.equal(bytes.compare(png), 0, 'PNG bytes must survive untouched');
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});

test('read_media sanitizes an SVG before it leaves the bridge', async () => {
  const r = await runFsOp('read_media', { path: 'active.svg' });
  assert.equal(r.mime, 'image/svg+xml');
  const text = Buffer.from(r.data_base64, 'base64').toString('utf8');
  assert.doesNotMatch(text, /<script/i);
  assert.doesNotMatch(text, /onload/i);
  assert.match(text, /<rect/);
});

test('read_media refuses text and extension-disguised non-images', async () => {
  await assert.rejects(() => runFsOp('read_media', { path: 'notes.txt' }), (err) => err.code === 'not_media');
  await assert.rejects(() => runFsOp('read_media', { path: 'fake.png' }), (err) => err.code === 'not_media');
});

test('read_media refuses a file over the requested cap', async () => {
  const bigPng = Buffer.concat([PNG_1X1, PNG_1X1, PNG_1X1]);
  assert.ok(bigPng.length > 100, 'fixture must exceed the cap to test it');
  writeFileSync(path.join(WORKSPACE, 'screenshots', 'big.png'), bigPng);
  await assert.rejects(
    () => runFsOp('read_media', { path: 'screenshots/big.png', max_bytes: 100 }),
    (err) => err.code === 'attachment_too_large',
  );
});

test('read_media and read_bytes reject paths outside the workspace', async () => {
  for (const p of ['../escape.png', '/etc/passwd']) {
    await assert.rejects(() => runFsOp('read_media', { path: p }), (err) => err instanceof WorkspaceAccessError);
    await assert.rejects(() => runFsOp('read_bytes', { path: p }), (err) => err instanceof WorkspaceAccessError);
  }
});

test('read_bytes returns raw text bytes for the UTF-8 path', async () => {
  const r = await runFsOp('read_bytes', { path: 'notes.txt' });
  assert.equal(Buffer.from(r.data_base64, 'base64').toString('utf8'), 'plain text\n');
});

test('read_media transcodes TIFF to a displayable PNG when ImageMagick exists', async (t) => {
  const hasMagick = spawnSync('magick', ['-version']).status === 0;
  if (!hasMagick) {
    t.skip('ImageMagick is not installed on this host');
    return;
  }
  const tiffPath = path.join(WORKSPACE, 'scan.tiff');
  const made = spawnSync('magick', [path.join(WORKSPACE, 'screenshots', 'calculator-focus.png'), tiffPath]);
  if (made.status !== 0 || !existsSync(tiffPath)) {
    t.skip('this ImageMagick build cannot write TIFF');
    return;
  }
  const r = await runFsOp('read_media', { path: 'scan.tiff' });
  assert.equal(r.mime, 'image/png');
  assert.equal(r.converted, true);
  const bytes = Buffer.from(r.data_base64, 'base64');
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});
