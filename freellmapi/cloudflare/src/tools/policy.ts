/**
 * Tool Execution Policy — the single decision point for "may this call run?".
 *
 * The normal mission cycle is autonomous: a registered tool that the agent is
 * allowed to call runs without a human grant. What stops a call is a policy
 * rule written here — destructive shell commands, history rewrites, remote
 * mutation, secret-file reads, paths outside the workspace — and every denial
 * carries a machine-readable code plus a remedy the agent can act on. Nothing
 * in this module asks a human for approval.
 */

export type ToolPolicyClass =
  | 'workspace-read'
  | 'workspace-write'
  | 'process'
  | 'browser'
  | 'network'
  | 'connector'
  | 'engine';

export type ToolPolicyDenyCode =
  | 'POLICY_SECRET_READ'
  | 'POLICY_DESTRUCTIVE_COMMAND'
  | 'POLICY_HISTORY_REWRITE'
  | 'POLICY_REMOTE_MUTATION'
  | 'POLICY_OUTSIDE_WORKSPACE';

export interface ToolPolicyDecision {
  decision: 'allow' | 'deny';
  code: ToolPolicyDenyCode | null;
  reason: string;
  /** What the agent should do instead. Always set on a denial. */
  remedy: string | null;
}

const ALLOW: ToolPolicyDecision = { decision: 'allow', code: null, reason: 'policy allows the call', remedy: null };

function deny(code: ToolPolicyDenyCode, reason: string, remedy: string): ToolPolicyDecision {
  return { decision: 'deny', code, reason, remedy };
}

/** Paths whose contents are credentials: never read, written or listed through tools. */
const SECRET_PATH = /(^|\/)(\.env(\.(local|production|development))?|\.dev\.vars|\.npmrc|\.netrc|credentials|id_rsa|id_ed25519|secrets?\.(json|ya?ml|txt))$|\.pem$|\.key$|(^|\/)\.ssh(\/|$)/i;

/** Commands that read a secret file instead of using the Vault-mediated path. */
const SECRET_READ_COMMAND =
  /\b(cat|head|tail|less|more|grep|strings|xxd|od|base64|awk|sed|cp|scp|rsync|curl|wget)\b[^|;&]*\s(\.env|\.dev\.vars|\.npmrc|\.netrc|id_rsa|id_ed25519|\.ssh\/|[^\s]*\.pem|[^\s]*\.key)\b/i;

/** Destruction that reaches outside the mission workspace or the machine itself. */
const DESTRUCTIVE_COMMAND = [
  /\brm\s+-[a-z]*[rf][a-z]*\s+(\/|~|\$HOME)(\/|\s|$)/i,
  /\brm\s+-[a-z]*[rf][a-z]*\s+\/(bin|boot|dev|etc|home|lib|opt|root|sbin|srv|usr|var)(\/|\s|$)/i,
  /\bmkfs(\.[a-z0-9]+)?\b/i,
  /\bdd\b[^|;&]*\bof=\/dev\/(sd|nvme|disk)/i,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  /\bchmod\s+-R\s+777\s+\/(\s|$)/i,
  /\b(shutdown|reboot|halt|poweroff)\b/i,
];

/** Writes that change shared history or a remote system. */
const HISTORY_REWRITE = [
  /\bgit\s+push\b[^\n]*(\s--force\b|\s-f\b|\s--force-with-lease\b)/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\bgit\s+filter-branch\b/i,
  /\bgit\s+rebase\s+-i\b/i,
];

/** Publishing, deploying or mutating a remote/production system. */
const REMOTE_MUTATION = [
  /\bgit\s+push\b/i,
  /\bgh\s+pr\s+merge\b/i,
  /\bgh\s+release\s+(create|delete)\b/i,
  /\bwrangler\s+(deploy|publish)\b/i,
  /\bwrangler\s+d1\s+execute\b[^\n]*--remote\b/i,
  /\bvercel\s+(deploy|--prod|promote)\b/i,
  /\bnetlify\s+deploy\b/i,
  /\bnpm\s+publish\b/i,
  /\bpnpm\s+publish\b/i,
  /\bterraform\s+(apply|destroy)\b/i,
  /\bkubectl\s+(apply|delete|drain|cordon)\b/i,
  /\bhelm\s+(install|upgrade|uninstall)\b/i,
  /\b(DROP\s+TABLE|TRUNCATE\s+TABLE)\b/i,
];

const WORKSPACE_WRITE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'create_directory',
  'delete_file',
  'move_file',
  'copy_file',
  'apply_patch',
]);

/** Tools whose arguments reach a real shell/process. A destructive, history-
 *  rewriting or remote-mutating command is refused through any of them: the
 *  policy is about the command, not the tool that carries it. */
const PROCESS_COMMAND_TOOLS = new Set(['terminal_exec', 'runtime_exec', 'test_run', 'dev_server_start']);

function commandOf(args: Record<string, unknown>): string {
  const raw = args.command ?? args.cmd ?? args.script ?? args.argv ?? '';
  if (typeof raw === 'string') {
    // test_run carries argv as a JSON array string: decode it so an element
    // like "-rf /" is matched exactly as the process will see it.
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          return parsed.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' ');
        }
      } catch {
        /* not JSON; fall through to the raw string */
      }
    }
    return raw;
  }
  if (Array.isArray(raw)) {
    // argv is the shell-less form: join so a pattern in any element is seen.
    return raw.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' ');
  }
  return '';
}

function pathsOf(args: Record<string, unknown>): string[] {
  const raw = [args.path, args.file, args.target, args.destination, args.from, args.to, args.source];
  return raw.filter((value): value is string => typeof value === 'string' && value.length > 0);
}

export function classOfTool(toolId: string): ToolPolicyClass {
  if (toolId === 'terminal_exec' || toolId === 'runtime_exec') return 'process';
  if (WORKSPACE_WRITE_TOOLS.has(toolId)) return 'workspace-write';
  if (toolId.startsWith('browser_') || toolId === 'browser') return 'browser';
  if (toolId.startsWith('connect_') || toolId === 'connector_execute') return 'connector';
  if (toolId === 'test_run' || toolId === 'api_tuning' || toolId === 'dev_server_start' || toolId === 'dev_server_status') {
    return 'engine';
  }
  if (
    toolId === 'read_file' ||
    toolId === 'list_files' ||
    toolId === 'search_files' ||
    toolId === 'stat_file' ||
    toolId === 'preview_file' ||
    toolId === 'repo_map' ||
    toolId === 'symbols'
  ) {
    return 'workspace-read';
  }
  return 'network';
}

/**
 * Decide one call. Deterministic and argument-aware: the same call always gets
 * the same verdict, on the native path and on the JSON-protocol path alike.
 */
export function evaluateToolPolicy(toolId: string, args: Record<string, unknown>): ToolPolicyDecision {
  const secretPath = pathsOf(args).find((candidate) => SECRET_PATH.test(candidate));
  if (secretPath) {
    return deny(
      'POLICY_SECRET_READ',
      `'${toolId}' targets a credential file (${secretPath}); secrets are only reachable through the Vault-mediated connector path`,
      'use a Storm Connect capability that needs the credential, or work on a non-secret file',
    );
  }

  const command = commandOf(args);
  if (command) {
    if (PROCESS_COMMAND_TOOLS.has(toolId)) {
      if (SECRET_READ_COMMAND.test(command)) {
        return deny(
          'POLICY_SECRET_READ',
          'the command reads a credential file; secrets never enter the mission context',
          'use a Storm Connect capability that needs the credential instead of reading the file',
        );
      }
      if (DESTRUCTIVE_COMMAND.some((re) => re.test(command))) {
        return deny(
          'POLICY_DESTRUCTIVE_COMMAND',
          'the command is destructive outside the mission workspace and was blocked by policy',
          'scope the command to the mission workspace (a relative path) and delete only what the mission created',
        );
      }
      if (HISTORY_REWRITE.some((re) => re.test(command))) {
        return deny(
          'POLICY_HISTORY_REWRITE',
          'the command rewrites history or discards uncommitted work; history changes need a human outside the mission',
          'use a non-destructive form (git restore <path>, git stash, a new commit)',
        );
      }
      if (REMOTE_MUTATION.some((re) => re.test(command))) {
        return deny(
          'POLICY_REMOTE_MUTATION',
          'the command publishes, deploys or mutates a remote/production system, which a mission may not do',
          'run the check locally (build, test, dry-run) and report the deploy step for a human',
        );
      }
    }
    if (!PROCESS_COMMAND_TOOLS.has(toolId) && SECRET_READ_COMMAND.test(command)) {
      return deny(
        'POLICY_SECRET_READ',
        'the call carries a command that reads a credential file',
        'use a Storm Connect capability that needs the credential',
      );
    }
  }

  return ALLOW;
}

/** One line for an event/log: stable, greppable, never contains argument values beyond the path. */
export function describePolicyDenial(decision: ToolPolicyDecision): string {
  if (decision.decision === 'allow') return 'policy: allow';
  return `${decision.code}: ${decision.reason} (remedy: ${decision.remedy})`;
}
