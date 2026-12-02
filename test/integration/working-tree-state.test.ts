import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { GitCli } from '../../src/extension/git/cli';
import { requireNoGitOperation } from '../../src/extension/git/working-tree-state';
import {
  createSquashFixture,
  squashAccess,
} from '../fixtures/squash-repository';

test('checks all operation markers with one Git invocation', async (t) => {
  const fixture = await createSquashFixture();

  t.onTestFinished(fixture.dispose);
  const commands: (readonly string[])[] = [];

  await requireNoGitOperation(
    {
      run: (id, args) => {
        commands.push(args);

        return fixture.cli.run(id, args);
      },
    },
    'fixture',
    'updating',
  );
  expect(commands).toHaveLength(1);
});

test('finds operation markers in the linked worktree private Git directory', async (t) => {
  const fixture = await createSquashFixture();

  t.onTestFinished(fixture.dispose);
  const name = process.platform === 'win32' ? 'separate git' : 'separate\ngit';
  const directory = join(fixture.directory, name);
  const main = join(fixture.directory, 'main');
  const worktree = join(fixture.directory, 'linked worktree');

  await fixture.runGit([
    'clone',
    '--separate-git-dir',
    directory,
    fixture.root,
    main,
  ]);
  await fixture.runGit(['worktree', 'add', '--detach', worktree], main);
  const marker = await fixture.runGit(
    ['rev-parse', '--path-format=absolute', '--git-path', 'BISECT_LOG'],
    worktree,
  );

  const path = marker.replace(/\r?\n$/, '');

  expect(path).toContain(name);
  await writeFile(path, 'bisect in progress\n');
  await expect(
    requireNoGitOperation(
      new GitCli(squashAccess(worktree)),
      'fixture',
      'updating',
    ),
  ).rejects.toThrow(/operation \(bisect\)/);
  await expect(
    requireNoGitOperation(
      new GitCli(squashAccess(main)),
      'fixture',
      'updating',
    ),
  ).resolves.toBeUndefined();
});
