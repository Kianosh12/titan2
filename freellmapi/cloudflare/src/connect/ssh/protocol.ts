/**
 * Storm Connect — minimal SSH-2 client (Phase 2).
 *
 * Built for exactly what the SSH/SFTP connector needs, with no third-party
 * runtime dependency:
 *
 *   transport     curve25519-sha256 key exchange, ssh-ed25519 host keys,
 *                 aes128-gcm@openssh.com (AEAD, so no separate MAC)
 *   auth          password, or an unencrypted ed25519 private key
 *   connection    one "session" channel: `exec`, or the `sftp` subsystem
 *
 * Host keys are verified cryptographically on every connection. The caller may
 * pin a SHA256 fingerprint; the connector always reports the fingerprint it saw
 * so a caller can pin it.
 *
 * Deliberately unsupported (reported, never faked): RSA/ECDSA host keys,
 * passphrase-protected or RSA private keys, compression, port forwarding,
 * multiple concurrent channels.
 */

import { bytesToBase64 } from '../connectors/github';

/* ------------------------------------------------------------------ */
/* Wire encoding                                                       */
/* ------------------------------------------------------------------ */

export class SshReader {
  private pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  get remaining(): number {
    return this.buf.length - this.pos;
  }

  u8(): number {
    if (this.pos >= this.buf.length) throw new SshProtocolError('truncated packet');
    const value = this.buf[this.pos] as number;
    this.pos += 1;
    return value;
  }

  bool(): boolean {
    return this.u8() !== 0;
  }

  u32(): number {
    const a = this.u8();
    const b = this.u8();
    const c = this.u8();
    const d = this.u8();
    return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
  }

  u64(): bigint {
    const hi = BigInt(this.u32());
    const lo = BigInt(this.u32());
    return (hi << 32n) | lo;
  }

  bytes(length: number): Uint8Array {
    if (this.pos + length > this.buf.length) throw new SshProtocolError('truncated packet');
    const slice = this.buf.subarray(this.pos, this.pos + length);
    this.pos += length;
    return slice;
  }

  string(): Uint8Array {
    return this.bytes(this.u32());
  }

  text(): string {
    return new TextDecoder().decode(this.string());
  }

  rest(): Uint8Array {
    const slice = this.buf.subarray(this.pos);
    this.pos = this.buf.length;
    return slice;
  }
}

export class SshWriter {
  private data: number[] = [];

  u8(value: number): this {
    this.data.push(value & 0xff);
    return this;
  }

  bool(value: boolean): this {
    return this.u8(value ? 1 : 0);
  }

  u32(value: number): this {
    this.data.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
    return this;
  }

  u64(value: bigint): this {
    this.u32(Number((value >> 32n) & 0xffffffffn));
    this.u32(Number(value & 0xffffffffn));
    return this;
  }

  raw(bytes: Uint8Array): this {
    for (const byte of bytes) this.data.push(byte);
    return this;
  }

  string(value: string | Uint8Array): this {
    const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
    this.u32(bytes.length);
    return this.raw(bytes);
  }

  bytes(): Uint8Array {
    return new Uint8Array(this.data);
  }
}

export class SshProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SshProtocolError';
  }
}

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const concat = concatBytes;

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data as unknown as ArrayBuffer));
}

/** mpint encoding of a big-endian byte string (RFC 4251 §5). */
function mpint(raw: Uint8Array): Uint8Array {
  let start = 0;
  while (start < raw.length && raw[start] === 0) start += 1;
  const body = raw.subarray(start);
  if (body.length === 0) return new Uint8Array(0);
  if (((body[0] as number) & 0x80) !== 0) return concat([new Uint8Array([0]), body]);
  return body;
}

/* ------------------------------------------------------------------ */
/* TCP transport                                                       */
/* ------------------------------------------------------------------ */

export interface TcpTransport {
  write(chunk: Uint8Array): Promise<void>;
  read(): Promise<Uint8Array | null>;
  close(): Promise<void>;
}

interface SocketsModule {
  connect?: (options: { hostname: string; port: number }) => SocketLike;
}

interface SocketLike {
  readable?: ReadableStream<Uint8Array> | null;
  writable?: WritableStream<Uint8Array> | null;
  close?: () => Promise<void>;
}

interface MinimalSocket {
  on: (event: string, listener: (...args: unknown[]) => void) => void;
  write: (chunk: Uint8Array, callback: (error?: Error) => void) => void;
  end: () => void;
  destroy: () => void;
  pause: () => void;
  resume: () => void;
}

/**
 * Opens a raw TCP connection. Workers use `cloudflare:sockets`; the test
 * runtime (Node) falls back to `node:net`. The specifiers are non-literal so a
 * bundle only has to resolve the one its runtime needs.
 */
export async function openTcp(host: string, port: number, timeoutMs: number): Promise<TcpTransport> {
  const socketsSpecifier = 'cloudflare:sockets';
  let sockets: SocketsModule | null = null;
  try {
    sockets = (await import(/* @vite-ignore */ socketsSpecifier)) as SocketsModule;
  } catch {
    sockets = null;
  }

  if (sockets && typeof sockets.connect === 'function') {
    const socket = sockets.connect({ hostname: host, port });
    const reader = socket.readable?.getReader();
    const writer = socket.writable?.getWriter();
    if (!reader || !writer) throw new SshProtocolError('the runtime refused to open a TCP socket');
    const opened = await Promise.race([
      writer.ready.then(() => true).catch(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ]);
    if (!opened) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      throw new SshProtocolError(`TCP connection to ${host}:${port} timed out`);
    }
    return {
      async write(chunk) {
        await writer.write(chunk);
      },
      async read() {
        const result = await reader.read();
        return result.done ? null : (result.value ?? new Uint8Array(0));
      },
      async close() {
        try {
          await writer.close();
        } catch {
          /* already closed */
        }
        try {
          socket.close?.();
        } catch {
          /* ignore */
        }
      },
    };
  }

  const netSpecifier = 'node:net';
  let net: { connect: (options: { host: string; port: number }) => MinimalSocket };
  try {
    net = (await import(/* @vite-ignore */ netSpecifier)) as typeof net;
  } catch {
    throw new SshProtocolError('no TCP transport is available in this runtime (needs cloudflare:sockets or Node net)');
  }

  const socket = net.connect({ host, port });
  const queue: Uint8Array[] = [];
  let ended = false;
  let failure: Error | null = null;
  let wake: (() => void) | null = null;

  const notify = () => {
    const resume = wake;
    wake = null;
    resume?.();
  };

  socket.on('data', (chunk: unknown) => {
    queue.push(new Uint8Array(chunk as Uint8Array));
    notify();
  });
  socket.on('end', () => {
    ended = true;
    notify();
  });
  socket.on('close', () => {
    ended = true;
    notify();
  });
  socket.on('error', (error: unknown) => {
    failure = error instanceof Error ? error : new Error(String(error));
    notify();
  });

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new SshProtocolError(`TCP connection to ${host}:${port} timed out`));
    }, timeoutMs);
    socket.on('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    });
    socket.on('error', (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });
  socket.pause();

  return {
    async write(chunk) {
      await new Promise<void>((resolve, reject) => {
        socket.write(chunk, (error?: Error) => (error ? reject(error) : resolve()));
      });
    },
    async read() {
      for (;;) {
        const next = queue.shift();
        if (next) return next;
        if (failure) throw failure;
        if (ended) return null;
        socket.resume();
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        socket.pause();
      }
    },
    async close() {
      socket.end();
      socket.destroy();
    },
  };
}

/** Exact-length reads with one deadline for the whole operation. */
class ByteStream {
  private buffer: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private closed = false;

  constructor(
    private readonly transport: TcpTransport,
    private readonly deadline: () => number,
  ) {}

  async readExactly(length: number): Promise<Uint8Array> {
    while (this.buffer.length < length) {
      if (this.closed) throw new SshProtocolError('the SSH connection closed unexpectedly');
      const remaining = this.deadline() - Date.now();
      if (remaining <= 0) throw new SshProtocolError('SSH read timed out');
      const chunk = await withTimeout(this.transport.read(), remaining, 'SSH read timed out');
      if (chunk === null) {
        this.closed = true;
        throw new SshProtocolError('the SSH server closed the connection');
      }
      this.buffer = this.buffer.length === 0 ? chunk : concat([this.buffer, chunk]);
    }
    const head = this.buffer.subarray(0, length);
    this.buffer = this.buffer.subarray(length);
    return new Uint8Array(head);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new SshProtocolError(message)), Math.max(ms, 1));
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/* ------------------------------------------------------------------ */
/* Key material                                                        */
/* ------------------------------------------------------------------ */

const PEM_BEGIN = '-----BEGIN ';
const PEM_END = '-----END ';

function pemPattern(label: string): RegExp {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${escape(PEM_BEGIN + label + '-----')}([\\s\\S]*?)${escape(PEM_END + label + '-----')}`);
}

const PUBLIC_KEY_PATTERN = pemPattern('PUBLIC KEY');
const PKCS8_PATTERN = pemPattern('PRIVATE KEY');
const OPENSSH_PATTERN = pemPattern('OPENSSH PRIVATE KEY');

function pemBody(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

const ED25519_SPKI_PREFIX = new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]);
const ED25519_PKCS8_PREFIX = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

export async function importEd25519Public(key: Uint8Array): Promise<CryptoKey> {
  if (key.length !== 32) throw new SshProtocolError('an ed25519 public key must be 32 bytes');
  return crypto.subtle.importKey('spki', concat([ED25519_SPKI_PREFIX, key]) as unknown as ArrayBuffer, { name: 'Ed25519' }, false, [
    'verify',
  ]);
}

/** Accepts a PKCS#8 ed25519 key or an unencrypted `openssh-key-v1` ed25519 key. */
export async function importEd25519Private(pem: string): Promise<{ key: CryptoKey; publicKey: Uint8Array }> {
  const pkcs8 = PKCS8_PATTERN.exec(pem);
  if (pkcs8) {
    const der = pemBody(pkcs8[1] ?? '');
    const key = await crypto.subtle.importKey('pkcs8', der as unknown as ArrayBuffer, { name: 'Ed25519' }, true, ['sign']);
    const jwk = (await crypto.subtle.exportKey('jwk', key)) as JsonWebKey;
    if (typeof jwk.x !== 'string') throw new SshProtocolError('the private key has no public part');
    return { key, publicKey: pemBody(jwk.x.replace(/-/g, '+').replace(/_/g, '/')) };
  }

  const openssh = OPENSSH_PATTERN.exec(pem);
  if (openssh) {
    const blob = pemBody(openssh[1] ?? '');
    const reader = new SshReader(blob);
    const magic = new TextDecoder().decode(reader.bytes(15));
    if (magic !== 'openssh-key-v1\0') throw new SshProtocolError('unsupported OpenSSH private key container');
    const cipher = reader.text();
    const kdf = reader.text();
    reader.text(); // kdf options
    const keyCount = reader.u32();
    if (cipher !== 'none' || kdf !== 'none') {
      throw new SshProtocolError('passphrase-protected private keys are not supported; use an unencrypted ed25519 key');
    }
    if (keyCount !== 1) throw new SshProtocolError('only single-key OpenSSH files are supported');
    reader.string(); // public key blob
    const privateBlob = reader.string();
    const privateReader = new SshReader(privateBlob);
    privateReader.u32(); // check int
    privateReader.u32(); // check int
    const keyType = privateReader.text();
    if (keyType !== 'ssh-ed25519') throw new SshProtocolError(`unsupported private key type '${keyType}'; only ed25519 is supported`);
    const publicKey = privateReader.string();
    const secret = privateReader.string();
    const key = await crypto.subtle.importKey(
      'pkcs8',
      concat([ED25519_PKCS8_PREFIX, secret]) as unknown as ArrayBuffer,
      { name: 'Ed25519' },
      false,
      ['sign'],
    );
    return { key, publicKey };
  }

  if (new RegExp(`${PEM_BEGIN.replace(/[.-]/g, '\\$&')}(RSA|EC|DSA|ENCRYPTED) PRIVATE KEY-----`).test(pem)) {
    throw new SshProtocolError('only ed25519 private keys are supported by this connector');
  }
  throw new SshProtocolError('unrecognised private key format; expected PKCS#8 or OpenSSH ed25519');
}

/* ------------------------------------------------------------------ */
/* Session                                                             */
/* ------------------------------------------------------------------ */

const MSG_DISCONNECT = 1;
const MSG_IGNORE = 2;
const MSG_DEBUG = 4;
const MSG_SERVICE_REQUEST = 5;
const MSG_SERVICE_ACCEPT = 6;
const MSG_KEXINIT = 20;
const MSG_NEWKEYS = 21;
const MSG_KEX_ECDH_INIT = 30;
const MSG_KEX_ECDH_REPLY = 31;
const MSG_USERAUTH_REQUEST = 50;
const MSG_USERAUTH_FAILURE = 51;
const MSG_USERAUTH_SUCCESS = 52;
const MSG_USERAUTH_BANNER = 53;
const MSG_GLOBAL_REQUEST = 80;
const MSG_REQUEST_FAILURE = 82;
const MSG_CHANNEL_OPEN = 90;
const MSG_CHANNEL_OPEN_CONFIRMATION = 91;
const MSG_CHANNEL_OPEN_FAILURE = 92;
const MSG_CHANNEL_WINDOW_ADJUST = 93;
const MSG_CHANNEL_DATA = 94;
const MSG_CHANNEL_EXTENDED_DATA = 95;
const MSG_CHANNEL_EOF = 96;
const MSG_CHANNEL_CLOSE = 97;
const MSG_CHANNEL_REQUEST = 98;
const MSG_CHANNEL_SUCCESS = 99;
const MSG_CHANNEL_FAILURE = 100;

export interface SshConnectOptions {
  host: string;
  port?: number;
  username: string;
  password?: string;
  privateKey?: string;
  /** `SHA256:…` or the bare base64 digest of the server host key. */
  hostKeyFingerprint?: string;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
}

export interface SshExecResult {
  stdout: string;
  stderr: string;
  exit_code: number | null;
  truncated: boolean;
}

interface ChannelState {
  localId: number;
  remoteId: number;
  remoteWindow: number;
  remoteMaxPacket: number;
  data: Uint8Array[];
  extended: Uint8Array[];
  exited: number | null;
  eof: boolean;
  closed: boolean;
  bytes: number;
}

export class SshSession {
  private outgoing = 0;
  private incoming = 0;
  private encrypted = false;
  private outKey: CryptoKey | null = null;
  private inKey: CryptoKey | null = null;
  private outIv: Uint8Array<ArrayBufferLike> = new Uint8Array(12);
  private inIv: Uint8Array<ArrayBufferLike> = new Uint8Array(12);
  private outCounter = 0;
  private inCounter = 0;
  private channel: ChannelState | null = null;
  private closed = false;
  private deadlineOverride: (() => number) | null = null;
  hostKeyFingerprint = '';

  private constructor(
    private readonly stream: ByteStream,
    private readonly transport: TcpTransport,
    private readonly options: Required<Pick<SshConnectOptions, 'connectTimeoutMs' | 'commandTimeoutMs'>>,
  ) {}

  static async connect(options: SshConnectOptions): Promise<SshSession> {
    const host = options.host;
    const port = options.port ?? 22;
    if (!/^[A-Za-z0-9.:[\]_-]{1,255}$/.test(host)) throw new SshProtocolError('invalid SSH host');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new SshProtocolError('invalid SSH port');

    const connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
    const commandTimeoutMs = options.commandTimeoutMs ?? 30_000;
    const deadline = Date.now() + connectTimeoutMs;
    const transport = await openTcp(host, port, connectTimeoutMs);
    const stream = new ByteStream(transport, () => deadline);
    const session = new SshSession(stream, transport, { connectTimeoutMs, commandTimeoutMs });
    try {
      await session.handshake(options);
    } catch (error) {
      await session.close();
      throw error;
    }
    session.deadlineOverride = () => Date.now() + commandTimeoutMs;
    return session;
  }

  private get deadline(): number {
    return this.deadlineOverride ? this.deadlineOverride() : Date.now() + this.options.connectTimeoutMs;
  }

  setCommandTimeout(ms: number): void {
    this.deadlineOverride = () => Date.now() + ms;
  }

  /* ---------------- packet layer ---------------- */

  private async send(payload: Uint8Array): Promise<void> {
    this.outgoing = (this.outgoing + 1) >>> 0;
    if (!this.encrypted || !this.outKey) {
      let paddingLength = 8 - ((payload.length + 5) % 8);
      // RFC 4253 §6: the padding is at least 4 bytes, and the packet a multiple of 8.
      if (paddingLength < 4) paddingLength += 8;
      const packetLength = paddingLength + payload.length + 1;
      const packet = new SshWriter().u32(packetLength).u8(paddingLength).raw(payload).raw(randomBytes(paddingLength)).bytes();
      await this.transport.write(packet);
      return;
    }

    // aes128-gcm@openssh.com: the 4-byte length is AAD, the rest is one AEAD block
    // whose length (padding_length byte + payload + padding) is a multiple of 16.
    let padding = 16 - ((payload.length + 1) % 16);
    if (padding < 4) padding += 16;
    const packetLength = padding + payload.length + 1;
    const plaintext = concat([new Uint8Array([padding]), payload, randomBytes(padding)]);
    const aad = new SshWriter().u32(packetLength).bytes();
    const iv = this.nextIv(this.outIv, this.outCounter);
    this.outCounter = (this.outCounter + 1) >>> 0;
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv as unknown as ArrayBuffer, additionalData: aad as unknown as ArrayBuffer, tagLength: 128 },
        this.outKey,
        plaintext as unknown as ArrayBuffer,
      ),
    );
    await this.transport.write(concat([aad, sealed]));
  }

  private async receive(): Promise<Uint8Array> {
    this.incoming = (this.incoming + 1) >>> 0;
    if (!this.encrypted || !this.inKey) {
      const header = await this.stream.readExactly(4);
      const length = new SshReader(header).u32();
      if (length > 256 * 1024) throw new SshProtocolError('SSH packet too large');
      const body = await this.stream.readExactly(length);
      const paddingLength = body[0] as number;
      return body.subarray(1, body.length - paddingLength);
    }

    const header = await this.stream.readExactly(4);
    const packetLength = new SshReader(header).u32();
    if (packetLength > 256 * 1024 || packetLength < 16) throw new SshProtocolError('SSH packet too large');
    const sealed = await this.stream.readExactly(packetLength + 16);
    const iv = this.nextIv(this.inIv, this.inCounter);
    this.inCounter = (this.inCounter + 1) >>> 0;
    let plaintext: Uint8Array;
    try {
      plaintext = new Uint8Array(
        await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: iv as unknown as ArrayBuffer, additionalData: header as unknown as ArrayBuffer, tagLength: 128 },
          this.inKey,
          sealed as unknown as ArrayBuffer,
        ),
      );
    } catch {
      throw new SshProtocolError('SSH packet failed authentication (the connection was tampered with or the keys disagree)');
    }
    const paddingLength = plaintext[0] as number;
    return plaintext.subarray(1, plaintext.length - paddingLength);
  }

  /** The whole 12-byte IV is the invocation counter (as OpenSSH increments it). */
  private nextIv(base: Uint8Array, counter: number): Uint8Array {
    const iv = new Uint8Array(base);
    let carry = counter;
    for (let i = 11; i >= 0 && carry > 0; i -= 1) {
      const sum = (iv[i] as number) + (carry & 0xff);
      iv[i] = sum & 0xff;
      carry = (carry >>> 8) + (sum >>> 8);
    }
    return iv;
  }

  /* ---------------- handshake ---------------- */

  private async handshake(options: SshConnectOptions): Promise<void> {
    const clientVersion = 'SSH-2.0-StormConnect_1.0';
    await this.transport.write(new TextEncoder().encode(`${clientVersion}\r\n`));

    let serverVersion = '';
    for (let line = 0; line < 50; line += 1) {
      const text = await this.readLine();
      if (text.startsWith('SSH-')) {
        serverVersion = text;
        break;
      }
    }
    if (!serverVersion.startsWith('SSH-2.0-') && !serverVersion.startsWith('SSH-1.99-')) {
      throw new SshProtocolError('the server did not offer SSH-2');
    }

    const clientKexInit = buildKexInit();
    await this.send(clientKexInit);

    const serverKexInit = await this.receive();
    if (serverKexInit[0] !== MSG_KEXINIT) throw new SshProtocolError('expected SSH_MSG_KEXINIT from the server');
    const negotiated = parseKexInit(serverKexInit);

    // Workers' SubtleCrypto types predate X25519; the runtime supports it.
    // Called as a method: SubtleCrypto throws when detached from its receiver.
    const pair = (await (crypto.subtle as unknown as {
      generateKey(algorithm: { name: string }, extractable: boolean, usages: string[]): Promise<CryptoKeyPair>;
    }).generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
    const exported = (await crypto.subtle.exportKey('raw', pair.publicKey)) as unknown as ArrayBuffer;
    const publicKey = new Uint8Array(exported);
    await this.send(new SshWriter().u8(MSG_KEX_ECDH_INIT).string(publicKey).bytes());

    const reply = await this.receive();
    if (reply[0] !== MSG_KEX_ECDH_REPLY) throw new SshProtocolError('expected SSH_MSG_KEX_ECDH_REPLY from the server');
    const reader = new SshReader(reply.subarray(1));
    const hostKeyBlob = reader.string();
    const serverPublic = reader.string();
    const signatureBlob = reader.string();

    if (negotiated.hostKey !== 'ssh-ed25519') {
      throw new SshProtocolError(`the server offered host key type '${negotiated.hostKey}', but only ssh-ed25519 is supported`);
    }
    const fingerprint = `SHA256:${bytesToBase64(await sha256(hostKeyBlob)).replace(/=+$/, '')}`;
    this.hostKeyFingerprint = fingerprint;
    const pinned = options.hostKeyFingerprint?.trim();
    if (pinned && normaliseFingerprint(pinned) !== normaliseFingerprint(fingerprint)) {
      throw new SshProtocolError(`host key mismatch: expected ${pinned}, the server presented ${fingerprint}`);
    }

    const keyReader = new SshReader(hostKeyBlob);
    const keyType = keyReader.text();
    if (keyType !== 'ssh-ed25519') throw new SshProtocolError(`unsupported host key type '${keyType}'`);
    const hostPublic = keyReader.string();

    const serverX25519 = await crypto.subtle.importKey('raw', serverPublic as unknown as ArrayBuffer, { name: 'X25519' }, false, []);
    const shared = new Uint8Array(
      await (crypto.subtle as unknown as {
        deriveBits(algorithm: { name: string; public: CryptoKey }, baseKey: CryptoKey, length: number): Promise<ArrayBuffer>;
      }).deriveBits({ name: 'X25519', public: serverX25519 }, pair.privateKey, 256),
    );

    const exchangeHash = await sha256(
      concat([
        stringBytes(clientVersion),
        stringBytes(serverVersion),
        stringBytes(clientKexInit),
        stringBytes(serverKexInit),
        stringBytes(hostKeyBlob),
        stringBytes(publicKey),
        stringBytes(serverPublic),
        stringBytes(mpint(shared)),
      ]),
    );

    const signatureReader = new SshReader(signatureBlob);
    const signatureType = signatureReader.text();
    const signature = signatureReader.string();
    if (signatureType !== 'ssh-ed25519') throw new SshProtocolError(`unsupported host key signature '${signatureType}'`);
    const verifyKey = await importEd25519Public(hostPublic);
    const valid = await crypto.subtle.verify(
      { name: 'Ed25519' },
      verifyKey,
      signature as unknown as ArrayBuffer,
      exchangeHash as unknown as ArrayBuffer,
    );
    if (!valid) throw new SshProtocolError('the server proved its host key with an invalid signature');

    const kMpint = stringBytes(mpint(shared));
    this.outKey = await deriveGcmKey(kMpint, exchangeHash, 'C');
    this.inKey = await deriveGcmKey(kMpint, exchangeHash, 'D');
    this.outIv = await deriveGcmIv(kMpint, exchangeHash, 'A');
    this.inIv = await deriveGcmIv(kMpint, exchangeHash, 'B');

    await this.send(new Uint8Array([MSG_NEWKEYS]));
    const newKeys = await this.receive();
    if (newKeys[0] !== MSG_NEWKEYS) throw new SshProtocolError('expected SSH_MSG_NEWKEYS from the server');
    this.encrypted = true;
    this.outCounter = 0;
    this.inCounter = 0;

    await this.send(new SshWriter().u8(MSG_SERVICE_REQUEST).string('ssh-userauth').bytes());
    await this.expect(MSG_SERVICE_ACCEPT, 'service accept');

    await this.authenticate(options, exchangeHash);
  }

  private async readLine(): Promise<string> {
    const bytes: number[] = [];
    for (;;) {
      const byte = await this.stream.readExactly(1);
      const value = byte[0] as number;
      if (value === 0x0a) break;
      if (value !== 0x0d) bytes.push(value);
      if (bytes.length > 255) throw new SshProtocolError('server identification line is too long');
    }
    return new TextDecoder().decode(new Uint8Array(bytes));
  }

  private async expect(type: number, what: string): Promise<SshReader> {
    const packet = await this.receive();
    if (packet[0] !== type) throw new SshProtocolError(`expected ${what} (message ${type}), received message ${packet[0]}`);
    return new SshReader(packet.subarray(1));
  }

  private async authenticate(options: SshConnectOptions, sessionId: Uint8Array): Promise<void> {
    let lastFailure = 'no authentication method was configured';
    if (options.privateKey) {
      const { key, publicKey } = await importEd25519Private(options.privateKey);
      const keyBlob = new SshWriter().string('ssh-ed25519').string(publicKey).bytes();
      const request = new SshWriter()
        .u8(MSG_USERAUTH_REQUEST)
        .string(options.username)
        .string('ssh-connection')
        .string('publickey')
        .bool(true)
        .string('ssh-ed25519')
        .string(keyBlob)
        .bytes();
      const signature = new Uint8Array(
        await crypto.subtle.sign(
          { name: 'Ed25519' },
          key,
          concat([stringBytes(sessionId), request]) as unknown as ArrayBuffer,
        ),
      );
      const signatureBlob = new SshWriter().string('ssh-ed25519').string(signature).bytes();
      await this.send(concat([request, new SshWriter().string(signatureBlob).bytes()]));
      const result = await this.authResult();
      if (result === 'ok') return;
      lastFailure = result;
    }

    if (options.password) {
      await this.send(
        new SshWriter()
          .u8(MSG_USERAUTH_REQUEST)
          .string(options.username)
          .string('ssh-connection')
          .string('password')
          .bool(false)
          .string(options.password)
          .bytes(),
      );
      const result = await this.authResult();
      if (result === 'ok') return;
      lastFailure = result;
    }

    throw new SshProtocolError(`SSH authentication failed: ${lastFailure}`);
  }

  private async authResult(): Promise<'ok' | string> {
    for (;;) {
      const packet = await this.receive();
      const type = packet[0];
      if (type === MSG_USERAUTH_SUCCESS) return 'ok';
      if (type === MSG_USERAUTH_BANNER) continue;
      if (type === MSG_USERAUTH_FAILURE) {
        const reader = new SshReader(packet.subarray(1));
        const methods = reader.text();
        return `the server rejected the credentials (it accepts: ${methods || 'none'})`;
      }
      if (type === MSG_DISCONNECT) {
        const reader = new SshReader(packet.subarray(1));
        reader.u32();
        throw new SshProtocolError(`the server disconnected during authentication: ${reader.text()}`);
      }
      if (type === MSG_DEBUG || type === MSG_IGNORE) continue;
      throw new SshProtocolError(`unexpected message ${type} during authentication`);
    }
  }

  /* ---------------- channels ---------------- */

  private async openSession(): Promise<ChannelState> {
    await this.send(
      new SshWriter().u8(MSG_CHANNEL_OPEN).string('session').u32(0).u32(2 * 1024 * 1024).u32(32_768).bytes(),
    );
    const state: ChannelState = {
      localId: 0,
      remoteId: 0,
      remoteWindow: 0,
      remoteMaxPacket: 32_768,
      data: [],
      extended: [],
      exited: null,
      eof: false,
      closed: false,
      bytes: 0,
    };
    for (;;) {
      const packet = await this.receive();
      const type = packet[0];
      const reader = new SshReader(packet.subarray(1));
      if (type === MSG_CHANNEL_OPEN_CONFIRMATION) {
        reader.u32();
        state.remoteId = reader.u32();
        state.remoteWindow = reader.u32();
        state.remoteMaxPacket = reader.u32();
        this.channel = state;
        return state;
      }
      if (type === MSG_CHANNEL_OPEN_FAILURE) {
        reader.u32();
        const code = reader.u32();
        throw new SshProtocolError(`the server refused the session channel (code ${code}): ${reader.text()}`);
      }
      if (type === MSG_GLOBAL_REQUEST) {
        await this.send(new SshWriter().u8(MSG_REQUEST_FAILURE).bytes());
        continue;
      }
      if (type === MSG_IGNORE || type === MSG_DEBUG) continue;
      throw new SshProtocolError(`unexpected message ${type} while opening a channel`);
    }
  }

  private async requestChannel(kind: 'exec' | 'subsystem', value: string): Promise<void> {
    const channel = this.channel;
    if (!channel) throw new SshProtocolError('no open channel');
    await this.send(
      new SshWriter().u8(MSG_CHANNEL_REQUEST).u32(channel.remoteId).string(kind).bool(true).string(value).bytes(),
    );

    for (;;) {
      const packet = await this.receive();
      const type = packet[0];
      const reader = new SshReader(packet.subarray(1));
      if (type === MSG_CHANNEL_SUCCESS) {
        reader.u32();
        return;
      }
      if (type === MSG_CHANNEL_FAILURE) throw new SshProtocolError(`the server refused the ${kind} request`);
      if (type === MSG_CHANNEL_WINDOW_ADJUST) {
        this.onWindowAdjust(reader);
        continue;
      }
      if (type === MSG_GLOBAL_REQUEST) {
        await this.send(new SshWriter().u8(MSG_REQUEST_FAILURE).bytes());
        continue;
      }
      if (type === MSG_IGNORE || type === MSG_DEBUG) continue;
      throw new SshProtocolError(`unexpected message ${type} for the ${kind} request`);
    }
  }

  /** Reads and handles exactly one packet for an open channel. */
  private async pumpOnce(channel: ChannelState): Promise<void> {
    const packet = await this.receive();
    const type = packet[0];
    const reader = new SshReader(packet.subarray(1));
    switch (type) {
      case MSG_CHANNEL_DATA: {
        reader.u32();
        const data = reader.string();
        channel.data.push(data);
        channel.bytes += data.length;
        if (channel.bytes > 64 * 1024 * 1024) throw new SshProtocolError('the remote output exceeded 64 MiB');
        await this.adjustWindow(channel, data.length);
        return;
      }
      case MSG_CHANNEL_EXTENDED_DATA: {
        reader.u32();
        reader.u32();
        channel.extended.push(reader.string());
        return;
      }
      case MSG_CHANNEL_EOF:
        reader.u32();
        channel.eof = true;
        return;
      case MSG_CHANNEL_CLOSE:
        reader.u32();
        channel.closed = true;
        return;
      case MSG_CHANNEL_REQUEST: {
        reader.u32();
        const request = reader.text();
        const wantReply = reader.bool();
        if (request === 'exit-status') channel.exited = reader.u32();
        else if (request === 'exit-signal') reader.string();
        if (wantReply) await this.send(new SshWriter().u8(MSG_CHANNEL_SUCCESS).u32(channel.remoteId).bytes());
        return;
      }
      case MSG_CHANNEL_WINDOW_ADJUST:
        this.onWindowAdjust(reader);
        return;
      case MSG_GLOBAL_REQUEST:
        await this.send(new SshWriter().u8(MSG_REQUEST_FAILURE).bytes());
        return;
      case MSG_IGNORE:
      case MSG_DEBUG:
        return;
      case MSG_DISCONNECT: {
        reader.u32();
        throw new SshProtocolError(`the server disconnected: ${reader.text()}`);
      }
      default:
        throw new SshProtocolError(`unexpected message ${type} on the channel`);
    }
  }

  private async pump(channel: ChannelState): Promise<void> {
    while (!channel.closed) await this.pumpOnce(channel);
  }

  private onWindowAdjust(reader: SshReader): void {
    reader.u32();
    const increment = reader.u32();
    if (this.channel) this.channel.remoteWindow += increment;
  }

  private async adjustWindow(channel: ChannelState, consumed: number): Promise<void> {
    if (consumed <= 0) return;
    await this.send(new SshWriter().u8(MSG_CHANNEL_WINDOW_ADJUST).u32(channel.remoteId).u32(consumed).bytes());
  }

  private async sendChannelData(channel: ChannelState, data: Uint8Array): Promise<void> {
    let offset = 0;
    while (offset < data.length) {
      const size = Math.min(channel.remoteMaxPacket - 64, data.length - offset, 32_768);
      if (size <= 0) throw new SshProtocolError('the server advertised an unusable channel packet size');
      while (channel.remoteWindow < size) {
        const packet = await this.receive();
        const type = packet[0];
        const reader = new SshReader(packet.subarray(1));
        if (type === MSG_CHANNEL_WINDOW_ADJUST) this.onWindowAdjust(reader);
        else if (type === MSG_CHANNEL_DATA) {
          reader.u32();
          const chunk = reader.string();
          channel.data.push(chunk);
          await this.adjustWindow(channel, chunk.length);
        } else if (type === MSG_GLOBAL_REQUEST) {
          await this.send(new SshWriter().u8(MSG_REQUEST_FAILURE).bytes());
        } else if (type === MSG_DISCONNECT) {
          throw new SshProtocolError('the server disconnected while the client was sending');
        }
      }
      channel.remoteWindow -= size;
      await this.send(
        new SshWriter().u8(MSG_CHANNEL_DATA).u32(channel.remoteId).string(data.subarray(offset, offset + size)).bytes(),
      );
      offset += size;
    }
  }

  async exec(command: string, opts: { timeoutMs?: number; maxBytes?: number } = {}): Promise<SshExecResult> {
    if (!command.trim()) throw new SshProtocolError('command must not be empty');
    if (command.length > 8192) throw new SshProtocolError('command is too long');
    this.setCommandTimeout(opts.timeoutMs ?? this.options.commandTimeoutMs);
    try {
      const channel = await this.openSession();
      await this.requestChannel('exec', command);
      await this.pump(channel);
      const maxBytes = opts.maxBytes ?? 1_000_000;
      const stdoutText = new TextDecoder().decode(concat(channel.data));
      const stderrText = new TextDecoder().decode(concat(channel.extended));
      const truncated = stdoutText.length > maxBytes || stderrText.length > maxBytes;
      return {
        stdout: stdoutText.slice(0, maxBytes),
        stderr: stderrText.slice(0, maxBytes),
        exit_code: channel.exited,
        truncated,
      };
    } finally {
      await this.closeChannel();
    }
  }

  /** Starts the SFTP subsystem; the caller owns the returned client. */
  async sftp(opts: { timeoutMs?: number } = {}): Promise<import('./sftp').SftpClient> {
    this.setCommandTimeout(opts.timeoutMs ?? this.options.commandTimeoutMs);
    const channel = await this.openSession();
    await this.requestChannel('subsystem', 'sftp');
    const { SftpClient } = await import('./sftp');
    return new SftpClient(
      async (data) => this.sendChannelData(channel, data),
      async (length) => {
        while (concat(channel.data).length < length) {
          if (channel.closed || channel.eof) {
            throw new SshProtocolError('the SFTP channel closed before the response arrived');
          }
          await this.pumpOnce(channel);
        }
        const buffered = concat(channel.data);
        const take = Math.min(length, buffered.length);
        channel.data = take < buffered.length ? [buffered.subarray(take)] : [];
        await this.adjustWindow(channel, take);
        return buffered.subarray(0, take);
      },
      () => this.closeChannel(),
    );
  }

  private async closeChannel(): Promise<void> {
    const channel = this.channel;
    this.channel = null;
    if (!channel || channel.closed) return;
    try {
      await this.send(new SshWriter().u8(MSG_CHANNEL_CLOSE).u32(channel.remoteId).bytes());
    } catch {
      /* the peer may already be gone */
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.send(new SshWriter().u8(MSG_DISCONNECT).u32(11).string('client closing').string('').bytes());
    } catch {
      /* best effort */
    }
    await this.transport.close();
  }
}

const KEX_ALGORITHMS = 'curve25519-sha256,curve25519-sha256@libssh.org';
const HOST_KEY_ALGORITHMS = 'ssh-ed25519';
const CIPHER = 'aes128-gcm@openssh.com';
const MACS = 'hmac-sha2-256,hmac-sha2-512';

function buildKexInit(): Uint8Array {
  return new SshWriter()
    .u8(MSG_KEXINIT)
    .raw(randomBytes(16))
    .string(KEX_ALGORITHMS)
    .string(HOST_KEY_ALGORITHMS)
    .string(CIPHER)
    .string(CIPHER)
    .string(MACS)
    .string(MACS)
    .string('none')
    .string('none')
    .string('')
    .string('')
    .bool(false)
    .u32(0)
    .bytes();
}

function parseKexInit(packet: Uint8Array): { hostKey: string } {
  const reader = new SshReader(packet.subarray(1));
  reader.bytes(16);
  const kex = reader.text().split(',');
  const hostKeys = reader.text().split(',');
  const ciphersC2S = reader.text().split(',');
  reader.text(); // s2c ciphers
  reader.text(); // mac c2s
  reader.text(); // mac s2c
  const compression = reader.text().split(',');

  if (!kex.includes('curve25519-sha256') && !kex.includes('curve25519-sha256@libssh.org')) {
    throw new SshProtocolError(`the server does not offer curve25519-sha256 (it offers: ${kex.join(', ') || 'none'})`);
  }
  if (!ciphersC2S.includes(CIPHER)) {
    throw new SshProtocolError(`the server does not offer ${CIPHER} (it offers: ${ciphersC2S.join(', ') || 'none'})`);
  }
  if (!compression.includes('none')) {
    throw new SshProtocolError('the server requires compression, which this connector does not implement');
  }
  const hostKey = hostKeys.find((name) => name === 'ssh-ed25519');
  if (!hostKey) {
    throw new SshProtocolError(`the server offers no ssh-ed25519 host key (it offers: ${hostKeys.join(', ') || 'none'})`);
  }
  return { hostKey };
}

function stringBytes(value: string | Uint8Array): Uint8Array {
  return new SshWriter().string(value).bytes();
}

function normaliseFingerprint(value: string): string {
  const body = value.startsWith('SHA256:') ? value.slice(7) : value;
  return body.replace(/=+$/, '');
}

async function deriveKeyMaterial(k: Uint8Array, hash: Uint8Array, letter: string): Promise<Uint8Array> {
  return sha256(concat([k, hash, new Uint8Array([letter.charCodeAt(0)]), hash]));
}

async function deriveGcmKey(k: Uint8Array, hash: Uint8Array, letter: string): Promise<CryptoKey> {
  const material = (await deriveKeyMaterial(k, hash, letter)).subarray(0, 16);
  return crypto.subtle.importKey('raw', material as unknown as ArrayBuffer, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function deriveGcmIv(k: Uint8Array, hash: Uint8Array, letter: string): Promise<Uint8Array> {
  return (await deriveKeyMaterial(k, hash, letter)).subarray(0, 12);
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}
