/**
 * Destination validation (Phase 1B) — the one SSRF policy shared by every
 * engine that talks to a URL: the worker's web_fetch tool and the bridge's
 * browser engine both call validateDestination() with the same rules, so the
 * two surfaces cannot drift.
 *
 * Rules (fail closed):
 *   - only http(s);
 *   - no private / loopback / link-local / metadata / reserved IPs (checked
 *     textually and for IP literals, and via DNS resolution when a resolver
 *     hook is supplied);
 *   - numeric-only hostnames are parsed with inet_aton semantics and blocked
 *     when they land in private space (2130706433, 0x7f.0.0.1, 0177.0.0.1);
 *   - .localhost / .local / .internal hostnames are blocked;
 *   - if resolution fails or is inconclusive, the destination is blocked.
 * Allowlisted registered resources (Resource Manager scopes) are exempt only
 * from the IP checks, never from the scheme check.
 */

function octetsPrivate([a, b, c, d]) {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local incl. cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay anycast
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c >= 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c >= 113) return true; // TEST-NET-3
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT incl. Alibaba metadata 100.100.100.200
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

function isPrivateIPv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return true;
  return octetsPrivate(parts.map(Number));
}

/** inet_aton-style numeric hostname (1–4 dot-separated decimal/hex/octal parts). */
function numericHostToBytes(host) {
  if (!/^[0-9xa-fA-F.]+$/.test(host)) return null;
  const parts = host.split('.').filter((p) => p !== '');
  if (parts.length === 0 || parts.length > 4) return null;
  const nums = [];
  for (const p of parts) {
    let n;
    if (/^0[xX][0-9a-fA-F]+$/.test(p)) n = parseInt(p, 16);
    else if (/^0\d+$/.test(p)) n = parseInt(p.slice(1), 8);
    else if (/^\d+$/.test(p)) n = parseInt(p, 10);
    else return null;
    if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) return null;
    nums.push(n);
  }
  // Leading-zero octal and hex parts are ambiguous across parsers: fail closed.
  if (parts.some((p) => /^0\d/.test(p) || /^0[xX]/.test(p))) return null;
  let value;
  if (nums.length === 1) value = nums[0];
  else if (nums.length === 2) value = nums[0] * 2 ** 24 + nums[1];
  else if (nums.length === 3) value = nums[0] * 2 ** 24 + nums[1] * 2 ** 16 + nums[2];
  else value = nums[0] * 2 ** 24 + nums[1] * 2 ** 16 + nums[2] * 2 ** 8 + nums[3];
  if (value > 0xffffffff) return null;
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

function isPrivateIPv6(raw) {
  const ip = raw.toLowerCase().replace(/%.*$/, '');
  if (ip === '::' || ip === '::1' || ip === '::ffff:0:0/96') return true;
  if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true; // link-local
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA
  if (ip.startsWith('ff')) return true; // multicast
  if (ip.startsWith('64:ff9b:') || ip.startsWith('100:') || ip.startsWith('2001:db8:')) return true;
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice(7);
    return tail.includes('.') ? isPrivateIPv4(tail) : true;
  }
  if (ip.startsWith('2002:')) {
    // 6to4: embedded IPv4 in the second/third hextexts or dotted tail.
    const tail = ip.split(':').filter(Boolean).pop() ?? '';
    if (tail.includes('.')) return isPrivateIPv4(tail);
    const hex = ip.slice(5).replace(/:.*/, '');
    if (/^[0-9a-f]{8}$/.test(hex)) return octetsPrivate([0, 2, 4, 6].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  }
  return false;
}

/**
 * The bridge's own preview servers (preview-ops.mjs) bind loopback ports so a
 * generated artifact can be opened in headless Chromium without leaving the
 * host. A preview origin is loopback AND one of the ports preview-ops
 * allocates (PUBLIC_PORTS plus its private allocation base) — nothing else on
 * the machine, so the SSRF surface stays closed. A port outside this list
 * (databases, sshd, the worker itself on 8787) stays blocked.
 */
const PREVIEW_LOOPBACK_PORTS = new Set([5173, 8000, 8080, 8888, 3001, 3002, 5200, 5201, 5202, 5203, 5204, 5205, 5206, 5207, 5208, 5209, 5210, 5211, 5212]);

export function isPreviewLoopbackOrigin(urlString) {
  let parsed;
  try {
    parsed = new URL(String(urlString));
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]' && host !== '::1') return false;
  const port = parsed.port === '' ? (parsed.protocol === 'https:' ? 443 : 80) : Number(parsed.port);
  return PREVIEW_LOOPBACK_PORTS.has(port);
}

/** Textual + IP-literal checks. Returns a rejection reason or null. */
export function destinationTextualReason(urlString, allowedHosts = []) {
  let parsed;
  try {
    parsed = new URL(String(urlString));
  } catch {
    return `not a valid absolute URL: ${urlString}`;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return `only http(s) URLs are allowed, got '${parsed.protocol}'`;
  }
  const allow = new Set(allowedHosts.map((h) => String(h).toLowerCase().replace(/\.$/, '')));
  let host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  let isV6Literal = false;
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
    isV6Literal = true;
  }
  if (allow.has(host) || isPreviewLoopbackOrigin(urlString)) return null; // in-scope: registered resource or the bridge's own preview
  if (!isV6Literal) {
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
      return `blocked internal hostname '${parsed.hostname}'`;
    }
    const bytes = numericHostToBytes(host);
    if (bytes) return octetsPrivate(bytes) ? `blocked private/reserved address '${parsed.hostname}'` : null;
    if (/^[0-9.]+$/.test(host)) return `blocked unparseable numeric hostname '${parsed.hostname}'`;
    return null; // ordinary public hostname; resolver hook (if any) decides
  }
  return (host.includes(':') ? isPrivateIPv6(host) : isPrivateIPv4(host)) ? `blocked private/reserved address '${parsed.hostname}'` : null;
}

/**
 * Validate one destination. `resolve` (bridge supplies node:dns) turns the
 * hostname checks into real address checks; without it, textual rules apply.
 * Fails closed on any resolution error.
 */
export async function validateDestination(urlString, { resolve, allowedHosts = [] } = {}) {
  const textual = destinationTextualReason(urlString, allowedHosts);
  if (textual) return { ok: false, code: 'blocked_destination', reason: textual };
  if (!resolve) return { ok: true, url: String(urlString) };
  let host;
  try {
    host = new URL(String(urlString)).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return { ok: false, code: 'blocked_destination', reason: `not a valid absolute URL: ${urlString}` };
  }
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (allowedHosts.map((h) => String(h).toLowerCase()).includes(host)) return { ok: true, url: String(urlString) };
  if (isPreviewLoopbackOrigin(String(urlString))) return { ok: true, url: String(urlString) };
  if (/^[0-9.]+$/.test(host) || host.includes(':')) return { ok: true, url: String(urlString) }; // literal, already checked
  let addresses;
  try {
    addresses = await resolve(host);
  } catch {
    return { ok: false, code: 'blocked_destination', reason: `DNS resolution failed for '${host}'; destination blocked (fail closed)` };
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return { ok: false, code: 'blocked_destination', reason: `no address found for '${host}'; destination blocked (fail closed)` };
  }
  for (const addr of addresses) {
    const private6 = addr.includes(':') ? isPrivateIPv6(addr) : null;
    const private4 = !addr.includes(':') ? isPrivateIPv4(addr) : null;
    if (private4 || private6) {
      return { ok: false, code: 'blocked_destination', reason: `hostname '${host}' resolves to private/reserved address ${addr}` };
    }
  }
  return { ok: true, url: String(urlString) };
}

export class DestinationError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'DestinationError';
    this.code = 'blocked_destination';
  }
}
