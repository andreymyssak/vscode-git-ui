import { readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test, type TestContext } from 'vitest';

import { updateBranch } from '../../src/extension/git/branch-update';
import { createSquashFixture } from '../fixtures/squash-repository';

async function worktreeUpdateFixture(context: TestContext) {
  const f = await createSquashFixture();

  context.onTestFinished(() => f.dispose());
  await f.runGit(['branch', 'topic', f.b]);
  await f.runGit(['branch', '--set-upstream-to=main', 'topic']);
  const repo = {
    ...f.access.repository('fixture'),
    getCommit: async (ref: string) => ({
      hash: (await f.runGit(['rev-parse', ref])).trim(),
      message: '',
      parents: [],
    }),
  };

  return {
    ...f,
    path: join(f.directory, 'detached worktree'),
    worktrees: () => f.runGit(['worktree', 'list', '--porcelain', '-z']),
    update: () =>
      updateBranch(
        repo,
        f.cli,
        'fixture',
        {
          kind: 'update-branch',
          refId: 'refs/heads/topic',
          expectedSha: f.b,
          expectedUpstream: 'refs/heads/main',
        },
        {},
      ),
  };
}

test('Update skips a prunable detached worktree whose directory was removed', async (t) => {
  const f = await worktreeUpdateFixture(t);

  await f.runGit(['worktree', 'add', '--detach', f.path, f.a]);
  await rm(f.path, { recursive: true });
  const registration = await f.worktrees();

  expect(registration).toMatch(/\0detached\0prunable /);
  await expect(f.update()).resolves.toMatchObject({ backend: 'cli' });
  expect((await f.runGit(['rev-parse', 'topic'])).trim()).toBe(f.c);
  expect((await f.runGit(['symbolic-ref', 'HEAD'])).trim()).toBe(
    'refs/heads/main',
  );
  expect(await f.worktrees()).toBe(registration);
});

test('Update refuses a branch being rebased in a moved worktree', async (t) => {
  const f = await worktreeUpdateFixture(t);

  await f.runGit(['worktree', 'add', f.path, 'topic']);
  await expect(
    f.runGit(['rebase', '--onto', f.c, f.initial], f.path),
  ).rejects.toMatchObject({ code: 1 });
  const rebaseOwner = (
    await f.runGit(
      [
        'rev-parse',
        '--path-format=absolute',
        '--git-path',
        'rebase-merge/head-name',
      ],
      f.path,
    )
  ).trim();

  await rename(f.path, join(f.directory, 'moved worktree'));
  const registration = await f.worktrees();
  const before = await f.state();

  expect(registration).toMatch(/\0detached\0prunable /);
  await expect(f.update()).rejects.toThrow(
    /being rebased in another worktree/i,
  );
  expect(await f.state()).toEqual(before);
  expect(await f.worktrees()).toBe(registration);
  expect((await readFile(rebaseOwner, 'utf8')).trim()).toBe('refs/heads/topic');
});

test('Update cannot skip a missing locked worktree', async (t) => {
  const f = await worktreeUpdateFixture(t);

  await f.runGit(['worktree', 'add', '--detach', '--lock', f.path, f.a]);
  await rm(f.path, { recursive: true });
  const registration = await f.worktrees();
  const before = await f.state();

  expect(registration).toMatch(/\0detached\0locked(?:\0| )/);
  await expect(f.update()).rejects.toThrow(/Cannot check worktree/);
  expect(await f.state()).toEqual(before);
  expect(await f.worktrees()).toBe(registration);
});

test('Update cannot skip an existing worktree with a missing Git link', async (t) => {
  const f = await worktreeUpdateFixture(t);

  await f.runGit(['worktree', 'add', '--detach', f.path, f.a]);
  await rm(join(f.path, '.git'));
  const registration = await f.worktrees();
  const before = await f.state();

  expect(registration).toMatch(/\0detached\0prunable /);
  await expect(f.update()).rejects.toThrow(/Cannot check worktree/);
  expect(await f.state()).toEqual(before);
  expect(await f.worktrees()).toBe(registration);
});
