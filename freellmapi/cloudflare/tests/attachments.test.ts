/**
 * Attachments end to end: content-based detection for every supported image
 * format, the binary path of /v1/workspace/file, and the signed
 * /v1/workspace/attachment route against a real workspace directory on disk
 * (no mocks, no stubbed handler).
 *
 * The "real screenshot" case uses the PNG the Browser Engine actually wrote on
 * this machine (screenshots/calculator-focus-360.png) when it is present; the
 * rest of the suite is self-contained with real byte fixtures.
 */
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { imageDimensions, sniffMedia, sanitizeSvg } from '../src/tools/media-type.mjs';

const REAL_SCREENSHOT = '/tmp/freepi-workspace/screenshots/calculator-focus-360.png';

/** 1x1 transparent PNG — a real, decodable file, used when the machine copy is absent. */
const PNG_1X1 = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
);

function gifWithFrames(frames: number): Uint8Array {
  const out: number[] = [...'GIF89a'].map((c) => c.charCodeAt(0));
  out.push(1, 0, 1, 0, 0x00, 0, 0); // logical screen 1x1, no global colour table
  for (let i = 0; i < frames; i += 1) {
    out.push(0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x00); // image descriptor, no local table
    out.push(0x02, 0x02, 0x44, 0x01, 0x00); // LZW min code size, one sub-block, terminator
  }
  out.push(0x3b); // trailer
  return Uint8Array.from(out);
}

const jpeg = (): Uint8Array =>
  Uint8Array.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x30, 0x03,
    0xff, 0xd9,
  ]);

const webp = (): Uint8Array => {
  const b = Uint8Array.from([
    ...[...'RIFF'].map((c) => c.charCodeAt(0)),
    0x00, 0x00, 0x00, 0x00,
    ...[...'WEBP'].map((c) => c.charCodeAt(0)),
    ...[...'VP8X'].map((c) => c.charCodeAt(0)),
    10, 0, 0, 0,
    0x00, 0x00, 0x00, 0x00,
    0x3f, 0x00, 0x00, // width - 1 = 63
    0x1f, 0x00, 0x00, // height - 1 = 31
  ]);
  return b;
};

const bmp = (): Uint8Array => {
  const b = new Uint8Array(60);
  b[0] = 0x42;
  b[1] = 0x4d;
  const view = new DataView(b.buffer);
  view.setUint32(2, 60, true); // declared file size
  view.setUint32(10, 54, true); // pixel data offset
  view.setUint32(14, 40, true); // BITMAPINFOHEADER
  view.setInt32(18, 64, true);
  view.setInt32(22, 48, true);
  return b;
};

const ico = (): Uint8Array => Uint8Array.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 16, 16, 0x00, 0x00, 0x01, 0x00, 0x20, 0x00]);

const avif = (): Uint8Array => {
  const parts: number[] = [];
  const box = (type: string, payload: number[]) => {
    const size = 8 + payload.length;
    parts.push((size >> 24) & 0xff, (size >> 16) & 0xff, (size >> 8) & 0xff, size & 0xff, ...[...type].map((c) => c.charCodeAt(0)), ...payload);
  };
  box('ftyp', [...[...'avif'].map((c) => c.charCodeAt(0)), 0, 0, 0, 0]);
  box('ispe', [0, 0, 0, 0, 0, 0, 0x01, 0x40, 0, 0, 0, 0xf0]); // 320x240
  return Uint8Array.from(parts);
};

const heic = (): Uint8Array => Uint8Array.from([0, 0, 0, 0x18, ...[...'ftyp'].map((c) => c.charCodeAt(0)), ...[...'heic'].map((c) => c.charCodeAt(0)), 0, 0, 0, 0]);
const tiff = (): Uint8Array => Uint8Array.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
const svg = (body = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="10" height="10"/></svg>'): Uint8Array =>
  new TextEncoder().encode(body);

describe('content-based media detection', () => {
  it('detects PNG from its bytes and reports real dimensions', () => {
    const media = sniffMedia(PNG_1X1)!;
    expect(media.mime).toBe('image/png');
    expect(media.displayable).toBe(true);
    expect(imageDimensions(PNG_1X1, media.mime)).toEqual({ width: 1, height: 1 });
  });

  it('detects every supported format by content', () => {
    const cases: Array<[string, Uint8Array, boolean, boolean]> = [
      ['image/jpeg', jpeg(), true, false],
      ['image/gif', gifWithFrames(1), true, false],
      ['image/webp', webp(), true, false],
      ['image/bmp', bmp(), true, false],
      ['image/x-icon', ico(), true, false],
      ['image/avif', avif(), true, false],
      ['image/svg+xml', svg(), true, false],
      ['image/tiff', tiff(), false, true],
      ['image/heic', heic(), false, true],
    ];
    for (const [mime, bytes, displayable, convertible] of cases) {
      const media = sniffMedia(bytes);
      expect(media?.mime, mime).toBe(mime);
      expect(media?.displayable, mime).toBe(displayable);
      expect(media?.convertible, mime).toBe(convertible);
    }
  });

  it('reads dimensions for jpeg, webp, bmp and ico', () => {
    expect(imageDimensions(jpeg(), 'image/jpeg')).toEqual({ width: 48, height: 32 });
    expect(imageDimensions(webp(), 'image/webp')).toEqual({ width: 64, height: 32 });
    expect(imageDimensions(bmp(), 'image/bmp')).toEqual({ width: 64, height: 48 });
    expect(imageDimensions(ico(), 'image/x-icon')).toEqual({ width: 16, height: 16 });
    expect(imageDimensions(avif(), 'image/avif')).toEqual({ width: 320, height: 240 });
    expect(imageDimensions(svg(), 'image/svg+xml')).toEqual({ width: 120, height: 80 });
  });

  it('flags an animated GIF (and not a still one)', () => {
    expect(sniffMedia(gifWithFrames(3))?.animated).toBe(true);
    expect(sniffMedia(gifWithFrames(1))?.animated).toBe(false);
  });

  it('does not trust the extension: HTML is not an image, PNG bytes are', () => {
    const html = new TextEncoder().encode('<!doctype html><html><body><h1>hi</h1></body></html>');
    expect(sniffMedia(html)).toBeNull();
    const renamed = sniffMedia(PNG_1X1);
    expect(renamed?.mime).toBe('image/png');
  });

  it('keeps a real calculator screenshot as a valid PNG', async () => {
    if (!existsSync(REAL_SCREENSHOT)) return;
    const bytes = new Uint8Array(await readFile(REAL_SCREENSHOT));
    const media = sniffMedia(bytes)!;
    expect(media.mime).toBe('image/png');
    const dims = imageDimensions(bytes, media.mime)!;
    expect(dims.width).toBe(360);
    expect(dims.height).toBeGreaterThan(100);
  });
});

describe('SVG sanitizing', () => {
  it('removes scripts, event handlers and external references', () => {
    const dirty =
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="alert(1)">' +
      '<script>alert(2)</script><foreignObject><body xmlns="http://www.w3.org/1999/xhtml">x</body></foreignObject>' +
      '<a href="javascript:alert(3)"><image href="https://evil.test/x.png"/></a><use href="#local"/></svg>';
    const clean = sanitizeSvg(dirty);
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/onload/i);
    expect(clean).not.toMatch(/foreignObject/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/https:\/\/evil\.test/);
    expect(clean).toContain('href="#local"');
  });
});

/* ------------------------------------------------------------------ */
/* Worker routes against a real workspace on disk                      */
/* ------------------------------------------------------------------ */

type Worker = { fetch: (req: Request, env: unknown, ctx: unknown) => Promise<Response> };

let root: string;
let worker: Worker;
let env: Record<string, unknown>;
let pngBytes: Uint8Array;

const ctx = {} as unknown;

function fileReq(path: string, runId?: string): Request {
  const q = new URLSearchParams({ path });
  if (runId) q.set('run_id', runId);
  return new Request(`https://worker.test/v1/workspace/file?${q}`, {
    headers: { authorization: 'Bearer test-key' },
  });
}

function attachmentReq(query: Record<string, string>, auth = true): Request {
  const q = new URLSearchParams(query);
  return new Request(`https://worker.test/v1/workspace/attachment?${q}`, {
    headers: auth ? { authorization: 'Bearer test-key' } : {},
  });
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'freellmapi-attach-'));
  await mkdir(join(root, 'screenshots'), { recursive: true });
  await mkdir(join(root, 'src'), { recursive: true });
  pngBytes = existsSync(REAL_SCREENSHOT) ? new Uint8Array(await readFile(REAL_SCREENSHOT)) : PNG_1X1;
  await writeFile(join(root, 'screenshots', 'calculator-focus.png'), pngBytes);
  await writeFile(join(root, 'src', 'app.ts'), 'export const app = 1;\nخط دوم\n');
  await writeFile(join(root, 'notes.txt'), 'plain text\n');
  await writeFile(join(root, 'animation.gif'), gifWithFrames(2));
  await writeFile(join(root, 'logo.webp'), webp());
  await writeFile(join(root, 'icon.bmp'), bmp());
  await writeFile(join(root, 'favicon.ico'), ico());
  await writeFile(join(root, 'photo.avif'), avif());
  await writeFile(
    join(root, 'active.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" onload="alert(1)"><script>alert(2)</script><rect width="5" height="5"/></svg>',
  );
  await writeFile(join(root, 'fake.png'), '<!doctype html><html><body>not an image</body></html>');
  await writeFile(join(root, 'big.png'), Buffer.alloc(21 * 1024 * 1024));

  worker = (await import('../src/worker')).default as unknown as Worker;
  env = {
    WORKSPACE_ROOT: root,
    UNIFIED_API_KEY: 'test-key',
    ATTACHMENT_SIGNING_KEY: 'test-secret',
  };
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('GET /v1/workspace/file', () => {
  it('still returns the exact UTF-8 text of a text file', async () => {
    const res = await worker.fetch(fileReq('src/app.ts'), env, ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { content: string; binary: boolean };
    expect(body.binary).toBe(false);
    expect(body.content).toBe(await readFile(join(root, 'src', 'app.ts'), 'utf8'));
  });

  it('returns an attachment reference (no content, no base64) for a screenshot', async () => {
    const res = await worker.fetch(fileReq('screenshots/calculator-focus.png', 'run-42'), env, ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown> & { attachment: Record<string, unknown> };
    expect(body.binary).toBe(true);
    expect(body.content).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/"content":/);
    expect(body.mime).toBe('image/png');
    expect(body.attachment.mime).toBe('image/png');
    expect(body.attachment.path).toBe('screenshots/calculator-focus.png');
    expect(body.attachment.size).toBe(pngBytes.byteLength);
    expect(body.attachment.width).toBeGreaterThan(0);
    expect(body.attachment.height).toBeGreaterThan(0);
    expect(typeof body.attachment.id).toBe('string');
    expect(body.attachment.run_id).toBe('run-42');
    expect(String(body.attachment.url)).toContain('/v1/workspace/attachment?');
    expect(String(body.attachment.url)).not.toContain('base64');
  });

  it('rejects a path outside the workspace', async () => {
    const res = await worker.fetch(fileReq('../escape.png'), env, ctx);
    expect(res.status).toBe(400);
  });
});

describe('GET /v1/workspace/attachment', () => {
  async function meta(path: string, runId?: string) {
    const res = await worker.fetch(attachmentReq({ path, meta: '1', ...(runId ? { run_id: runId } : {}) }), env, ctx);
    return { res, body: (await res.json()) as { attachment?: { url: string; mime: string; id: string } } };
  }

  it('serves the PNG bytes unchanged with the real Content-Type', async () => {
    const { res: metaRes, body } = await meta('screenshots/calculator-focus.png', 'run-42');
    expect(metaRes.status).toBe(200);
    const url = new URL(`https://worker.test${body.attachment!.url}`);
    const res = await worker.fetch(new Request(url, { headers: {} }), env, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const served = new Uint8Array(await res.arrayBuffer());
    // Byte-for-byte identical: PNG magic intact, nothing run through UTF-8.
    expect(served.byteLength).toBe(pngBytes.byteLength);
    expect(Array.from(served.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(Buffer.compare(Buffer.from(served), Buffer.from(pngBytes))).toBe(0);
    expect(sniffMedia(served)?.mime).toBe('image/png');
  });

  it('requires authentication to issue a reference', async () => {
    const res = await worker.fetch(attachmentReq({ path: 'screenshots/calculator-focus.png', meta: '1' }, false), env, ctx);
    expect(res.status).toBe(401);
    const bare = await worker.fetch(attachmentReq({ path: 'screenshots/calculator-focus.png' }, false), env, ctx);
    expect(bare.status).toBe(401);
  });

  it('refuses a tampered signature, an expired link and a different run id', async () => {
    const { body } = await meta('screenshots/calculator-focus.png', 'run-42');
    const url = new URL(`https://worker.test${body.attachment!.url}`);

    const tampered = new URL(url);
    tampered.searchParams.set('sig', 'x'.repeat(32));
    expect((await worker.fetch(new Request(tampered), env, ctx)).status).toBe(403);

    const expired = new URL(url);
    expired.searchParams.set('exp', String(Date.now() - 1000));
    expect((await worker.fetch(new Request(expired), env, ctx)).status).toBe(403);

    const otherRun = new URL(url);
    otherRun.searchParams.set('run_id', 'run-99');
    expect((await worker.fetch(new Request(otherRun), env, ctx)).status).toBe(403);
  });

  it('refuses paths outside the workspace even with a valid path in the query', async () => {
    const res = await worker.fetch(attachmentReq({ path: '../../etc/passwd', meta: '1' }), env, ctx);
    expect(res.status).toBe(400);
    const absolute = await worker.fetch(attachmentReq({ path: '/etc/passwd', meta: '1' }), env, ctx);
    expect(absolute.status).toBe(400);
  });

  it('refuses a non-image even when it is named .png', async () => {
    const res = await worker.fetch(attachmentReq({ path: 'fake.png', meta: '1' }), env, ctx);
    expect(res.status).toBe(415);
  });

  it('refuses a text file for display', async () => {
    const res = await worker.fetch(attachmentReq({ path: 'notes.txt', meta: '1' }), env, ctx);
    expect(res.status).toBe(415);
  });

  it('refuses a file over the attachment cap', async () => {
    const res = await worker.fetch(attachmentReq({ path: 'big.png', meta: '1' }), env, ctx);
    expect(res.status).toBe(413);
  });

  it('serves animated GIF, WebP, BMP, ICO and AVIF with their own types', async () => {
    const cases: Array<[string, string]> = [
      ['animation.gif', 'image/gif'],
      ['logo.webp', 'image/webp'],
      ['icon.bmp', 'image/bmp'],
      ['favicon.ico', 'image/x-icon'],
      ['photo.avif', 'image/avif'],
    ];
    for (const [path, mime] of cases) {
      const { res, body } = await meta(path);
      expect(res.status, path).toBe(200);
      expect(body.attachment?.mime, path).toBe(mime);
      const served = await worker.fetch(new Request(new URL(`https://worker.test${body.attachment!.url}`)), env, ctx);
      expect(served.status, path).toBe(200);
      expect(served.headers.get('content-type'), path).toBe(mime);
    }
  });

  it('serves SVG inert: sanitized body, locked-down CSP', async () => {
    const { res, body } = await meta('active.svg');
    expect(res.status).toBe(200);
    expect(body.attachment?.mime).toBe('image/svg+xml');
    const served = await worker.fetch(new Request(new URL(`https://worker.test${body.attachment!.url}`)), env, ctx);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/svg+xml');
    expect(served.headers.get('content-security-policy')).toContain("default-src 'none'");
    const text = await served.text();
    expect(text).not.toMatch(/<script/i);
    expect(text).not.toMatch(/onload/i);
    expect(text).toContain('<rect');
  });

  it('returns 404 for a missing file', async () => {
    const res = await worker.fetch(attachmentReq({ path: 'screenshots/missing.png', meta: '1' }), env, ctx);
    expect([404, 400]).toContain(res.status);
  });
});
