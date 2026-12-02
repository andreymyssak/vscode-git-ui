import { beforeEach, expect, test, vi } from 'vitest';
import { Uri } from 'vscode';

import { SourceControlModel } from '../../src/extension/source-control/model';
import { writeSaved } from '../../src/extension/source-control/saved-writes';
import type { Stash, StashFile } from '../../src/shared/source-control';

const prompts = vi.hoisted(() => {
  const documents: { uri: { toString(): string }; isDirty: boolean }[] = [];

  return {
    documents,
    input: vi.fn<() => Promise<string | undefined>>(),
    warning: vi.fn<() => Promise<string | undefined>>(),
  };
});

vi.mock('vscode', () => ({
  Uri: {
    file: (path: string) => ({ path, toString: () => `file://${path}` }),
    joinPath: (root: { path: string }, ...paths: string[]) => ({
      toString: () => `file://${[root.path, ...paths].join('/')}`,
    }),
  },
  window: {
    showInputBox: prompts.input,
    showWarningMessage: prompts.warning,
  },
  workspace: { textDocuments: prompts.documents },
}));

const stash: Stash = {
  sha: 'a'.repeat(40),
  selector: 'stash@{0}',
  message: 'Changes',
  date: '2026-12-02T03:00:00Z',
  base: 'b'.repeat(40),
};

function fixture() {
  const id = 'file:///repo';
  const root = Uri.file('/repo');
  const model = new SourceControlModel({
    get: () => undefined,
    update: async () => {},
  });
  const stashFiles = vi.fn<() => Promise<StashFile[]>>();
  const write = vi.fn(async () => null);
  const runtime = {
    root: () => root,
    stashFiles,
    prepareStash: () => ({ write }),
  };

  model.updateRepositories([
    { id, label: 'repo', rootUri: id, headSha: stash.base, branch: 'main' },
  ]);
  model.updateStashes(id, { kind: 'ready', items: [stash] });

  return { id, model, runtime, stashFiles, write };
}

beforeEach(() => {
  prompts.documents.length = 0;
  prompts.input.mockReset();
  prompts.warning.mockReset();
});

test.each([
  { kind: 'rename-stash', action: { kind: 'rename', name: 'Edited' } },
  { kind: 'delete-stash', action: { kind: 'delete' } },
] as const)(
  '$kind works without listing saved files',
  async ({ kind, action }) => {
    const { id, model, runtime, stashFiles, write } = fixture();

    stashFiles.mockRejectedValue(new Error('The file listing cannot be read'));
    prompts.input.mockResolvedValue('Edited');
    prompts.warning.mockResolvedValue('Delete Stash');

    await expect(
      writeSaved({
        runtime,
        model,
        request: { kind, repositoryId: id, sha: stash.sha },
      }),
    ).resolves.toBeUndefined();
    expect(stashFiles).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledExactlyOnceWith({
      action,
      beforeWrite: expect.any(Function),
    });
  },
);

test('applying a whole stash still checks unsaved contents before writing', async () => {
  const { id, model, runtime, stashFiles, write } = fixture();

  stashFiles.mockResolvedValue([
    {
      path: 'draft.txt',
      originalPath: 'draft.txt',
      status: 'M',
      snapshot: 'working',
      oldRef: stash.base,
      newRef: stash.sha,
      deleted: false,
    },
  ]);
  prompts.warning.mockResolvedValue('Cancel');
  prompts.documents.push({ uri: Uri.file('/repo/draft.txt'), isDirty: true });

  await expect(
    writeSaved({
      runtime,
      model,
      request: { kind: 'restore-stash', repositoryId: id, sha: stash.sha },
    }),
  ).resolves.toBeUndefined();
  expect(stashFiles).toHaveBeenCalledTimes(1);
  expect(prompts.warning).toHaveBeenCalledWith(
    'Save 1 unsaved affected file before continuing?',
    'Save and Continue',
    'Cancel',
  );
  expect(write).not.toHaveBeenCalled();
});
