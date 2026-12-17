/**
 * Storm Connect — real SSH/SFTP verification against a loopback OpenSSH daemon.
 *
 * The daemon and fixtures are external (see the run notes in the Phase 2 report):
 *   SSH_LOOPBACK_PORT         port of an sshd whose host key is pinned (2222)
 *   SSH_LOOPBACK_ALT_PORT     port of an sshd with a DIFFERENT host key (2223)
 *   SSH_LOOPBACK_FINGERPRINT  SHA256:… of the first daemon
 *   SSH_LOOPBACK_ALT_FINGERPRINT  SHA256:… of the second daemon
 *   SSH_LOOPBACK_KEY          path to an ed25519 private key OpenSSH accepts
 *   SSH_LOOPBACK_USER         user name (default 'stormtest')
 *
 * Without those variables the suite is skipped, so CI does not need a daemon.
 * Everything below drives the real client (SshSession / SftpClient) the SSH
 * connector uses; the connector's own loopback refusal is checked separately.
 */
import { readFileSync } from 'node:fs';
import { connect as connectSocket, createServer, type Server } from 'node:net';
import { describe, expect, it } from 'vitest';
import { SshSession } from '../src/connect/ssh/protocol';
import { SshSftpConnector } from '../src/connect/connectors/ssh-sftp';

const PORT = Number(process.env.SSH_LOOPBACK_PORT ?? 0);
const ALT_PORT = Number(process.env.SSH_LOOPBACK_ALT_PORT ?? 0);
const FINGERPRINT = process.env.SSH_LOOPBACK_FINGERPRINT ?? '';
const ALT_FINGERPRINT = process.env.SSH_LOOPBACK_ALT_FINGERPRINT ?? '';
const KEY_PATH = process.env.SSH_LOOPBACK_KEY ?? '';
const USER = process.env.SSH_LOOPBACK_USER ?? 'stormtest';
const PASSWORD = process.env.SSH_LOOPBACK_PASSWORD ?? 'StormTest!23';

const enabled = PORT > 0 && FINGERPRINT.length > 0 && KEY_PATH.length > 0;
const privateKey = () => readFileSync(KEY_PATH, 'utf8');

function connect(overrides: Record<string, unknown> = {}) {
  return SshSession.connect({
    host: '127.0.0.1',
    port: PORT,
    username: USER,
    privateKey: privateKey(),
    hostKeyFingerprint: FINGERPRINT,
    connectTimeoutMs: 5000,
    commandTimeoutMs: 5000,
    ...overrides,
  });
}

describe('ssh connector target policy (no daemon needed)', () => {
  const connector = new SshSftpConnector();
  const ctx = (config: Record<string, unknown>, credentials: Record<string, unknown> = { password: 'x' }) =>
    ({ connectionId: 'c1', ownerId: 'o1', config, credentials, signal: undefined }) as never;

  it.each(['127.0.0.1', '127.1.2.3', '::1', '[::1]', '169.254.169.254', 'metadata.google.internal'])(
    'refuses the loopback/link-local host %s',
    async (host) => {
      await expect(connector.execute('connection.health', {}, ctx({ host, username: 'tester' }))).rejects.toMatchObject({
        code: 'forbidden',
      });
    },
  );

  it('refuses a connection without a pinned key or explicit trust-on-first-use', async () => {
    await expect(connector.execute('connection.health', {}, ctx({ host: 'example.com', username: 'tester' }))).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });
});

describe.skipIf(!enabled)('ssh/sftp against a live loopback OpenSSH daemon', () => {
  it('accepts the pinned host key and runs a command', async () => {
    const session = await connect();
    try {
      expect(session.hostKeyFingerprint).toBe(FINGERPRINT);
      const result = await session.exec('echo loopback-ok', { timeoutMs: 5000 });
      expect(result.stdout.trim()).toBe('loopback-ok');
    } finally {
      await session.close();
    }
  });

  it('rejects a connection whose pinned fingerprint does not match', async () => {
    await expect(connect({ hostKeyFingerprint: ALT_FINGERPRINT || `SHA256:${'A'.repeat(43)}=` })).rejects.toThrow(
      /host key mismatch/i,
    );
  });

  it('rejects a server that changed its host key on the same address', async () => {
    if (!ALT_PORT) return;
    await expect(connect({ port: ALT_PORT })).rejects.toThrow(/host key mismatch/i);
  });

  it('rejects a wrong password', async () => {
    await expect(connect({ privateKey: undefined, password: 'definitely-wrong' })).rejects.toThrow(/authentication failed/i);
  });

  it('refuses a matching fingerprint whose host-key signature was tampered with', async () => {
    // A man-in-the-middle proxy: the host key blob (and therefore the pinned
    // fingerprint) is relayed untouched, but the last byte of the KEX signature
    // is flipped. The fingerprint check must not be enough on its own.
    let proxy: Server | undefined;
    const sockets: import('node:net').Socket[] = [];
    let tampered = false;
    try {
      proxy = createServer((client) => {
        const upstream = connectSocket(PORT, '127.0.0.1');
        sockets.push(client, upstream);
        let buffered = Buffer.alloc(0);
        let bannerDone = false;
        client.on('data', (chunk) => upstream.write(chunk));
        client.on('end', () => upstream.end());
        client.on('error', () => upstream.destroy());
        upstream.on('error', () => client.destroy());
        upstream.on('data', (chunk) => {
          buffered = Buffer.concat([buffered, chunk]);
          if (!bannerDone) {
            const newline = buffered.indexOf(0x0a);
            if (newline === -1) return;
            client.write(buffered.subarray(0, newline + 1));
            buffered = buffered.subarray(newline + 1);
            bannerDone = true;
          }
          while (buffered.length >= 4) {
            const length = buffered.readUInt32BE(0);
            if (buffered.length < 4 + length) break;
            let packet = buffered.subarray(0, 4 + length);
            buffered = buffered.subarray(4 + length);
            const paddingLength = packet[4]!;
            const messageType = packet[5]!;
            if (!tampered && messageType === 31) {
              // SSH_MSG_KEX_ECDH_REPLY: the signature blob is the packet's last
              // payload bytes, just before the padding.
              const copy = Buffer.from(packet);
              const lastPayloadByte = length + 3 - paddingLength;
              copy[lastPayloadByte] = copy[lastPayloadByte]! ^ 0xff;
              packet = copy;
              tampered = true;
            }
            client.write(packet);
          }
        });
      });
      const port = await new Promise<number>((resolve, reject) => {
        proxy!.once('error', reject);
        proxy!.listen(0, '127.0.0.1', () => resolve((proxy!.address() as { port: number }).port));
      });
      await expect(
        SshSession.connect({
          host: '127.0.0.1',
          port,
          username: USER,
          privateKey: privateKey(),
          hostKeyFingerprint: FINGERPRINT,
          connectTimeoutMs: 5000,
          commandTimeoutMs: 5000,
        }),
      ).rejects.toThrow(/invalid signature/i);
      expect(tampered).toBe(true);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => (proxy ? proxy.close(() => resolve()) : resolve()));
    }
  });

  it('times out a socket that opens but never speaks SSH', async () => {
    let server: Server | undefined;
    const sockets: import('node:net').Socket[] = [];
    try {
      server = createServer((socket) => {
        sockets.push(socket); // accept and stay silent
      });
      const port = await new Promise<number>((resolve, reject) => {
        server!.once('error', reject);
        server!.listen(0, '127.0.0.1', () => resolve((server!.address() as { port: number }).port));
      });
      const started = Date.now();
      await expect(
        SshSession.connect({
          host: '127.0.0.1',
          port,
          username: USER,
          password: 'x',
          connectTimeoutMs: 900,
        }),
      ).rejects.toThrow(/timed out/i);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    }
  });

  it('lists, writes, reads, renames and removes files over SFTP within the user boundary', async () => {
    const session = await connect();
    try {
      const sftp = await session.sftp({ timeoutMs: 5000 });
      expect(await sftp.init()).toBe(3);
      const home = await sftp.realpath('.');
      expect(home.startsWith('/')).toBe(true);

      const file = `${home}/storm-loopback.txt`;
      const renamed = `${home}/storm-loopback-renamed.txt`;
      await sftp.writeFile(file, new TextEncoder().encode('phase2-sftp'), { permissions: 0o600 });
      const listed = await sftp.list(home);
      expect(listed.map((entry) => entry.name)).toContain('storm-loopback.txt');
      const attrs = await sftp.stat(file);
      expect(Number(attrs.size)).toBe('phase2-sftp'.length);
      const read = await sftp.readFile(file);
      expect(new TextDecoder().decode(read.data)).toBe('phase2-sftp');

      await sftp.rename(file, renamed);
      await sftp.remove(renamed);
      await expect(sftp.stat(renamed)).rejects.toThrow();

      await sftp.close();
    } finally {
      await session.close();
    }
  });

  it('refuses to read a file the login user cannot access', async () => {
    const session = await connect();
    try {
      const sftp = await session.sftp({ timeoutMs: 5000 });
      await sftp.init();
      const identity = await session.exec('id -un', { timeoutMs: 5000 });
      expect(identity.stdout.trim()).toBe(USER);
      const shadow = await session.exec("stat -c '%a %U %G' /etc/shadow", { timeoutMs: 5000 });
      expect(shadow.stdout.trim()).toBe('640 root shadow');
      await expect(sftp.readFile('/etc/shadow')).rejects.toThrow(/permission|denied/i);
      await sftp.close();
    } finally {
      await session.close();
    }
  });

  it('keeps traversal and absolute paths inside the login identity permissions', async () => {
    const session = await connect();
    try {
      const sftp = await session.sftp({ timeoutMs: 5000 });
      await sftp.init();
      const home = await sftp.realpath('.');
      const payload = new TextEncoder().encode('must-not-land');
      await expect(sftp.writeFile(`${home}/../../../etc/storm-sftp-escape.txt`, payload)).rejects.toThrow(
        /permission|denied/i,
      );
      await expect(sftp.writeFile('/etc/storm-sftp-escape.txt', payload)).rejects.toThrow(/permission|denied/i);
      const probe = await session.exec('test -e /etc/storm-sftp-escape.txt; echo $?', { timeoutMs: 5000 });
      expect(probe.stdout.trim()).toBe('1');
      await sftp.close();
    } finally {
      await session.close();
    }
  });
});
