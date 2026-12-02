import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { assert, expect, onTestFinished, test, vi } from 'vitest';
import * as vscode from 'vscode';

import { sourceControlInput } from '../../src/extension/changes/prompts';
import type {
  GitApiAccess,
  GitRef,
  GitRepository,
} from '../../src/extension/git/api';
import { GitCli } from '../../src/extension/git/cli';
import { withRepositoryOperation } from '../../src/extension/git/repository-operations';
import { createSourceControlBackend } from '../../src/extension/git/source-control/index';
import { SourceControlModel } from '../../src/extension/source-control/model';
import { runRepositoryAction } from '../../src/extension/source-control/repository-action';
import type { RepositoryInfo } from '../../src/shared/model';
import { deferred } from '../fixtures/deferred';
import {
  createSquashFixture,
  squashAccess,
} from '../fixtures/squash-repository';

const host = vi.hoisted(() => ({ access: null as GitApiAccess | null }));

vi.mock('../../src/extension/git/api', () => ({
  getGitApi: async () => {
    if (!host.access) throw new Error('Missing fixture API');

    return host.access;
  },
}));
vi.mock('vscode', () => ({
  commands: { executeCommand: vi.fn(async () => undefined) },
  Uri: {
    joinPath: (root: { fsPath: string }, ...segments: string[]) => ({
      fsPath: join(root.fsPath, ...segments),
    }),
  },
  workspace: { textDocuments: [] },
  window: { showInformationMessage: vi.fn(async () => undefined) },
}));

async function fixture(options?: {
  head(sha: string): GitRef;
  push?: GitRepository['push'];
  remotes?: GitRepository['state']['remotes'];
}) {
  const f = await createSquashFixture();
  const repository = f.access.repository('fixture');
  const listeners = new Set<(repository: GitRepository) => void>();
  const opened = new Set<(repository: GitRepository) => void>();
  let available = true;
  const info: RepositoryInfo = {
    id: 'fixture',
    label: 'Fixture',
    rootUri: repository.rootUri.toString(),
    branch: 'main',
    headSha: f.c,
  };

  host.access = {
    ...f.access,
    api: {
      ...f.access.api,
      onDidOpenRepository: (listener) => {
        opened.add(listener);

        return {
          dispose() {
            opened.delete(listener);
          },
        };
      },
      onDidCloseRepository: (listener) => {
        listeners.add(listener);

        return {
          dispose() {
            listeners.delete(listener);
          },
        };
      },
    },
    repositories: () => (available ? [info] : []),
    repository: (id) => {
      if (!available) throw new Error('Repository closed');

      // VS Code creates a new public API wrapper for each lookup and event.
      return {
        ...f.access.repository(id),
        ...(options && {
          state: {
            ...repository.state,
            get HEAD() {
              return options.head(f.c);
            },
            remotes: options.remotes ?? [],
          },
        }),
        ...(options?.push && { push: options.push }),
        add: async (paths) => {
          await f.runGit(['add', '-A', '--', ...paths]);
        },
        status: async () => {
          await f.runGit(['status', '--porcelain=v1']);
        },
      };
    },
  };
  const backend = await createSourceControlBackend();
  const model = new SourceControlModel({
    get: () => undefined,
    update: async () => {},
  });

  model.updateRepositories([info]);

  onTestFinished(async () => {
    backend.dispose();
    await f.dispose();
  });

  return {
    ...f,
    backend,
    push: () =>
      runRepositoryAction({
        runtime: backend,
        model,
        request: { kind: 'push', repositoryId: info.id },
      }),
    listeners,
    opened,
    closeAndReopen() {
      available = false;
      for (const listener of listeners) listener({ ...repository });
      available = true;
      for (const listener of opened) listener({ ...repository });
    },
    replace() {
      for (const listener of opened) listener({ ...repository });
    },
  };
}

test('native Publish does not hold the shared Git lock while waiting for input', async () => {
  const inspected = deferred<void>();
  const f = await fixture({
    head(sha) {
      inspected.resolve();

      return { type: 0, name: 'main', commit: sha };
    },
  });
  const linked = join(f.directory, 'linked');

  await f.runGit(['worktree', 'add', '-b', 'linked', linked, f.c]);
  const entered = deferred<void>();
  const release = deferred<void>();
  const input = sourceControlInput(() => {
    entered.resolve();

    return release.promise;
  });

  await entered.promise;
  const publish = f.push();

  await inspected.promise;
  const linkedWrite = vi.fn(async () => {});
  const access = squashAccess(linked);
  const operation = withRepositoryOperation(
    new GitCli({ ...access, repository: () => access.repository('fixture') }),
    'linked',
    linkedWrite,
  );

  vi.mocked(vscode.commands.executeCommand).mockClear();
  try {
    await vi.waitFor(() => expect(linkedWrite).toHaveBeenCalledOnce());
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await Promise.all([operation, publish, input]);
  }

  expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
    'git.push',
    expect.objectContaining({ fsPath: f.root }),
  );
});

test.each([
  { advances: false, distinctPushUrl: false, verified: false },
  { advances: true, distinctPushUrl: false, verified: true },
  { advances: true, distinctPushUrl: true, verified: false },
])(
  'tracked Push reports only verified results when tracking advances: $advances, separate URL: $distinctPushUrl',
  async ({ advances, distinctPushUrl, verified }) => {
    let pushed = false;
    const nativePush = vi.fn(async () => {
      pushed = true;
    });
    const f = await fixture({
      head: (sha) => ({
        type: 0,
        name: 'main',
        commit: sha,
        upstream: {
          remote: 'origin',
          name: 'main',
          commit: advances && !pushed ? 'a'.repeat(40) : sha,
        },
      }),
      remotes: [
        {
          name: 'origin',
          fetchUrl: 'https://example.test/remote.git',
          pushUrl: distinctPushUrl
            ? 'https://example.test/fork.git'
            : 'https://example.test/remote.git',
        },
      ],
      push: nativePush,
    });
    const entered = deferred<void>();
    const release = deferred<void>();
    const input = sourceControlInput(() => {
      entered.resolve();

      return release.promise;
    });

    await entered.promise;
    vi.mocked(vscode.window.showInformationMessage).mockClear();
    const write = f.push();

    try {
      await vi.waitFor(() =>
        expect(nativePush).toHaveBeenCalledWith(
          'origin',
          'refs/heads/main:refs/heads/main',
        ),
      );
      await expect(write).resolves.toBe(verified ? undefined : 'unverified');
      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        verified
          ? 'Pushed "main" to "origin/main".'
          : 'Push finished for "main". Check Git Output to verify "origin/main".',
        'Dismiss',
      );
    } finally {
      release.resolve();
      await Promise.all([input, write]);
    }
  },
);

test('prepared Stage reads the checkout with status during preparation', async () => {
  const f = await fixture();

  await writeFile(join(f.root, 'sample.txt'), 'selected\n');
  const files = await f.backend.workingChanges('fixture');
  const trace = join(f.directory, 'stage-trace.jsonl');

  vi.stubEnv('GIT_TRACE2_EVENT', trace);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const prepared = await f.backend.prepareFileAction({
    id: 'fixture',
    files,
    kind: 'stage-files',
  });

  await prepared.write({ beforeWrite() {} });
  expect(await f.runGit(['show', ':sample.txt'])).toBe('selected\n');
  const starts = (await readFile(trace, 'utf8'))
    .trim()
    .split('\n')
    .map((line): { event: string; argv?: string[] } => JSON.parse(line))
    .filter(({ event }) => event === 'start')
    .map(({ argv }) => argv?.slice(1));

  expect(starts.filter((args) => args?.[0] === 'status')).toEqual([
    expect.arrayContaining(['--porcelain=v2', '--branch']),
    expect.arrayContaining(['--porcelain=v1']),
  ]);
  expect(starts.filter((args) => args?.[0] === 'ls-files')).toHaveLength(3);
  expect(starts.filter((args) => args?.includes('HEAD'))).toHaveLength(2);
});

test('prepared Stage distinguishes a branch named (detached) from detached HEAD', async () => {
  const f = await fixture();

  await f.runGit(['switch', '-c', '(detached)']);
  await writeFile(join(f.root, 'sample.txt'), 'selected\n');
  const prepared = await f.backend.prepareFileAction({
    id: 'fixture',
    files: await f.backend.workingChanges('fixture'),
    kind: 'stage-files',
  });

  await f.runGit(['switch', '--detach', f.c]);

  await expect(prepared.write({ beforeWrite() {} })).rejects.toThrow(
    /checked-out branch/,
  );
  expect(await f.runGit(['diff', '--cached', '--name-only'])).toBe('');
});

test('prepared Stage rejects a changed index entry with the same status', async () => {
  const f = await fixture();

  await writeFile(join(f.root, 'sample.txt'), 'staged\n');
  await f.runGit(['add', 'sample.txt']);
  await writeFile(join(f.root, 'sample.txt'), 'working\n');
  const files = await f.backend.workingChanges('fixture');
  const prepared = await f.backend.prepareFileAction({
    id: 'fixture',
    files,
    kind: 'stage-files',
  });
  const blob = (await f.runGit(['rev-parse', `${f.b}:sample.txt`])).trim();

  await f.runGit(['update-index', '--cacheinfo', `100644,${blob},sample.txt`]);
  expect(await f.backend.workingChanges('fixture')).toEqual(files);
  await expect(prepared.write({ beforeWrite() {} })).rejects.toThrow(
    /staged files changed/,
  );
  expect(await f.runGit(['show', ':sample.txt'])).toBe('B\n');
});

test('prepared Stage detects an unborn branch switch when a ref is named HEAD', async () => {
  const f = await fixture();

  await f.runGit(['update-ref', 'refs/heads/HEAD', f.c]);
  await f.runGit(['switch', '--orphan', 'first']);
  await writeFile(join(f.root, 'new.txt'), 'untracked\n');
  const prepared = await f.backend.prepareFileAction({
    id: 'fixture',
    files: (await f.backend.workingChanges('fixture')).filter(
      (file) => file.path === 'new.txt',
    ),
    kind: 'stage-files',
  });

  await f.runGit(['symbolic-ref', 'HEAD', 'refs/heads/second']);
  await expect(prepared.write({ beforeWrite() {} })).rejects.toThrow(
    /checked-out branch/,
  );
  expect(await f.runGit(['ls-files'])).toBe('');
});

test('prepared Unstage uses the unborn checkout even when another ref is named HEAD', async () => {
  const f = await fixture();
  const path = 'literal [file].txt';

  await f.runGit(['update-ref', 'refs/heads/HEAD', f.c]);
  await f.runGit(['switch', '--orphan', 'first']);
  await writeFile(join(f.root, path), 'staged\n');
  await f.runGit(['--literal-pathspecs', 'add', '--', path]);
  const prepared = await f.backend.prepareFileAction({
    id: 'fixture',
    files: (await f.backend.workingChanges('fixture')).filter(
      (file) => file.path === path,
    ),
    kind: 'unstage-files',
  });

  await prepared.write({ beforeWrite() {} });

  expect(await f.runGit(['ls-files'])).toBe('');
  expect(await readFile(join(f.root, path), 'utf8')).toBe('staged\n');
});

test.each(['commit', 'stash'] as const)(
  'backend %s preserves unchecked staging and working content',
  async (kind) => {
    const f = await fixture();

    await writeFile(join(f.root, 'unchecked.txt'), 'staged\n');
    await f.runGit(['add', 'unchecked.txt']);
    await writeFile(join(f.root, 'unchecked.txt'), 'working\n');
    await writeFile(join(f.root, 'sample.txt'), 'selected\n');
    const files = (await f.backend.workingChanges('fixture')).filter(
      (file) => file.path === 'sample.txt',
    );
    const prepared = await f.backend.prepareChanges({
      id: 'fixture',
      files,
      mode: { kind: 'new' },
    });
    const result = await prepared.write({
      kind,
      message: 'Selected files',
      beforeWrite: () => {},
    });

    expect(await f.runGit(['show', ':unchecked.txt'])).toBe('staged\n');
    expect(await readFile(join(f.root, 'unchecked.txt'), 'utf8')).toBe(
      'working\n',
    );
    expect(await f.runGit(['show', `${result.sha}:sample.txt`])).toBe(
      'selected\n',
    );
  },
);

test('prepared changes reject edits made during confirmation without changing Git state', async () => {
  const f = await fixture();

  await writeFile(join(f.root, 'sample.txt'), 'selected\n');
  const prepared = await f.backend.prepareChanges({
    id: 'fixture',
    files: await f.backend.workingChanges('fixture'),
    mode: { kind: 'new' },
  });

  await writeFile(join(f.root, 'sample.txt'), 'edited during confirmation\n');
  const before = await f.state();

  await expect(
    prepared.write({ kind: 'commit', message: 'Stale', beforeWrite: () => {} }),
  ).rejects.toThrow(/changed/i);
  expect(await f.state()).toEqual(before);
});

test.each(['reopened', 'replaced', 'disposed'] as const)(
  'prepared changes reject a %s backend target',
  async (state) => {
    const f = await fixture();

    await writeFile(join(f.root, 'sample.txt'), 'selected\n');
    const prepared = await f.backend.prepareChanges({
      id: 'fixture',
      files: await f.backend.workingChanges('fixture'),
      mode: { kind: 'new' },
    });
    const before = await f.state();

    if (state === 'reopened') f.closeAndReopen();
    else if (state === 'replaced') f.replace();
    else f.backend.dispose();
    await expect(
      prepared.write({
        kind: 'commit',
        message: 'Stale',
        beforeWrite: () => {},
      }),
    ).rejects.toThrow(/closed|changed|disposed/i);
    expect(await f.state()).toEqual(before);
    if (state === 'disposed') {
      expect(f.listeners.size).toBe(0);
      expect(f.opened.size).toBe(0);
    }
  },
);

test.each(['selection', 'reopened', 'disposed'] as const)(
  'prepared changes wait for a linked-worktree write and reject a %s change',
  async (state) => {
    const f = await fixture();
    const linked = join(f.directory, 'linked');

    await f.runGit(['worktree', 'add', '-b', 'linked', linked, f.c]);
    await writeFile(join(f.root, 'sample.txt'), 'selected\n');
    const prepared = await f.backend.prepareChanges({
      id: 'fixture',
      files: await f.backend.workingChanges('fixture'),
      mode: { kind: 'new' },
    });
    const linkedAccess = squashAccess(linked);
    let release = () => {};

    let entered = () => {};

    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const lock = withRepositoryOperation(
      new GitCli({
        ...linkedAccess,
        repository: (id) => {
          assert.equal(id, 'linked');

          return linkedAccess.repository('fixture');
        },
      }),
      'linked',
      async () => {
        entered();
        await held;
      },
    );

    await Promise.race([ready, lock]);
    let guarded = false;
    const write = prepared.write({
      kind: 'commit',
      message: 'Queued',
      beforeWrite: () => {
        guarded = true;
        throw new Error('Selection changed while queued');
      },
    });

    try {
      await delay(150);
      expect(guarded).toBe(false);
      if (state === 'reopened') f.closeAndReopen();
      else if (state === 'disposed') f.backend.dispose();
      expect((await f.runGit(['rev-parse', 'HEAD'])).trim()).toBe(f.c);
    } finally {
      release();
      await lock;
    }

    await expect(write).rejects.toThrow(
      state === 'selection'
        ? 'Selection changed while queued'
        : /changed|disposed/i,
    );
    expect(guarded).toBe(state === 'selection');
    expect((await f.runGit(['rev-parse', 'HEAD'])).trim()).toBe(f.c);
  },
);

test.each(['rollback', 'discard'] as const)(
  'prepared %s rejects a reopened repository without changing files',
  async (kind) => {
    const f = await fixture();

    await writeFile(join(f.root, 'sample.txt'), 'selected\n');
    const prepared =
      kind === 'rollback'
        ? await f.backend.prepareRollback({
            id: 'fixture',
            files: await f.backend.workingChanges('fixture'),
          })
        : await f.backend.prepareDiscard({
            id: 'fixture',
            path: 'sample.txt',
          });
    const before = await f.state();

    f.closeAndReopen();
    await expect(
      prepared.write({
        deleteNewFiles: false,
        useTrash: true,
        beforeWrite: () => {},
      }),
    ).rejects.toThrow(/changed/i);
    expect(await f.state()).toEqual(before);
  },
);

test('saved writes rename a stash without restoring files and reject a closed confirmation', async () => {
  const f = await fixture();

  await writeFile(join(f.root, 'sample.txt'), 'saved\n');
  await f.runGit(['stash', 'push', '-m', 'Original']);
  const stash = (await f.backend.stashes('fixture'))[0];

  assert.ok(stash);
  const prepared = f.backend.prepareStash({ id: 'fixture', sha: stash.sha });
  const next = await prepared.write({
    action: { kind: 'rename', name: 'Renamed' },
    beforeWrite: () => {},
  });
  const renamed = (await f.backend.stashes('fixture'))[0];

  assert.ok(renamed);
  expect(renamed.sha).toBe(next);
  expect(renamed.message).toBe('Renamed');
  expect(renamed.date).toBe(stash.date);
  expect(await readFile(join(f.root, 'sample.txt'), 'utf8')).toBe('C\n');
  const stale = f.backend.prepareStash({ id: 'fixture', sha: renamed.sha });
  const before = await f.state();

  f.closeAndReopen();
  await expect(
    stale.write({ action: { kind: 'delete' }, beforeWrite: () => {} }),
  ).rejects.toThrow(/closed|changed/i);
  expect(await f.state()).toEqual(before);
});
