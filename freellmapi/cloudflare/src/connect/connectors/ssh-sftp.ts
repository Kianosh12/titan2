/**
 * Storm Connect — SSH / SFTP connector (Phase 2).
 *
 * Real SSH-2 connections through `../ssh/protocol` (curve25519-sha256,
 * ssh-ed25519 host keys, aes128-gcm@openssh.com) and a real SFTP v3 client.
 *
 * Security posture:
 *   - the server host key is verified on every connection; without a pinned
 *     SHA256 fingerprint the connection is refused unless the operator
 *     explicitly set `trust_new_host_keys` — a wrong pin is always refused;
 *   - credentials (password or ed25519 private key) come from the Vault and are
 *     never returned, logged or echoed in an error;
 *   - `command.exec` and `file.remove` are restricted capabilities, so the
 *     Gateway requires an explicit per-call approval grant for them;
 *   - an optional `command_prefixes` list narrows exec to scoped commands.
 *
 * Deliberately unsupported, and reported rather than faked: RSA/ECDSA host
 * keys, passphrase-protected or RSA private keys, port forwarding, tunnels.
 */

import { ConnectError, type AuthResult, type Connector, type ConnectorCapability, type ConnectorContext, type StatusResult, type TestResult } from '../contracts';
import { optionalInt, optionalString, sanitize } from './http';
import { SshSession, SshProtocolError } from '../ssh/protocol';
import { SftpError } from '../ssh/sftp';

const LOOPBACK_V4 = /^(127\.|0\.|169\.254\.)/;
const METADATA = new Set(['169.254.169.254', 'metadata.google.internal', 'instance-data']);

const CAPABILITIES: ConnectorCapability[] = [
  { id: 'connection.health', description: 'Open a session, verify the host key and start SFTP', access: 'read' },
  { id: 'host.key', description: 'Report the SHA256 host key fingerprint the server presents', access: 'read' },
  { id: 'file.list', description: 'List a remote directory', access: 'read', args: ['path'] },
  { id: 'file.stat', description: 'Stat a remote path', access: 'read', args: ['path', 'follow_links'] },
  { id: 'file.read', description: 'Read a remote file (text or base64)', access: 'read', args: ['path', 'max_bytes', 'encoding'] },
  { id: 'file.write', description: 'Write a remote file (create/truncate)', access: 'write', args: ['path', 'content', 'encoding', 'permissions'] },
  { id: 'file.mkdir', description: 'Create a remote directory', access: 'write', args: ['path', 'permissions'] },
  { id: 'file.rename', description: 'Rename or move a remote path', access: 'write', args: ['from', 'to'] },
  { id: 'file.remove', description: 'Delete a remote file (destructive)', access: 'restricted', args: ['path'] },
  { id: 'command.exec', description: 'Run a shell command on the host (destructive)', access: 'restricted', args: ['command', 'timeout_ms'] },
];

interface Target {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  fingerprint?: string;
  trustNew: boolean;
  connectTimeoutMs: number;
  commandTimeoutMs: number;
  commandPrefixes: string[];
}

export class SshSftpConnector implements Connector {
  readonly id = 'ssh';
  readonly label = 'SSH / SFTP';
  readonly description =
    'Secure SSH-2 and SFTP: host-key verified sessions, file listing, read, write, mkdir, rename, delete and scoped command execution. Only ed25519 host keys and keys are supported.';
  readonly auth = 'ssh' as const;

  getCapabilities(): ConnectorCapability[] {
    return CAPABILITIES.map((capability) => ({ ...capability }));
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    const target = this.target(ctx);
    if (!target.password && !target.privateKey) {
      throw new ConnectError('invalid_request', "an SSH connection needs a 'password' or an ed25519 'private_key' credential", 400);
    }
    if (target.password && target.privateKey) {
      throw new ConnectError('invalid_request', "provide either 'password' or 'private_key', not both", 400);
    }
    return { status: 'connected', message: 'configuration accepted; the key is verified on first use' };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    const started = Date.now();
    const target = this.target(ctx);
    const session = await this.openSession(target);
    try {
      const sftp = await session.sftp({ timeoutMs: target.commandTimeoutMs });
      await sftp.init();
      const home = await sftp.realpath('.');
      await sftp.close();
      return {
        ok: true,
        message: `SSH session and SFTP subsystem are working (home: ${home})`,
        details: {
          host_key_sha256: session.hostKeyFingerprint,
          latency_ms: Date.now() - started,
          user: target.username,
        },
      };
    } finally {
      await session.close();
    }
  }

  async getStatus(ctx: ConnectorContext): Promise<StatusResult> {
    try {
      const result = await this.testConnection(ctx);
      return { status: result.ok ? 'connected' : 'error', message: result.message };
    } catch (error) {
      return { status: 'error', message: describe(error) };
    }
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    const target = this.target(ctx);
    switch (capability) {
      case 'connection.health':
        return this.health(target);
      case 'host.key':
        return this.hostKey(target);
      case 'file.list':
        return this.fileList(target, args);
      case 'file.stat':
        return this.fileStat(target, args);
      case 'file.read':
        return this.fileRead(target, args);
      case 'file.write':
        return this.fileWrite(target, args);
      case 'file.mkdir':
        return this.fileMkdir(target, args);
      case 'file.rename':
        return this.fileRename(target, args);
      case 'file.remove':
        return this.fileRemove(target, args);
      case 'command.exec':
        return this.commandExec(target, args);
      default:
        throw new ConnectError('unknown_capability', `ssh has no capability '${capability}'`, 400);
    }
  }

  /* ---------------------------------------------------------------- */

  private target(ctx: ConnectorContext): Target {
    const config = ctx.config ?? {};
    const host = typeof config.host === 'string' ? config.host.trim() : '';
    if (!host) throw new ConnectError('invalid_request', "config.host is required for an SSH connection", 400);
    if (!/^[A-Za-z0-9.:[\]_-]{1,255}$/.test(host)) throw new ConnectError('invalid_request', 'config.host is not a valid host name or address', 400);
    const bareHost = host.replace(/^\[|\]$/g, '').toLowerCase();
    if (METADATA.has(bareHost) || LOOPBACK_V4.test(bareHost) || bareHost === '::1' || bareHost === '::') {
      throw new ConnectError('forbidden', `config.host '${bareHost}' is a loopback or link-local address and is refused`, 403);
    }

    const username = typeof config.username === 'string' ? config.username.trim() : '';
    if (!username || !/^[A-Za-z0-9._-]{1,64}$/.test(username)) {
      throw new ConnectError('invalid_request', 'config.username is required and must be a plain user name', 400);
    }

    const port = Number(config.port ?? 22);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new ConnectError('invalid_request', 'config.port must be an integer between 1 and 65535', 400);
    }

    const prefixes = Array.isArray(config.command_prefixes)
      ? (config.command_prefixes as unknown[]).filter((value): value is string => typeof value === 'string' && value.length > 0)
      : [];

    return {
      host: bareHost,
      port,
      username,
      password: (ctx.credentials.password ?? '').trim() || undefined,
      privateKey: (ctx.credentials.private_key ?? '').trim() || undefined,
      fingerprint: typeof config.host_key_fingerprint === 'string' ? config.host_key_fingerprint.trim() : undefined,
      trustNew: config.trust_new_host_keys === true,
      connectTimeoutMs: clampTimeout(config.connect_timeout_ms, 15_000),
      commandTimeoutMs: clampTimeout(config.command_timeout_ms, 30_000),
      commandPrefixes: prefixes,
    };
  }

  private async openSession(target: Target): Promise<SshSession> {
    if (!target.fingerprint && !target.trustNew) {
      throw new ConnectError(
        'invalid_request',
        "this connection has no pinned host key: call 'host.key' once, store the fingerprint in config.host_key_fingerprint, or set config.trust_new_host_keys to true to accept the key on first use",
        400,
      );
    }
    try {
      return await SshSession.connect({
        host: target.host,
        port: target.port,
        username: target.username,
        password: target.password,
        privateKey: target.privateKey,
        hostKeyFingerprint: target.fingerprint,
        connectTimeoutMs: target.connectTimeoutMs,
        commandTimeoutMs: target.commandTimeoutMs,
      });
    } catch (error) {
      if (error instanceof SshProtocolError) {
        throw new ConnectError('connector_error', `SSH to ${target.host}:${target.port} failed: ${error.message}`, 502);
      }
      throw error;
    }
  }

  /** Reports the fingerprint without a pin, so the operator can pin it afterwards. */
  private async hostKey(target: Target) {
    const probe: Target = { ...target, fingerprint: undefined, trustNew: true };
    const session = await this.openSession(probe);
    try {
      return {
        host: probe.host,
        port: probe.port,
        host_key_sha256: session.hostKeyFingerprint,
        pinned: target.fingerprint ? target.fingerprint === session.hostKeyFingerprint : false,
        note: 'store this value in config.host_key_fingerprint to pin it',
      };
    } finally {
      await session.close();
    }
  }

  private async health(target: Target) {
    const session = await this.openSession(target);
    try {
      const sftp = await session.sftp({ timeoutMs: target.commandTimeoutMs });
      const version = await sftp.init();
      const home = await sftp.realpath('.');
      await sftp.close();
      return { ok: true, sftp_version: version, home, host_key_sha256: session.hostKeyFingerprint };
    } finally {
      await session.close();
    }
  }

  private async withSftp<T>(target: Target, operation: (client: import('../ssh/sftp').SftpClient) => Promise<T>): Promise<T> {
    const session = await this.openSession(target);
    try {
      const client = await session.sftp({ timeoutMs: target.commandTimeoutMs });
      await client.init();
      try {
        return await operation(client);
      } finally {
        await client.close();
      }
    } catch (error) {
      if (error instanceof SftpError) {
        throw new ConnectError(error.code === 2 ? 'not_found' : error.code === 3 ? 'forbidden' : 'connector_error', `SFTP: ${error.message}`, error.code === 2 ? 404 : error.code === 3 ? 403 : 502);
      }
      if (error instanceof SshProtocolError) throw new ConnectError('connector_error', `SSH: ${error.message}`, 502);
      throw error;
    } finally {
      await session.close();
    }
  }

  private remotePath(args: Record<string, unknown>, name = 'path'): string {
    const path = optionalString(args, name, { max: 1024 });
    if (!path) throw new ConnectError('invalid_request', `'${name}' is required`, 400);
    if (path.includes('\u0000')) throw new ConnectError('invalid_request', `'${name}' contains a NUL byte`, 400);
    return path;
  }

  private async fileList(target: Target, args: Record<string, unknown>) {
    const path = optionalString(args, 'path', { max: 1024 }) ?? '.';
    return this.withSftp(target, async (client) => {
      const entries = await client.list(path);
      return sanitize({
        path,
        entries: entries.map((entry) => ({
          name: entry.name,
          size: entry.size === null ? null : Number(entry.size),
          mode: entry.mode,
          permissions: entry.permissions === null ? null : entry.permissions.toString(8),
          mtime: entry.mtime,
          type: entry.isDirectory ? 'directory' : entry.isSymlink ? 'symlink' : 'file',
        })),
      });
    });
  }

  private async fileStat(target: Target, args: Record<string, unknown>) {
    const path = this.remotePath(args);
    const follow = args.follow_links === undefined ? true : args.follow_links === true;
    return this.withSftp(target, async (client) => {
      const attributes = await client.stat(path, follow);
      return sanitize({
        path,
        size: attributes.size === null ? null : Number(attributes.size),
        mode: attributes.mode,
        permissions: attributes.permissions === null ? null : attributes.permissions.toString(8),
        uid: attributes.uid,
        gid: attributes.gid,
        mtime: attributes.mtime,
        type: attributes.isDirectory ? 'directory' : attributes.isSymlink ? 'symlink' : 'file',
      });
    });
  }

  private async fileRead(target: Target, args: Record<string, unknown>) {
    const path = this.remotePath(args);
    const maxBytes = optionalInt(args, 'max_bytes', 1, 4 * 1024 * 1024) ?? 512 * 1024;
    const encoding = optionalString(args, 'encoding', { pattern: /^(utf8|base64)$/ }) ?? 'utf8';
    return this.withSftp(target, async (client) => {
      const result = await client.readFile(path, { maxBytes });
      const text = new TextDecoder().decode(result.data);
      const binary = text.includes('\u0000');
      const useBase64 = encoding === 'base64' || binary;
      return sanitize({
        path,
        size: Number(result.size ?? BigInt(result.data.length)),
        encoding: useBase64 ? 'base64' : 'utf8',
        truncated: result.truncated,
        content: useBase64 ? bytesToBase64Text(result.data) : text,
      });
    });
  }

  private async fileWrite(target: Target, args: Record<string, unknown>) {
    const path = this.remotePath(args);
    const content = optionalString(args, 'content', { max: 4 * 1024 * 1024 });
    if (content === undefined) throw new ConnectError('invalid_request', "'content' is required", 400);
    const encoding = optionalString(args, 'encoding', { pattern: /^(utf8|base64)$/ }) ?? 'utf8';
    const payload = encoding === 'base64' ? base64ToBytes(content) : new TextEncoder().encode(content);
    const permissions = optionalInt(args, 'permissions', 0, 0o7777);
    return this.withSftp(target, async (client) => {
      const result = await client.writeFile(path, payload, { permissions });
      return { path, bytes_written: result.bytes, encoding };
    });
  }

  private async fileMkdir(target: Target, args: Record<string, unknown>) {
    const path = this.remotePath(args);
    const permissions = optionalInt(args, 'permissions', 0, 0o7777);
    return this.withSftp(target, async (client) => {
      await client.mkdir(path, permissions);
      return { path, created: true };
    });
  }

  private async fileRename(target: Target, args: Record<string, unknown>) {
    const from = this.remotePath(args, 'from');
    const to = this.remotePath(args, 'to');
    return this.withSftp(target, async (client) => {
      await client.rename(from, to);
      return { from, to, renamed: true };
    });
  }

  private async fileRemove(target: Target, args: Record<string, unknown>) {
    const path = this.remotePath(args);
    return this.withSftp(target, async (client) => {
      await client.remove(path);
      return { path, deleted: true };
    });
  }

  private async commandExec(target: Target, args: Record<string, unknown>) {
    const command = optionalString(args, 'command', { max: 8192 });
    if (!command) throw new ConnectError('invalid_request', "'command' is required", 400);
    if (target.commandPrefixes.length > 0 && !target.commandPrefixes.some((prefix) => command.startsWith(prefix))) {
      throw new ConnectError(
        'forbidden',
        `this connection only allows commands starting with: ${target.commandPrefixes.join(', ')}`,
        403,
      );
    }
    const timeoutMs = optionalInt(args, 'timeout_ms', 1000, 300_000) ?? target.commandTimeoutMs;
    const session = await this.openSession(target);
    try {
      const result = await session.exec(command, { timeoutMs });
      return sanitize(result);
    } catch (error) {
      if (error instanceof SshProtocolError) throw new ConnectError('connector_error', `SSH exec failed: ${error.message}`, 502);
      throw error;
    } finally {
      await session.close();
    }
  }
}

function clampTimeout(value: unknown, fallback: number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
  return Math.min(Math.max(Math.floor(numeric), 1000), 300_000);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function bytesToBase64Text(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value.replace(/\s+/g, ''));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}
