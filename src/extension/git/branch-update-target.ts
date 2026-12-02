import { lstat, readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

import type { GitAction } from '../../shared/model';
import { hasErrorCode } from '../../shared/validation';
import type { GitCli } from './cli';
import { pathKey, sameRoot } from './paths';
import {
  requireCleanWorkingTree,
  requireNoGitOperation,
} from './working-tree-state';

export type BranchUpdate = Extract<GitAction, { kind: 'update-branch' }>;
export interface UpdateCheckout {
  ref: string | null;
  sha: string;
}

type Cli = Pick<GitCli, 'run'>;

async function readWorktreeState(path: string): Promise<string | null> {
  try {
    return (await readFile(path, 'utf8')).trim();
  } catch (error) {
    // Only an absent operation-state file means there is no operation.
    if (hasErrorCode(error, 'ENOENT')) return null;
    throw error;
  }
}

function uncheckableWorktree(path: string, cause: unknown) {
  return new Error(
    `Cannot check worktree "${path}". Its Git metadata may be missing, invalid, or inaccessible. Update stopped because the selected branch could be in use there. Check or repair this worktree in Git, then refresh and try again.`,
    { cause },
  );
}

async function registeredWorktreeDirectories(cli: Cli, id: string) {
  // A missing worktree may have moved. Its shared administrative directory
  // can still hold the state for a rebase or bisect.
  const common = (
    await cli.run(id, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ])
  ).replace(/\r?\n$/, '');

  if (!isAbsolute(common))
    throw new Error('Git did not report an absolute common directory.');

  const registrations = join(common, 'worktrees');
  const directories = new Map<string, string | null>();

  for (const entry of await readdir(registrations, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = join(registrations, entry.name);
    const marker = await readWorktreeState(join(directory, 'gitdir'));

    if (!marker) continue;
    const backlink = pathKey(resolve(directory, marker));

    directories.set(backlink, directories.has(backlink) ? null : directory);
  }

  return directories;
}

async function missingWorktreeGitDir(
  path: string,
  registrations: () => ReturnType<typeof registeredWorktreeDirectories>,
) {
  try {
    await lstat(path);

    return null;
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) throw error;
  }

  const directory = (await registrations()).get(pathKey(join(path, '.git')));

  if (!directory)
    throw new Error('Git metadata for the worktree could not be located.');

  return directory;
}

async function worktreeOperationOwner({
  cli,
  id,
  path,
  gitDirectory,
  state,
  signal,
}: {
  cli: Cli;
  id: string;
  path: string;
  gitDirectory: string | null;
  state: string;
  signal: AbortSignal | undefined;
}): Promise<string | null> {
  try {
    const statePath = gitDirectory
      ? join(gitDirectory, state)
      : (
          await cli.run(id, [
            '-C',
            path,
            'rev-parse',
            '--path-format=absolute',
            '--git-path',
            state,
          ])
        ).replace(/\r?\n$/, '');

    return await readWorktreeState(statePath);
  } catch (error) {
    signal?.throwIfAborted();
    throw uncheckableWorktree(path, error);
  }
}

export async function updateCheckout(
  cli: Cli,
  id: string,
): Promise<UpdateCheckout> {
  let ref: string | null;

  try {
    ref = (await cli.run(id, ['symbolic-ref', '--quiet', 'HEAD'])).trim();
  } catch (error) {
    if (!hasErrorCode(error, 1)) throw error;
    ref = null;
  }

  const sha = (
    await cli.run(id, ['rev-parse', '--verify', 'HEAD^{commit}'])
  ).trim();

  if (
    (ref && !ref.startsWith('refs/heads/')) ||
    !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(sha)
  )
    throw new Error(
      'The current checkout could not be verified. Refresh before updating.',
    );

  return { ref, sha };
}

export async function validateUpdateTarget(
  cli: Cli,
  id: string,
  root: string,
  action: BranchUpdate,
  checkout: UpdateCheckout | null,
  expectedTip = action.expectedSha,
  signal?: AbortSignal,
  requireClean = true,
): Promise<{ remote: string; remoteRef: string }> {
  signal?.throwIfAborted();
  if (!action.refId.startsWith('refs/heads/'))
    throw new Error('Update requires a local branch.');
  if (checkout) {
    const current = await updateCheckout(cli, id);

    if (current.ref !== checkout.ref || current.sha !== checkout.sha)
      throw new Error(
        'The checked-out branch or HEAD changed. Refresh before updating.',
      );
  }

  const output = await cli.run(id, [
    'for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(symref)',
    action.refId,
  ]);
  const row = output
    .split('\n')
    .map((line) => line.split('\0'))
    .find((fields) => fields[0] === action.refId);
  const [, sha, upstream, remote, remoteRef, symbolic] = row ?? [];

  if (symbolic)
    throw new Error(
      'Update requires a direct local branch, not a symbolic reference.',
    );

  if (
    sha !== expectedTip ||
    upstream !== action.expectedUpstream ||
    !remote ||
    !remoteRef
  )
    throw new Error(
      'The branch tip or tracked upstream changed. Refresh before updating.',
    );
  if (requireClean)
    await requireCleanWorkingTree(
      cli,
      id,
      checkout?.ref === action.refId
        ? 'Commit or stash local changes before updating.'
        : `Commit or stash local changes before checking out "${action.refId.slice('refs/heads/'.length)}".`,
    );
  await requireNoGitOperation(cli, id, 'updating');

  const worktrees = await cli.run(id, [
    'worktree',
    'list',
    '--porcelain',
    '-z',
  ]);
  let registrations:
    ReturnType<typeof registeredWorktreeDirectories> | undefined;
  const readRegistrations = () =>
    (registrations ??= registeredWorktreeDirectories(cli, id));

  for (const record of worktrees.split('\0\0')) {
    const fields = record.split('\0');
    const path = fields
      .find((field) => field.startsWith('worktree '))
      ?.slice(9);

    if (!path || sameRoot(path, root)) continue;
    if (fields.includes(`branch ${action.refId}`))
      throw new Error(
        'The selected branch is in another worktree. Update it from that worktree.',
      );
    // A rebase detaches HEAD, so porcelain no longer names its occupied branch.
    if (!fields.includes('detached')) continue;
    let gitDirectory: string | null = null;

    if (
      fields.some(
        (field) => field === 'prunable' || field.startsWith('prunable '),
      ) &&
      !fields.some((field) => field === 'locked' || field.startsWith('locked '))
    ) {
      try {
        gitDirectory = await missingWorktreeGitDir(path, readRegistrations);
      } catch (error) {
        signal?.throwIfAborted();
        throw uncheckableWorktree(path, error);
      }
    }

    for (const state of [
      'rebase-merge/head-name',
      'rebase-apply/head-name',
      'BISECT_START',
      ...(gitDirectory ? ['rebase-merge/update-refs'] : []),
    ]) {
      const owner = await worktreeOperationOwner({
        cli,
        id,
        path,
        gitDirectory,
        state,
        signal,
      });

      if (
        state === 'BISECT_START' &&
        (owner === action.refId ||
          owner === action.refId.slice('refs/heads/'.length))
      )
        throw new Error(
          'The selected branch is being bisected in another worktree. Finish that operation first.',
        );
      if (
        owner === action.refId ||
        (state === 'rebase-merge/update-refs' &&
          owner?.split(/\r?\n/).includes(action.refId))
      )
        throw new Error(
          'The selected branch is being rebased in another worktree. Finish that operation first.',
        );
    }
  }

  const final = await updateCheckout(cli, id);

  if (
    checkout
      ? final.ref !== checkout.ref || final.sha !== checkout.sha
      : final.ref === action.refId
  )
    throw new Error(
      'The checked-out branch or HEAD changed during validation.',
    );
  signal?.throwIfAborted();

  return { remote, remoteRef };
}
