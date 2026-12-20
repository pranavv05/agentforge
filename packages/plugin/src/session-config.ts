/**
 * `.sdd/config.json`: what `npm run connect` writes so a repository needs no exports.
 *
 * Before this, every Claude Code session against a spec had to start with
 * `export SDD_DB_PATH=...` and `claude --plugin-dir ...`. The MCP server and the edit hook
 * now read the same small file from the repository instead, so `claude` on its own starts
 * both. The environment still wins over the file, so nothing that worked before changes.
 *
 * Deliberately dependency-free and synchronous: the hook imports this, and the hook runs
 * before every edit, so it must stay as cheap as reading one small file.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

/** Repository-relative location of the config. */
export const SESSION_CONFIG_FILE = join('.sdd', 'config.json');

export interface SessionConfig {
  /** Absolute path to the AgentForge database. */
  readonly db_path?: string;
  /** The repository's test command, for the test gate. */
  readonly test_command?: string;
  /** Runs only the named tests, `{files}` replaced, for the fail-before proof. */
  readonly test_file_command?: string;
  readonly scope_mode?: 'warn' | 'strict';
  readonly proof?: 'on' | 'off';
}

/** Which environment variable each config key stands in for. */
export const CONFIG_ENV: Readonly<Record<keyof SessionConfig, string>> = {
  db_path: 'SDD_DB_PATH',
  test_command: 'SDD_TEST_COMMAND',
  test_file_command: 'SDD_TEST_FILE_COMMAND',
  scope_mode: 'SDD_SCOPE_MODE',
  proof: 'SDD_PROOF',
};

function isPlaceholder(value: string): boolean {
  return /^\${[A-Za-z_][A-Za-z0-9_]*}$/.test(value.trim());
}

/**
 * Reads the config from a repository, or `{}` when there is none.
 *
 * Throws on a file that exists but is not a JSON object of strings, because a config that
 * silently fails to apply is how a session ends up on the wrong database.
 */
export function readSessionConfig(cwd: string): SessionConfig {
  const file = join(cwd, SESSION_CONFIG_FILE);
  if (!existsSync(file)) return {};

  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${SESSION_CONFIG_FILE} must be a JSON object`);
  }

  const config: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!(key in CONFIG_ENV)) continue;
    if (typeof value !== 'string') {
      throw new Error(`${SESSION_CONFIG_FILE}: ${key} must be a string`);
    }
    config[key] = value;
  }

  if (config['db_path'] !== undefined && !isAbsolute(config['db_path'])) {
    throw new Error(`${SESSION_CONFIG_FILE}: db_path must be an absolute path`);
  }
  if (config['scope_mode'] !== undefined && !['warn', 'strict'].includes(config['scope_mode'])) {
    throw new Error(`${SESSION_CONFIG_FILE}: scope_mode must be "warn" or "strict"`);
  }
  if (config['proof'] !== undefined && !['on', 'off'].includes(config['proof'])) {
    throw new Error(`${SESSION_CONFIG_FILE}: proof must be "on" or "off"`);
  }

  return config;
}

/**
 * Copies config values into the environment where the environment does not already set
 * them. Returns the variable names it set, for the startup log.
 */
export function applySessionConfig(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): string[] {
  const config = readSessionConfig(cwd);
  const applied: string[] = [];
  for (const [key, name] of Object.entries(CONFIG_ENV) as [keyof SessionConfig, string][]) {
    const value = config[key];
    if (value === undefined) continue;
    const current = env[name];
    if (current !== undefined && current.trim().length > 0 && !isPlaceholder(current)) continue;
    env[name] = value;
    applied.push(name);
  }
  return applied;
}
