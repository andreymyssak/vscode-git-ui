import { expect, onTestFinished, test, vi } from 'vitest';
import * as vscode from 'vscode';

import {
  diagnostics,
  installDiagnostics,
} from '../../src/extension/diagnostics';
import type { SourceControlBackend } from '../../src/extension/git/source-control/index';
import { SourceControlService } from '../../src/extension/source-control/service';
import type {
  SourceControlDraftAck,
  SourceControlState,
} from '../../src/shared/source-control';
import { parseSourceControlResponse } from '../../src/shared/source-control-protocol';

const host = vi.hoisted(() => {
  const event = () => ({ dispose() {} });
  const file = {
    path: 'sample.txt',
    originalPath: 'sample.txt',
    status: ' M',
    staged: false,
    working: true,
    untracked: false,
  };

  return {
    event,
    backend: {
      dispose() {},
      repositories: () => [
        {
          id: 'repo',
          rootUri: 'file:///repo',
          label: 'repo',
          branch: 'main',
          headSha: 'a'.repeat(40),
        },
      ],
      root: () => ({ fsPath: '/repo' }),
      subscribeRepositories: event,
      subscribe: event,
      workingChanges: async () => [file],
      stashes: async () => [],
      operation: async () => [],
      status: async () => {},
      push: vi.fn<SourceControlBackend['push']>(async () => null),
      headCommit: vi.fn(async () => ({
        hash: 'a'.repeat(40),
        message: 'Previous commit',
      })),
      prepareChanges: async () => ({
        amendPublished: false,
        write: async () => ({ sha: 'b'.repeat(40) }),
      }),
    },
  };
});

vi.mock('../../src/extension/git/source-control/index', () => ({
  createSourceControlBackend: async () => host.backend,
}));
vi.mock('vscode', () => ({
  workspace: {
    isTrusted: true,
    textDocuments: [],
    getConfiguration: () => ({
      get: (_key: string, fallback: unknown) => fallback,
    }),
    onDidGrantWorkspaceTrust: host.event,
    onDidChangeConfiguration: host.event,
    onDidChangeWorkspaceFolders: host.event,
    onDidChangeTextDocument: host.event,
  },
  extensions: { onDidChange: host.event },
  commands: { executeCommand: async () => {} },
  Uri: {
    parse: () => ({ fsPath: '/repo' }),
    joinPath: (_root: unknown, ...parts: string[]) => ({
      toString: () => `file:///repo/${parts.join('/')}`,
    }),
  },
  ProgressLocation: { SourceControl: 1, Notification: 2 },
  window: {
    withProgress: async (_options: unknown, work: () => Promise<void>) =>
      work(),
    showInformationMessage: async () => undefined,
    showErrorMessage: async () => undefined,
  },
}));

function deferred<T>() {
  let resolve: (value: T) => void = () => {};

  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });

  return { promise, resolve };
}

async function fixture() {
  host.backend.headCommit.mockClear();
  function get<T>(key: string): T | undefined;
  function get<T>(key: string, defaultValue: T): T;
  function get<T>(...args: [string, T?]): T | undefined {
    return args[1];
  }

  const states: SourceControlState[] = [];
  const acks: SourceControlDraftAck[] = [];
  const storage: vscode.Memento = {
    get,
    keys: () => [],
    update: async () => {},
  };
  const service = new SourceControlService(
    storage,
    (state) => states.push(state),
    undefined,
    (ack) => acks.push(ack),
  );

  await service.refresh();
  service.model.requireRepository('repo').checked.setFile('sample.txt', true);
  service.model.setDraft('repo', 'My commit');

  return { service, states, acks };
}

test('Source Control records the action and its separate write and refresh timings', async (t) => {
  const installed = installDiagnostics(() => {});
  const { service } = await fixture();
  const read =
    deferred<Awaited<ReturnType<typeof host.backend.workingChanges>>>();
  const changes = vi
    .spyOn(host.backend, 'workingChanges')
    .mockImplementation(() => read.promise);
  const report = () => diagnostics.snapshot().text;

  t.onTestFinished(() => {
    read.resolve([]);
    changes.mockRestore();
    service.dispose();
    installed.dispose();
  });
  await service.handle({ kind: 'commit', repositoryId: 'repo' });
  expect(report()).toMatch(
    /commit \(operation\.write-finished\) {2}OK .*write=\d+ms.*area=source-control/,
  );
  expect(report()).not.toContain('commit (operation.finished)');
  read.resolve([]);
  await vi.waitFor(() =>
    expect(report()).toMatch(
      /commit \(operation\.finished\) {2}OK elapsed=\d+ms.*refresh=\d+ms.*area=source-control/,
    ),
  );
  expect(report()).not.toMatch(/sample\.txt|My commit/);
});

test('a successful commit followed by a failed status refresh has no action error details', async (t) => {
  const installed = installDiagnostics(() => {});
  const { service } = await fixture();
  const status = vi
    .spyOn(host.backend, 'status')
    .mockRejectedValueOnce(new Error('private background status error'));

  t.onTestFinished(() => {
    status.mockRestore();
    service.dispose();
    installed.dispose();
  });
  await service.handle({ kind: 'commit', repositoryId: 'repo' });
  await vi.waitFor(() =>
    expect(diagnostics.snapshot('view').text).toMatch(
      /ERROR {2}commit \(operation\.finished\).*refresh=\d+ms/,
    ),
  );
  expect(diagnostics.snapshot('view').text).not.toContain(
    'private background status error',
  );
  expect(diagnostics.snapshot('errors').hasErrorDetails).toBe(false);
});

test.each([
  { outcome: 'cancelled', result: null },
  {
    outcome: 'unverified',
    result: {
      kind: 'unverified' as const,
      branch: 'main',
      upstream: 'origin/main',
    },
  },
])(
  'Source Control records a $outcome push without a success outcome',
  async ({ outcome, result }) => {
    const installed = installDiagnostics(() => {});
    const { service } = await fixture();

    onTestFinished(() => {
      service.dispose();
      installed.dispose();
    });
    host.backend.push.mockResolvedValueOnce(result);
    await service.handle({ kind: 'push', repositoryId: 'repo' });

    expect(diagnostics.snapshot().text).toMatch(
      new RegExp(
        `push \\(operation\\.write-finished\\) {2}${outcome} .*area=source-control`,
      ),
    );
  },
);

test('a running write leaves other repositories and view navigation available', async (t) => {
  const { service, states } = await fixture();
  const original = host.backend.repositories()[0];

  if (!original) throw new Error('Missing fixture repository.');
  const second = {
    ...original,
    id: 'second',
    label: 'second',
    rootUri: 'file:///second',
  };
  const additionalRepository = vi
    .spyOn(host.backend, 'repositories')
    .mockReturnValue([original, second]);
  const writing = deferred<void>();
  const otherWriting = deferred<void>();
  const write = vi.fn(async () => ({ sha: 'b'.repeat(40) }));

  for (const { promise } of [writing, otherWriting])
    write.mockImplementationOnce(async () => {
      await promise;

      return { sha: 'b'.repeat(40) };
    });
  const prepare = vi.spyOn(host.backend, 'prepareChanges').mockResolvedValue({
    amendPublished: false,
    write,
  });

  await service.refresh();
  service.model
    .requireRepository(second.id)
    .checked.setFile('sample.txt', true);
  service.model.setDraft(second.id, 'Second commit');
  const first = service.handle({ kind: 'commit', repositoryId: original.id });

  t.onTestFinished(async () => {
    writing.resolve();
    otherWriting.resolve();
    await first;
    prepare.mockRestore();
    additionalRepository.mockRestore();
    service.dispose();
  });

  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  await service.handle({ kind: 'tab', tab: 'stash' });
  await service.handle({ kind: 'repository', repositoryId: second.id });
  expect(service.model.tab).toBe('stash');
  expect(service.model.repositoryId).toBe(second.id);
  await vi.waitFor(() =>
    expect(states.at(-1)).toMatchObject({
      busy: false,
      activity: {
        repositoryId: original.id,
        title: 'Committing checked files…',
      },
    }),
  );
  await service.handle({ kind: 'commit', repositoryId: original.id });
  expect(write).toHaveBeenCalledOnce();

  const other = service.handle({ kind: 'commit', repositoryId: second.id });

  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  expect(states.at(-1)).toMatchObject({
    busy: true,
    activity: { repositoryId: second.id, title: 'Committing checked files…' },
    backgroundActivities: [
      { repositoryId: original.id, title: 'Committing checked files…' },
    ],
  });
  otherWriting.resolve();
  await other;
  expect(service.model.isWriting(original.id)).toBe(true);
});

test('a completed Commit releases editing while an unrelated stash read is pending', async (t) => {
  const { service, states } = await fixture();
  const stashes = deferred<[]>();
  const started = deferred<void>();
  const read = vi
    .spyOn(host.backend, 'stashes')
    .mockImplementation(async () => {
      started.resolve();

      return stashes.promise;
    });
  const pending = service.handle({ kind: 'commit', repositoryId: 'repo' });

  t.onTestFinished(async () => {
    stashes.resolve([]);
    await pending;
    read.mockRestore();
    service.dispose();
  });
  await started.promise;
  await vi.waitFor(() =>
    expect(states.at(-1)).toMatchObject({ busy: false, activity: null }),
  );
  await service.handle({
    kind: 'message',
    repositoryId: 'repo',
    message: 'Next commit',
    editId: 'next',
  });
  expect(service.model.draft('repo')).toBe('Next commit');
});

test('Commit failures are reported without waiting for a stash refresh', async (t) => {
  const { service, states } = await fixture();
  const stashes = deferred<[]>();
  const started = deferred<void>();
  const read = vi
    .spyOn(host.backend, 'stashes')
    .mockImplementation(async () => {
      started.resolve();

      return stashes.promise;
    });
  const prepare = vi
    .spyOn(host.backend, 'prepareChanges')
    .mockRejectedValue(new Error('Write failed'));
  const pending = service.handle({ kind: 'commit', repositoryId: 'repo' });

  t.onTestFinished(async () => {
    stashes.resolve([]);
    await pending;
    read.mockRestore();
    prepare.mockRestore();
    service.dispose();
  });
  await started.promise;
  await vi.waitFor(() => expect(service.model.error).toBe('Write failed'));
  expect(states.at(-1)).toMatchObject({ busy: false });
});

for (const { amend, title } of [
  { amend: false, title: 'Committing checked files…' },
  { amend: true, title: 'Amending last commit…' },
])
  test(`Commit publishes ${title} before slow native command contexts settle`, async (t) => {
    const { service, states } = await fixture();

    if (amend)
      service.model.setAmend('repo', {
        headSha: 'a'.repeat(40),
        message: 'Previous commit',
      });
    const contexts = deferred<void>();
    const context = vi
      .spyOn(vscode.commands, 'executeCommand')
      .mockImplementation(async () => {
        await contexts.promise;

        return undefined;
      });

    t.onTestFinished(() => {
      contexts.resolve();
      context.mockRestore();
      service.dispose();
    });
    const pending = service.handle({ kind: 'commit', repositoryId: 'repo' });

    expect(states.at(-1)).toMatchObject({
      busy: true,
      activity: { repositoryId: 'repo', title, kind: 'commit' },
    });
    contexts.resolve();
    await pending;
    await vi.waitFor(() =>
      expect(states.at(-1)).toMatchObject({ busy: false, activity: null }),
    );
    expect(service.model.draft('repo')).toBe('');
    const completed = states.length;

    await Promise.resolve();
    expect(states).toHaveLength(completed);
  });

test('Push stays visible in VS Code notifications until Git confirms the result', async (t) => {
  const { service, states } = await fixture();
  const result = deferred<{
    kind: 'pushed';
    branch: string;
    upstream: string;
  }>();
  const pushed = {
    kind: 'pushed',
    branch: 'main',
    upstream: 'origin/main',
  } as const;
  const progress = vi.spyOn(vscode.window, 'withProgress');
  const notice = vi.spyOn(vscode.window, 'showInformationMessage');
  const status = vi.spyOn(host.backend, 'status');
  const changes = vi.spyOn(host.backend, 'workingChanges');

  host.backend.push.mockImplementationOnce(() => result.promise);
  const pending = service.handle({ kind: 'push', repositoryId: 'repo' });

  t.onTestFinished(async () => {
    result.resolve(pushed);
    await pending;
    progress.mockRestore();
    notice.mockRestore();
    status.mockRestore();
    changes.mockRestore();
    service.dispose();
  });
  expect(states.at(-1)).toMatchObject({
    busy: true,
    activity: { repositoryId: 'repo', title: 'Pushing commits…', kind: 'push' },
  });
  await vi.waitFor(() =>
    expect(progress).toHaveBeenCalledWith(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Pushing commits…',
      },
      expect.any(Function),
    ),
  );
  expect(notice).not.toHaveBeenCalled();
  result.resolve(pushed);
  await pending;
  expect(notice).toHaveBeenCalledWith(
    'Pushed "main" to "origin/main".',
    'Dismiss',
  );
  expect(states.at(-1)?.busy).toBe(false);
  await vi.waitFor(() => expect(changes).toHaveBeenCalled());
  expect(status).not.toHaveBeenCalled();
});

test('Amend publishes its last-commit read activity and clears it after loading the message', async (t) => {
  const { service, states } = await fixture();
  const head = deferred<{ hash: string; message: string }>();
  const read = vi
    .spyOn(host.backend, 'headCommit')
    .mockImplementation(() => head.promise);

  t.onTestFinished(() => {
    head.resolve({ hash: 'a'.repeat(40), message: 'Previous commit' });
    read.mockRestore();
    service.dispose();
  });
  const pending = service.handle({
    kind: 'amend',
    repositoryId: 'repo',
    enabled: true,
  });

  expect(states.at(-1)).toMatchObject({
    busy: false,
    activity: { repositoryId: 'repo', title: 'Loading last commit…' },
  });
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  head.resolve({ hash: 'a'.repeat(40), message: 'Previous commit' });
  await pending;
  await vi.waitFor(() =>
    expect(states.at(-1)).toMatchObject({ activity: null }),
  );
  expect(service.model.draft('repo')).toBe('Previous commit');
});

test('a late Amend read clears activity and preserves a newer edited draft', async (t) => {
  const { service, states } = await fixture();
  const head = deferred<{ hash: string; message: string }>();
  const read = vi
    .spyOn(host.backend, 'headCommit')
    .mockImplementation(() => head.promise);

  t.onTestFinished(() => {
    head.resolve({ hash: 'a'.repeat(40), message: 'Old message' });
    read.mockRestore();
    service.dispose();
  });
  const pending = service.handle({
    kind: 'amend',
    repositoryId: 'repo',
    enabled: true,
  });

  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  await service.handle({
    kind: 'message',
    repositoryId: 'repo',
    message: 'New draft',
    editId: 'new',
  });
  head.resolve({ hash: 'a'.repeat(40), message: 'Old message' });
  await pending;
  await vi.waitFor(() =>
    expect(states.at(-1)).toMatchObject({ activity: null }),
  );
  expect(service.model.draft('repo')).toBe('New draft');
  expect(service.model.requireRepository('repo').commitMode.kind).toBe('new');
});

test('an Amend read failure clears inline activity and keeps the draft', async (t) => {
  const { service, states } = await fixture();
  const read = vi
    .spyOn(host.backend, 'headCommit')
    .mockRejectedValue(new Error('HEAD unavailable'));

  t.onTestFinished(() => {
    read.mockRestore();
    service.dispose();
  });
  await service.handle({ kind: 'amend', repositoryId: 'repo', enabled: true });
  await vi.waitFor(() =>
    expect(states.at(-1)).toMatchObject({ activity: null }),
  );
  expect(service.model.error).toBe('HEAD unavailable');
  expect(service.model.draft('repo')).toBe('My commit');
});

test('a late Amend read cannot clear a newer Commit activity', async (t) => {
  const { service, states } = await fixture();
  const head = deferred<{ hash: string; message: string }>();
  const write = deferred<void>();
  const read = vi
    .spyOn(host.backend, 'headCommit')
    .mockImplementation(() => head.promise);
  const prepare = vi
    .spyOn(host.backend, 'prepareChanges')
    .mockImplementation(async () => {
      await write.promise;

      return {
        amendPublished: false,
        write: async () => ({ sha: 'b'.repeat(40) }),
      };
    });

  t.onTestFinished(() => {
    head.resolve({ hash: 'a'.repeat(40), message: 'Old message' });
    write.resolve();
    read.mockRestore();
    prepare.mockRestore();
    service.dispose();
  });
  const amend = service.handle({
    kind: 'amend',
    repositoryId: 'repo',
    enabled: true,
  });

  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  const commit = service.handle({ kind: 'commit', repositoryId: 'repo' });

  await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
  head.resolve({ hash: 'a'.repeat(40), message: 'Old message' });
  await amend;
  expect(states.at(-1)).toMatchObject({
    busy: true,
    activity: { title: 'Committing checked files…' },
  });
  write.resolve();
  await commit;
  await vi.waitFor(() =>
    expect(states.at(-1)).toMatchObject({ busy: false, activity: null }),
  );
});

test.each([
  {},
  '',
  { repositoryId: 'repo', title: 1 },
  { repositoryId: '', title: 'Loading…' },
  { repositoryId: 'repo', title: 'Pushing…', kind: 'unknown' },
])('rejects malformed inline activity from the host: %j', async (activity) => {
  const { service, states } = await fixture();

  try {
    expect(
      parseSourceControlResponse({
        kind: 'source-control-state',
        state: { ...states.at(-1), activity },
      }),
    ).toBeNull();
  } finally {
    service.dispose();
  }
});

test('typing acknowledges only the canonical draft without publishing the repository tree', async (t) => {
  const { service, states, acks } = await fixture();

  t.onTestFinished(() => service.dispose());
  await vi.waitFor(() =>
    expect(states.at(-1)?.repositories[0]?.changes.kind).toBe('ready'),
  );
  const publications = states.length;

  for (let i = 1; i <= 12; i++)
    await service.handle({
      kind: 'message',
      repositoryId: 'repo',
      message: `draft ${i}`,
      editId: `session:${i}`,
    });
  expect(states).toHaveLength(publications);
  expect(acks).toHaveLength(12);
  expect(acks.at(-1)).toEqual({
    kind: 'source-control-draft',
    repositoryId: 'repo',
    message: 'draft 12',
    editId: 'session:12',
    generating: false,
  });
  expect(service.model.draft('repo')).toBe('draft 12');
  await service.handle({ kind: 'ready', repositoryId: 'repo', tab: 'commit' });
  await vi.waitFor(() =>
    expect(states.at(-1)?.repositories[0]?.draft).toBe('draft 12'),
  );
});
