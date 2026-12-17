/**
 * Attachments — the binary-safe path for workspace files that are not text.
 *
 * A screenshot produced by the Browser Engine is a PNG on the host disk. It
 * must reach Agent UI without a multimodal model and without a base64 blob in
 * the chat message, so this module defines the three pieces the audit found
 * missing:
 *
 *  1. content-based type detection (`tools/media-type.mjs`, never the suffix),
 *  2. an Attachment Reference — id, mime, size, dimensions, safe workspace path
 *     — that the bridge, the orchestrator and the UI pass around as data,
 *  3. a signed capability URL (`/v1/workspace/attachment`) that serves the bytes
 *     with the real Content-Type after re-checking the workspace sandbox on
 *     every request.
 *
 * The signature binds path + mime + size + run id + expiry to a server secret,
 * so a URL cannot be edited to point at another file, reused for another run,
 * or kept forever; the path is still re-resolved through `resolveInWorkspace`
 * on every fetch, so even a valid token can never leave the workspace.
 */
import type { Env } from './chat';
import { apiErrorResponse, requireInferenceAuth } from './chat';
import { createBridgeWorkspace } from './tools/bridge-fs';
import { createNodeWorkspace, resolveInWorkspace, WorkspaceAccessError, type WorkspaceRuntime } from './tools/workspace';
import { FreepiBridgeError } from './providers/freepi-bridge';
import {
  buildAttachment,
  imageDimensions,
  sanitizeSvg,
  sniffMedia,
  MAX_ATTACHMENT_BYTES,
  type MediaAttachment,
} from './tools/media-type.mjs';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, x-api-key, x-admin-key',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
};

/** Link lifetime: long enough to survive a page reload, short enough to rotate. */
export const ATTACHMENT_TTL_MS = 12 * 60 * 60 * 1000;

export interface AttachmentReference extends MediaAttachment {
  /** Signed, workspace-scoped URL the <img> can use without an auth header. */
  url: string | null;
  run_id: string | null;
}

/** The workspace backend shared by every caller (bridge first, node fs in dev). */
export async function resolveWorkspace(env: Env): Promise<WorkspaceRuntime | null> {
  const root = env.WORKSPACE_ROOT || '';
  // The bridge owns the real host filesystem; without it (dev, tests) the node
  // filesystem is used at the same root, and on workerd that yields null.
  if (root && env.FREEPI_BRIDGE_HUB) return createBridgeWorkspace(env, root);
  return await createNodeWorkspace(root);
}

function attachmentSecret(env: Env): string | null {
  return env.ATTACHMENT_SIGNING_KEY || env.UNIFIED_API_KEY || null;
}

function b64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signature(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return b64url(new Uint8Array(mac)).slice(0, 32);
}

function signedPayload(path: string, mime: string, size: number, runId: string, exp: number): string {
  return `attachment/v1\n${path}\n${mime}\n${size}\n${runId}\n${exp}`;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Build the reference for bytes already read from the workspace, plus the
 * signed URL for them. Returns null when the bytes are not a displayable image.
 */
export async function referenceFor(
  env: Env,
  path: string,
  bytes: Uint8Array,
  runId: string | null,
): Promise<AttachmentReference | null> {
  const attachment = await buildAttachment(path, bytes);
  if (!attachment) return null;
  const secret = attachmentSecret(env);
  let url: string | null = null;
  if (secret) {
    const exp = Date.now() + ATTACHMENT_TTL_MS;
    const sig = await signature(secret, signedPayload(path, attachment.mime, attachment.size, runId ?? '', exp));
    const query = new URLSearchParams({
      path,
      mime: attachment.mime,
      size: String(attachment.size),
      run_id: runId ?? '',
      exp: String(exp),
      sig,
      id: attachment.id,
    });
    url = `/v1/workspace/attachment?${query.toString()}`;
  }
  return { ...attachment, url, run_id: runId };
}

export interface WorkspaceMedia {
  bytes: Uint8Array;
  mime: string;
  attachment: AttachmentReference | null;
  /** True when the bytes are text — the caller keeps the existing UTF-8 path. */
  textual: boolean;
}

/**
 * Read one workspace file as media: size-capped, type-sniffed, SVG-sanitized.
 * Only formats no browser renders (TIFF/HEIC/HEIF) ask the backend for a
 * transcoded copy; everything else is served from the raw bytes.
 */
export async function readWorkspaceMedia(
  env: Env,
  workspace: WorkspaceRuntime,
  abs: string,
  rel: string,
  runId: string | null,
): Promise<WorkspaceMedia> {
  let bytes = await workspace.fs.readFileBytes(abs);
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new WorkspaceAccessError('attachment_too_large', `'${rel}' is ${bytes.byteLength} bytes, over the ${MAX_ATTACHMENT_BYTES}-byte attachment cap`);
  }
  let media = sniffMedia(bytes);
  if (!media) {
    return { bytes, mime: 'application/octet-stream', attachment: null, textual: isProbablyText(bytes) };
  }
  if (media.textual) {
    bytes = new TextEncoder().encode(sanitizeSvg(new TextDecoder().decode(bytes)));
    media = sniffMedia(bytes) ?? media;
  } else if (media.convertible && workspace.fs.readMediaFile) {
    const converted = await workspace.fs.readMediaFile(abs);
    bytes = converted.bytes;
    media = sniffMedia(bytes) ?? media;
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new WorkspaceAccessError('attachment_too_large', `'${rel}' is ${bytes.byteLength} bytes after transcoding, over the ${MAX_ATTACHMENT_BYTES}-byte attachment cap`);
    }
  }
  return {
    bytes,
    mime: media.mime,
    attachment: media.displayable ? await referenceFor(env, rel, bytes, runId) : null,
    textual: false,
  };
}

/**
 * A file with no recognised signature is text unless it holds NUL bytes or
 * cannot be decoded as UTF-8 — this keeps binary junk off the text path.
 */
export function isProbablyText(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 8192);
  if (head.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(head);
    return true;
  } catch {
    return false;
  }
}

/** Dimensions of a media buffer without trusting any header on the request. */
export function mediaDimensions(bytes: Uint8Array, mime: string): { width: number; height: number } | null {
  return imageDimensions(bytes, mime);
}

/**
 * GET /v1/workspace/attachment
 *
 *  - Without a signature: an authenticated caller (inference auth) may ask for
 *    `meta=1` to receive the reference + a freshly signed URL for a path.
 *  - With `path/mime/size/run_id/exp/sig`: serve the bytes with the sniffed
 *    Content-Type (this is what the <img> uses; no header needed).
 */
export async function handleWorkspaceAttachment(request: Request, url: URL, env: Env): Promise<Response> {
  const rel = url.searchParams.get('path') ?? '';
  if (rel.length === 0) return apiErrorResponse("'path' query parameter is required", 'invalid_request_error', 400);
  const secret = attachmentSecret(env);
  if (!secret) return apiErrorResponse('Attachment signing key is not configured (ATTACHMENT_SIGNING_KEY or UNIFIED_API_KEY)', 'configuration_error', 503);
  const sig = url.searchParams.get('sig') ?? '';
  const meta = url.searchParams.get('meta') === '1';
  const runId = url.searchParams.get('run_id') || null;

  if (sig.length === 0) {
    // Issuing a fresh reference requires full API auth: a bare path is never
    // enough to read a file.
    const denied = requireInferenceAuth(request, env);
    if (denied) return denied;
    if (!meta) return apiErrorResponse("'sig' is required; authenticate and pass meta=1 to obtain one", 'invalid_request_error', 400);
  } else {
    const exp = Number(url.searchParams.get('exp'));
    const mime = url.searchParams.get('mime') ?? '';
    const size = Number(url.searchParams.get('size'));
    if (!Number.isFinite(exp) || !mime || !Number.isFinite(size)) {
      return apiErrorResponse("'mime', 'size' and 'exp' are required with 'sig'", 'invalid_request_error', 400);
    }
    if (exp < Date.now()) return apiErrorResponse('attachment link has expired', 'permission_error', 403);
    const expected = await signature(secret, signedPayload(rel, mime, size, runId ?? '', exp));
    if (!timingSafeEqual(expected, sig)) return apiErrorResponse('invalid attachment signature', 'permission_error', 403);
  }

  const workspace = await resolveWorkspace(env);
  if (!workspace) return apiErrorResponse('WORKSPACE_ROOT is not configured', 'configuration_error', 503);

  try {
    const { abs, rel: clean } = await resolveInWorkspace(workspace, rel);
    if (sig.length > 0 && clean !== rel) {
      // The signed path must be exactly the path that is read.
      return apiErrorResponse('attachment path does not match its signature', 'permission_error', 403);
    }
    const stat = await workspace.fs.stat(abs);
    if (!stat.isFile()) return apiErrorResponse(`'${clean}' is not a file`, 'invalid_request_error', 400);
    if (stat.size > MAX_ATTACHMENT_BYTES) {
      return apiErrorResponse(`'${clean}' is ${stat.size} bytes, over the ${MAX_ATTACHMENT_BYTES}-byte attachment cap`, 'invalid_request_error', 413);
    }
    const media = await readWorkspaceMedia(env, workspace, abs, clean, runId);
    if (!media.attachment) {
      return apiErrorResponse(`'${clean}' is not a displayable image (${media.mime})`, 'invalid_request_error', 415);
    }
    if (sig.length > 0 && Number(url.searchParams.get('size')) !== media.attachment.size) {
      // The size is signed over the bytes that are served (an SVG's size is its
      // sanitized size), so a mismatch means the file changed after issuing.
      return apiErrorResponse('attachment changed since this link was issued', 'permission_error', 409);
    }

    if (meta || sig.length === 0) {
      return Response.json({ attachment: media.attachment }, { headers: CORS });
    }

    const isSvg = media.mime === 'image/svg+xml';
    const headers: Record<string, string> = {
      ...CORS,
      'content-type': media.mime,
      'content-length': String(media.bytes.byteLength),
      'content-disposition': `inline; filename="${encodeURIComponent(clean.split('/').pop() ?? 'image')}"`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=300',
      // An SVG is an active document: served inert, no scripts, no subresources.
      ...(isSvg ? { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:" } : {}),
    };
    return new Response(media.bytes, { headers });
  } catch (err) {
    if (err instanceof WorkspaceAccessError) {
      const status = err.code === 'attachment_too_large' ? 413 : 400;
      return apiErrorResponse(err.message, err.code === 'attachment_too_large' ? 'invalid_request_error' : 'permission_error', status);
    }
    const code = err instanceof FreepiBridgeError ? (err as { code?: string }).code : (err as { code?: string })?.code;
    if (code === 'ENOENT') return apiErrorResponse(`No such file: ${rel}`, 'not_found_error', 404);
    if (code === 'EISDIR') return apiErrorResponse(`'${rel}' is a directory`, 'invalid_request_error', 400);
    return apiErrorResponse(`attachment read failed: ${err instanceof Error ? err.message : String(err)}`, 'internal_error', 500);
  }
}
