import * as vscode from 'vscode';

import type {
  SourceControlRepositoryAction,
  SourceControlRequest,
} from '../../shared/source-control';
import { isSourceControlRepositoryAction } from '../../shared/source-control';
import { sourceControlInput } from '../changes/prompts';
import type { SourceControlBackend } from '../git/source-control/index';
import { askBranchName } from '../native/dialogs';
import { showOperationInfo } from '../native/operation-feedback';
import type { SourceControlModel } from './model';
import type { SourceControlWriteDescription } from './write-lifecycle';
import {
  requireLiveRepository,
  type SourceControlWriteOutcome,
} from './writes';

// VS Code Git publishes its own repository status before resolving these writes.
function nativeWrite(
  title: string,
  kind?: 'push',
): SourceControlWriteDescription {
  return { title, ...(kind && { kind }), refreshNativeStatus: false };
}

export const repositoryActionDescriptions = {
  pull: nativeWrite('Pulling changes'),
  push: nativeWrite('Pushing commits…', 'push'),
  'force-push': { title: 'Force-pushing commits…', kind: 'push' },
  fetch: nativeWrite('Fetching remote branches'),
  'checkout-branch': nativeWrite('Checking out branch'),
  'new-branch': nativeWrite('Creating branch'),
  'new-branch-checkout': nativeWrite('Creating and checking out branch'),
  'new-branch-from': nativeWrite('Creating and checking out branch'),
  'merge-current': nativeWrite('Merging branch'),
  'rebase-current': nativeWrite('Rebasing branch'),
  'rename-current-branch': nativeWrite('Renaming branch'),
  'delete-local-branch': nativeWrite('Deleting branch'),
  'delete-remote-branch': nativeWrite('Deleting remote branch'),
  'publish-branch': nativeWrite('Publishing branch'),
  'create-tag': nativeWrite('Creating tag'),
  'delete-tag': nativeWrite('Deleting tag'),
  'delete-remote-tag': nativeWrite('Deleting remote tag'),
  'push-tags': nativeWrite('Pushing tags'),
} satisfies Record<
  SourceControlRepositoryAction,
  SourceControlWriteDescription
>;

export function isRepositoryAction(
  request: SourceControlRequest,
): request is Extract<
  SourceControlRequest,
  { kind: SourceControlRepositoryAction }
> {
  return isSourceControlRepositoryAction(request.kind);
}

export async function runRepositoryAction(options: {
  runtime: SourceControlBackend;
  model: SourceControlModel;
  request: { repositoryId: string; kind: SourceControlRepositoryAction };
}): Promise<SourceControlWriteOutcome> {
  const { runtime, model, request } = options;
  const id = request.repositoryId;
  const repository = requireLiveRepository(runtime, model, id);
  const beforeWrite = () => {
    if (requireLiveRepository(runtime, model, id) !== repository)
      throw new Error('The repository changed. Select it again.');
  };

  if (request.kind === 'new-branch') {
    const branch = await runtime.prepareBranchCreation(id);
    const name = await sourceControlInput(() => {
      beforeWrite();

      return askBranchName();
    });

    if (name === null) return 'cancelled';
    await branch.write({ name, beforeWrite });

    return;
  }

  if (request.kind === 'push') {
    const outcome = await runtime.push({ id, beforeWrite });

    if (!outcome) return 'cancelled';
    const { branch, upstream } = outcome;

    showOperationInfo(
      outcome.kind === 'pushed'
        ? `Pushed "${branch}" to "${upstream}".`
        : `Push finished for "${branch}". Check Git Output to verify "${upstream}".`,
    );

    return outcome.kind === 'unverified' ? 'unverified' : undefined;
  }

  if (request.kind === 'force-push') {
    const push = await runtime.prepareForcePush(id);
    const choice = await sourceControlInput(() => {
      beforeWrite();

      return vscode.window.showWarningMessage(
        `Force push "${push.branch}" to "${push.upstream}"?`,
        {
          modal: true,
          detail: 'This can replace commits on the remote branch.',
        },
        'Force Push',
      );
    });

    if (choice !== 'Force Push') return 'cancelled';
    await push.write(beforeWrite);
    showOperationInfo(`Force-pushed "${push.branch}" to "${push.upstream}".`);

    return;
  }

  const kind = request.kind;

  return sourceControlInput(() => {
    beforeWrite();

    // VS Code's Git command may open its own native picker.
    return runtime.repositoryAction({ id, kind, beforeWrite });
  });
}
