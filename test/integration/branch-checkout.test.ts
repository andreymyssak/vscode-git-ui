import { expect, test } from 'vitest';

import type { GitRef } from '../../src/extension/git/api';
import { createOperations } from '../../src/extension/git/operations';
import type { SquashFixture } from '../fixtures/squash-repository';
import { createSquashFixture } from '../fixtures/squash-repository';

function checkoutFixture(fixture: SquashFixture) {
  const repo = fixture.access.repository('fixture');
  const patterns: Parameters<typeof repo.getRefs>[0]['pattern'][] = [];
  let statusRefreshes = 0;

  repo.checkout = async (name) => {
    await fixture.runGit(['checkout', name]);
  };

  repo.status = async () => {
    statusRefreshes++;
  };

  repo.getRefs = async ({ pattern }) => {
    patterns.push(pattern);
    const output = await fixture.runGit([
      'for-each-ref',
      '--format=%(refname)%00%(objectname)',
      ...[pattern ?? []].flat(),
    ]);

    return output.split('\n').flatMap((line): GitRef[] => {
      const [ref, commit] = line.split('\0');

      if (!ref || !commit) return [];
      if (ref.startsWith('refs/heads/'))
        return [{ type: 0, name: ref.slice('refs/heads/'.length), commit }];
      if (ref.startsWith('refs/remotes/'))
        return [{ type: 1, name: ref.slice('refs/remotes/'.length), commit }];

      return [];
    });
  };

  return { repo, patterns, statusRefreshes: () => statusRefreshes };
}

test('native checkout reads only its requested branch and validates it before writing', async (t) => {
  const fixture = await createSquashFixture();

  t.onTestFinished(fixture.dispose);
  const { patterns, statusRefreshes } = checkoutFixture(fixture);
  const run = createOperations(fixture.access, fixture.cli, {
    updateDiverged: async () => null,
    remoteCheckout: async () => null,
  });
  const refId = 'refs/heads/retained-branch';

  await expect(
    run('fixture', { kind: 'checkout', refId, expectedSha: fixture.a }),
  ).resolves.toMatchObject({ kind: 'success', backend: 'api' });
  expect((await fixture.runGit(['symbolic-ref', 'HEAD'])).trim()).toBe(refId);
  expect(patterns).toEqual([refId, refId]);
  expect(statusRefreshes()).toBe(0);
});

test('command-line checkout still refreshes the native repository model', async (t) => {
  const fixture = await createSquashFixture();

  t.onTestFinished(fixture.dispose);
  const { statusRefreshes } = checkoutFixture(fixture);
  const run = createOperations(fixture.access, fixture.cli, {
    updateDiverged: async () => null,
    remoteCheckout: async () => null,
  });
  const refId = 'refs/heads/-topic';

  await fixture.runGit(['update-ref', refId, fixture.a]);
  await expect(
    run('fixture', { kind: 'checkout', refId, expectedSha: fixture.a }),
  ).resolves.toMatchObject({ kind: 'success', backend: 'cli' });
  expect((await fixture.runGit(['symbolic-ref', 'HEAD'])).trim()).toBe(refId);
  expect(statusRefreshes()).toBe(1);
});

test('command-line checkout rejects a branch tip changed at the write boundary', async (t) => {
  const fixture = await createSquashFixture();

  t.onTestFinished(fixture.dispose);
  checkoutFixture(fixture);
  const refId = 'refs/heads/-topic';
  const run = createOperations(
    fixture.access,
    {
      run: (id, args, signal, before) =>
        fixture.cli.run(
          id,
          args,
          signal,
          args[0] === 'switch'
            ? async () => {
                await fixture.runGit(['update-ref', refId, fixture.b]);
                await before?.();
              }
            : before,
        ),
    },
    { updateDiverged: async () => null, remoteCheckout: async () => null },
  );

  await fixture.runGit(['update-ref', refId, fixture.a]);
  await expect(
    run('fixture', { kind: 'checkout', refId, expectedSha: fixture.a }),
  ).resolves.toMatchObject({
    kind: 'error',
    message: expect.stringMatching(/reference changed/),
  });
  expect((await fixture.runGit(['symbolic-ref', 'HEAD'])).trim()).toBe(
    'refs/heads/main',
  );
});

test('remote checkout finds tracking branches without per-branch lookups', async (t) => {
  const fixture = await createSquashFixture();

  t.onTestFinished(fixture.dispose);
  const { repo } = checkoutFixture(fixture);
  const local = 'refs/heads/retained-branch';
  const remote = 'refs/remotes/origin/topic';
  let branchLookups = 0;

  await fixture.runGit(['remote', 'add', 'origin', fixture.root]);
  await fixture.runGit(['update-ref', remote, fixture.c]);
  await fixture.runGit([
    'branch',
    '--set-upstream-to=origin/topic',
    'retained-branch',
  ]);
  repo.getBranch = async (ref) => {
    branchLookups++;

    return {
      type: 0,
      ...(ref === local
        ? { upstream: { remote: 'origin', name: 'topic' } }
        : {}),
    };
  };

  const run = createOperations(fixture.access, fixture.cli, {
    updateDiverged: async () => null,
    remoteCheckout: async (_ref, locals) => {
      expect(locals.map((branch) => branch.id)).toEqual([local]);

      return { kind: 'existing', refId: local, expectedSha: fixture.a };
    },
  });

  await expect(
    run('fixture', { kind: 'checkout', refId: remote, expectedSha: fixture.c }),
  ).resolves.toMatchObject({ kind: 'success', backend: 'api' });
  expect((await fixture.runGit(['symbolic-ref', 'HEAD'])).trim()).toBe(local);
  expect(branchLookups).toBe(0);
});
