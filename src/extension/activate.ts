import * as vscode from 'vscode';

import {
  commandId,
  EMPTY_DOCUMENT_SCHEME,
  LOG_VIEW_ID,
  SNAPSHOT_DOCUMENT_SCHEME,
} from '../shared/extension-identity';
import { installDiagnostics } from './diagnostics';
import { getGitApi } from './git/api';
import { registerBlame } from './native/blame-commands';
import { EmptyDocumentProvider } from './native/empty-document';
import { SnapshotDocumentProvider } from './native/snapshot-document';
import { registerSourceControlViews } from './native/source-control-views';
import { GitViewProvider } from './panel/provider';

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('Git UI', { log: true });

  context.subscriptions.push(
    log,
    installDiagnostics((level, entry) => log[level](entry)),
    vscode.commands.registerCommand(commandId('show-output'), () =>
      log.show(true),
    ),
  );
  registerSourceControlViews(context);
  const provider = new GitViewProvider(
    context.extensionUri,
    context.globalStorageUri,
  );

  context.subscriptions.push(provider);
  registerBlame(context, provider);

  for (const kind of [
    'update-branch',
    'merge-branch',
    'rebase-branch',
    'create-worktree',
    'checkout',
    'create-branch',
    'create-branch-checkout',
    'rename-branch',
    'delete-branch',
    'delete-branches',
    'copy-branch',
  ] as const)
    context.subscriptions.push(
      vscode.commands.registerCommand(
        commandId(kind),
        async (value: unknown) => {
          try {
            await provider.executeBranchAction(kind, value);
          } catch (error) {
            await vscode.window.showErrorMessage(
              error instanceof Error ? error.message : String(error),
              'Dismiss',
            );
          }
        },
      ),
    );
  for (const kind of [
    'copy-sha',
    'cherry-pick',
    'cherry-pick-files',
    'revert-files',
    'edit-commit-message',
    'squash-commits',
    'branch-from-commit',
    'tag-from-commit',
    'drop-commits',
  ] as const)
    context.subscriptions.push(
      vscode.commands.registerCommand(
        commandId(kind),
        async (value: unknown) => {
          try {
            await provider.executeCommitAction(kind, value);
          } catch (error) {
            await vscode.window.showErrorMessage(
              error instanceof Error ? error.message : String(error),
              'Dismiss',
            );
          }
        },
      ),
    );
  for (const kind of [
    'open-worktree-new',
    'open-worktree-current',
    'delete-worktrees',
  ] as const)
    context.subscriptions.push(
      vscode.commands.registerCommand(
        commandId(kind),
        async (value: unknown) => {
          try {
            await provider.executeWorktreeAction(kind, value);
          } catch (error) {
            await vscode.window.showErrorMessage(
              error instanceof Error ? error.message : String(error),
              'Dismiss',
            );
          }
        },
      ),
    );
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(
      EMPTY_DOCUMENT_SCHEME,
      new EmptyDocumentProvider(),
    ),
    vscode.workspace.registerTextDocumentContentProvider(
      SNAPSHOT_DOCUMENT_SCHEME,
      new SnapshotDocumentProvider(),
    ),
    vscode.window.registerWebviewViewProvider(LOG_VIEW_ID, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  void showInitialLog(context.workspaceState).catch(() => {
    // Leave setup and Git errors to the view when the user opens it.
  });
}

export async function showInitialLog(state: vscode.Memento): Promise<void> {
  const key = 'logOpened';

  if (
    !vscode.workspace.isTrusted ||
    !vscode.workspace.workspaceFolders?.length ||
    state.get(key)
  )
    return;
  const { api } = await getGitApi();

  if (!api.repositories.length) return;
  await vscode.commands.executeCommand(`${LOG_VIEW_ID}.focus`, {
    preserveFocus: true,
  });
  await state.update(key, true);
}
