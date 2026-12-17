// @vitest-environment jsdom
/**
 * Phase 9 closure — long file names in the workspace tree.
 *
 * The 1440px audit flagged long names as clipped with no way to read them.
 * The tree now ellipsises every name in one line (never spilling over the
 * neighbouring row) and carries the full name in a title tooltip, while the
 * row action no longer takes width from the name.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

afterEach(cleanup);
import { FileTree } from './FileTree';

const longName = 'github-secure-connection-report.md';

const entries = [
  { name: 'src', path: 'src', dir: true, size: 0 },
  { name: longName, path: longName, dir: false, size: 2048 },
  { name: 'green-login', path: 'green-login', dir: true, size: 0 },
];

const props = {
  entries,
  activePath: null,
  changed: new Set<string>(),
  onOpen: () => {},
  onAction: () => {},
  filter: '',
};

describe('FileTree — long names', () => {
  it('keeps the full name reachable through a tooltip while the row ellipsises', () => {
    render(<FileTree {...props} />);
    const label = screen.getByText(longName);
    expect(label.className).toBe('wsx-tree-name');
    expect(label.getAttribute('title')).toBe(longName);
    expect(label.getAttribute('dir')).toBe('ltr');
  });

  it('keeps the row clickable for files and folders', () => {
    const opened: string[] = [];
    render(<FileTree {...props} onOpen={(path) => opened.push(path)} />);
    screen.getByText(longName).click();
    expect(opened).toEqual([longName]);
  });

  it('filters without dropping a long name that matches', () => {
    render(<FileTree {...props} filter="secure-connection" />);
    expect(screen.getByText(longName)).toBeTruthy();
    expect(screen.queryByText('green-login')).toBeNull();
  });
});
