import assert from 'node:assert/strict';

import * as vscode from 'vscode';

import { getGitApi } from '../../src/extension/git/api';
import { sourceControlCommandId } from '../../src/shared/extension-identity';
import { createFixture } from '../fixtures/repository';
import { sourceControlFrame } from '../fixtures/source-control-view';

describe('Source Control save latency', () => {
  it('shows a tracked file after it is saved in the editor', async () => {
    const fixture = await createFixture({ prefix: 'git-ui save latency ' });
    const root = vscode.Uri.file(fixture.root);

    try {
      const access = await getGitApi();
      const repository = await access.api.openRepository(root);

      assert.ok(repository);
      await repository.status();
      await vscode.commands.executeCommand(
        sourceControlCommandId('refresh-changes'),
      );
      const frame = await sourceControlFrame();
      const document = await vscode.workspace.openTextDocument(
        vscode.Uri.joinPath(root, 'sample.txt'),
      );
      const row = frame.getByRole('treeitem', {
        name: 'sample.txt',
        exact: true,
      });
      const samples: number[] = [];
      const save = async (text: string, state: 'visible' | 'hidden') => {
        const edit = new vscode.WorkspaceEdit();

        edit.replace(
          document.uri,
          new vscode.Range(0, 0, document.lineCount - 1, 0),
          text,
        );
        assert.ok(await vscode.workspace.applyEdit(edit));
        const start = performance.now();
        const displayed = row.waitFor({ state, timeout: 10000 });
        const saved = await document.save();

        await displayed;
        assert.ok(saved);

        return Math.round(performance.now() - start);
      };

      await row.waitFor({ state: 'hidden' });
      for (let index = 0; index < 3; index++) {
        samples.push(await save(`modified ${index}\n`, 'visible'));
        await save('first\n', 'hidden');
      }

      console.info(
        `SOURCE_CONTROL_SAVE_TO_VISIBLE_MS ${JSON.stringify(samples)}`,
      );
    } finally {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand('git.close', root);
      await fixture.dispose();
      await vscode.commands.executeCommand(
        sourceControlCommandId('refresh-changes'),
      );
    }
  });
});
