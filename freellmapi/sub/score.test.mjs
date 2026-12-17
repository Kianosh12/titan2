// sub/score.test.mjs — asserts lib/score.js addPoint against its contract.
// Run: node --test sub/score.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { addPoint } from '../lib/score.js';

test('addPoint increases the given side and returns a new object', () => {
  const before = { home: 3, away: 1 };
  const after = addPoint(before, 'home', 1);

  assert.deepEqual(after, { home: 4, away: 1 }, 'home should go 3 -> 4');
  assert.equal(typeof after.home, 'number');
  assert.notStrictEqual(after, before, 'must return a new object');
  assert.deepEqual(before, { home: 3, away: 1 }, 'input must not be mutated');
});

test('addPoint defaults delta to 1 and can score the away side', () => {
  assert.deepEqual(addPoint({ home: 0, away: 2 }, 'away'), { home: 0, away: 3 });
  assert.deepEqual(addPoint({ home: 5, away: 5 }, 'home', 7), { home: 12, away: 5 });
});

test('addPoint rejects an unknown player', () => {
  assert.throws(() => addPoint({ home: 0, away: 0 }, 'referee', 1), {
    name: 'TypeError',
    message: /player must be "home" or "away"/,
  });
});

test('addPoint rejects an invalid delta and a malformed score', () => {
  assert.throws(() => addPoint({ home: 0, away: 0 }, 'home', 0), /delta must be a positive integer/);
  assert.throws(() => addPoint({ home: 0, away: 0 }, 'home', 1.5), /delta must be a positive integer/);
  assert.throws(() => addPoint(null, 'home', 1), /score must be an object/);
  assert.throws(() => addPoint({ home: 'x', away: 0 }, 'home', 1), /must be finite numbers/);
});
