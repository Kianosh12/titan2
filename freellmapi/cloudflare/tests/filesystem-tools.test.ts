/**
 * Workspace file tools — real filesystem behaviour against a real temporary
 * directory (no mocks): listing, reading, creating, editing, deleting,
 * moving, sandbox escapes and the audit log.
 */

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOL_REGISTRY, type ToolExecutionContext } from '../src/tools/registry';
import { getWorkspaceAudit, createNodeWorkspace, type WorkspaceRuntime } from '../src/tools/workspace';

let root: string;
let ws: WorkspaceRuntime;

const ctx = (over: Partial<ToolExecutionContext> = {}): ToolExecutionContext => ({
  runId: 'run-test',
  agentId: 'frontend_engineer',
  allowSensitive: true,
  workspace: ws,
  ...over,
});

async function call(id: string, args: Record<string, unknown>, context = ctx()) {
  const tool = TOOL_REGISTRY[id];
  if (!tool) throw new Error(`registry has no tool '${id}'`);
  return tool.handler(args, context);
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'freellmapi-ws-'));
  ws = (await createNodeWorkspace(root))!;
  await writeFile(join(root, 'hello.txt'), 'line one\nline two\nline three\n');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src', 'app.ts'), 'export const app = 1;\n');
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('list_files', () => {
  it('lists entries recursively with types and sizes', async () => {
    const out = (await call('list_files', { path: '.' })) as { entries: { name: string; type: string }[] };
    const names = out.entries.map((e) => e.name);
    expect(names).toContain('hello.txt');
    expect(names).toContain('src');
    expect(names).toContain('src/app.ts');
  });

  it('supports the name filter', async () => {
    const out = (await call('list_files', { filter: 'app' })) as { entries: { name: string }[] };
    expect(out.entries.map((e) => e.name)).toEqual(['src/app.ts']);
  });
});

describe('read_file', () => {
  it('reads file content with line ranges', async () => {
    const out = (await call('read_file', { path: 'hello.txt', offset: 2, limit: 1 })) as {
      content: string;
      start_line: number;
      end_line: number;
      total_lines: number;
    };
    expect(out.content).toBe('line two');
    expect(out.start_line).toBe(2);
    expect(out.end_line).toBe(2);
    expect(out.total_lines).toBe(4); // trailing newline
  });
});

describe('write_file', () => {
  it('creates a new file with the full content', async () => {
    const out = (await call('write_file', { path: 'src/new.txt', content: 'created' })) as { created: boolean };
    expect(out.created).toBe(true);
    expect(await readFile(join(root, 'src/new.txt'), 'utf8')).toBe('created');
  });

  it('refuses to overwrite an existing file implicitly', async () => {
    await expect(call('write_file', { path: 'hello.txt', content: 'clobber' })).rejects.toThrow(/already exists/);
    expect(await readFile(join(root, 'hello.txt'), 'utf8')).toBe('line one\nline two\nline three\n');
  });

  it('overwrites only with explicit overwrite=true', async () => {
    await call('write_file', { path: 'hello.txt', content: 'replaced', overwrite: true });
    expect(await readFile(join(root, 'hello.txt'), 'utf8')).toBe('replaced');
    await call('write_file', { path: 'hello.txt', content: 'line one\nline two\nline three\n', overwrite: true });
  });
});

describe('edit_file', () => {
  it('replaces an exact unique target', async () => {
    const out = (await call('edit_file', { path: 'hello.txt', old_text: 'line two', new_text: 'LINE TWO' })) as { replacements: number };
    expect(out.replacements).toBe(1);
    expect(await readFile(join(root, 'hello.txt'), 'utf8')).toBe('line one\nLINE TWO\nline three\n');
    await call('edit_file', { path: 'hello.txt', old_text: 'LINE TWO', new_text: 'line two' });
  });

  it('rejects a target that does not exist', async () => {
    await expect(call('edit_file', { path: 'hello.txt', old_text: 'nope', new_text: 'x' })).rejects.toThrow(/not found/);
  });

  it('rejects an ambiguous multi-match edit without expected_count', async () => {
    await call('write_file', { path: 'ambiguous.txt', content: 'dup\ndup\n' });
    await expect(call('edit_file', { path: 'ambiguous.txt', old_text: 'dup', new_text: 'x' })).rejects.toThrow(/ambiguous/);
    const ok = (await call('edit_file', { path: 'ambiguous.txt', old_text: 'dup', new_text: 'x', expected_count: 2 })) as { replacements: number };
    expect(ok.replacements).toBe(2);
    expect(await readFile(join(root, 'ambiguous.txt'), 'utf8')).toBe('x\nx\n');
  });
});

describe('delete_file', () => {
  it('requires explicit confirmation', async () => {
    await expect(call('delete_file', { path: 'ambiguous.txt' })).rejects.toThrow(/confirm/);
    const out = (await call('delete_file', { path: 'ambiguous.txt', confirm: true })) as { deleted: boolean };
    expect(out.deleted).toBe(true);
    await expect(call('read_file', { path: 'ambiguous.txt' })).rejects.toThrow();
  });

  it('refuses directories', async () => {
    await expect(call('delete_file', { path: 'src', confirm: true })).rejects.toThrow(/directory/);
  });
});

describe('create_directory', () => {
  it('creates nested directories inside the workspace', async () => {
    const out = (await call('create_directory', { path: 'docs/deep' })) as { created: boolean };
    expect(out.created).toBe(true);
    const listing = (await call('list_files', { filter: 'docs' })) as { entries: { name: string }[] };
    expect(listing.entries.map((e) => e.name)).toContain('docs');
  });
});

describe('move_file', () => {
  it('renames a file and refuses to clobber the destination', async () => {
    await call('write_file', { path: 'move-src.txt', content: 'mv' });
    const out = (await call('move_file', { from: 'move-src.txt', to: 'move-dst.txt' })) as { to: string };
    expect(out.to).toBe('move-dst.txt');
    await expect(call('move_file', { from: 'move-dst.txt', to: 'hello.txt' })).rejects.toThrow(/already exists/);
    await call('move_file', { from: 'move-dst.txt', to: 'hello.txt', overwrite: true });
    expect(await readFile(join(root, 'hello.txt'), 'utf8')).toBe('mv');
    await call('write_file', { path: 'hello.txt', content: 'line one\nline two\nline three\n', overwrite: true });
  });
});

describe('sandbox', () => {
  it('rejects absolute paths, traversal and null bytes', async () => {
    await expect(call('read_file', { path: '/etc/passwd' })).rejects.toThrow(/Absolute paths/);
    await expect(call('read_file', { path: '../outside.txt' })).rejects.toThrow(/traversal/);
    await expect(call('read_file', { path: 'src/../../outside.txt' })).rejects.toThrow(/traversal/);
    await expect(call('write_file', { path: 'a\0b', content: 'x' })).rejects.toThrow(/null byte/);
  });

  it('rejects symlink escapes', async () => {
    await writeFile('/tmp/freellmapi-outside.txt', 'secret');
    await symlink('/tmp/freellmapi-outside.txt', join(root, 'link-out.txt'));
    await expect(call('read_file', { path: 'link-out.txt' })).rejects.toThrow(/symlink/);
    await expect(call('write_file', { path: 'link-out.txt', content: 'x', overwrite: true })).rejects.toThrow(/symlink/);
  });

  it('protects secret files', async () => {
    for (const p of ['.env', '.env.local', 'server.key', 'id_rsa', 'credentials.json']) {
      await expect(call('read_file', { path: p })).rejects.toThrow(/protected path/);
      await expect(call('write_file', { path: p, content: 'x' })).rejects.toThrow(/protected path/);
      await expect(call('list_files', { path: '.git' })).rejects.toThrow(/protected path/);
    }
  });

  it('fails loudly when no workspace is configured', async () => {
    await expect(call('read_file', { path: 'hello.txt' }, ctx({ workspace: undefined }))).rejects.toThrow(/not configured/);
  });

  it('allows shared write without approval but keeps delete behind the approval gate', async () => {
    const { executeToolCall } = await import('../src/tools/runtime');
    const write = await executeToolCall(
      { call_id: 'c1', tool_id: 'write_file', agent_id: 'frontend_engineer', arguments: { path: 'allowed.txt', content: 'x' } },
      ctx({ allowSensitive: false }),
    );
    expect(write.record.status).toBe('ok');
    const del = await executeToolCall(
      { call_id: 'c2', tool_id: 'delete_file', agent_id: 'frontend_engineer', arguments: { path: 'allowed.txt', confirm: true } },
      ctx({ allowSensitive: false }),
    );
    expect(del.record.status).toBe('permission_denied');
    expect(await readFile(join(root, 'allowed.txt'), 'utf8')).toBe('x');
  });
});

describe('audit log', () => {
  it('records tool, path and outcome — never file content', async () => {
    await call('read_file', { path: 'hello.txt' });
    await expect(call('read_file', { path: '/etc/passwd' })).rejects.toThrow();
    const entries = getWorkspaceAudit();
    expect(entries.length).toBeGreaterThan(0);
    const ok = entries.find((e) => e.tool === 'read_file' && e.outcome === 'ok');
    expect(ok?.path).toBe('hello.txt');
    expect(entries.some((e) => e.outcome === 'denied' && e.path === '/etc/passwd')).toBe(true);
    for (const e of entries) {
      expect(JSON.stringify(e)).not.toContain('line one');
    }
  });
});

describe('re-read after write', () => {
  it('returns the written content to the model', async () => {
    await call('write_file', { path: 'reread.txt', content: 'verify me' });
    const out = (await call('read_file', { path: 'reread.txt' })) as { content: string };
    expect(out.content).toBe('verify me');
  });
});
