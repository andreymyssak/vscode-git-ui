import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';

import type { Frame } from '@playwright/test';
import { expect } from '@playwright/test';
import * as vscode from 'vscode';

import { getGitApi } from '../../../src/extension/git/api';
import { sourceControlCommandId } from '../../../src/shared/extension-identity';
import { activateNativeButton } from '../../fixtures/native-menu';
import { createFixture } from '../../fixtures/repository';
import { sourceControlFrame } from '../../fixtures/source-control-view';

export async function run(): Promise<string[]> {
  const fixture = await createFixture({ prefix: 'git-ui-force-push-' });
  const other = await createFixture({ prefix: 'git-ui-force-push-other-' });
  const root = vscode.Uri.file(fixture.root);
  const remote = fixture.root + '-remote.git';
  const remoteBranch = '-review';
  const remoteRef = `refs/heads/${remoteBranch}`;
  const tip = async () =>
    (
      await fixture.runGit(['--git-dir', remote, 'rev-parse', remoteRef])
    ).trim();
  let frame: Frame | undefined;
  let pending: Thenable<unknown> | undefined;

  try {
    await fixture.runGit(['init', '--bare', remote]);
    await fixture.runGit(['remote', 'add', 'origin', remote]);
    await fixture.runGit(['push', '-u', 'origin', `main:${remoteRef}`]);
    const published = await tip();

    await fixture.runGit(['commit', '--amend', '-m', 'Rewritten']);
    const rewritten = (await fixture.runGit(['rev-parse', 'HEAD'])).trim();

    await fixture.runGit(['config', 'push.followTags', 'true']);
    await fixture.runGit(['tag', '-am', 'Local tag', 'local-tag']);
    const access = await getGitApi();
    const repository = await access.api.openRepository(root);

    assert.ok(repository);
    await repository.status();
    await vscode.commands.executeCommand(
      sourceControlCommandId('refresh-changes'),
    );
    frame = await sourceControlFrame();
    const page = frame.page();
    const prompt = page.locator('.monaco-dialog-box').filter({
      hasText: `Force push "main" to "origin/${remoteBranch}"?`,
    });
    const openPrompt = async () => {
      pending = vscode.commands.executeCommand(
        sourceControlCommandId('force-push'),
      );
      await expect(prompt).toBeVisible();
    };

    const answer = async (label: 'Cancel' | 'Force Push') => {
      await activateNativeButton(
        prompt.getByRole('button', { name: label, exact: true }),
      );
      await pending;
      pending = undefined;
      await expect(prompt).toBeHidden();
    };

    await openPrompt();
    await answer('Cancel');
    assert.equal(await tip(), published);

    await openPrompt();
    await answer('Force Push');
    assert.equal(await tip(), rewritten);
    assert.equal(
      await fixture.runGit(['--git-dir', remote, 'tag', '--list']),
      '',
    );
    await vscode.commands.executeCommand('notifications.showList');
    await expect(
      page.getByRole('dialog', {
        name: /^Info: Force-pushed "main" to "origin\/-review"/,
      }),
    ).toBeVisible();
    await vscode.commands.executeCommand('notifications.clearAll');
    await vscode.commands.executeCommand('notifications.hideList');

    await fixture.runGit(['commit', '--amend', '-m', 'Rewritten again']);
    await openPrompt();
    await other.runGit(['fetch', remote, remoteRef]);
    const incoming = (
      await other.runGit([
        'commit-tree',
        'FETCH_HEAD^{tree}',
        '-p',
        'FETCH_HEAD',
        '-m',
        'Incoming',
      ])
    ).trim();

    await other.runGit(['push', remote, `${incoming}:${remoteRef}`]);
    await answer('Force Push');
    assert.equal(await tip(), incoming);
    await vscode.commands.executeCommand('notifications.showList');
    const rejected = page.getByRole('dialog', {
      name: /^Error: The remote branch changed\. Fetch and review its commits before force-pushing\./,
    });

    try {
      await expect(rejected).toBeVisible();
    } catch (error) {
      const notifications = await page
        .locator('.notification-list-item-message, .monaco-alert')
        .allTextContents();

      throw new Error(
        `Force Push rejection messages: ${JSON.stringify(notifications)}`,
        { cause: error },
      );
    }

    return [
      'Force Push confirmation can be canceled',
      'Force Push rewrites only the tracked branch, including a leading dash',
      'Force Push rejects a changed remote tip',
    ];
  } finally {
    if (pending) {
      await frame?.page().keyboard.press('Escape');
      await pending;
    }

    await vscode.commands.executeCommand('notifications.clearAll');
    await vscode.commands.executeCommand('notifications.hideList');
    await vscode.commands.executeCommand('git.close', root);
    await fixture.dispose();
    await other.dispose();
    await rm(remote, { recursive: true, force: true });
  }
}
