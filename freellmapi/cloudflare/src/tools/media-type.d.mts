/**
 * Shared media sniffing / attachment contract (implemented in ./media-type.mjs).
 * Used by the worker's workspace + attachment endpoints and by the bridge's
 * file probe and browser screenshots.
 */
export interface SniffedMedia {
  mime: string;
  ext: string;
  kind: 'image';
  /** The browser can render this directly in an <img>. */
  displayable: boolean;
  animated: boolean;
  /** Not displayable as-is; the bridge transcodes it to PNG first. */
  convertible: boolean;
  textual?: boolean;
}

export interface MediaAttachment {
  kind: 'image';
  id: string;
  mime: string;
  /** Workspace-relative path; re-validated against the sandbox on every fetch. */
  path: string;
  size: number;
  width: number | null;
  height: number | null;
  animated: boolean;
}

export const MAX_ATTACHMENT_BYTES: number;
export const MAX_ATTACHMENT_DIMENSION: number;
export const CONVERTED_MIME: string;

export function sniffMedia(bytes: Uint8Array): SniffedMedia | null;
export function isDisplayableMedia(media: SniffedMedia | null | undefined): boolean;
export function imageDimensions(bytes: Uint8Array, mime: string): { width: number; height: number } | null;
export function sanitizeSvg(text: string): string;
export function contentId(bytes: Uint8Array): Promise<string>;
export function buildAttachment(path: string, bytes: Uint8Array, media?: SniffedMedia | null): Promise<MediaAttachment | null>;
