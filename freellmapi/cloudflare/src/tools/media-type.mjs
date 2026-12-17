/**
 * Media type detection by CONTENT, not by extension — shared by the worker
 * (attachment endpoint, file tools) and the bridge (fs probe, browser
 * screenshots). Pure JS: Uint8Array + TextDecoder + WebCrypto, so the same
 * module runs inside workerd and inside the host bridge's Node process.
 *
 * Sniffing never trusts a filename: a `.png` that is really HTML is reported as
 * text/html and refused by the image path, and a `.dat` that holds a PNG is
 * served as image/png. Assets (SVG) are sanitized before they leave this layer.
 */

/** Hard transfer cap for one attachment (bytes). Over this the endpoint 413s. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
/** Per-side pixel cap — a decompression-bomb guard for the UI. */
export const MAX_ATTACHMENT_DIMENSION = 12000;

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function ascii(bytes, start, end) {
  let out = '';
  for (let i = start; i < end && i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

function u16be(b, o) {
  return (b[o] << 8) | b[o + 1];
}
function u16le(b, o) {
  return b[o] | (b[o + 1] << 8);
}
function u32be(b, o) {
  return ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
}
function i32le(b, o) {
  return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
}
function u32le(b, o) {
  return ((b[o + 3] << 24) >>> 0) + (b[o + 2] << 16) + (b[o + 1] << 8) + b[o];
}

function hasPrefix(bytes, sig, offset = 0) {
  if (bytes.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) if (bytes[offset + i] !== sig[i]) return false;
  return true;
}

function decodeHead(bytes, limit = 4096) {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, Math.min(limit, bytes.length)));
}

const SVG_START = /^(?:\uFEFF)?\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE\s+svg[^>]*>\s*)?<svg[\s/>]/i;

/** ISO-BMFF brand at bytes 8..12 of an `ftyp` box. */
function ftypBrand(bytes) {
  if (ascii(bytes, 4, 8) !== 'ftyp') return null;
  return ascii(bytes, 8, 12).toLowerCase();
}

const AVIF_BRANDS = new Set(['avif', 'avis']);
const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']);

/**
 * Detect a file's real media type from its leading bytes.
 *
 * Returns null when the bytes are not a recognised media type; otherwise
 *   { mime, ext, kind, displayable, animated, convertible }
 * where `displayable` means the browser can render it directly and
 * `convertible` means the bridge can transcode it to PNG for display.
 */
export function sniffMedia(bytes) {
  if (!bytes || bytes.length === 0) return null;
  const b = bytes;

  if (hasPrefix(b, PNG_SIG)) {
    return { mime: 'image/png', ext: 'png', kind: 'image', displayable: true, animated: false, convertible: false };
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg', kind: 'image', displayable: true, animated: false, convertible: false };
  }
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') {
    return { mime: 'image/gif', ext: 'gif', kind: 'image', displayable: true, animated: gifFrameCount(b) > 1, convertible: false };
  }
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') {
    return {
      mime: 'image/webp',
      ext: 'webp',
      kind: 'image',
      displayable: true,
      animated: ascii(b, 12, 16) === 'VP8X' && chunkOffsets(b, 12, 'ANIM').length > 0,
      convertible: false,
    };
  }
  if (b[0] === 0x42 && b[1] === 0x4d && b.length >= 26) {
    // 'BM' + a sane declared size (0 is legal for some writers) and a known DIB header.
    const declared = u32le(b, 2);
    const dib = u32le(b, 14);
    if ((declared === 0 || declared === b.length || declared <= b.length) && [12, 40, 52, 56, 64, 108, 124].includes(dib)) {
      return { mime: 'image/bmp', ext: 'bmp', kind: 'image', displayable: true, animated: false, convertible: false };
    }
  }
  if (b[0] === 0x00 && b[1] === 0x00 && (b[2] === 0x01 || b[2] === 0x02) && b[3] === 0x00 && b.length >= 6) {
    if (u16le(b, 4) > 0) {
      return { mime: b[2] === 0x01 ? 'image/x-icon' : 'image/vnd.microsoft.icon', ext: 'ico', kind: 'image', displayable: true, animated: false, convertible: false };
    }
  }
  const brand = ftypBrand(b);
  if (brand && AVIF_BRANDS.has(brand)) {
    return { mime: 'image/avif', ext: 'avif', kind: 'image', displayable: true, animated: brand === 'avis', convertible: false };
  }
  if (brand && HEIF_BRANDS.has(brand)) {
    return { mime: brand === 'mif1' || brand === 'msf1' ? 'image/heif' : 'image/heic', ext: 'heic', kind: 'image', displayable: false, animated: false, convertible: true };
  }
  if (hasPrefix(b, [0x49, 0x49, 0x2a, 0x00]) || hasPrefix(b, [0x4d, 0x4d, 0x00, 0x2a])) {
    return { mime: 'image/tiff', ext: 'tiff', kind: 'image', displayable: false, animated: false, convertible: true };
  }

  // SVG is textual: only accept it when the head really opens an <svg> element.
  const head = decodeHead(b);
  if (SVG_START.test(head)) {
    return { mime: 'image/svg+xml', ext: 'svg', kind: 'image', displayable: true, animated: true, convertible: false, textual: true };
  }
  return null;
}

/** True when a sniffed type may be shown in an <img> tag. */
export function isDisplayableMedia(media) {
  return Boolean(media && media.displayable);
}

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */

/** Natural pixel size, or null when the format carries none we can read. */
export function imageDimensions(bytes, mime) {
  const b = bytes;
  try {
    if (mime === 'image/png' && b.length >= 24) {
      return { width: u32be(b, 16), height: u32be(b, 20) };
    }
    if (mime === 'image/gif' && b.length >= 10) {
      return { width: u16le(b, 6), height: u16le(b, 8) };
    }
    if (mime === 'image/bmp' && b.length >= 26) {
      return { width: Math.abs(i32le(b, 18)), height: Math.abs(i32le(b, 22)) };
    }
    if (mime === 'image/x-icon' || mime === 'image/vnd.microsoft.icon') {
      if (b.length >= 8) {
        const w = b[6] === 0 ? 256 : b[6];
        const h = b[7] === 0 ? 256 : b[7];
        return { width: w, height: h };
      }
      return null;
    }
    if (mime === 'image/jpeg') return jpegSize(b);
    if (mime === 'image/webp') return webpSize(b);
    if (mime === 'image/avif' || mime === 'image/heic' || mime === 'image/heif') return ispeSize(b);
    if (mime === 'image/svg+xml') return svgSize(decodeHead(b, 8192));
  } catch {
    return null;
  }
  return null;
}

function jpegSize(b) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = b[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = u16be(b, i + 2);
    if (len < 2) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) return { height: u16be(b, i + 5), width: u16be(b, i + 7) };
    i += 2 + len;
  }
  return null;
}

function webpSize(b) {
  const chunk = ascii(b, 12, 16);
  if (chunk === 'VP8X' && b.length >= 30) {
    return { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
  }
  if (chunk === 'VP8 ' && b.length >= 30) {
    return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  }
  if (chunk === 'VP8L' && b.length >= 25) {
    const bits = u32le(b, 21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

/** ISO-BMFF `ispe` box: 4-byte size, type, 4-byte version/flags, width, height. */
function ispeSize(b) {
  for (let i = 0; i + 16 <= b.length; i += 1) {
    if (b[i] === 0x69 && b[i + 1] === 0x73 && b[i + 2] === 0x70 && b[i + 3] === 0x65) {
      const width = u32be(b, i + 8);
      const height = u32be(b, i + 12);
      if (width > 0 && height > 0 && width < 100000 && height < 100000) return { width, height };
    }
  }
  return null;
}

function svgSize(text) {
  const tag = text.match(/<svg\b[^>]*>/i)?.[0];
  if (!tag) return null;
  const attr = (name) => tag.match(new RegExp(`\\b${name}\\s*=\\s*["']\\s*([0-9.]+)(?:px|pt)?\\s*["']`, 'i'))?.[1];
  const w = Number(attr('width'));
  const h = Number(attr('height'));
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    return { width: Math.round(w), height: Math.round(h) };
  }
  const vb = tag.match(/\bviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i);
  if (vb) return { width: Math.round(Number(vb[1])), height: Math.round(Number(vb[2])) };
  return null;
}

/* ------------------------------------------------------------------ */
/* GIF / WebP frame walking                                            */
/* ------------------------------------------------------------------ */

function skipSubBlocks(b, i) {
  let p = i;
  while (p < b.length) {
    const size = b[p];
    p += 1;
    if (size === 0) return p;
    p += size;
  }
  return p;
}

function gifFrameCount(b) {
  if (b.length < 13) return 0;
  const packed = b[10];
  let p = 13;
  if (packed & 0x80) p += 3 * (1 << ((packed & 0x07) + 1));
  let frames = 0;
  while (p < b.length) {
    const block = b[p];
    if (block === 0x3b) break;
    if (block === 0x21) {
      p = skipSubBlocks(b, p + 2);
      continue;
    }
    if (block === 0x2c) {
      frames += 1;
      if (p + 10 > b.length) break;
      const localPacked = b[p + 9];
      p += 10;
      if (localPacked & 0x80) p += 3 * (1 << ((localPacked & 0x07) + 1));
      p = skipSubBlocks(b, p + 1);
      continue;
    }
    break;
  }
  return frames;
}

function chunkOffsets(b, start, fourcc) {
  const found = [];
  let p = start;
  while (p + 8 <= b.length) {
    const id = ascii(b, p, p + 4);
    const size = u32le(b, p + 4);
    if (id === fourcc) found.push(p);
    p += 8 + size + (size % 2);
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* SVG sanitizing                                                      */
/* ------------------------------------------------------------------ */

const DANGEROUS_BLOCKS = /<(script|foreignObject|iframe|embed|object|handler|listener)\b[\s\S]*?<\/\1\s*>/gi;
const DANGEROUS_TAGS = /<\/?(script|foreignObject|iframe|embed|object|handler|listener)\b[^>]*>/gi;

/**
 * Strip active content from an SVG before it is served. The UI renders these in
 * an <img> (which never executes script) and the endpoint adds a
 * `default-src 'none'` CSP, so this is the third layer, not the only one:
 * script/foreignObject blocks, on* handlers, javascript:/data:text HTML URLs
 * and absolute http(s) references are removed; local fragment refs survive.
 */
export function sanitizeSvg(text) {
  let out = String(text ?? '');
  out = out.replace(/<!DOCTYPE[\s\S]*?>/gi, '');
  out = out.replace(/<\?xml-stylesheet[\s\S]*?\?>/gi, '');
  out = out.replace(DANGEROUS_BLOCKS, '');
  out = out.replace(DANGEROUS_TAGS, '');
  out = out.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(
    /\b(href|xlink:href|src|action|formaction)\s*=\s*("([^"]*)"|'([^']*)')/gi,
    (all, name, _quoted, dq, sq) => {
      const value = String(dq ?? sq ?? '').trim();
      if (value === '' || value.startsWith('#') || /^data:image\/(png|jpe?g|gif|webp|avif);base64,/i.test(value)) return all;
      return `${name}=""`;
    },
  );
  out = out.replace(/\b(style\s*=\s*("[^"]*"|'[^']*'))/gi, (all) => all.replace(/url\s*\([^)]*\)/gi, 'none'));
  return out;
}

/* ------------------------------------------------------------------ */
/* Attachment reference contract                                       */
/* ------------------------------------------------------------------ */

/** sha256 → 16 hex chars: stable id for the same bytes, no content leaked. */
export async function contentId(bytes) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].slice(0, 8).map((n) => n.toString(16).padStart(2, '0')).join('');
}

/**
 * The reference a message carries instead of image bytes:
 *   { kind:'image', id, mime, path, size, width, height, animated }
 * `path` is workspace-relative and re-validated on every fetch; the bytes are
 * never embedded in the message (no base64 payloads in chat history).
 */
export async function buildAttachment(path, bytes, media = sniffMedia(bytes)) {
  if (!media || !media.displayable) return null;
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw Object.assign(new Error(`attachment exceeds ${MAX_ATTACHMENT_BYTES} bytes`), { code: 'attachment_too_large' });
  }
  const dims = imageDimensions(bytes, media.mime);
  if (dims && (dims.width > MAX_ATTACHMENT_DIMENSION || dims.height > MAX_ATTACHMENT_DIMENSION)) {
    throw Object.assign(new Error(`attachment ${dims.width}x${dims.height} exceeds ${MAX_ATTACHMENT_DIMENSION}px`), { code: 'attachment_too_large' });
  }
  return {
    kind: 'image',
    id: await contentId(bytes),
    mime: media.mime,
    path,
    size: bytes.byteLength,
    width: dims ? dims.width : null,
    height: dims ? dims.height : null,
    animated: Boolean(media.animated),
  };
}

/** Mime type a converted (TIFF/HEIC/HEIF) attachment is served as. */
export const CONVERTED_MIME = 'image/png';
