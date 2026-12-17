/**
 * Storm Connect — SFTP v3 client (Phase 2).
 *
 * Speaks the protocol a server sends through the SSH `sftp` subsystem: init,
 * list, stat, read, write (create/truncate), mkdir, remove, rename. Every
 * request is serialised (one in flight) so there is no response reordering to
 * get wrong, and every call inherits the session's command deadline.
 */

import { SshProtocolError, SshReader, SshWriter } from './protocol';

const FXP_INIT = 1;
const FXP_VERSION = 2;
const FXP_OPEN = 3;
const FXP_CLOSE = 4;
const FXP_READ = 5;
const FXP_WRITE = 6;
const FXP_LSTAT = 7;
const FXP_SETSTAT = 9;
const FXP_OPENDIR = 11;
const FXP_READDIR = 12;
const FXP_REMOVE = 13;
const FXP_MKDIR = 14;
const FXP_RMDIR = 15;
const FXP_REALPATH = 16;
const FXP_STAT = 17;
const FXP_RENAME = 18;

const FXP_STATUS = 101;
const FXP_HANDLE = 102;
const FXP_DATA = 103;
const FXP_NAME = 104;
const FXP_ATTRS = 105;

const FXP_READDIR_EOF = 1;

const SSH_FX_OK = 0;
const SSH_FX_NO_SUCH_FILE = 2;
const SSH_FX_PERMISSION_DENIED = 3;

const ATTR_SIZE = 0x00000001;
const ATTR_UIDGID = 0x00000002;
const ATTR_PERMISSIONS = 0x00000004;
const ATTR_ACMODTIME = 0x00000008;

const OPEN_READ = 0x00000001;
const OPEN_WRITE = 0x00000002;
const OPEN_CREATE = 0x00000008;
const OPEN_TRUNCATE = 0x00000010;

export class SftpError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
    this.name = 'SftpError';
  }
}

export interface SftpAttributes {
  size: bigint | null;
  uid: number | null;
  gid: number | null;
  permissions: number | null;
  mode: string | null;
  atime: number | null;
  mtime: number | null;
  isDirectory: boolean;
  isFile: boolean;
  isSymlink: boolean;
}

export interface SftpEntry extends SftpAttributes {
  name: string;
  longname: string;
}

function statusMessage(code: number): string {
  switch (code) {
    case SSH_FX_NO_SUCH_FILE:
      return 'no such file';
    case SSH_FX_PERMISSION_DENIED:
      return 'permission denied';
    case 4:
      return 'failure';
    case 5:
      return 'bad message';
    case 8:
      return 'no connection';
    default:
      return `status ${code}`;
  }
}

function modeString(permissions: number): string {
  const type = (permissions & 0o170000) === 0o040000 ? 'd' : (permissions & 0o170000) === 0o120000 ? 'l' : '-';
  const bits = [0o400, 0o200, 0o100, 0o040, 0o020, 0o010, 0o004, 0o002, 0o001];
  const letters = ['r', 'w', 'x', 'r', 'w', 'x', 'r', 'w', 'x'];
  return type + bits.map((bit, index) => ((permissions & bit) !== 0 ? letters[index] : '-')).join('');
}

function parseAttributes(reader: SshReader): SftpAttributes {
  const flags = reader.u32();
  const attributes: SftpAttributes = {
    size: null,
    uid: null,
    gid: null,
    permissions: null,
    mode: null,
    atime: null,
    mtime: null,
    isDirectory: false,
    isFile: false,
    isSymlink: false,
  };
  if (flags & ATTR_SIZE) attributes.size = reader.u64();
  if (flags & ATTR_UIDGID) {
    attributes.uid = reader.u32();
    attributes.gid = reader.u32();
  }
  if (flags & ATTR_PERMISSIONS) {
    const permissions = reader.u32();
    attributes.permissions = permissions;
    attributes.mode = modeString(permissions);
    const type = permissions & 0o170000;
    attributes.isDirectory = type === 0o040000;
    attributes.isFile = type === 0o100000 || type === 0;
    attributes.isSymlink = type === 0o120000;
  }
  if (flags & ATTR_ACMODTIME) {
    attributes.atime = reader.u32();
    attributes.mtime = reader.u32();
  }
  if (flags & 0x80000000) {
    const count = reader.u32();
    for (let i = 0; i < count; i += 1) {
      reader.string();
      reader.string();
    }
  }
  return attributes;
}

export class SftpClient {
  private nextRequestId = 1;
  private version = 0;

  constructor(
    private readonly send: (data: Uint8Array) => Promise<void>,
    private readonly read: (length: number) => Promise<Uint8Array>,
    private readonly closeChannel: () => Promise<void>,
    private readonly maxWriteChunk = 32_000,
  ) {}

  async init(): Promise<number> {
    await this.writePacket(new SshWriter().u8(FXP_INIT).u32(3));
    const { type, reader } = await this.readPacket();
    if (type !== FXP_VERSION) throw new SshProtocolError(`expected SFTP VERSION, received message ${type}`);
    this.version = reader.u32();
    return this.version;
  }

  private async writePacket(payload: SshWriter): Promise<void> {
    const body = payload.bytes();
    await this.send(new SshWriter().u32(body.length).raw(body).bytes());
  }

  private async readPacket(): Promise<{ type: number; reader: SshReader }> {
    const header = await this.read(4);
    if (header.length !== 4) throw new SshProtocolError('SFTP packet header was truncated');
    const length = new SshReader(header).u32();
    if (length < 5 || length > 16 * 1024 * 1024) throw new SshProtocolError('SFTP packet has an invalid length');
    const body = await this.read(length);
    if (body.length !== length) throw new SshProtocolError('SFTP packet was truncated');
    const reader = new SshReader(body);
    const type = reader.u8();
    // FXP_VERSION carries the version right after the type; every other packet
    // (FXP_INIT is never received) has a request id there.
    if (type !== FXP_VERSION) reader.u32();
    return { type, reader };
  }

  private async request(build: (writer: SshWriter, id: number) => void): Promise<{ type: number; reader: SshReader }> {
    const id = this.nextRequestId;
    this.nextRequestId = (this.nextRequestId + 1) >>> 0;
    const writer = new SshWriter();
    build(writer, id);
    await this.writePacket(writer);
    const response = await this.readPacket();
    if (response.type === FXP_STATUS) {
      const code = response.reader.u32();
      if (code !== SSH_FX_OK) {
        const text = response.reader.remaining > 0 ? response.reader.text() : '';
        throw new SftpError(text || statusMessage(code), code);
      }
    }
    return response;
  }

  async realpath(path: string): Promise<string> {
    const { type, reader } = await this.request((writer, id) => {
      writer.u8(FXP_REALPATH).u32(id).string(path);
    });
    if (type !== FXP_NAME) throw new SshProtocolError('REALPATH did not return a name');
    reader.u32();
    return reader.text();
  }

  async list(path: string): Promise<SftpEntry[]> {
    const opened = await this.request((writer, id) => {
      writer.u8(FXP_OPENDIR).u32(id).string(path);
    });
    if (opened.type !== FXP_HANDLE) throw new SshProtocolError('OPENDIR did not return a handle');
    const handle = opened.reader.string();
    const entries: SftpEntry[] = [];
    try {
      for (;;) {
        const id = this.nextRequestId;
        this.nextRequestId = (this.nextRequestId + 1) >>> 0;
        const writer = new SshWriter().u8(FXP_READDIR).u32(id).string(handle);
        await this.writePacket(writer);
        const response = await this.readPacket();
        if (response.type === FXP_STATUS) {
          const code = response.reader.u32();
          if (code === FXP_READDIR_EOF) break;
          throw new SftpError(statusMessage(code), code);
        }
        if (response.type !== FXP_NAME) throw new SshProtocolError('READDIR returned an unexpected message');
        const count = response.reader.u32();
        for (let i = 0; i < count; i += 1) {
          const name = response.reader.text();
          const longname = response.reader.text();
          const attributes = parseAttributes(response.reader);
          if (name === '.' || name === '..') continue;
          entries.push({ name, longname, ...attributes });
        }
      }
    } finally {
      try {
        await this.request((writer, id) => {
          writer.u8(FXP_CLOSE).u32(id).string(handle);
        });
      } catch {
        /* closing a directory handle is best effort */
      }
    }
    return entries;
  }

  async stat(path: string, followLinks = true): Promise<SftpAttributes> {
    const { type, reader } = await this.request((writer, id) => {
      writer.u8(followLinks ? FXP_STAT : FXP_LSTAT).u32(id).string(path);
    });
    if (type !== FXP_ATTRS) throw new SshProtocolError('STAT did not return attributes');
    return parseAttributes(reader);
  }

  async readFile(path: string, opts: { maxBytes?: number; chunkSize?: number } = {}): Promise<{ data: Uint8Array; size: bigint | null; truncated: boolean }> {
    const open = await this.request((writer, id) => {
      writer.u8(FXP_OPEN).u32(id).string(path).u32(OPEN_READ).u32(0);
    });
    if (open.type !== FXP_HANDLE) throw new SshProtocolError('OPEN did not return a handle');
    const handle = open.reader.string();
    const maxBytes = opts.maxBytes ?? 512 * 1024;
    const chunkSize = opts.chunkSize ?? 32_000;
    const chunks: Uint8Array[] = [];
    let offset = 0n;
    let truncated = false;
    try {
      for (;;) {
        const id = this.nextRequestId;
        this.nextRequestId = (this.nextRequestId + 1) >>> 0;
        const writer = new SshWriter().u8(FXP_READ).u32(id).string(handle).u64(offset).u32(chunkSize);
        await this.writePacket(writer);
        const response = await this.readPacket();
        if (response.type === FXP_STATUS) {
          const code = response.reader.u32();
          if (code === FXP_READDIR_EOF) break;
          throw new SftpError(statusMessage(code), code);
        }
        if (response.type !== FXP_DATA) throw new SshProtocolError('READ returned an unexpected message');
        const data = response.reader.string();
        if (data.length === 0) break;
        chunks.push(data);
        offset += BigInt(data.length);
        if (offset > BigInt(maxBytes)) {
          truncated = true;
          break;
        }
      }
    } finally {
      try {
        await this.request((writer, id) => {
          writer.u8(FXP_CLOSE).u32(id).string(handle);
        });
      } catch {
        /* best effort */
      }
    }
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const data = new Uint8Array(total);
    let position = 0;
    for (const chunk of chunks) {
      data.set(chunk, position);
      position += chunk.length;
    }
    return { data, size: offset, truncated };
  }

  async writeFile(path: string, content: Uint8Array, opts: { permissions?: number } = {}): Promise<{ bytes: number }> {
    const open = await this.request((writer, id) => {
      writer.u8(FXP_OPEN).u32(id).string(path).u32(OPEN_WRITE | OPEN_CREATE | OPEN_TRUNCATE);
      if (opts.permissions) {
        writer.u32(ATTR_PERMISSIONS).u32(opts.permissions);
      } else {
        writer.u32(0);
      }
    });
    if (open.type !== FXP_HANDLE) throw new SshProtocolError('OPEN did not return a handle');
    const handle = open.reader.string();
    let offset = 0n;
    try {
      for (let position = 0; position < content.length; position += this.maxWriteChunk) {
        const slice = content.subarray(position, Math.min(position + this.maxWriteChunk, content.length));
        await this.request((writer, id) => {
          writer.u8(FXP_WRITE).u32(id).string(handle).u64(offset).string(slice);
        });
        offset += BigInt(slice.length);
      }
    } finally {
      try {
        await this.request((writer, id) => {
          writer.u8(FXP_CLOSE).u32(id).string(handle);
        });
      } catch {
        /* best effort */
      }
    }
    return { bytes: content.length };
  }

  async mkdir(path: string, permissions?: number): Promise<void> {
    await this.request((writer, id) => {
      writer.u8(FXP_MKDIR).u32(id).string(path);
      if (permissions) writer.u32(ATTR_PERMISSIONS).u32(permissions);
      else writer.u32(0);
    });
  }

  async remove(path: string): Promise<void> {
    await this.request((writer, id) => {
      writer.u8(FXP_REMOVE).u32(id).string(path);
    });
  }

  async rmdir(path: string): Promise<void> {
    await this.request((writer, id) => {
      writer.u8(FXP_RMDIR).u32(id).string(path);
    });
  }

  async rename(from: string, to: string): Promise<void> {
    await this.request((writer, id) => {
      writer.u8(FXP_RENAME).u32(id).string(from).string(to);
    });
  }

  /** Truncate/mode/time updates via SETSTAT (used by the connector's touch-ish needs). */
  async setPermissions(path: string, permissions: number): Promise<void> {
    await this.request((writer, id) => {
      writer.u8(FXP_SETSTAT).u32(id).string(path).u32(ATTR_PERMISSIONS).u32(permissions);
    });
  }

  async close(): Promise<void> {
    await this.closeChannel();
  }
}
