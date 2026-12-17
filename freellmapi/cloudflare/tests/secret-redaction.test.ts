/**
 * Secret-shape redaction — regression tests for the audit redaction failure.
 *
 * The unanchored `sk-` branch matched the `sk-live-connect` substring inside
 * the task id `task-live-connect`, so a legitimate identifier was rewritten to
 * `ta[redacted]` in the audit detail. Redaction is now boundary-aware: a
 * prefixed credential starts only at a token boundary, while every real
 * credential shape is still removed wherever it is assigned or quoted.
 *
 * Fixture values are assembled at runtime so no secret-shaped literal lives in
 * the repository.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { SECRET_LOOKALIKE, scrubSecrets } from '../src/connect/vault';
import { registerResource } from '../src/resources/manager';

const schema = readFileSync(fileURLToPath(new URL('../d1/schema.sql', import.meta.url).href), 'utf8');

function d1(db: Database.Database): D1Database {
  return {
    prepare(sql: string) {
      const positional = sql.replace(/\?\d+/g, '?');
      let params: unknown[] = [];
      const stmt = {
        bind: (...args: unknown[]) => {
          params = args;
          return stmt;
        },
        first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
        run: async () => ({ meta: { changes: db.prepare(positional).run(...(params as never[])).changes } }),
        all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      };
      return stmt;
    },
  } as unknown as D1Database;
}

/** Real credential shapes, built at runtime. */
const SHAPES = {
  openai: ['sk', 'proj', 'Ab12Cd34Ef56Gh78Ij90Kl'].join('-'),
  githubClassic: ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_'),
  githubFineGrained: ['github', 'pat', '11ABCDEFG0123456789_abcdefghijklmnop'].join('_'),
  slack: ['xoxb', '123456789012-123456789012-AbCdEfGhIjKlMnOpQrStUvWx'].join('-'),
  google: ['AIza', 'SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'].join(''),
  bearer: `Bearer ${['abc', 'def', '123', '456', '789'].join('')}`,
  pem: ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' '),
};

/** Legitimate identifiers whose text happens to contain a credential prefix. */
const IDENTIFIERS = [
  'task-live-connect',
  'mission-live-connect',
  'trace-live-connect',
  'run-live-connect',
  'task-sk-live-connect',
  'execution-1234-sk-live-connect',
  'trace-sk-live-connect-7f2a',
];

describe('SECRET_LOOKALIKE boundaries', () => {
  it('does not flag identifiers that merely contain a credential prefix', () => {
    for (const id of IDENTIFIERS) {
      expect(SECRET_LOOKALIKE.test(id), id).toBe(false);
      expect(scrubSecrets(id), id).toBe(id);
    }
  });

  it('leaves attribution fields intact in a detail object', () => {
    const detail = {
      mission_id: 'mission-live-connect',
      task_id: 'task-live-connect',
      execution_id: 'trace-live-connect',
      team_id: 'tm_connector',
      capability: 'repo.get',
    };
    expect(scrubSecrets(detail)).toEqual(detail);
  });

  it('flags every real credential shape at any boundary', () => {
    for (const [name, value] of Object.entries(SHAPES)) {
      expect(SECRET_LOOKALIKE.test(value), name).toBe(true);
      for (const wrapper of ['%s', 'token=%s', 'token:"%s"', '(%s)', '/v1/%s', 'header: %s', 'a\n%s']) {
        const text = wrapper.replace('%s', value);
        expect(scrubSecrets(text), `${name} in ${wrapper}`).not.toContain(value);
      }
    }
  });

  it('removes every occurrence, not just the first', () => {
    const text = `one=${SHAPES.openai} two=${SHAPES.githubClassic} three=${SHAPES.slack}`;
    const scrubbed = scrubSecrets(text) as string;
    for (const value of [SHAPES.openai, SHAPES.githubClassic, SHAPES.slack]) {
      expect(scrubbed).not.toContain(value);
    }
    expect(scrubbed).toBe('one=[redacted] two=[redacted] three=[redacted]');
  });

  it('keeps a known secret redacted inside an identifier-shaped context', () => {
    const token = 'fixture-known-secret-value';
    const scrubbed = scrubSecrets({ note: `task-${token}-retry`, token }, [token]) as Record<string, string>;
    expect(scrubbed.token).toBe('[redacted]');
    expect(scrubbed.note).not.toContain(token);
  });
});

describe('resource credential_ref uses the same rule', () => {
  it('accepts an identifier that contains a credential prefix', async () => {
    const db = new Database(':memory:');
    db.exec(schema);
    const saved = await registerResource(
      { db: d1(db) },
      { category: 'custom', name: 'task-scoped ref', credential_ref: 'task-live-connect' },
    );
    expect(saved.credential_ref).toBe('task-live-connect');
  });

  it('still rejects a credential_ref that carries a key', async () => {
    const db = new Database(':memory:');
    db.exec(schema);
    await expect(
      registerResource(
        { db: d1(db) },
        { category: 'custom', name: 'leaky ref', credential_ref: SHAPES.githubClassic },
      ),
    ).rejects.toMatchObject({ code: 'invalid_resource' });
  });
});
