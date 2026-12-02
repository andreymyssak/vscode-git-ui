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
import { isRecord } from '../../src/shared/validation';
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
      const repositoryId = root.toString();
      const frame = await selectNativeRepository(repositoryId);
      const contextFor = async ({
        target,
        currentBranch,
        afterGeneration = -1,
      }: {
        target: string;
        currentBranch: string;
        afterGeneration?: number;
      }) => {
        let ready:
          { context: Record<string, unknown>; generation: number } | undefined;

        await expect
          .poll(
            async () => {
              const [encodedTarget, encodedCurrent] = await frame.evaluate(
                ({ target, currentBranch }) =>
                  [target, currentBranch].map((branch) =>
                    document
                      .querySelector(
                        `[data-ref="refs/heads/${CSS.escape(branch)}"]`,
                      )
                      ?.getAttribute('data-vscode-context'),
                  ),
                { target, currentBranch },
              );

              if (!encodedTarget || !encodedCurrent) return false;
              const context: unknown = JSON.parse(encodedTarget);
              const current: unknown = JSON.parse(encodedCurrent);

              if (
                !isRecord(context) ||
                !isRecord(current) ||
                context.repositoryId !== repositoryId ||
                current.repositoryId !== repositoryId ||
                context.logOperationBusy !== false ||
                current.logOperationBusy !== false ||
                context.refCurrent !== false ||
                current.refCurrent !== true ||
                typeof context.generation !== 'number' ||
                context.generation <= afterGeneration ||
                current.generation !== context.generation
              )
                return false;

              ready = { context, generation: context.generation };

              return true;
            },
            {
              message: `Log shows ${target} ready while ${currentBranch} is current`,
              timeout: 15000,
            },
          )
          .toBe(true);
        assert.ok(ready);

        return ready;
      };

      const checkout = await contextFor({
        target: topic,
        currentBranch: 'main',
      });

      await vscode.commands.executeCommand(
        commandId('checkout'),
        checkout.context,
      );
      await expect
        .poll(
          async () =>
            (await fixture.runGit(['branch', '--show-current'])).trim(),
          {
            message: 'Git checks out the requested topic branch',
            timeout: 15000,
          },
        )
        .toBe(topic);

      const deletion = await contextFor({
        target: unmerged,
        currentBranch: topic,
        afterGeneration: checkout.generation,
      });

      await vscode.commands.executeCommand(
        commandId('delete-branch'),
        deletion.context,
      );
      assert.ok(await fixture.runGit(['rev-parse', `refs/heads/${unmerged}`]));
      await vscode.commands.executeCommand('notifications.hideToasts');
      await frame.getByRole('tab', { name: 'Debug', exact: true }).click();
      const debug = frame.getByRole('tabpanel', { name: 'Debug' });
      const entries = debug.locator('pre');
      const expectEntry = (pattern: string | RegExp, message: string) =>
        expect
          .poll(
            async () => {
              const [text = ''] = await entries.allTextContents();

              return typeof pattern === 'string'
                ? text.includes(pattern)
                : pattern.test(text);
            },
            { message, timeout: 15000 },
          )
          .toBe(true);

      await expectEntry('Git UI', 'Debug shows the Git UI report header');
      await expectEntry(
        /checkout \(operation\.finished\) {2}OK elapsed=\d+ms/,
        'Debug records the successful checkout with its duration',
      );
      await expectEntry(
        /ERROR {2}delete-branch \(operation\.finished\) {2}elapsed=\d+ms/,
        'Debug records the failed branch deletion with its duration',
      );
      await expectEntry(
        'BranchNotFullyMerged',
        'Debug records the reason Git refused the branch deletion',
      );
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
      await expectEntry(
        unmerged,
        'Debug shows the branch name in the error details',
      );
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
      await frame.getByRole('tab', { name: 'Log', exact: true }).click();
    } finally {
      await vscode.env.clipboard.writeText(clipboard);
      await vscode.commands.executeCommand('git.close', root);
      await fixture.dispose();
    }
  }).timeout(60000);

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
      const picker = changes.getByRole('combobox', { name: 'Repository' });

      if (await picker.isVisible()) await picker.selectOption(root.toString());
      await expect
        .poll(async () =>
          changes
            .locator('[data-source-control]')
            .evaluate(
              (pane, repositoryId) =>
                JSON.parse(pane.getAttribute('data-vscode-context') ?? '{}')
                  .repositoryId === repositoryId,
              root.toString(),
            ),
        )
        .toBe(true);
      await vscode.commands.executeCommand('notifications.clearAll');

      const checkbox = changes.getByRole('checkbox', {
        name: 'Include sample.txt',
      });

      await checkbox.click();
      await expect(checkbox).toBeChecked();
      await changes
        .getByRole('textbox', { name: 'Commit message' })
        .fill('Private checked commit draft');
      await changes.getByRole('button', { name: /^Commit(?: to |$)/ }).click();

      await vscode.commands.executeCommand(`${LOG_VIEW_ID}.focus`);
      const frame = await selectNativeRepository(root.toString());

      await frame.getByRole('tab', { name: 'Debug', exact: true }).click();
      const debug = frame.getByRole('tabpanel', { name: 'Debug' });

      await expect
        .poll(
          async () =>
            (await debug.locator('pre').allTextContents()).some((text) =>
              text.includes(hookFailure),
            ),
          {
            timeout: 30000,
            message: 'Debug shows the fixture pre-commit hook failure',
          },
        )
        .toBe(true);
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
