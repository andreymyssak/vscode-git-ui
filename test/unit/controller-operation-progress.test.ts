import { assert, expect, onTestFinished, test } from 'vitest';

import {
  diagnostics,
  installDiagnostics,
} from '../../src/extension/diagnostics';
import type { UserAction } from '../../src/shared/messages';
import type { OperationResult } from '../../src/shared/model';
import { a, fixture, page } from '../fixtures/controller';

function deferred<T>() {
  let resolve: (value: T) => void = () => {};

  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });

  return { promise, resolve };
}

const history = {
  ...page([a]),
  refs: [
    ...page([]).refs,
    { ...page([]).refs[0]!, id: 'refs/heads/topic', name: 'topic' },
  ],
};

test('Log records the write result and lifecycle timings without branch or request text', async (t) => {
  const installed = installDiagnostics(() => {});
  const f = fixture();

  t.onTestFinished(() => {
    installed.dispose();
    f.controller.dispose();
  });
  f.adapter.history = async () => history;
  f.adapter.operate = async () => ({
    kind: 'conflict',
    backend: 'api',
    message: 'private conflict text',
  });
  await f.controller.selectRepository('one');
  await f.controller.handle({
    ...f.request({ kind: 'action', action: { kind: 'fetch-all' } }),
    requestId: 'private request',
  });
  const { text } = diagnostics.snapshot();

  expect(text).not.toMatch(/private conflict text|private request/);
  expect(text).toMatch(
    /fetch-all \(operation\.started\).*queue=\d+ms.*area=log/,
  );
  expect(text).toMatch(
    /fetch-all \(operation\.write-finished\).*conflict.*write=\d+ms.*backend=api.*area=log/,
  );
  expect(text).toMatch(
    /WARN +fetch-all \(operation\.finished\).*conflict.*elapsed=\d+ms.*refresh=\d+ms/,
  );
});

for (const action of [
  { kind: 'delete-branch', refId: 'refs/heads/topic' },
  { kind: 'rename-branch', refId: 'refs/heads/topic' },
  { kind: 'create-branch', refId: 'refs/heads/topic' },
  { kind: 'create-branch-checkout', refId: 'refs/heads/topic' },
  { kind: 'checkout', refId: 'refs/heads/topic' },
  { kind: 'fetch-all' },
  { kind: 'tag-from-commit', sha: a },
] satisfies UserAction[])
  test(`${action.kind} shows progress until its automatic refresh finishes`, async (t) => {
    const f = fixture(true, true, {
      askRenameBranch: async () => 'renamed',
      askBranchName: async () => 'new-branch',
      askTagName: async () => 'v1',
    });
    const write = deferred<OperationResult>();
    const started = deferred<void>();
    const refreshed = deferred<typeof history>();
    const refreshing = deferred<void>();
    let reads = 0;
    let writes = 0;

    f.adapter.history = async () => {
      if (++reads === 1) return history;
      refreshing.resolve();

      return refreshed.promise;
    };

    f.adapter.operate = async () => {
      writes++;
      started.resolve();

      return write.promise;
    };

    await f.controller.selectRepository('one');
    if (action.kind === 'tag-from-commit')
      await f.controller.handle(f.request({ kind: 'select-commit', sha: a }));
    const pending = f.controller.handle(f.request({ kind: 'action', action }));

    t.onTestFinished(async () => {
      write.resolve({ kind: 'success', backend: 'api' });
      refreshed.resolve(history);
      await pending;
      f.controller.dispose();
    });
    await started.promise;
    await f.controller.handle(f.request({ kind: 'action', action }));
    expect(writes).toBe(1);
    expect(f.sent.map((message) => message.body)).toContainEqual({
      kind: 'operation-progress',
      operation: expect.objectContaining({ phase: 'running' }),
    });
    f.fireHistoryEvent();
    write.resolve({ kind: 'success', backend: 'api' });
    await refreshing.promise;
    expect(f.sent.map((message) => message.body)).toContainEqual({
      kind: 'operation-progress',
      operation: expect.objectContaining({ phase: 'refreshing' }),
    });
    expect(f.sent.at(-1)?.body).not.toEqual({
      kind: 'operation-progress',
      operation: null,
    });
    refreshed.resolve(history);
    await pending;
    expect(f.sent.at(-1)?.body).toEqual({
      kind: 'operation-progress',
      operation: null,
    });
    expect(reads).toBe(2);
  });

test('deleted references are published before a slow replacement graph finishes', async (t) => {
  const f = fixture();
  const refreshed = deferred<typeof history>();
  const refreshing = deferred<void>();
  let reads = 0;

  f.adapter.history = async (_id, _input, _signal, onReferences) => {
    if (++reads === 1) return history;
    await onReferences?.(page([]).refs);
    refreshing.resolve();

    return refreshed.promise;
  };

  await f.controller.selectRepository('one');
  const before = f.sent.length;
  const pending = f.controller.handle(
    f.request({
      kind: 'action',
      action: { kind: 'delete-branch', refId: 'refs/heads/topic' },
    }),
  );

  t.onTestFinished(async () => {
    refreshed.resolve({ ...history, refs: page([]).refs });
    await pending;
    f.controller.dispose();
  });
  await refreshing.promise;
  expect(f.sent.slice(before).map((message) => message.body)).toContainEqual({
    kind: 'references',
    references: page([]).refs,
    repository: {
      id: 'one',
      label: 'one',
      rootUri: 'file:///fixture/one',
      branch: 'main',
      headSha: a,
    },
  });
  expect(
    f.sent.slice(before).map((message) => message.body.kind),
  ).not.toContain('history');
});

test('checkout metadata reaches the Log before the replacement graph', async (t) => {
  const f = fixture(true, true, { askBranchName: async () => 'new-branch' });
  const repositories = f.adapter.repositories();
  const refreshed = deferred<typeof history>();
  const refreshing = deferred<void>();
  let checkedOut = false;
  let reads = 0;

  f.adapter.repositories = () =>
    repositories.map((repo) => ({
      ...repo,
      branch: checkedOut && repo.id === 'one' ? 'new-branch' : repo.branch,
    }));
  f.adapter.operate = async () => {
    checkedOut = true;

    return { kind: 'success', backend: 'api' };
  };

  f.adapter.history = async (_id, _input, _signal, onReferences) => {
    if (++reads === 1) return history;
    await onReferences?.([
      { ...history.refs[0]!, id: 'refs/heads/new-branch', name: 'new-branch' },
    ]);
    refreshing.resolve();

    return refreshed.promise;
  };

  await f.controller.selectRepository('one');
  const pending = f.controller.handle(
    f.request({
      kind: 'action',
      action: {
        kind: 'create-branch-checkout',
        refId: 'refs/heads/main',
      },
    }),
  );

  t.onTestFinished(async () => {
    refreshed.resolve(history);
    await pending;
    f.controller.dispose();
  });
  await refreshing.promise;
  expect(f.sent.map((message) => message.body)).toContainEqual({
    kind: 'references',
    references: [
      { ...history.refs[0]!, id: 'refs/heads/new-branch', name: 'new-branch' },
    ],
    repository: { ...repositories[0], branch: 'new-branch' },
  });
});

test.each(['delete-branch', 'delete-branches', 'checkout'] as const)(
  '%s waits for checkout but uses its captured targets before the replacement graph finishes',
  async (kind) => {
    const f = fixture(true, true, { askBranchName: async () => 'new-branch' });
    const started = deferred<void>();
    const checkout = deferred<void>();
    const checkoutGraph = deferred<typeof history>();
    const topic = 'refs/heads/topic';
    const cleanup = 'refs/heads/cleanup';
    const refIds = kind === 'delete-branches' ? [topic, cleanup] : [topic];
    const original = {
      ...history,
      refs: [
        ...history.refs,
        { ...history.refs[0]!, id: cleanup, name: 'cleanup' },
      ],
    };
    const finalHistory = kind === 'checkout' ? original : page([a]);
    const operate = f.adapter.operate;
    let reads = 0;

    f.adapter.operate = async (id, action) => {
      const result = await operate(id, action);

      if (action.kind === 'create-branch-checkout') {
        started.resolve();
        await checkout.promise;
      }

      return result;
    };

    f.adapter.history = async () => {
      if (++reads === 1) return original;
      if (f.writes.length === 1) return checkoutGraph.promise;

      return finalHistory;
    };

    await f.controller.selectRepository('one');
    const creating = f.controller.handle(
      f.request({
        kind: 'action',
        action: { kind: 'create-branch-checkout', refId: 'refs/heads/main' },
      }),
    );

    await started.promise;
    const deleting = f.controller.handle({
      ...f.request({
        kind: 'action',
        action:
          kind === 'delete-branches'
            ? { kind, refIds }
            : { kind, refId: topic },
      }),
      requestId: 'delete',
    });

    onTestFinished(async () => {
      checkout.resolve();
      checkoutGraph.resolve(original);
      await Promise.all([creating, deleting]);
      f.controller.dispose();
    });
    await expect
      .poll(() => f.sent.map(({ body }) => body))
      .toContainEqual({
        kind: 'operation-progress',
        operation: expect.objectContaining({
          queued: [expect.objectContaining({ refIds })],
        }),
      });
    expect(f.writes).toHaveLength(1);

    checkout.resolve();
    await expect
      .poll(() => f.writes[1])
      .toEqual({
        id: 'one',
        action:
          kind === 'delete-branches'
            ? {
                kind,
                branches: refIds.map((refId) => ({ refId, expectedSha: a })),
              }
            : { kind, refId: topic, expectedSha: a },
      });
    await deleting;
    checkoutGraph.resolve(original);
    await creating;
    expect(
      f.sent
        .map(({ body }) => body)
        .filter((body) => body.kind === 'history')
        .at(-1),
    ).toMatchObject({ page: { refs: finalHistory.refs } });
  },
);

test('the requested worktree list is refreshed without waiting for the replacement graph', async (t) => {
  const f = fixture();
  const refreshed = deferred<typeof history>();
  const refreshing = deferred<void>();
  let reads = 0;

  f.adapter.history = async () => {
    if (++reads === 1) return history;
    refreshing.resolve();

    return refreshed.promise;
  };

  await f.controller.selectRepository('one');
  await f.controller.handle(f.request({ kind: 'worktrees' }));
  const before = f.sent.length;
  const pending = f.controller.handle(
    f.request({ kind: 'action', action: { kind: 'fetch-all' } }),
  );

  t.onTestFinished(async () => {
    refreshed.resolve(history);
    await pending;
    f.controller.dispose();
  });
  await refreshing.promise;
  await expect
    .poll(() => f.sent.slice(before).map((message) => message.body.kind))
    .toContain('worktrees');
});

test('a repository event during refresh keeps progress and write ownership through the final graph', async (t) => {
  const f = fixture();
  const first = deferred<typeof history>();
  const final = deferred<typeof history>();
  const started = deferred<void>();
  const restarted = deferred<void>();
  let reads = 0;

  f.adapter.history = async () => {
    if (++reads === 1) return history;
    if (reads === 2) {
      started.resolve();

      return first.promise;
    }

    restarted.resolve();

    return final.promise;
  };

  await f.controller.selectRepository('one');
  const request = f.request({ kind: 'action', action: { kind: 'fetch-all' } });
  const pending = f.controller.handle(request);

  t.onTestFinished(async () => {
    first.resolve(history);
    final.resolve(history);
    await pending;
    f.controller.dispose();
  });
  await started.promise;
  f.fireHistoryEvent();
  first.resolve(history);
  await restarted.promise;
  expect(f.sent.at(-1)?.body).not.toEqual({
    kind: 'operation-progress',
    operation: null,
  });
  expect(f.sent.map((message) => message.body)).not.toContainEqual({
    kind: 'operation-progress',
    operation: null,
  });
  await f.controller.handle(request);
  expect(f.writes).toHaveLength(1);
  final.resolve(history);
  await pending;
  expect(f.sent.at(-1)?.body).toEqual({
    kind: 'operation-progress',
    operation: null,
  });
});

test('Restore waits for deletion refresh and owns progress until its own refresh settles', async (t) => {
  let restore: (() => Promise<void>) | undefined;
  const f = fixture(true, true, {
    reportBranchDeleted: (_name, action) => {
      restore = action;
    },
  });
  const deletion = deferred<typeof history>();
  const restored = deferred<typeof history>();
  const deleting = deferred<void>();
  const restoring = deferred<void>();
  let reads = 0;
  const writes: string[] = [];

  f.adapter.history = async () => {
    if (++reads === 1) return history;
    if (reads === 2) {
      deleting.resolve();

      return deletion.promise;
    }

    restoring.resolve();

    return restored.promise;
  };

  f.adapter.operate = async (_id, action) => {
    writes.push(action.kind);

    return action.kind === 'delete-branch'
      ? {
          kind: 'success',
          backend: 'api',
          branchRestore: { name: 'topic', token: 'deleted-topic' },
        }
      : { kind: 'success', backend: 'api' };
  };

  await f.controller.selectRepository('one');
  const pending = f.controller.handle(
    f.request({
      kind: 'action',
      action: { kind: 'delete-branch', refId: 'refs/heads/topic' },
    }),
  );
  const undos: Promise<void>[] = [];

  t.onTestFinished(async () => {
    deletion.resolve(history);
    restored.resolve(history);
    await Promise.allSettled([pending, ...undos]);
    f.controller.dispose();
  });
  await deleting.promise;
  assert.ok(restore);
  const undo = restore();
  const duplicate = restore();

  undos.push(undo, duplicate);
  expect(writes).toEqual(['delete-branch']);
  deletion.resolve(history);
  await restoring.promise;
  expect(writes).toEqual(['delete-branch', 'restore-branch']);
  expect(f.sent.map((message) => message.body)).toContainEqual({
    kind: 'operation-progress',
    operation: {
      label: 'Restoring topic…',
      refIds: ['refs/heads/topic'],
      phase: 'running',
    },
  });
  expect(f.sent.at(-1)?.body).not.toEqual({
    kind: 'operation-progress',
    operation: null,
  });
  restored.resolve(history);
  await Promise.all([pending, undo, duplicate]);
  expect(f.sent.at(-1)?.body).toEqual({
    kind: 'operation-progress',
    operation: null,
  });
});

test.each(['checkout', 'merge-branch', 'rebase-branch'] as const)(
  '%s prevents a conflicting checkout while browsing the Log stays available',
  async (kind) => {
    const f = fixture(true, true, {
      confirmBranchIntegration: async () => true,
    });
    const write = deferred<OperationResult>();
    const started = deferred<void>();
    const calls: string[] = [];
    let context: AbortSignal | undefined;

    f.adapter.history = async () => history;
    f.adapter.operate = async (_id, action, signal) => {
      calls.push(action.kind);
      context = signal;
      started.resolve();

      return write.promise;
    };

    await f.controller.selectRepository('one');
    const pending = f.controller.handle(
      f.request({
        kind: 'action',
        action: { kind, refId: 'refs/heads/topic' },
      }),
    );

    onTestFinished(async () => {
      write.resolve({ kind: 'cancelled', backend: null });
      await pending;
      f.controller.dispose();
    });
    await started.promise;
    expect(f.sent.at(-1)?.body).toMatchObject({
      kind: 'operation-progress',
      operation: { changesHead: true, phase: 'running' },
    });
    await f.controller.handle(
      f.request({
        kind: 'action',
        action: {
          kind: kind === 'checkout' ? 'merge-branch' : 'checkout',
          refId: 'refs/heads/topic',
        },
      }),
    );
    await f.controller.handle(f.request({ kind: 'select-commit', sha: a }));
    expect(f.sent.some(({ body }) => body.kind === 'details')).toBe(true);
    expect(calls).toEqual([kind]);
    if (kind !== 'checkout') expect(context?.aborted).toBe(false);
    await f.controller.selectRepository('two');
    if (kind !== 'checkout') expect(context?.aborted).toBe(true);
  },
);
