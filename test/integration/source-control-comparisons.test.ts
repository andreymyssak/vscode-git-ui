import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { assert, expect, onTestFinished, test, vi } from 'vitest';
import { Uri } from 'vscode';

import type { GitApiAccess } from '../../src/extension/git/api';
import { workingChangeUris } from '../../src/extension/git/source-control/comparisons';
import { readWorkingChanges } from '../../src/extension/git/source-control/working-changes';
import { EMPTY_DOCUMENT_SCHEME } from '../../src/shared/extension-identity';
import { createSquashFixture } from '../fixtures/squash-repository';

vi.mock('vscode', () => ({
  Uri: {
    from: (uri: { scheme: string; path: string }) => uri,
    joinPath: (base: { fsPath: string }, ...paths: string[]) => {
      const path = join(base.fsPath, ...paths);

      return { fsPath: path, path, scheme: 'file' };
    },
  },
}));

async function fixture() {
  const f = await createSquashFixture();

  onTestFinished(f.dispose);

  const access: GitApiAccess = {
    ...f.access,
    api: {
      ...f.access.api,
      toGitUri: (uri, ref) =>
        Uri.from({ scheme: 'git', path: uri.path, query: ref }),
    },
    repository(id) {
      const repository = f.access.repository(id);

      return {
        ...repository,
        state: {
          ...repository.state,
          HEAD: { type: 0, commit: f.c },
        },
      };
    },
  };

  return { ...f, access };
}

test('working preview still reads its original side from the live index', async () => {
  const f = await fixture();

  await writeFile(join(f.root, 'sample.txt'), 'updated\n');
  const [file] = await readWorkingChanges(f.cli, 'fixture', {
    captureHead: true,
  });
  const comparisonReads = vi.spyOn(f.cli, 'run');

  assert.ok(file);
  const uris = await workingChangeUris(f.access, f.cli, 'fixture', file);

  expect(uris.original).toMatchObject({ scheme: 'git', query: '' });
  expect(uris.modified).toMatchObject({ scheme: 'file' });
  expect(comparisonReads.mock.calls.map(([, args]) => args[0])).toEqual([
    'ls-files',
  ]);
});

test('staged preview reuses HEAD absence but reads live staged presence', async () => {
  const f = await fixture();
  const path = 'staged additions.txt';

  await writeFile(join(f.root, path), 'added\n');
  await f.runGit(['add', '--', path]);
  const [file] = await readWorkingChanges(f.cli, 'fixture', {
    captureHead: true,
  });
  const comparisonReads = vi.spyOn(f.cli, 'run');

  assert.ok(file);
  const uris = await workingChangeUris(f.access, f.cli, 'fixture', file, true);

  expect(uris.original).toMatchObject({ scheme: EMPTY_DOCUMENT_SCHEME });
  expect(uris.modified).toMatchObject({ scheme: 'git', query: '' });
  expect(comparisonReads.mock.calls.map(([, args]) => args[0])).toEqual([
    'ls-files',
  ]);

  await f.runGit(['reset', 'HEAD', '--', path]);
  const afterReset = await workingChangeUris(
    f.access,
    f.cli,
    'fixture',
    file,
    true,
  );

  expect(afterReset.modified).toMatchObject({ scheme: EMPTY_DOCUMENT_SCHEME });
});

test('a stale HEAD comparison checks the actual historical path', async () => {
  const f = await fixture();

  await f.runGit(['rm', 'sample.txt']);
  await f.runGit(['commit', '-m', 'Remove sample']);
  await writeFile(join(f.root, 'sample.txt'), 'new file\n');
  await f.runGit(['add', '--', 'sample.txt']);
  const [file] = await readWorkingChanges(f.cli, 'fixture', {
    captureHead: true,
  });
  const comparisonReads = vi.spyOn(f.cli, 'run');

  assert.ok(file);
  const uris = await workingChangeUris(f.access, f.cli, 'fixture', file, true);

  expect(uris.original).toMatchObject({ scheme: 'git', query: f.c });
  expect(comparisonReads.mock.calls.map(([, args]) => args[0]).sort()).toEqual([
    'ls-files',
    'ls-tree',
  ]);
});

test('renamed and untracked paths with spaces retain their status and diff sides', async () => {
  const f = await fixture();
  const renamed = ' leading space.txt';
  const untracked = 'untracked file.txt';

  await f.runGit(['mv', '--', 'sample.txt', renamed]);
  await writeFile(join(f.root, untracked), 'untracked\n');
  const rows = await readWorkingChanges(f.cli, 'fixture', {
    captureHead: true,
  });
  const file = rows.find(({ path }) => path === renamed);

  expect(rows).toContainEqual({
    path: untracked,
    originalPath: untracked,
    status: '??',
    working: true,
    staged: false,
    untracked: true,
  });
  assert.ok(file);
  expect(file.status).toBe('R ');

  const uris = await workingChangeUris(f.access, f.cli, 'fixture', file, true);

  expect(uris.original).toMatchObject({
    path: join(f.root, 'sample.txt'),
    query: f.c,
  });
  expect(uris.modified).toMatchObject({
    path: join(f.root, renamed),
    query: '',
  });
});
