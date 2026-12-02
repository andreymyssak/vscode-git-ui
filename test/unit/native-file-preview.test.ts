import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Uri } from 'vscode';

import { openChange } from '../../src/extension/native/editors';
import type { FileHandle } from '../../src/extension/panel/queries';
import { deferred } from '../fixtures/deferred';
import { squashAccess } from '../fixtures/squash-repository';

const editor = vi.hoisted(() => ({
  openTextDocument: vi.fn(),
  executeCommand: vi.fn(),
}));

vi.mock('vscode', () => ({
  Uri: {
    from: (uri: { scheme: string; path: string }) => uri,
    joinPath: (base: { fsPath: string }, path: string) => ({
      path: `${base.fsPath}/${path}`,
    }),
  },
  window: { visibleTextEditors: [] },
  workspace: { openTextDocument: editor.openTextDocument },
  commands: { executeCommand: editor.executeCommand },
}));

const handle: FileHandle = {
  sha: 'a'.repeat(40),
  parentSha: 'b'.repeat(40),
  file: {
    id: 'history-file',
    status: 'renamed',
    oldPath: 'old.txt',
    newPath: 'new.txt',
  },
};
const access = squashAccess('/fixture');

access.api.toGitUri = (uri, ref) =>
  Uri.from({ scheme: 'git', path: `${uri.path}@${ref}` });

beforeEach(() => {
  vi.useFakeTimers();
  editor.openTextDocument.mockReset();
  editor.executeCommand.mockReset();
});

afterEach(() => vi.useRealTimers());

test('a guarded preview prepares the historical sides before issuing the native diff', async () => {
  const preparation = deferred<void>();

  editor.openTextDocument.mockReturnValue(preparation.promise);
  const pending = openChange(access, 'fixture', handle, true);

  try {
    expect(editor.openTextDocument.mock.calls).toEqual([
      [{ scheme: 'git', path: `/fixture/old.txt@${handle.parentSha}` }],
      [{ scheme: 'git', path: `/fixture/new.txt@${handle.sha}` }],
    ]);
    await vi.advanceTimersByTimeAsync(100);
    expect(editor.executeCommand).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    await pending;
    expect(editor.executeCommand).toHaveBeenCalledWith(
      'vscode.diff',
      { scheme: 'git', path: `/fixture/old.txt@${handle.parentSha}` },
      { scheme: 'git', path: `/fixture/new.txt@${handle.sha}` },
      expect.any(String),
      { preview: true },
    );
  } finally {
    preparation.resolve();
    await vi.advanceTimersByTimeAsync(500);
    await pending;
  }
});

test('failed text preparation leaves the native diff command available', async () => {
  editor.openTextDocument.mockRejectedValue(new Error('Binary file'));
  const pending = openChange(access, 'fixture', handle, true);

  await vi.advanceTimersByTimeAsync(500);
  await pending;
  expect(editor.executeCommand).toHaveBeenCalledTimes(1);
});

test('a superseded guarded preview cannot reveal even if document preparation failed', async () => {
  let current = true;

  editor.openTextDocument.mockRejectedValue(new Error('Binary file'));
  const pending = openChange(access, 'fixture', handle, true, () => current);

  current = false;
  await vi.advanceTimersByTimeAsync(500);
  await pending;
  expect(editor.executeCommand).not.toHaveBeenCalled();
});
