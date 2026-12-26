/**
 * The edit hook's view of five agents: Claude Code, Cursor, GitHub Copilot, Codex and
 * Gemini CLI.
 *
 * Each agent sends its tool call in its own shape and reads a refusal in its own way. The
 * governance decision is the same for all of them (is a task claimed on a released spec?),
 * so only the edges differ: this module turns any of the five payloads into one tool call,
 * and turns a refusal into the output that agent honours.
 *
 * Input names come from each agent's hook reference (Dec 2026). They are matched across
 * agents, not per agent, because the names do not collide in a harmful way and a payload
 * from a newer version of one agent should still be understood: Copilot, for instance,
 * also sends Claude-style names through its compatibility alias.
 *
 * Kept free of imports: this runs before every edit.
 */

export const AGENTS = ['claude', 'cursor', 'copilot', 'codex', 'gemini'] as const;
export type Agent = (typeof AGENTS)[number];

export function isAgent(value: string): value is Agent {
  return (AGENTS as readonly string[]).includes(value);
}

/**
 * Tools that write files.
 *
 * - Claude Code: Edit, Write, NotebookEdit, MultiEdit
 * - Cursor: Write, Delete (preToolUse)
 * - Copilot: edit, str_replace_editor, apply_patch, create
 * - Codex: apply_patch (matchers also accept Edit and Write)
 * - Gemini CLI: write_file, replace
 */
const EDIT_TOOLS: ReadonlySet<string> = new Set([
  'Edit',
  'Write',
  'NotebookEdit',
  'MultiEdit',
  'Delete',
  'edit',
  'str_replace_editor',
  'apply_patch',
  'create',
  'write_file',
  'replace',
]);

/**
 * Tools that run a shell command, which is governed only when the command writes files.
 *
 * Claude Code and Codex: Bash (Codex's exec_command reports as Bash). Cursor: Shell.
 * Copilot: bash, powershell. Gemini CLI: run_shell_command.
 */
const SHELL_TOOLS: ReadonlySet<string> = new Set([
  'Bash',
  'Shell',
  'bash',
  'powershell',
  'run_shell_command',
  'exec_command',
]);

export interface ToolCall {
  readonly name: string;
  readonly kind: 'edit' | 'shell' | 'other';
  /** The shell command, for a shell tool whose payload carries one; otherwise null. */
  readonly command: string | null;
  readonly cwd: string | null;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * One tool call from any of the five payload shapes.
 *
 * snake_case `tool_name`/`tool_input` (Claude Code, Cursor, Codex, Gemini CLI, Copilot's
 * compatibility alias) or camelCase `toolName`/`toolArgs` (Copilot), where `toolArgs` may
 * arrive as a JSON string.
 */
export function readToolCall(raw: unknown): ToolCall {
  const input = isObject(raw) ? raw : {};
  const name =
    typeof input['tool_name'] === 'string'
      ? input['tool_name']
      : typeof input['toolName'] === 'string'
        ? input['toolName']
        : '';

  let args: unknown = input['tool_input'] ?? input['toolArgs'];
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      args = {};
    }
  }
  const command = isObject(args) && typeof args['command'] === 'string' ? args['command'] : null;

  const roots = input['workspace_roots'];
  const cwd =
    typeof input['cwd'] === 'string' && input['cwd'].length > 0
      ? input['cwd']
      : Array.isArray(roots) && typeof roots[0] === 'string'
        ? roots[0]
        : null;

  const kind = EDIT_TOOLS.has(name) ? 'edit' : SHELL_TOOLS.has(name) ? 'shell' : 'other';
  return { name, kind, command, cwd };
}

export interface HookOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

/**
 * A refusal, in the form the agent honours.
 *
 * Wherever the agent also treats exit 2 as a refusal, both are sent, so a change to one
 * contract still fails closed. Copilot is the exception: it reads the decision from stdout
 * and treats any non-zero exit as a denial without the reason, so it gets exit 0 and the
 * JSON, which keeps the reason in front of the agent.
 */
export function denial(agent: Agent, reason: string): HookOutput {
  switch (agent) {
    case 'claude':
    case 'codex':
      return {
        stdout: `${JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: reason,
          },
        })}\n`,
        stderr: `${reason}\n`,
        exitCode: 2,
      };
    case 'cursor':
      return {
        stdout: `${JSON.stringify({ permission: 'deny', user_message: reason, agent_message: reason })}\n`,
        stderr: `${reason}\n`,
        exitCode: 2,
      };
    case 'copilot':
      return {
        stdout: `${JSON.stringify({ permissionDecision: 'deny', permissionDecisionReason: reason })}\n`,
        stderr: '',
        exitCode: 0,
      };
    case 'gemini':
      // Exit 2 with the reason on stderr; stdout stays empty, as Gemini CLI asks.
      return { stdout: '', stderr: `${reason}\n`, exitCode: 2 };
  }
}

/** `--agent <name>` from the hook's argv; Claude Code when absent, for existing setups. */
export function agentFromArgv(argv: readonly string[]): Agent {
  const at = argv.indexOf('--agent');
  const value = at === -1 ? undefined : argv[at + 1];
  return value !== undefined && isAgent(value) ? value : 'claude';
}
