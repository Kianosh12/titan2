/**
 * Fresh-conversation adoption (measured live 2026-12-12).
 *
 * free-pi CLI v0.6.34 writes `<ISO>_<uuid>.jsonl` when the CLI boots, not when
 * a turn starts, so a new mission's first turn appends to a file that already
 * existed before the prompt was sent. Marking the transcript accepted only on a
 * "file appeared after send" signal failed both concurrent missions and
 * resent their prompts, duplicating turns.
 *
 * The prompt's first line is shared by every mission ("You are the central
 * brain ..."), so adoption keys on the mission's own Objective text: a stale
 * mission transcript must never satisfy another mission's adoption.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { adoptPromptTranscript, transcriptBelongsToPane, ADOPT_CLOCK_TOLERANCE_MS } from '../bridge.mjs';

const line = (text) => JSON.stringify({ type: 'user', content: text }) + '\n';

test('adopts the transcript carrying this mission objective, not a stale one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fpe-adopt-'));
  const stale = join(dir, '2026-12-12T00-09-03-373Z_aaa.jsonl');
  const mine = join(dir, '2026-12-12T00-16-24-000Z_bbb.jsonl');
  // Both prompts share the generic opening line; only the objective differs.
  await writeFile(stale, line('You are the central brain.\nObjective: create iso-d/marker.txt with ISO-D-d72b'));
  await writeFile(mine, line('You are the central brain.\nObjective: create iso-g/marker.txt with ISO-G-g13a'));
  const list = async () => [stale, mine];

  const got = await adoptPromptTranscript(
    'You are the central brain.\nObjective: create iso-g/marker.txt with ISO-G-g13a\nConstraints: none',
    50,
    { list, sleep: async () => {} },
  );

  assert.equal(got?.path, mine);
});

test('returns null when no transcript carries the mission objective', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fpe-adopt-'));
  const stale = join(dir, '2026-12-12T00-09-03-373Z_aaa.jsonl');
  await writeFile(stale, line('You are the central brain.\nObjective: create iso-d/marker.txt with ISO-D-d72b'));
  const list = async () => [stale];

  const got = await adoptPromptTranscript(
    'You are the central brain.\nObjective: create iso-g/marker.txt with ISO-G-g13a',
    20,
    { list, sleep: async () => {} },
  );

  assert.equal(got, null);
});

test('waits for a transcript written after the send', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fpe-adopt-'));
  const p = join(dir, '2026-12-12T00-16-30-000Z_aaa.jsonl');
  let calls = 0;
  const list = async () => (++calls < 3 ? [] : [p]);

  const got = await adoptPromptTranscript(
    'You are the central brain.\nObjective: create iso-g/marker.txt with ISO-G-g13a',
    500,
    {
      list,
      sleep: async () => {
        await writeFile(p, line('Objective: create iso-g/marker.txt with ISO-G-g13a'));
      },
    },
  );

  assert.equal(got?.path, p);
});

// Measured live 2026-12-12: a second acceptance run of the *same* objective
// adopted the previous run's transcript, bound the new pane to that dead CLI
// session id, and every later prompt polled a file that could never grow —
// `prompt_not_accepted` while the real turn ran in another transcript.
const SAME = 'You are the central brain.\nObjective: run the four-engine acceptance with stage4-terminal-ok\nConstraints: none';

test('a stale transcript carrying the same objective is skipped when sinceMs is given', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fpe-adopt-'));
  const stale = join(dir, '2026-12-12T01-00-00-000Z_aaa.jsonl');
  await writeFile(stale, line(SAME));
  const past = new Date(Date.now() - 3600_000);
  await utimes(stale, past, past);
  const ranAt = Date.now();
  const fresh = join(dir, '2026-12-12T02-44-37-711Z_bbb.jsonl');
  await writeFile(fresh, line(SAME));

  const got = await adoptPromptTranscript(SAME, 20, {
    list: async () => [stale, fresh],
    sleep: async () => {},
    sinceMs: ranAt - 1000,
  });
  assert.equal(got?.path, fresh);
});

test('a fresh pane never adopts a transcript older than its start', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fpe-adopt-'));
  const stale = join(dir, '2026-12-12T01-00-00-000Z_aaa.jsonl');
  await writeFile(stale, line(SAME));

  const got = await adoptPromptTranscript(SAME, 20, {
    list: async () => [stale],
    sleep: async () => {},
    sinceMs: Date.now() + 60_000,
  });
  assert.equal(got, null);
});

test('picks the newest matching transcript when several carry the objective', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fpe-adopt-'));
  const first = join(dir, 'a_aaa.jsonl');
  const second = join(dir, 'b_bbb.jsonl');
  await writeFile(first, line(SAME));
  await new Promise((r) => setTimeout(r, 15));
  await writeFile(second, line(SAME));

  const got = await adoptPromptTranscript(SAME, 20, { list: async () => [first, second], sleep: async () => {} });
  assert.equal(got?.path, second);
});

test('adopts a prompt whose longest line is a JSON tool block and whose user text has quotes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fpe-adopt-'));
  const tools = JSON.stringify([
    { type: 'function', function: { name: 'secret_read', description: 'Reads a secret "value" by name' } },
  ]);
  const prompt = [
    '[nora_tools]',
    tools,
    '[/nora_tools]',
    '',
    'system: You are a Personal Bot running on the Nora agent engine.',
    '',
    'user: Read the environment secret by calling secret_read with source "env" and name "NORA_LIVE_TEST_SECRET".',
  ].join('\n');
  const mine = join(dir, '2026-12-17T04-29-29-427Z_ccc.jsonl');
  // The CLI writes the prompt inside a JSONL message: quotes are escaped in the raw file.
  await writeFile(mine, JSON.stringify({ type: 'message', message: { role: 'user', content: prompt } }) + '\n');

  const got = await adoptPromptTranscript(prompt, 20, { list: async () => [mine], sleep: async () => {} });

  assert.equal(got?.path, mine);
});

test('transcriptBelongsToPane enforces freshness only for fresh panes', () => {
  const startedAt = 1_000_000;
  const entry = { fresh: true, startedAt };
  assert.equal(transcriptBelongsToPane({ mtimeMs: startedAt + 1 }, entry), true);
  assert.equal(transcriptBelongsToPane({ mtimeMs: startedAt - ADOPT_CLOCK_TOLERANCE_MS - 1 }, entry), false);
  assert.equal(transcriptBelongsToPane(null, entry), false, 'an unreadable transcript is not ours');
  assert.equal(transcriptBelongsToPane({ mtimeMs: 1 }, { fresh: false, startedAt }), true, 'resumed panes read older transcripts');
  assert.equal(transcriptBelongsToPane({ mtimeMs: 1 }, null), true);
});
