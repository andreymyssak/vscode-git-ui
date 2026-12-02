import { readlink } from 'node:fs/promises';

import * as vscode from 'vscode';

import {
  EMPTY_DOCUMENT_SCHEME,
  SNAPSHOT_DOCUMENT_SCHEME,
} from '../../../shared/extension-identity';
import type { GitApiAccess } from '../api';
import type { GitCli } from '../cli';
import type { StashFile } from './stashes';
import { originalEntryAtHead, type WorkingFile } from './working-changes';
import { workingPathStat } from './working-paths';

function fileUri(access: GitApiAccess, id: string, path: string): vscode.Uri {
  if (
    path.startsWith('/') ||
    path.includes('\0') ||
    path.split('/').some((part) => part === '..' || part === '.')
  )
    throw new Error('Invalid changed file path.');

  return vscode.Uri.joinPath(access.repository(id).rootUri, ...path.split('/'));
}

function empty(id: string, path: string, side: string): vscode.Uri {
  return vscode.Uri.from({
    scheme: EMPTY_DOCUMENT_SCHEME,
    path: `/${side}/${path}`,
    query: id,
  });
}

export async function workingChangeUris(
  access: GitApiAccess,
  cli: GitCli,
  id: string,
  file: WorkingFile,
  index = false,
): Promise<{ original: vscode.Uri; modified: vscode.Uri }> {
  const current = fileUri(access, id, file.path);
  const originalPath =
    index || /[RC]/.test(file.status[1] ?? '') ? file.originalPath : file.path;
  const old = fileUri(access, id, originalPath);
  const repository = access.repository(id);
  const head = repository.state.HEAD?.commit;
  const originalRef = index ? head : '';
  const indexEntry = (path: string) =>
    cli
      .run(id, ['ls-files', '--stage', '-z', '--', `:(literal)${path}`])
      .then(Boolean);
  const working = async () => {
    const stat = await workingPathStat(repository.rootUri.fsPath, file.path);

    if (!stat) return empty(id, file.path, 'modified');
    if (!stat.isSymbolicLink()) return current;

    return vscode.Uri.from({
      scheme: SNAPSHOT_DOCUMENT_SCHEME,
      path: current.path,
      query: JSON.stringify(await readlink(current.fsPath)),
    });
  };

  const [existed, modified] = await Promise.all([
    index
      ? head &&
        (originalEntryAtHead(file, head) ??
          cli
            .run(id, ['ls-tree', '-z', head, '--', `:(literal)${originalPath}`])
            .then(Boolean))
      : indexEntry(originalPath),
    index
      ? indexEntry(file.path).then((present) =>
          present
            ? access.api.toGitUri(current, '')
            : empty(id, file.path, 'modified'),
        )
      : working(),
  ]);

  access.repository(id);

  return {
    original:
      existed && originalRef !== undefined
        ? access.api.toGitUri(old, originalRef)
        : empty(id, file.path, 'original'),
    modified,
  };
}

export function stashChangeUris(
  access: GitApiAccess,
  id: string,
  file: StashFile,
): { original: vscode.Uri; modified: vscode.Uri } {
  return {
    original:
      file.oldRef === null
        ? empty(id, file.path, 'original')
        : access.api.toGitUri(
            fileUri(access, id, file.originalPath),
            file.oldRef,
          ),
    modified: file.deleted
      ? empty(id, file.path, 'modified')
      : access.api.toGitUri(fileUri(access, id, file.path), file.newRef),
  };
}
