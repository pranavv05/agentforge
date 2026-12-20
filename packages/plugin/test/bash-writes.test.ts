import { describe, expect, it } from 'vitest';
import { bashWriteReason } from '../src/bash-writes.ts';

/**
 * The Bash write classifier.
 *
 * Unit-tested here because the cases are many and a subprocess per case would be slow;
 * `hook.test.ts` proves the classifier is wired into the real hook process.
 *
 * Two lists, both load-bearing. Commands that write must be caught, or Bash is a side
 * door around the edit gate. Commands that only read must pass, or the agent cannot
 * look at the code or run the tests before approval, which is when it most needs to.
 */

describe('commands that write files are caught', () => {
  it.each([
    // Redirection
    ['echo x > src/a.ts', 'redirection'],
    ['echo x >> src/a.ts', 'redirection'],
    ['cat > src/a.ts <<EOF', 'redirection'],
    ['npm test > out.log 2>&1', 'redirection'],
    ['echo x 1> file', 'redirection'],
    // In-place editors
    ['sed -i "s/a/b/" src/a.ts', 'sed -i'],
    ["sed -i.bak 's/a/b/' src/a.ts", 'sed -i'],
    ['sed -Ei "s/a/b/" src/a.ts', 'sed -i'],
    ['sed --in-place "s/a/b/" src/a.ts', 'sed -i'],
    ["perl -pi -e 's/a/b/' src/a.ts", 'perl -i'],
    // Coreutils
    ['rm src/a.ts', 'rm'],
    ['rm -rf src', 'rm'],
    ['mv a.ts b.ts', 'mv'],
    ['cp a.ts b.ts', 'cp'],
    ['touch new.ts', 'touch'],
    ['mkdir -p src/new', 'mkdir'],
    ['truncate -s 0 src/a.ts', 'truncate'],
    ['printf x | tee src/a.ts', 'tee'],
    ['dd if=/dev/zero of=src/a.ts count=1', 'dd of='],
    ['/bin/rm src/a.ts', 'rm'],
    ['sudo rm src/a.ts', 'rm'],
    ['FOO=1 rm src/a.ts', 'rm'],
    ['ls | xargs rm', 'rm'],
    ['cd src && rm a.ts', 'rm'],
    ['true; mv a b', 'mv'],
    ['echo $(rm a.ts)', 'rm'],
    // find
    ['find . -name "*.ts" -delete', 'find -delete'],
    ['find . -name "*.ts" -exec rm {} +', 'find -exec rm'],
    // git
    ['git checkout -- .', 'git checkout'],
    ['git restore src/a.ts', 'git restore'],
    ['git reset --hard', 'git reset'],
    ['git apply fix.patch', 'git apply'],
    ['git stash', 'git stash'],
    ['git clean -fd', 'git clean'],
    ['git -C repo checkout main', 'git checkout'],
    ['git commit -am "wip"', 'git commit'],
    ['patch -p1 < fix.patch', 'patch'],
    // Interpreter one-liners that call a writing API
    ["node -e \"require('fs').writeFileSync('a.ts', 'x')\"", 'node -e'],
    ["python3 -c \"open('a.ts', 'w').write('x')\"", 'python3 -c'],
    // Nested shells: the quotes are a command, not data
    ['bash -c "echo x > src/a.ts"', 'nested shell'],
    ['sh -c "rm src/a.ts"', 'rm'],
  ])('%s', (command, expected) => {
    const reason = bashWriteReason(command);
    expect(reason, command).not.toBeNull();
    expect(reason).toContain(expected);
  });
});

describe('commands that only read are allowed', () => {
  it.each([
    'ls -la',
    'cat src/a.ts',
    'grep -rn "x > y" src',
    "grep -n '>' src/a.ts",
    'rg "=>" src',
    'npm test',
    'npm test 2>&1 | tail -20',
    'npx vitest run > /dev/null',
    'node --version 2>/dev/null',
    'ls &> /dev/null',
    'git status',
    'git diff HEAD~1',
    'git log --oneline -5',
    'git show HEAD:src/a.ts',
    'git -C repo status',
    'sed -n "1,20p" src/a.ts',
    'head -n 50 src/a.ts',
    'find . -name "*.ts"',
    'node -e "console.log(1 + 1)"',
    'python3 -c "print(open(\'a.ts\').read())"',
    'wc -l src/*.ts',
    'echo "done"',
    'jq ".scripts" package.json',
  ])('%s', (command) => {
    expect(bashWriteReason(command), command).toBeNull();
  });
});
