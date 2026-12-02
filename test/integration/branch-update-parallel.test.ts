import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';

import { expect, test } from 'vitest';

import { createOperations } from '../../src/extension/git/operations';
import { deferred } from '../fixtures/deferred';
import { createSquashFixture } from '../fixtures/squash-repository';

async function updateRepository() {
  const fixture = await createSquashFixture();
  const { runGit, access, a, b, c } = fixture;
  const repo = access.repository('fixture');
  const remote = join(fixture.directory, 'remote.git');
  const divergent = (
    await runGit(['commit-tree', `${a}^{tree}`, '-p', a, '-m', 'Divergent'])
  ).trim();

  await runGit(['init', '--bare', remote]);
  await runGit([
    'push',
    remote,
    `${divergent}:refs/heads/alpha`,
    `${c}:refs/heads/beta`,
  ]);
  await runGit(['remote', 'add', 'origin', remote]);
  await runGit(['fetch', 'origin']);
  await runGit(['branch', '--track', 'alpha', 'origin/alpha']);
  await runGit(['update-ref', 'refs/heads/alpha', b]);
  await runGit(['branch', '--track', 'beta', 'origin/beta']);
  await runGit(['update-ref', 'refs/heads/beta', a]);
  await runGit(['branch', 'feed', c]);
  await runGit(['branch', '--set-upstream-to=feed', 'beta']);
  repo.getCommit = async (ref) => ({
    hash: (await runGit(['rev-parse', '--verify', ref])).trim(),
    message: '',
    parents: [],
  });
  repo.fetch = async ({ remote, ref } = {}) => {
    if (!remote || !ref) throw new Error('Expected a targeted fetch.');
    await runGit(['fetch', remote, ref]);
  };

  repo.status = async () => {};

  return { ...fixture, repo };
}

const update = (
  branch: string,
  expectedSha: string,
  expectedUpstream: string,
) =>
  ({
    kind: 'update-branch',
    refId: `refs/heads/${branch}`,
    expectedSha,
    expectedUpstream,
  }) as const;

test.each(['native fetch', 'divergence dialog'] as const)(
  'a local-upstream branch update finishes during another branch’s %s',
  async (heldStep) => {
    const f = await updateRepository();
    const entered = deferred<void>();
    const hold = deferred<void>();
    const fetch = f.repo.fetch;
    let first: Promise<unknown> | undefined;
    let second: Promise<unknown> | undefined;

    try {
      f.repo.fetch = async (options) => {
        if (heldStep === 'native fetch') {
          entered.resolve();
          await hold.promise;
        }

        await fetch(options);
      };

      const operate = createOperations(f.access, f.cli, {
        remoteCheckout: async () => null,
        updateDiverged: async () => {
          if (heldStep === 'divergence dialog') {
            entered.resolve();
            await hold.promise;
          }

          return null;
        },
      });

      first = operate(
        'fixture',
        update('alpha', f.b, 'refs/remotes/origin/alpha'),
      );
      const observed = await Promise.race([
        entered.promise.then(() => true),
        first.then(() => false),
      ]);

      expect(observed).toBe(true);
      second = operate('fixture', update('beta', f.a, 'refs/heads/feed'));
      expect(
        await Promise.race([second, delay(1500, 'blocked')]),
      ).toMatchObject({ kind: 'success' });
      expect((await f.runGit(['rev-parse', 'beta', 'HEAD'])).trim()).toBe(
        `${f.c}\n${f.c}`,
      );
    } finally {
      hold.resolve();
      await Promise.allSettled([first, second]);
      await f.dispose();
    }
  },
);

test('two branches share their native upstream fetch and can fast-forward with a changed HEAD', async () => {
  const f = await updateRepository();
  const fetchEntered = deferred<void>();
  const finishFetch = deferred<void>();
  const betaValidated = deferred<void>();
  const finishBeta = deferred<void>();
  const branch = new AsyncLocalStorage<string>();
  const upstream = 'refs/remotes/origin/beta';
  const fetch = f.repo.fetch;
  const run = f.cli.run.bind(f.cli);
  let betaHeadReads = 0;
  let fetches = 0;
  let main: Promise<unknown> | undefined;
  let beta: Promise<unknown> | undefined;

  try {
    await f.runGit(['reset', '--hard', f.b]);
    await f.runGit(['branch', '--set-upstream-to=origin/beta', 'main']);
    await f.runGit(['branch', '--set-upstream-to=origin/beta', 'beta']);
    f.repo.fetch = async (options) => {
      fetches++;
      fetchEntered.resolve();
      await finishFetch.promise;
      await fetch(options);
    };

    f.cli.run = async (id, args, ...options) => {
      const betaRead = branch.getStore() === 'beta';

      if (betaRead && args[0] === 'rev-list') await finishBeta.promise;
      const result = await run(id, args, ...options);

      if (betaRead && args.at(-1) === 'HEAD^{commit}' && ++betaHeadReads === 3)
        betaValidated.resolve();

      return result;
    };

    const operate = createOperations(f.access, f.cli, {
      remoteCheckout: async () => null,
      updateDiverged: async () => null,
    });

    main = branch.run('main', () =>
      operate('fixture', update('main', f.b, upstream)),
    );
    expect(
      await Promise.race([
        fetchEntered.promise.then(() => true),
        main.then(() => false),
      ]),
    ).toBe(true);
    beta = branch.run('beta', () =>
      operate('fixture', update('beta', f.a, upstream)),
    );
    expect(
      await Promise.race([
        betaValidated.promise.then(() => true),
        beta.then(() => false),
        delay(1500, false),
      ]),
    ).toBe(true);
    await setImmediate();
    finishFetch.resolve();
    expect(await main).toMatchObject({ kind: 'success' });
    finishBeta.resolve();
    expect(await beta).toMatchObject({ kind: 'success' });
    expect(fetches).toBe(1);
    expect((await f.runGit(['rev-parse', 'beta', 'HEAD'])).trim()).toBe(
      `${f.c}\n${f.c}`,
    );
  } finally {
    finishFetch.resolve();
    finishBeta.resolve();
    await Promise.allSettled([main, beta]);
    await f.dispose();
  }
});

test.each(['fetch.pruneTags', 'remote.origin.pruneTags'] as const)(
  'a fetch that can prune tags (%s) shares the repository write lock',
  async (key) => {
    const f = await updateRepository();
    const entered = deferred<void>();
    const release = deferred<void>();
    const fetch = f.repo.fetch;
    let first: Promise<unknown> | undefined;
    let second: Promise<unknown> | undefined;

    try {
      await f.runGit(['config', key, 'true']);
      f.repo.fetch = async (options) => {
        entered.resolve();
        await release.promise;
        await fetch(options);
      };

      const operate = createOperations(f.access, f.cli, {
        remoteCheckout: async () => null,
        updateDiverged: async () => null,
      });

      first = operate(
        'fixture',
        update('alpha', f.b, 'refs/remotes/origin/alpha'),
      );
      expect(
        await Promise.race([
          entered.promise.then(() => true),
          first.then(() => false),
        ]),
      ).toBe(true);
      second = operate('fixture', update('beta', f.a, 'refs/heads/feed'));
      expect(await Promise.race([second, delay(500, 'waiting')])).toBe(
        'waiting',
      );
      release.resolve();
      expect(await second).toMatchObject({ kind: 'success' });
    } finally {
      release.resolve();
      await Promise.allSettled([first, second]);
      await f.dispose();
    }
  },
);
