import { expect, test, vi } from 'vitest';

import { a, b, fixture } from '../fixtures/controller';
import { deferred } from '../fixtures/deferred';

test('a published file opens while an observed refresh is waiting to start', async (t) => {
  vi.useFakeTimers();
  const { controller, editors, request, fireHistoryEvent } = fixture();

  t.onTestFinished(() => {
    controller.dispose();
    vi.useRealTimers();
  });

  await controller.selectRepository('one');
  await controller.handle(request({ kind: 'select-commit', sha: a }));
  fireHistoryEvent();

  const file = {
    kind: 'open-file',
    fileId: `one-${a}`,
    preview: true,
  } as const;

  await controller.handle(request(file, 'two'));
  await controller.handle(request(file, 'one', 0));
  expect(editors).toHaveLength(0);

  await controller.handle(request(file));
  expect(editors).toEqual([
    {
      id: 'one',
      fileId: {
        sha: a,
        parentSha: null,
        file: {
          id: `one-${a}`,
          status: 'modified',
          oldPath: 'safe.txt',
          newPath: 'safe.txt',
        },
      },
      preview: true,
    },
  ]);
});

test('an accepted preview opens its immutable comparison across a repository event refresh', async (t) => {
  const started = deferred<void>();
  const resume = deferred<void>();
  const opened: string[] = [];
  const { controller, adapter, request, sent, fireHistoryEvent } = fixture(
    true,
    true,
    {
      openChange: async (_id, handle, _preview, current) => {
        started.resolve();
        await resume.promise;
        if (current()) opened.push(handle.file.id);
      },
    },
  );
  let reads = 0;

  adapter.changes = async () => [
    {
      id: `file-${++reads}`,
      status: 'modified',
      oldPath: 'selected.txt',
      newPath: 'selected.txt',
    },
  ];
  await controller.selectRepository('one');
  await controller.handle(request({ kind: 'select-commit', sha: a }));
  const opening = controller.handle(
    request({ kind: 'open-file', fileId: 'file-1', preview: true }),
  );

  t.onTestFinished(async () => {
    resume.resolve();
    await opening;
    controller.dispose();
  });
  await started.promise;
  fireHistoryEvent();
  await vi.waitFor(() =>
    expect(sent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          generation: 2,
          body: { kind: 'history-settled' },
        }),
      ]),
    ),
  );
  expect(reads).toBe(2);
  resume.resolve();
  await opening;
  expect(opened).toEqual(['file-1']);
});

for (const replacement of [
  'file',
  'regular',
  'commit',
  'refresh',
  'repository',
  'dispose',
  'trust',
] as const) {
  test(`a deferred file preview cannot open after a newer ${replacement} intent`, async () => {
    const opened: {
      fileId: string;
      preview: boolean;
    }[] = [];
    let resume!: () => void;
    let started!: () => void;
    let trusted = true;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const opening = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { controller, adapter, request } = fixture(true, true, {
      trusted: () => trusted,
      openChange: async (_id, handle, preview, current) => {
        started();
        await gate;
        if (current()) opened.push({ fileId: handle.file.id, preview });
      },
    });

    adapter.changes = async () =>
      ['first', 'second'].map((id) => ({
        id,
        status: 'modified',
        oldPath: `${id}.txt`,
        newPath: `${id}.txt`,
      }));
    await controller.handle(
      request({ kind: 'ready', savedRepositoryId: null }),
    );
    await controller.handle(request({ kind: 'select-commit', sha: a }));
    const first = controller.handle(
      request({ kind: 'open-file', fileId: 'first', preview: true }),
    );

    await opening;
    let next: Promise<void> | undefined;

    switch (replacement) {
      case 'file':
      case 'regular':
        next = controller.handle(
          request({
            kind: 'open-file',
            fileId: replacement === 'file' ? 'second' : 'first',
            preview: replacement === 'file',
          }),
        );
        break;
      case 'commit':
        await controller.handle(request({ kind: 'select-commit', sha: b }));
        break;
      case 'refresh':
        await controller.handle(request({ kind: 'refresh' }));
        break;
      case 'repository':
        await controller.selectRepository('two');
        break;
      case 'dispose':
        controller.dispose();
        break;
      case 'trust':
        trusted = false;
        break;
    }

    resume();
    await Promise.all([first, next]);
    expect(opened).toStrictEqual(
      replacement === 'file'
        ? [{ fileId: 'second', preview: true }]
        : replacement === 'regular'
          ? [{ fileId: 'first', preview: false }]
          : [],
    );
    controller.dispose();
  });
}
