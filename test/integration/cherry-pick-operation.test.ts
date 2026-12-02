import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, onTestFinished, test, vi } from 'vitest';

import { createOperations } from '../../src/extension/git/operations';
import { createSquashFixture } from '../fixtures/squash-repository';

async function setup(format: 'sha1' | 'sha256' = 'sha1') {
  const f = await createSquashFixture(format);

  onTestFinished(() => f.dispose());
  const repo = f.access.repository('fixture');
  let commitReads = 0;

  repo.getCommit = async (ref) => {
    if (ref !== 'HEAD') commitReads++;
    const [hash, ...parents] = (
      await f.runGit(['rev-list', '--parents', '-n', '1', ref])
    )
      .trim()
      .split(' ');

    if (!hash) throw new Error('The fixture commit is unavailable.');

    return { hash, parents, message: 'Fixture commit' };
  };

  repo.status = async () => {};

  const run = f.cli.run.bind(f.cli);

  f.cli.run = (id, args, signal, before, editors) => {
    if (args[0] === 'rev-list' && args.includes('--parents')) commitReads++;

    return run(id, args, signal, before, editors);
  };

  const operate = createOperations(f.access, f.cli, {
    updateDiverged: async () => null,
    remoteCheckout: async () => null,
  });

  await f.runGit(['switch', '-c', 'target', f.a]);

  return { ...f, operate, commitReads: () => commitReads };
}

test('single cherry-pick checks the working tree once at the final write boundary', async () => {
  const f = await setup();
  const git = vi.spyOn(f.cli, 'run');
  const result = await f.operate('fixture', {
    kind: 'cherry-pick',
    sha: f.b,
    expectedHeadSha: f.a,
    expectedBranch: 'target',
  });

  expect(result.kind).toBe('success');
  expect(await f.runGit(['show', 'HEAD:sample.txt'])).toBe('B\n');
  expect(
    git.mock.calls
      .map(([, args]) => args[0])
      .filter((command) => command === 'cherry-pick' || command === 'status'),
  ).toEqual(['cherry-pick', 'status']);
});

test.each(['sha1', 'sha256'] as const)(
  'multi-pick reads %s commit metadata together and applies commits in captured order',
  async (format) => {
    const f = await setup(format);
    const result = await f.operate('fixture', {
      kind: 'cherry-pick-commits',
      target: {
        shas: [f.b, f.c],
        expectedHeadSha: f.a,
        expectedBranch: 'target',
      },
    });

    expect(result.kind).toBe('success');
    expect(await f.runGit(['log', '-2', '--format=%s'])).toBe(
      'C ü subject\nB subject\n',
    );
    expect(f.commitReads()).toBe(1);
  },
);

test('multi-pick rejects a merge at a shallow boundary before applying any commit', async () => {
  const f = await setup();
  const tree = (await f.runGit(['rev-parse', `${f.c}^{tree}`])).trim();
  const merge = (
    await f.runGit(['commit-tree', tree, '-p', f.a, '-p', f.c, '-m', 'Merge'])
  ).trim();

  await writeFile(join(f.root, '.git', 'shallow'), `${merge}\n`);
  expect((await f.runGit(['rev-list', '--parents', '-1', merge])).trim()).toBe(
    merge,
  );
  const result = await f.operate('fixture', {
    kind: 'cherry-pick-commits',
    target: {
      shas: [f.b, merge],
      expectedHeadSha: f.a,
      expectedBranch: 'target',
    },
  });

  expect(result).toMatchObject({
    kind: 'error',
    message: expect.stringContaining('requires a mainline choice'),
  });
  expect((await f.runGit(['rev-parse', 'HEAD'])).trim()).toBe(f.a);
});

test('multi-pick cancelled at the final write boundary leaves HEAD unchanged', async () => {
  const f = await setup();
  const cancellation = new AbortController();
  const run = f.cli.run.bind(f.cli);

  f.cli.run = (id, args, signal, before, editors) => {
    if (args[0] === 'cherry-pick') cancellation.abort();

    return run(id, args, signal, before, editors);
  };

  const result = await f.operate(
    'fixture',
    {
      kind: 'cherry-pick-commits',
      target: {
        shas: [f.b, f.c],
        expectedHeadSha: f.a,
        expectedBranch: 'target',
      },
    },
    cancellation.signal,
  );

  expect(result.kind).toBe('cancelled');
  expect((await f.runGit(['rev-parse', 'HEAD'])).trim()).toBe(f.a);
});
