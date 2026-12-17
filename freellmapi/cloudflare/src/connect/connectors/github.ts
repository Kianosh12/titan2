/**
 * Storm Connect — GitHub connector (Phase 2).
 *
 * Real GitHub REST v3 calls (github.com or a GitHub Enterprise `api_base`):
 * personal access token auth now, and OAuth-app refresh-token support for the
 * expiring-token OAuth flow (GitHub only ever returns `refresh_token` for apps
 * with expiring user tokens enabled — `refresh()` refuses cleanly otherwise).
 *
 * The token never leaves the Worker: it is read from the decrypted credential
 * map per call, never stored in `config`, never returned in a result.
 *
 * Least privilege is the token's own property; `testConnection` reports the
 * scopes GitHub says the token carries so a caller can see an over-broad token.
 */

import { ConnectError, type AuthResult, type Connector, type ConnectorCapability, type ConnectorContext, type StatusResult, type TestResult } from '../contracts';
import {
  httpCall,
  optionalBoolean,
  optionalInt,
  optionalString,
  pick,
  requireRecord,
  requireString,
  sanitize,
} from './http';

const DEFAULT_API_BASE = 'https://api.github.com';
const MAX_FILE_BYTES = 1_000_000;
const NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

const CAPABILITIES: ConnectorCapability[] = [
  { id: 'repo.list', description: 'List repositories the token can see', access: 'read', args: ['per_page', 'page', 'visibility'] },
  { id: 'repo.get', description: 'Repository metadata', access: 'read', args: ['owner', 'repo'] },
  { id: 'repo.create', description: 'Create a repository for the authenticated user or an organisation', access: 'write', args: ['name', 'description', 'private', 'auto_init', 'org', 'homepage', 'gitignore_template', 'license_template'] },
  { id: 'branch.list', description: 'List branches of a repository', access: 'read', args: ['owner', 'repo', 'per_page', 'page'] },
  { id: 'branch.get', description: 'One branch and its head commit', access: 'read', args: ['owner', 'repo', 'branch'] },
  { id: 'file.read', description: 'Read a file (or list a directory) at a ref', access: 'read', args: ['owner', 'repo', 'path', 'ref'] },
  { id: 'file.write', description: 'Create or update one file and commit it', access: 'write', args: ['owner', 'repo', 'path', 'content', 'message', 'branch', 'sha'] },
  { id: 'commit.list', description: 'Recent commits, optionally for one path or branch', access: 'read', args: ['owner', 'repo', 'sha', 'path', 'per_page'] },
  { id: 'commit.get', description: 'One commit with its changed files', access: 'read', args: ['owner', 'repo', 'ref'] },
  { id: 'commit.create', description: 'Commit several files to a branch in one commit', access: 'write', args: ['owner', 'repo', 'branch', 'message', 'files'] },
  { id: 'pull.create', description: 'Open a pull request', access: 'write', args: ['owner', 'repo', 'title', 'head', 'base', 'body', 'draft'] },
  { id: 'pull.get', description: 'One pull request', access: 'read', args: ['owner', 'repo', 'number'] },
  { id: 'pull.list', description: 'List pull requests', access: 'read', args: ['owner', 'repo', 'state', 'per_page'] },
  { id: 'pull.merge', description: 'Merge a pull request (destructive)', access: 'restricted', args: ['owner', 'repo', 'number', 'merge_method'] },
  { id: 'issue.create', description: 'Open an issue', access: 'write', args: ['owner', 'repo', 'title', 'body', 'labels'] },
  { id: 'issue.get', description: 'One issue', access: 'read', args: ['owner', 'repo', 'number'] },
  { id: 'issue.list', description: 'List issues', access: 'read', args: ['owner', 'repo', 'state', 'per_page'] },
  { id: 'issue.comment', description: 'Comment on an issue or pull request', access: 'write', args: ['owner', 'repo', 'number', 'body'] },
  { id: 'issue.close', description: 'Close an issue', access: 'write', args: ['owner', 'repo', 'number'] },
  { id: 'workflow.list', description: 'GitHub Actions workflows of a repository', access: 'read', args: ['owner', 'repo'] },
  { id: 'workflow.runs', description: 'Runs of a workflow or of the repository', access: 'read', args: ['owner', 'repo', 'workflow_id', 'status', 'per_page'] },
  { id: 'run.get', description: 'One Actions run', access: 'read', args: ['owner', 'repo', 'run_id'] },
  { id: 'run.jobs', description: 'Jobs of one Actions run', access: 'read', args: ['owner', 'repo', 'run_id'] },
  { id: 'workflow.dispatch', description: 'Trigger a workflow_dispatch run', access: 'write', args: ['owner', 'repo', 'workflow_id', 'ref', 'inputs'] },
];

export class GitHubConnector implements Connector {
  readonly id = 'github';
  readonly label = 'GitHub';
  readonly description =
    'GitHub repositories, branches, files, commits, pull requests, issues and Actions status through a personal access token (or an OAuth app token with refresh).';
  readonly auth = 'api_token' as const;

  getCapabilities(): ConnectorCapability[] {
    return CAPABILITIES.map((capability) => ({ ...capability }));
  }

  async authenticate(ctx: ConnectorContext): Promise<AuthResult> {
    const token = requiredToken(ctx);
    if (token.length < 8) throw new ConnectError('invalid_request', 'GitHub token is too short to be valid', 400);
    return { status: 'connected', message: 'token present' };
  }

  async testConnection(ctx: ConnectorContext): Promise<TestResult> {
    const started = Date.now();
    const response = await this.get(ctx, '/user');
    const user = (response.json ?? {}) as Record<string, unknown>;
    return {
      ok: true,
      message: `authenticated as ${String(user.login ?? 'unknown')}`,
      details: {
        login: user.login,
        id: user.id,
        scopes: (response.headers.get('x-oauth-scopes') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
        api_base: this.apiBase(ctx),
        latency_ms: Date.now() - started,
      },
    };
  }

  async getStatus(ctx: ConnectorContext): Promise<StatusResult> {
    const response = await this.get(ctx, '/user', { acceptStatus: [401] });
    if (response.status === 401) return { status: 'expired', message: 'GitHub rejected the stored token' };
    return { status: 'connected', message: 'token accepted' };
  }

  /** GitHub OAuth apps with expiring user tokens; refused when no refresh token is stored. */
  async refresh(ctx: ConnectorContext): Promise<AuthResult> {
    const refreshToken = ctx.credentials.refresh_token;
    const clientId = ctx.credentials.oauth_client_id;
    const clientSecret = ctx.credentials.oauth_client_secret;
    if (!refreshToken || !clientId || !clientSecret) {
      throw new ConnectError(
        'refresh_not_supported',
        'this connection has no OAuth refresh credentials; GitHub personal access tokens do not expire on a schedule',
        400,
      );
    }
    const response = await httpCall({
      fetchImpl: ctx.fetchImpl,
      method: 'POST',
      url: 'https://github.com/login/oauth/access_token',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken }),
      label: 'github oauth refresh',
    });
    const payload = (response.json ?? {}) as Record<string, unknown>;
    if (typeof payload.access_token !== 'string' || payload.access_token.length === 0) {
      throw new ConnectError('connector_error', `GitHub rejected the refresh: ${String(payload.error ?? 'no access_token')}`, 502);
    }
    const expiresIn = Number(payload.expires_in);
    return {
      status: 'connected',
      message: 'token refreshed',
      credentials: {
        token: payload.access_token,
        refresh_token: typeof payload.refresh_token === 'string' ? payload.refresh_token : refreshToken,
        oauth_client_id: clientId,
        oauth_client_secret: clientSecret,
      },
      expires_at: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000).toISOString() : undefined,
    };
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    switch (capability) {
      case 'repo.list':
        return this.repoList(args, ctx);
      case 'repo.get':
        return this.repoGet(args, ctx);
      case 'repo.create':
        return this.repoCreate(args, ctx);
      case 'branch.list':
        return this.branchList(args, ctx);
      case 'branch.get':
        return this.branchGet(args, ctx);
      case 'file.read':
        return this.fileRead(args, ctx);
      case 'file.write':
        return this.fileWrite(args, ctx);
      case 'commit.list':
        return this.commitList(args, ctx);
      case 'commit.get':
        return this.commitGet(args, ctx);
      case 'commit.create':
        return this.commitCreate(args, ctx);
      case 'pull.create':
        return this.pullCreate(args, ctx);
      case 'pull.get':
        return this.pullGet(args, ctx);
      case 'pull.list':
        return this.pullList(args, ctx);
      case 'pull.merge':
        return this.pullMerge(args, ctx);
      case 'issue.create':
        return this.issueCreate(args, ctx);
      case 'issue.get':
        return this.issueGet(args, ctx);
      case 'issue.list':
        return this.issueList(args, ctx);
      case 'issue.comment':
        return this.issueComment(args, ctx);
      case 'issue.close':
        return this.issueClose(args, ctx);
      case 'workflow.list':
        return this.workflowList(args, ctx);
      case 'workflow.runs':
        return this.workflowRuns(args, ctx);
      case 'run.get':
        return this.runGet(args, ctx);
      case 'run.jobs':
        return this.runJobs(args, ctx);
      case 'workflow.dispatch':
        return this.workflowDispatch(args, ctx);
      default:
        throw new ConnectError('unknown_capability', `github has no capability '${capability}'`, 400);
    }
  }

  /* ---------------------------------------------------------------- */

  private apiBase(ctx: ConnectorContext): string {
    const configured = typeof ctx.config.api_base === 'string' ? ctx.config.api_base : '';
    const base = (configured || DEFAULT_API_BASE).replace(/\/+$/, '');
    if (!/^https?:\/\//.test(base)) throw new ConnectError('invalid_request', "config.api_base must be an http(s) URL", 400);
    return base;
  }

  private async get(ctx: ConnectorContext, path: string, opts: { acceptStatus?: number[] } = {}) {
    return this.call(ctx, 'GET', path, undefined, opts);
  }

  private async call(
    ctx: ConnectorContext,
    method: string,
    path: string,
    body?: unknown,
    opts: { acceptStatus?: number[]; headers?: Record<string, string> } = {},
  ) {
    const token = requiredToken(ctx);
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'storm-connect/1.0',
      ...(opts.headers ?? {}),
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    return httpCall({
      fetchImpl: ctx.fetchImpl,
      method,
      url: `${this.apiBase(ctx)}${path}`,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctx.signal,
      acceptStatus: opts.acceptStatus,
      label: `github ${method} ${path.split('?')[0]}`,
      maxBytes: 4_000_000,
    });
  }

  private async repoList(args: Record<string, unknown>, ctx: ConnectorContext) {
    const perPage = optionalInt(args, 'per_page', 1, 100) ?? 30;
    const page = optionalInt(args, 'page', 1, 10_000) ?? 1;
    const visibility = optionalString(args, 'visibility', { pattern: /^(all|public|private)$/ });
    const query = new URLSearchParams({ per_page: String(perPage), page: String(page), sort: 'updated' });
    if (visibility) query.set('visibility', visibility);
    const response = await this.get(ctx, `/user/repos?${query.toString()}`);
    const repos = Array.isArray(response.json) ? (response.json as Array<Record<string, unknown>>) : [];
    return sanitize({
      repos: repos.map((repo) => pick(repo, ['full_name', 'private', 'default_branch', 'description', 'updated_at', 'html_url', 'archived', 'permissions'])),
      page,
      per_page: perPage,
    });
  }

  private async repoGet(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const response = await this.get(ctx, `/repos/${owner}/${repo}`);
    const data = (response.json ?? {}) as Record<string, unknown>;
    return sanitize(pick(data, ['full_name', 'private', 'description', 'default_branch', 'visibility', 'archived', 'size', 'html_url', 'permissions', 'pushed_at', 'updated_at']));
  }

  private async repoCreate(args: Record<string, unknown>, ctx: ConnectorContext) {
    const name = requireString(args, 'name', { pattern: NAME_RE });
    const description = optionalString(args, 'description', { max: 350 });
    const homepage = optionalString(args, 'homepage', { max: 500 });
    const gitignoreTemplate = optionalString(args, 'gitignore_template', { max: 64 });
    const licenseTemplate = optionalString(args, 'license_template', { max: 64 });
    const isPrivate = optionalBoolean(args, 'private') ?? false;
    const autoInit = optionalBoolean(args, 'auto_init') ?? false;
    const org = optionalString(args, 'org', { pattern: /^[A-Za-z0-9_.-]{1,100}$/ });
    const body: Record<string, unknown> = { name, private: isPrivate, auto_init: autoInit };
    if (description) body.description = description;
    if (homepage) body.homepage = homepage;
    if (gitignoreTemplate) body.gitignore_template = gitignoreTemplate;
    if (licenseTemplate) body.license_template = licenseTemplate;
    const path = org ? `/orgs/${encodeURIComponent(org)}/repos` : '/user/repos';
    const response = await this.call(ctx, 'POST', path, body, { acceptStatus: [422] });
    if (response.status === 422) {
      throw new ConnectError(
        'connector_error',
        `GitHub refused to create repository '${org ? `${org}/` : ''}${name}': it probably already exists or the name is invalid`,
        422,
      );
    }
    const data = (response.json ?? {}) as Record<string, unknown>;
    return sanitize(pick(data, ['full_name', 'private', 'visibility', 'default_branch', 'html_url', 'clone_url', 'ssh_url', 'created_at']));
  }

  private async branchList(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const perPage = optionalInt(args, 'per_page', 1, 100) ?? 30;
    const page = optionalInt(args, 'page', 1, 10_000) ?? 1;
    const response = await this.get(ctx, `/repos/${owner}/${repo}/branches?per_page=${perPage}&page=${page}`);
    const branches = Array.isArray(response.json) ? (response.json as Array<Record<string, unknown>>) : [];
    return {
      branches: branches.map((branch) => ({
        name: branch.name,
        protected: branch.protected,
        sha: (branch.commit as Record<string, unknown> | undefined)?.sha,
      })),
      page,
      per_page: perPage,
    };
  }

  private async branchGet(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const branch = branchArg(args);
    const response = await this.get(ctx, `/repos/${owner}/${repo}/branches/${encodeURIComponent(branch)}`);
    const data = (response.json ?? {}) as Record<string, unknown>;
    const commit = (data.commit ?? {}) as Record<string, unknown>;
    return sanitize({
      name: data.name,
      protected: data.protected,
      sha: commit.sha,
      message: (commit.commit as Record<string, unknown> | undefined)?.message,
      author: (commit.author as Record<string, unknown> | undefined)?.login,
    });
  }

  private async fileRead(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const path = optionalString(args, 'path', { max: 1024 }) ?? '';
    const ref = optionalString(args, 'ref', { max: 250 });
    const query = ref ? `?ref=${encodeURIComponent(ref)}` : '';
    const response = await this.get(ctx, `/repos/${owner}/${repo}/contents/${encodePath(path)}${query}`, { acceptStatus: [404] });
    if (response.status === 404) return { found: false, path, ref: ref ?? null };
    const data = response.json as Record<string, unknown> | Array<Record<string, unknown>>;
    if (Array.isArray(data)) {
      return {
        kind: 'directory',
        path,
        entries: data.map((entry) => ({ name: entry.name, type: entry.type, size: entry.size, sha: entry.sha })),
      };
    }
    if (data.type !== 'file') {
      return { kind: String(data.type), path, sha: data.sha, size: data.size };
    }
    const size = Number(data.size ?? 0);
    if (size > MAX_FILE_BYTES) {
      return { kind: 'file', path, sha: data.sha, size, truncated: true, encoding: 'none', content: null };
    }
    const bytes = base64ToBytes(String(data.content ?? '').replace(/\n/g, ''));
    const text = new TextDecoder().decode(bytes);
    const binary = text.includes('\u0000');
    return {
      kind: 'file',
      path,
      sha: data.sha,
      size,
      truncated: false,
      encoding: binary ? 'base64' : 'utf8',
      content: binary ? bytesToBase64(bytes) : text,
      download_url: data.download_url,
    };
  }

  private async fileWrite(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const path = requireString(args, 'path', { max: 1024 });
    const content = exactContent(args);
    const message = requireString(args, 'message', { max: 500 });
    const branch = optionalString(args, 'branch', { max: 250 });
    let sha = optionalString(args, 'sha', { max: 100 });

    if (!sha) {
      // Update path: the contents API needs the current blob sha, so read it.
      const existing = await this.get(ctx, `/repos/${owner}/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(branch ?? '')}`, {
        acceptStatus: [404, 422],
      });
      if (existing.status === 200) {
        const data = existing.json as Record<string, unknown> | undefined;
        if (data && typeof data.sha === 'string') sha = data.sha;
      }
    }

    const body: Record<string, unknown> = { message, content: textToBase64(content) };
    if (branch) body.branch = branch;
    if (sha) body.sha = sha;
    const response = await this.call(ctx, 'PUT', `/repos/${owner}/${repo}/contents/${encodePath(path)}`, body);
    const data = (response.json ?? {}) as Record<string, unknown>;
    const commit = (data.commit ?? {}) as Record<string, unknown>;
    return sanitize({
      path,
      action: sha ? 'updated' : 'created',
      sha: (data.content as Record<string, unknown> | undefined)?.sha,
      commit_sha: commit.sha,
      commit_url: commit.html_url,
    });
  }

  private async commitList(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const perPage = optionalInt(args, 'per_page', 1, 100) ?? 30;
    const sha = optionalString(args, 'sha', { max: 250 });
    const path = optionalString(args, 'path', { max: 1024 });
    const query = new URLSearchParams({ per_page: String(perPage) });
    if (sha) query.set('sha', sha);
    if (path) query.set('path', path);
    const response = await this.get(ctx, `/repos/${owner}/${repo}/commits?${query.toString()}`);
    const commits = Array.isArray(response.json) ? (response.json as Array<Record<string, unknown>>) : [];
    return {
      commits: commits.map((entry) => {
        const commit = (entry.commit ?? {}) as Record<string, unknown>;
        const author = (commit.author ?? {}) as Record<string, unknown>;
        return { sha: entry.sha, message: commit.message, author: author.name, date: author.date };
      }),
    };
  }

  private async commitGet(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const ref = requireString(args, 'ref', { max: 250 });
    const response = await this.get(ctx, `/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`);
    const data = (response.json ?? {}) as Record<string, unknown>;
    const commit = (data.commit ?? {}) as Record<string, unknown>;
    const files = Array.isArray(data.files) ? (data.files as Array<Record<string, unknown>>) : [];
    return sanitize({
      sha: data.sha,
      message: commit.message,
      author: (commit.author as Record<string, unknown> | undefined)?.name,
      stats: data.stats,
      files: files.map((file) => pick(file, ['filename', 'status', 'additions', 'deletions', 'changes'])),
    });
  }

  private async commitCreate(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const branch = requireString(args, 'branch', { max: 250 });
    const message = requireString(args, 'message', { max: 500 });
    const rawFiles = args.files;
    if (!Array.isArray(rawFiles) || rawFiles.length === 0 || rawFiles.length > 50) {
      throw new ConnectError('invalid_request', "'files' must be an array of 1-50 {path, content} entries", 400);
    }
    const files = rawFiles.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new ConnectError('invalid_request', "each file must be an object with 'path' and 'content'", 400);
      }
      const record = entry as Record<string, unknown>;
      return {
        path: requireString(record, 'path', { max: 1024 }),
        content: exactContent(record),
        encoding: optionalString(record, 'encoding', { pattern: /^(utf8|base64)$/ }) ?? 'utf8',
        mode: optionalString(record, 'mode', { pattern: /^(100644|100755)$/ }) ?? '100644',
      };
    });

    const ref = await this.get(ctx, `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
    const refData = (ref.json ?? {}) as Record<string, unknown>;
    const headSha = String((refData.object as Record<string, unknown> | undefined)?.sha ?? '');
    if (!headSha) throw new ConnectError('connector_error', `branch '${branch}' has no head commit`, 502);

    const headCommit = await this.get(ctx, `/repos/${owner}/${repo}/git/commits/${headSha}`);
    const headData = (headCommit.json ?? {}) as Record<string, unknown>;
    const baseTree = String((headData.tree as Record<string, unknown> | undefined)?.sha ?? '');
    if (!baseTree) throw new ConnectError('connector_error', 'could not read the head commit tree', 502);

    const tree: Array<Record<string, unknown>> = [];
    for (const file of files) {
      const blob = await this.call(ctx, 'POST', `/repos/${owner}/${repo}/git/blobs`, {
        content: file.encoding === 'base64' ? file.content : textToBase64(file.content),
        encoding: 'base64',
      });
      const sha = ((blob.json ?? {}) as Record<string, unknown>).sha;
      if (typeof sha !== 'string') throw new ConnectError('connector_error', `blob upload failed for '${file.path}'`, 502);
      tree.push({ path: file.path, mode: file.mode, type: 'blob', sha });
    }

    const treeResponse = await this.call(ctx, 'POST', `/repos/${owner}/${repo}/git/trees`, { base_tree: baseTree, tree });
    const treeSha = ((treeResponse.json ?? {}) as Record<string, unknown>).sha;
    if (typeof treeSha !== 'string') throw new ConnectError('connector_error', 'tree creation failed', 502);

    const commitResponse = await this.call(ctx, 'POST', `/repos/${owner}/${repo}/git/commits`, {
      message,
      tree: treeSha,
      parents: [headSha],
    });
    const commitData = (commitResponse.json ?? {}) as Record<string, unknown>;
    const commitSha = String(commitData.sha ?? '');
    if (!commitSha) throw new ConnectError('connector_error', 'commit creation failed', 502);

    await this.call(ctx, 'PATCH', `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, { sha: commitSha, force: false });

    return { branch, commit_sha: commitSha, files: files.map((f) => f.path), parent: headSha };
  }

  private async pullCreate(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const body: Record<string, unknown> = {
      title: requireString(args, 'title', { max: 250 }),
      head: requireString(args, 'head', { max: 250 }),
      base: requireString(args, 'base', { max: 250 }),
    };
    const text = optionalString(args, 'body', { max: 20_000 });
    if (text) body.body = text;
    const draft = optionalBoolean(args, 'draft');
    if (draft !== undefined) body.draft = draft;
    const response = await this.call(ctx, 'POST', `/repos/${owner}/${repo}/pulls`, body);
    return sanitize(pullSummary((response.json ?? {}) as Record<string, unknown>));
  }

  private async pullGet(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const number = optionalInt(args, 'number', 1, 10_000_000);
    if (!number) throw new ConnectError('invalid_request', "'number' is required", 400);
    const response = await this.get(ctx, `/repos/${owner}/${repo}/pulls/${number}`);
    return sanitize(pullSummary((response.json ?? {}) as Record<string, unknown>));
  }

  private async pullList(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const state = optionalString(args, 'state', { pattern: /^(open|closed|all)$/ }) ?? 'open';
    const perPage = optionalInt(args, 'per_page', 1, 100) ?? 30;
    const response = await this.get(ctx, `/repos/${owner}/${repo}/pulls?state=${state}&per_page=${perPage}`);
    const pulls = Array.isArray(response.json) ? (response.json as Array<Record<string, unknown>>) : [];
    return { pulls: pulls.map((pull) => pullSummary(pull)) };
  }

  private async pullMerge(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const number = optionalInt(args, 'number', 1, 10_000_000);
    if (!number) throw new ConnectError('invalid_request', "'number' is required", 400);
    const mergeMethod = optionalString(args, 'merge_method', { pattern: /^(merge|squash|rebase)$/ }) ?? 'merge';
    const response = await this.call(ctx, 'PUT', `/repos/${owner}/${repo}/pulls/${number}/merge`, {
      merge_method: mergeMethod,
    });
    const data = (response.json ?? {}) as Record<string, unknown>;
    return { merged: data.merged === true, sha: data.sha, message: data.message };
  }

  private async issueCreate(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const body: Record<string, unknown> = { title: requireString(args, 'title', { max: 250 }) };
    const text = optionalString(args, 'body', { max: 60_000 });
    if (text) body.body = text;
    if (Array.isArray(args.labels)) {
      body.labels = (args.labels as unknown[]).filter((label): label is string => typeof label === 'string').slice(0, 20);
    }
    const response = await this.call(ctx, 'POST', `/repos/${owner}/${repo}/issues`, body);
    return sanitize(issueSummary((response.json ?? {}) as Record<string, unknown>));
  }

  private async issueGet(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const number = optionalInt(args, 'number', 1, 10_000_000);
    if (!number) throw new ConnectError('invalid_request', "'number' is required", 400);
    const response = await this.get(ctx, `/repos/${owner}/${repo}/issues/${number}`);
    return sanitize(issueSummary((response.json ?? {}) as Record<string, unknown>));
  }

  private async issueList(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const state = optionalString(args, 'state', { pattern: /^(open|closed|all)$/ }) ?? 'open';
    const perPage = optionalInt(args, 'per_page', 1, 100) ?? 30;
    const response = await this.get(ctx, `/repos/${owner}/${repo}/issues?state=${state}&per_page=${perPage}`);
    const issues = Array.isArray(response.json) ? (response.json as Array<Record<string, unknown>>) : [];
    return { issues: issues.map((issue) => issueSummary(issue)) };
  }

  private async issueComment(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const number = optionalInt(args, 'number', 1, 10_000_000);
    if (!number) throw new ConnectError('invalid_request', "'number' is required", 400);
    const response = await this.call(ctx, 'POST', `/repos/${owner}/${repo}/issues/${number}/comments`, {
      body: requireString(args, 'body', { max: 60_000 }),
    });
    const data = (response.json ?? {}) as Record<string, unknown>;
    return { id: data.id, html_url: data.html_url, created_at: data.created_at };
  }

  private async issueClose(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const number = optionalInt(args, 'number', 1, 10_000_000);
    if (!number) throw new ConnectError('invalid_request', "'number' is required", 400);
    const response = await this.call(ctx, 'PATCH', `/repos/${owner}/${repo}/issues/${number}`, { state: 'closed' });
    return sanitize(issueSummary((response.json ?? {}) as Record<string, unknown>));
  }

  private async workflowList(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const response = await this.get(ctx, `/repos/${owner}/${repo}/actions/workflows`);
    const payload = (response.json ?? {}) as Record<string, unknown>;
    const workflows = Array.isArray(payload.workflows) ? (payload.workflows as Array<Record<string, unknown>>) : [];
    return { workflows: workflows.map((workflow) => pick(workflow, ['id', 'name', 'path', 'state'])) };
  }

  private async workflowRuns(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const workflowId = optionalString(args, 'workflow_id', { pattern: /^[A-Za-z0-9._-]{1,120}$/ });
    const status = optionalString(args, 'status', { pattern: /^(completed|action_required|cancelled|failure|neutral|skipped|stale|success|timed_out|in_progress|queued|requested|waiting|pending)$/ });
    const perPage = optionalInt(args, 'per_page', 1, 100) ?? 20;
    const query = new URLSearchParams({ per_page: String(perPage) });
    if (status) query.set('status', status);
    const path = workflowId
      ? `/repos/${owner}/${repo}/actions/workflows/${encodeURIComponent(workflowId)}/runs?${query.toString()}`
      : `/repos/${owner}/${repo}/actions/runs?${query.toString()}`;
    const response = await this.get(ctx, path);
    const payload = (response.json ?? {}) as Record<string, unknown>;
    const runs = Array.isArray(payload.workflow_runs) ? (payload.workflow_runs as Array<Record<string, unknown>>) : [];
    return {
      total_count: payload.total_count,
      runs: runs.map((run) => pick(run, ['id', 'name', 'event', 'status', 'conclusion', 'head_branch', 'head_sha', 'created_at', 'html_url'])),
    };
  }

  private async runGet(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const runId = requireString(args, 'run_id', { pattern: /^\d{1,20}$/ });
    const response = await this.get(ctx, `/repos/${owner}/${repo}/actions/runs/${runId}`);
    return sanitize(pick((response.json ?? {}) as Record<string, unknown>, ['id', 'name', 'status', 'conclusion', 'head_branch', 'head_sha', 'html_url', 'run_attempt', 'created_at', 'updated_at']));
  }

  private async runJobs(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const runId = requireString(args, 'run_id', { pattern: /^\d{1,20}$/ });
    const response = await this.get(ctx, `/repos/${owner}/${repo}/actions/runs/${runId}/jobs`);
    const payload = (response.json ?? {}) as Record<string, unknown>;
    const jobs = Array.isArray(payload.jobs) ? (payload.jobs as Array<Record<string, unknown>>) : [];
    return {
      jobs: jobs.map((job) => ({
        ...pick(job, ['id', 'name', 'status', 'conclusion', 'started_at', 'completed_at']),
        steps: Array.isArray(job.steps) ? (job.steps as Array<Record<string, unknown>>).map((step) => pick(step, ['name', 'status', 'conclusion'])) : [],
      })),
    };
  }

  private async workflowDispatch(args: Record<string, unknown>, ctx: ConnectorContext) {
    const { owner, repo } = repoArgs(args);
    const workflowId = requireString(args, 'workflow_id', { pattern: /^[A-Za-z0-9._-]{1,120}$/ });
    const body: Record<string, unknown> = { ref: requireString(args, 'ref', { max: 250 }) };
    if (args.inputs !== undefined) {
      const inputs = requireRecord(args, 'inputs');
      body.inputs = Object.fromEntries(
        Object.entries(inputs).map(([key, value]) => {
          if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return [key, String(value)];
          throw new ConnectError('invalid_request', "'inputs' values must be strings, numbers or booleans", 400);
        }),
      );
    }
    const response = await this.call(ctx, 'POST', `/repos/${owner}/${repo}/actions/workflows/${encodeURIComponent(workflowId)}/dispatches`, body, {
      acceptStatus: [204],
    });
    return { dispatched: response.status === 204, workflow_id: workflowId, ref: body.ref };
  }
}

/* ------------------------------------------------------------------ */

function requiredToken(ctx: ConnectorContext): string {
  const token = (ctx.credentials.token ?? '').trim();
  if (!token) throw new ConnectError('invalid_request', "credential 'token' is required for GitHub", 400);
  return token;
}

function exactContent(record: Record<string, unknown>, name = 'content'): string {
  const raw = record[name];
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new ConnectError('invalid_request', `'${name}' is required and must be a non-empty string`, 400);
  }
  if (raw.length > MAX_FILE_BYTES) {
    throw new ConnectError('invalid_request', `'${name}' must be at most ${MAX_FILE_BYTES} characters`, 400);
  }
  return raw;
}

function repoArgs(args: Record<string, unknown>): { owner: string; repo: string } {
  return {
    owner: requireString(args, 'owner', { pattern: /^[A-Za-z0-9_.-]{1,100}$/ }),
    repo: requireString(args, 'repo', { pattern: NAME_RE }),
  };
}

function branchArg(args: Record<string, unknown>): string {
  const branch = requireString(args, 'branch', { max: 250 });
  if (branch.startsWith('-') || /\s/.test(branch)) {
    throw new ConnectError('invalid_request', "'branch' has an invalid format", 400);
  }
  return branch;
}

function encodePath(path: string): string {
  return path
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function pullSummary(pull: Record<string, unknown>): Record<string, unknown> {
  return {
    ...pick(pull, ['number', 'title', 'state', 'draft', 'merged', 'mergeable', 'html_url', 'created_at', 'updated_at']),
    head: (pull.head as Record<string, unknown> | undefined)?.ref,
    base: (pull.base as Record<string, unknown> | undefined)?.ref,
    user: (pull.user as Record<string, unknown> | undefined)?.login,
  };
}

function issueSummary(issue: Record<string, unknown>): Record<string, unknown> {
  return {
    ...pick(issue, ['number', 'title', 'state', 'html_url', 'created_at', 'updated_at', 'comments']),
    user: (issue.user as Record<string, unknown> | undefined)?.login,
    labels: Array.isArray(issue.labels)
      ? (issue.labels as Array<Record<string, unknown> | string>).map((label) => (typeof label === 'string' ? label : label.name))
      : [],
  };
}

export function textToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
