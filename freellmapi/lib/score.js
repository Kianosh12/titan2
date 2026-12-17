// lib/score.js — Stage 2 mesh completion check.
//
// CONTRACT (written before implementation; the test asserts exactly this):
//   addPoint(score, player, delta = 1) -> { home: number, away: number }
//   - score : object with numeric `home` and `away`
//   - player: "home" | "away"
//   - delta : positive integer (default 1)
//   - returns a NEW score object; the input object is never mutated
//   - throws TypeError for a malformed score, an unknown player,
//     or a delta that is not a positive integer
//
// No dependencies: plain ES module.

/**
 * Adds points to one side of a scoreboard.
 * @param {{home:number, away:number}} score
 * @param {"home"|"away"} player
 * @param {number} [delta=1]
 * @returns {{home:number, away:number}}
 */
export function addPoint(score, player, delta = 1) {
  if (score === null || typeof score !== 'object' || Array.isArray(score)) {
    throw new TypeError('score must be an object with numeric home and away');
  }
  if (!Number.isFinite(score.home) || !Number.isFinite(score.away)) {
    throw new TypeError('score.home and score.away must be finite numbers');
  }
  if (player !== 'home' && player !== 'away') {
    throw new TypeError('player must be "home" or "away"');
  }
  if (!Number.isInteger(delta) || delta <= 0) {
    throw new TypeError('delta must be a positive integer');
  }
  return { ...score, [player]: score[player] + delta };
}
