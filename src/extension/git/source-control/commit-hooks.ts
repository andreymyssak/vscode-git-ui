import { rmSync } from 'node:fs';
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { GitCli } from '../cli';
import { originalHooks, quote, shellPath } from './hook-files';

const guardedHooks = new Set([
  'pre-commit',
  'prepare-commit-msg',
  'commit-msg',
]);

let hookTemplate: Promise<string> | undefined;
let canLinkHookTemplates = process.platform === 'darwin';

async function createHookTemplate(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'git-ui-hook-template-'));
  const path = join(directory, 'hook');

  try {
    await writeFile(path, sharedHookScript, { mode: 0o500 });
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  process.once('exit', () => {
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {
      // The OS may have already cleaned the temporary directory.
    }
  });

  return path;
}

async function writeGuardedHook(
  directory: string,
  path: string,
  name: string,
): Promise<void> {
  if (canLinkHookTemplates) {
    // macOS takes substantially longer to launch a newly created executable.
    // Reuse the script inode, with each invocation's inputs in its own directory.
    hookTemplate ??= createHookTemplate();
    try {
      await link(await hookTemplate, path);

      return;
    } catch {
      // A temporary volume can forbid hard links. Keep using private copies.
      canLinkHookTemplates = false;
    }
  }

  // Git for Windows can pass native paths to the shell. Private copies can
  // embed the normalized transaction path and hook name directly.
  await writeFile(path, hookScript(quote(shellPath(directory)), quote(name)), {
    mode: 0o755,
  });
}

const stateGuard = [
  'actual_head=$("$git" rev-parse --verify HEAD 2>/dev/null || :)',
  'actual_branch=$("$git" symbolic-ref --quiet HEAD || :)',
  'if [ "$actual_head" != "$expected_head" ] || [ "$actual_branch" != "$expected_branch" ]; then',
  '  printf "%s\\n" "HEAD or its branch changed in a Git hook. The checked-file commit was cancelled." >&2',
  '  exit 1',
  'fi',
];

const guardedHook = [
  ...stateGuard,
  '[ -n "$original" ] || exit 0',
  '"$original" "$@" || exit $?',
  ...stateGuard,
  'ELECTRON_RUN_AS_NODE=1 "$node" "$transaction/check-scope.cjs"',
  'result=$?',
  'if [ "$result" -ne 0 ]; then',
  '  printf "%s\\n" "A Git hook staged unchecked files. The checked-file commit was cancelled; review the hook and selection." >&2',
  '  exit "$result"',
  'fi',
];

const referenceTransactionHook = [
  'capture() {',
  '  while IFS=" " read -r old new ref; do',
  '    if [ "$1" = committed ] && [ "$old" = "$previous_oid" ] && [ "$ref" = "$target_ref" ] && [ ! -f "$record" ]; then',
  '      printf "%s\\n" "$new" > "$record"',
  '    fi',
  '  done',
  '}',
  'if [ -n "$reference_transaction" ]; then',
  '  transaction_input=$(mktemp "$transaction/reference-input.XXXXXX") || exit $?',
  '  trap \'rm -f "$transaction_input"\' EXIT',
  '  cat > "$transaction_input" || exit $?',
  '  capture "$1" < "$transaction_input"',
  '  "$reference_transaction" "$@" < "$transaction_input"',
  'else',
  '  capture "$1"',
  '  exit 0',
  'fi',
];

function hookScript(transaction: string, name: string): string {
  return [
    '#!/bin/sh',
    `transaction=${transaction}`,
    '. "$transaction/target" || exit $?',
    `case ${name} in`,
    '  reference-transaction)',
    ...referenceTransactionHook.map((line) => `    ${line}`),
    '    exit $? ;;',
    '  pre-commit) original=$pre_commit ;;',
    '  prepare-commit-msg) original=$prepare_commit_msg ;;',
    '  commit-msg) original=$commit_msg ;;',
    '  *) exit 1 ;;',
    'esac',
    ...guardedHook,
    '',
  ].join('\n');
}

const sharedHookScript = hookScript('"${0%/*}/.."', '"${0##*/}"');

interface CommitTarget {
  root: string;
  head: string | null;
  branch: string;
  base: string;
  paths: readonly string[];
}

/** Run original hooks, guard their staging, and record the commit before reference hooks can move HEAD. */
export async function withCheckedCommitHooks(
  cli: GitCli,
  id: string,
  target: CommitTarget,
  commit: (hooksPath: string) => Promise<unknown>,
): Promise<string> {
  const configured = (
    await cli.run(id, ['rev-parse', '--git-path', 'hooks'])
  ).trim();
  const originals = await originalHooks(resolve(target.root, configured));
  const directory = await mkdtemp(join(tmpdir(), 'git-ui-commit-hooks-'));
  const hookDirectory = join(directory, 'hooks');
  const record = join(directory, 'created-commit');
  const scopeScript = join(directory, 'check-scope.cjs');
  const createdSha = async () => {
    const sha = (await readFile(record, 'utf8')).trim();

    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha))
      throw new Error('Git returned an invalid created commit identity.');

    return sha;
  };

  try {
    await mkdir(hookDirectory);
    await writeFile(
      join(directory, 'target'),
      Object.entries({
        git: shellPath(cli.executablePath),
        node: shellPath(process.execPath),
        expected_head: target.head ?? '',
        expected_branch: target.branch,
        previous_oid: target.head ?? '0'.repeat(target.base.length),
        target_ref: target.branch || 'HEAD',
        record: shellPath(record),
        pre_commit: originals.get('pre-commit') ?? '',
        prepare_commit_msg: originals.get('prepare-commit-msg') ?? '',
        commit_msg: originals.get('commit-msg') ?? '',
        reference_transaction: originals.get('reference-transaction') ?? '',
      })
        .map(([name, value]) => `${name}=${quote(value)}\n`)
        .join(''),
      { mode: 0o600 },
    );
    // Git pathspec exclusions recurse into directories. Compare NUL-separated
    // changed leaf paths exactly, including both sides of renames.
    if ([...guardedHooks].some((name) => originals.has(name)))
      await writeFile(
        scopeScript,
        [
          "const { execFileSync } = require('node:child_process');",
          `const selected = new Set(${JSON.stringify(target.paths)});`,
          `const changed = execFileSync(${JSON.stringify(cli.executablePath)}, ${JSON.stringify(['diff-index', '--cached', '--name-only', '--no-renames', '--no-ext-diff', '-z', target.base, '--'])}, { maxBuffer: 32 * 1024 * 1024 });`,
          "if (changed.toString('utf8').split('\\0').some(path => path && !selected.has(path))) process.exit(1);",
        ].join('\n'),
      );
    for (const name of new Set([
      ...originals.keys(),
      'commit-msg',
      'reference-transaction',
    ])) {
      const original = originals.get(name);
      const path = join(hookDirectory, name);

      if (name === 'reference-transaction' || guardedHooks.has(name)) {
        await writeGuardedHook(directory, path, name);
      } else if (original) {
        await writeFile(path, `#!/bin/sh\n${quote(original)} "$@"\n`, {
          mode: 0o755,
        });
      }
    }

    try {
      await commit(shellPath(hookDirectory));
    } catch (error) {
      const sha = await createdSha().catch(() => null);

      if (sha)
        throw new Error(
          `Commit ${sha} was created, but Git reported a later failure. Review Source Control; do not repeat the commit.`,
          { cause: error },
        );
      throw error;
    }

    try {
      return await createdSha();
    } catch (error) {
      throw new Error(
        'Git finished committing, but its created commit identity could not be verified. Review Source Control; do not repeat the commit.',
        { cause: error },
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
