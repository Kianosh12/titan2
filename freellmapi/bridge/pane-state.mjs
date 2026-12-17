/**
 * FreePi CLI pane state — the one place that decides whether the CLI pane is
 * still working on a turn.
 *
 * `prompt_not_accepted` was raised while the pane was visibly working (the
 * transcript had not been flushed yet), and the retry then typed the same
 * prompt twice. The ack path now asks this module first, so a working pane is
 * adopted instead of resent — a resent prompt runs the turn twice.
 */

/** The CLI's own working markers: spinner, counter, interrupt hint, streaming. */
export const CLI_BUSY_RE =
  /\bWorking\s*(?:[·…]|\d)|esc to interrupt|Type to steer|Generating(?:…|\.\.\.)|…\s*\(/i;

/** Footer/status lines can contain "… (" from a wrapped cwd; never busy. */
export const isStatusLine = (line) => /credits\s*$|Particle-\d|🔥|^\s*~/.test(line);

/**
 * True when the last few non-status lines carry a working marker.
 * `tail` is the pane capture split into trimmed, non-empty lines.
 */
export function paneShowsWorking(tail) {
  return CLI_BUSY_RE.test(tail.slice(-4).filter((l) => !isStatusLine(l)).join('\n'));
}
