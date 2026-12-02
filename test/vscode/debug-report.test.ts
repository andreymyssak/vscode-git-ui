import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect } from '@playwright/test';
import * as vscode from 'vscode';

import { getGitApi } from '../../src/extension/git/api';
import {
  commandId,
  LOG_VIEW_ID,
  sourceControlCommandId,
} from '../../src/shared/extension-identity';
import { selectNativeRepository } from '../fixtures/native-panel';
import { createFixture } from '../fixtures/repository';
import { sourceControlFrame } from '../fixtures/source-control-view';

describe('Git UI Debug', () => {
  it('copies a report of successful and failed Git actions without private names or paths', async () => {
    const topic = 'private-report-topic';
    const unmerged = 'private-unmerged-topic';
    const commitMessage = 'private unmerged commit message';
    const fixture = await createFixture({ prefix: 'git-ui private report ' });
    const root = vscode.Uri.file(fixture.root);
    const clipboard = await vscode.env.clipboard.readText();

    try {
      await fixture.runGit(['branch', topic]);
      await fixture.runGit(['switch', '-c', unmerged]);
      await fixture.runGit(['commit', '--allow-empty', '-m', commitMessage]);
      await fixture.runGit(['switch', 'main']);
      const access = await getGitApi();
      const repository = await access.api.openRepository(root);

      assert.ok(repository);
      await repository.status();
      await vscode.commands.executeCommand(`${LOG_VIEW_ID}.focus`);
      const frame = await selectNativeRepository(root.toString());
      const contextFor = async (name: string): Promise<unknown> => {
        const row = frame.getByRole('treeitem', { name, exact: true });

        await expect(row).toHaveAttribute(
          'data-vscode-context',
          /"logOperationBusy":false/,
        );
        const encoded = await row.getAttribute('data-vscode-context');

        assert.ok(encoded);

        return JSON.parse(encoded);
      };

      const logTab = frame.getByRole('tab', { name: 'Log', exact: true });
      const debugTab = frame.getByRole('tab', { name: 'Debug', exact: true });
      const context = await contextFor(topic);

      await debugTab.click();
      const debug = frame.getByRole('tabpanel', { name: 'Debug' });
      const entries = debug.locator('pre');

      await expect(entries).toContainText('Git UI');
      await vscode.commands.executeCommand(commandId('checkout'), context);
      await expect
        .poll(async () =>
          (await fixture.runGit(['branch', '--show-current'])).trim(),
        )
        .toBe(topic);

      await expect(entries).toContainText(
        /checkout \(operation\.finished\) {2}OK elapsed=\d+ms/,
      );

      await logTab.click();
      const deletion = await contextFor(unmerged);

      await debugTab.click();
      await vscode.commands.executeCommand(
        commandId('delete-branch'),
        deletion,
      );
      await expect(entries).toContainText(
        /ERROR {2}delete-branch \(operation\.finished\) {2}elapsed=\d+ms/,
      );
      await expect(entries).toContainText('BranchNotFullyMerged');
      assert.ok(await fixture.runGit(['rev-parse', `refs/heads/${unmerged}`]));
      await vscode.commands.executeCommand('notifications.hideToasts');
      await debug
        .getByRole('button', { name: 'Copy diagnostic report' })
        .click();
      await expect(debug.getByRole('status')).toHaveText('Report copied.');
      const report = await vscode.env.clipboard.readText();

      assert.match(
        report,
        new RegExp(`Git UI .*VS Code ${vscode.version.replaceAll('.', '\\.')}`),
      );
      assert.match(report, /^\d{4}-\d{2}-\d{2} UTC$/m);
      assert.match(
        report,
        /checkout \(operation\.finished\) {2}OK elapsed=\d+ms/,
      );
      assert.match(report, /ERROR {2}delete-branch .*BranchNotFullyMerged/);
      assert.doesNotMatch(report, /"timestamp"|"gitErrorCode"/);
      for (const privateValue of [topic, unmerged, commitMessage, fixture.root])
        assert.ok(!report.includes(privateValue));
      await expect(entries).toContainText(unmerged);
      await debug.getByRole('button', { name: 'Copy error details' }).click();
      await expect(debug.getByRole('status')).toHaveText(
        'Error details copied.',
      );
      const errors = await vscode.env.clipboard.readText();

      assert.match(errors, /delete-branch \(operation\.failed\)/);
      assert.ok(errors.includes(unmerged));
      assert.doesNotMatch(errors, /checkout \(operation\.finished\)/);
      await frame.locator('#app').screenshot({
        path: join(
          process.env.GIT_UI_TEST_ARTIFACTS ?? fixture.root,
          'debug-report-native.png',
        ),
      });
      await logTab.click();
    } finally {
      await vscode.env.clipboard.writeText(clipboard);
      await fixture.dispose();
    }
  });

  it('shows a failed checked-file commit hook while keeping its details out of the standard report', async () => {
    const fixture = await createFixture({ prefix: 'git-ui debug hook ' });
    const root = vscode.Uri.file(fixture.root);
    const clipboard = await vscode.env.clipboard.readText();
    const hookFailure = 'private-hook-fixture: line 9: node: command not found';

    try {
      const head = await fixture.runGit(['rev-parse', 'HEAD']);

      await writeFile(
        join(fixture.root, '.git', 'hooks', 'pre-commit'),
        `#!/bin/sh\nprintf '%s\\n' '${hookFailure}' >&2\nexit 1\n`,
        { mode: 0o755 },
      );
      await writeFile(
        join(fixture.root, 'sample.txt'),
        'Checked working change\n',
      );
      const access = await getGitApi();
      const repository = await access.api.openRepository(root);

      assert.ok(repository);
      await repository.status();
      await vscode.commands.executeCommand(
        sourceControlCommandId('refresh-changes'),
      );
      const changes = await sourceControlFrame();

      await changes
        .getByRole('checkbox', { name: 'Include sample.txt' })
        .press('Space');
      await changes
        .getByRole('textbox', { name: 'Commit message' })
        .fill('Private checked commit draft');
      await changes.getByRole('button', { name: /^Commit(?: to |$)/ }).click();

      await vscode.commands.executeCommand(`${LOG_VIEW_ID}.focus`);
      const frame = await selectNativeRepository(root.toString());

      await frame.getByRole('tab', { name: 'Debug', exact: true }).click();
      const debug = frame.getByRole('tabpanel', { name: 'Debug' });

      await expect(debug.locator('pre')).toContainText(hookFailure, {
        timeout: 30000,
      });
      assert.equal(await fixture.runGit(['rev-parse', 'HEAD']), head);
      await vscode.commands.executeCommand('notifications.hideToasts');
      await debug
        .getByRole('button', { name: 'Copy diagnostic report' })
        .click();
      await expect(debug.getByRole('status')).toHaveText('Report copied.');
      const report = await vscode.env.clipboard.readText();

      assert.match(
        report,
        /ERROR {2}commit \(operation\.write-finished\).*exit=1/,
      );
      assert.doesNotMatch(
        report,
        /private-hook-fixture|node: command not found|Private checked commit draft/,
      );
      await frame.getByRole('tab', { name: 'Log', exact: true }).click();
    } finally {
      await vscode.env.clipboard.writeText(clipboard);
      await vscode.commands.executeCommand('notifications.clearAll');
      await vscode.commands.executeCommand('git.close', root);
      await fixture.dispose();
    }
  }).timeout(60000);
});
