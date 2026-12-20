/**
 * Does a shell command write to the file system?
 *
 * The edit hook used to govern only Edit, Write, NotebookEdit and MultiEdit, so Claude
 * Code's Bash tool was a side door: `sed -i`, `echo > file` or `git checkout -- .` changed
 * files before the design was approved, and nothing refused them. This module answers the
 * one question the hook needs for Bash: does this command look like it writes?
 *
 * ## What this is, and is not
 *
 * A heuristic over the command text, not a sandbox. It catches the ways a model drifting
 * off-spec actually edits files from a shell: redirection, in-place editors, the coreutils
 * that create, move or delete files, the git commands that rewrite the working tree, and
 * interpreter one-liners that call a file-writing API. It does not catch a script file
 * that writes when run, a build tool's side effects, or a deliberately obfuscated command.
 * That matches the hook's stated threat model (a capable model drifting off-spec, not an
 * adversary with a shell), and the README says so.
 *
 * It errs toward refusing. A false positive in a pre-approval state costs the agent a
 * read-only command it can rephrase; a false negative is an unapproved edit.
 *
 * Kept dependency-free and synchronous, because the hook runs before every Bash call.
 */

/** Commands whose job is to create, change, move or delete files. */
const MUTATING_COMMANDS: ReadonlySet<string> = new Set([
  'rm',
  'rmdir',
  'unlink',
  'shred',
  'mv',
  'cp',
  'install',
  'ln',
  'touch',
  'mkdir',
  'truncate',
  'tee',
  'chmod',
  'chown',
  'patch',
]);

/** Git subcommands that change the working tree, the index or history. */
const MUTATING_GIT: ReadonlySet<string> = new Set([
  'add',
  'am',
  'apply',
  'checkout',
  'cherry-pick',
  'clean',
  'commit',
  'merge',
  'mv',
  'pull',
  'rebase',
  'reset',
  'restore',
  'revert',
  'rm',
  'stash',
  'switch',
]);

/** Words that run the rest of the segment as a command. */
const PREFIXES: ReadonlySet<string> = new Set([
  'sudo',
  'command',
  'builtin',
  'exec',
  'env',
  'nohup',
  'time',
  'nice',
  'xargs',
  'timeout',
]);

/** Interpreters whose inline script is inspected for file-writing calls. */
const INLINE_INTERPRETERS: ReadonlyMap<string, string> = new Map([
  ['node', '-e'],
  ['deno', 'eval'],
  ['bun', '-e'],
  ['python', '-c'],
  ['python3', '-c'],
  ['ruby', '-e'],
  ['perl', '-e'],
]);

const WRITING_API =
  /\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|rmSync|unlinkSync|renameSync|copyFileSync|mkdirSync|rmdirSync|write_text|write_bytes|shutil\.|os\.remove|os\.unlink|os\.rename)\b|\bopen\s*\([^)]*,\s*(mode\s*=\s*)?['"][rbt]*[wax+]/;

/** Redirections that write nowhere a file can change: fd duplication and the null device. */
const HARMLESS_REDIRECTS =
  /(\d*>&\s*-?\d+)|(&>>?\s*\/dev\/null\b)|(\d*>>?\s*\/dev\/(null|stdout|stderr|tty)\b)/g;

/** Replaces the contents of quoted strings, so `grep ">" f` is not a redirect. */
function stripQuoted(command: string): string {
  return command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, '""');
}

/** A `>` that is a redirection, not part of `->`, `=>`, `>=` or a comparison in `[[ ]]`. */
function findRedirect(text: string): boolean {
  const cleaned = text.replace(HARMLESS_REDIRECTS, ' ');
  return /(^|[^-=<>])>{1,2}(?![=&])/.test(cleaned);
}

/** Splits on the operators that start a new command. */
function segments(command: string): string[] {
  return command
    .split(/\|\||&&|[;|&\n`]|\$\(|\(|\)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function basename(word: string): string {
  const slash = word.lastIndexOf('/');
  return slash === -1 ? word : word.slice(slash + 1);
}

/** The command word and its arguments, past assignments and prefixes like `sudo`. */
function commandWords(segment: string): string[] {
  const words = segment.split(/\s+/).filter((w) => w.length > 0);
  let i = 0;
  while (i < words.length) {
    const word = words[i] ?? '';
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
      i += 1;
      continue;
    }
    if (PREFIXES.has(basename(word))) {
      i += 1;
      // Skip the prefix's own options, such as `timeout 30` or `nice -n 5`.
      while (i < words.length && /^(-|\d)/.test(words[i] ?? '')) i += 1;
      continue;
    }
    break;
  }
  return words.slice(i);
}

/** Why one command segment writes, or null when it does not appear to. */
function segmentWrite(segment: string, raw: string): string | null {
  const words = commandWords(segment);
  const name = basename(words[0] ?? '');
  const args = words.slice(1);

  if (MUTATING_COMMANDS.has(name)) return name;

  if (name === 'dd' && args.some((a) => a.startsWith('of='))) return 'dd of=';

  if (name === 'sed' && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) {
    return 'sed -i';
  }

  if (name === 'perl' && args.some((a) => /^-[a-zA-Z]*i/.test(a))) return 'perl -i';

  if (name === 'git') {
    // Skip global options such as `-C dir` or `-c key=value` to reach the subcommand.
    let i = 0;
    while (i < args.length && (args[i] ?? '').startsWith('-')) {
      i += ['-C', '-c', '--git-dir', '--work-tree'].includes(args[i] ?? '') ? 2 : 1;
    }
    const sub = args[i] ?? '';
    if (MUTATING_GIT.has(sub)) return `git ${sub}`;
  }

  if (name === 'find') {
    if (args.includes('-delete')) return 'find -delete';
    const exec = args.findIndex((a) => a === '-exec' || a === '-execdir' || a === '-ok');
    if (exec !== -1 && MUTATING_COMMANDS.has(basename(args[exec + 1] ?? ''))) {
      return `find -exec ${basename(args[exec + 1] ?? '')}`;
    }
  }

  const flag = INLINE_INTERPRETERS.get(name.replace(/\d+(\.\d+)*$/, '') || name);
  if (flag !== undefined && args.includes(flag) && WRITING_API.test(raw)) {
    return `${name} ${flag} with a file-writing call`;
  }

  return null;
}

/**
 * Why the command writes files, as a short phrase for the refusal, or null when it does
 * not appear to.
 */
export function bashWriteReason(command: string): string | null {
  const unquoted = stripQuoted(command);

  if (findRedirect(unquoted)) return 'output redirection (>)';

  // A nested shell or eval runs its quoted argument as a command, so the quotes are not
  // data there: check the raw text as well.
  const nested = /\b(ba|z|da|k)?sh\s+-c\b|\beval\b/.test(unquoted);
  if (nested && findRedirect(command)) return 'output redirection (>) inside a nested shell';

  for (const segment of segments(unquoted)) {
    const reason = segmentWrite(segment, command);
    if (reason !== null) return reason;
  }

  if (nested) {
    for (const match of command.matchAll(/'([^']*)'|"((?:[^"\\]|\\.)*)"/g)) {
      const inner = match[1] ?? match[2] ?? '';
      if (inner === command) continue;
      for (const segment of segments(stripQuoted(inner))) {
        const reason = segmentWrite(segment, inner);
        if (reason !== null) return `${reason} inside a nested shell`;
      }
    }
  }

  return null;
}
