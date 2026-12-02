import assert from 'node:assert/strict';

import { expect } from '@playwright/test';
import * as vscode from 'vscode';

import { getGitApi } from '../../src/extension/git/api';
import { LOG_VIEW_ID } from '../../src/shared/extension-identity';
import { selectNativeRepository } from '../fixtures/native-panel';
import { createFixture } from '../fixtures/repository';
import { sourceControlFrame } from '../fixtures/source-control-view';

describe('workbench tab appearance', () => {
  it('applies connected, pill, and classic styling in both Git UI views', async function () {
    const config = vscode.workspace.getConfiguration('workbench');
    const modern = 'experimental.modernUI';
    const style = 'experimental.modernUIEditorTabStyle';

    if (config.inspect<boolean>(modern)?.defaultValue === undefined)
      this.skip();

    const settings = [modern, style, 'colorCustomizations'].map((key) => ({
      key,
      previous: config.inspect<unknown>(key)?.globalValue,
    }));
    const update = (key: string, value: unknown) =>
      config.update(key, value, vscode.ConfigurationTarget.Global);
    const fixture = await createFixture({ prefix: 'git-ui tab appearance ' });
    const root = vscode.Uri.file(fixture.root);

    try {
      await update(modern, true);
      await update(style, 'connected');
      await update('colorCustomizations', {
        'panelTitle.activeBorder': '#137ac2',
        'panelTitle.inactiveForeground': '#657483',
        'panel.background': '#222931',
        'sideBar.background': '#292631',
        'modernTab.activeBackground': '#4a5664',
      });
      const access = await getGitApi();
      const repository = await access.api.openRepository(root);

      assert.ok(repository);
      await repository.status();
      await vscode.commands.executeCommand(`${LOG_VIEW_ID}.focus`);
      const log = await selectNativeRepository(root.toString());
      const changes = await sourceControlFrame();
      const groups = [
        {
          frame: log,
          active: 'Log',
          inactive: 'Worktrees',
          fill: 'rgb(34, 41, 49)',
        },
        {
          frame: changes,
          active: 'Commit',
          inactive: 'Stashes',
          fill: 'rgb(41, 38, 49)',
        },
      ];

      for (const { frame, active, inactive, fill } of groups) {
        const selected = frame.getByRole('tab', { name: active, exact: true });
        const adjacent = frame.getByRole('tab', {
          name: inactive,
          exact: true,
        });

        await expect(selected).toHaveCSS('border-top-left-radius', '7px');
        await expect(selected).toHaveCSS('border-bottom-left-radius', '0px');
        await expect(selected).toHaveCSS('background-color', fill);
        await expect(adjacent).toHaveCSS('color', 'rgb(101, 116, 131)');
        const [selectedBounds, adjacentBounds] = await Promise.all([
          selected.boundingBox(),
          adjacent.boundingBox(),
        ]);

        assert.ok(selectedBounds && adjacentBounds);
        assert.equal(selectedBounds.y, adjacentBounds.y);
      }

      await update(style, 'pill');
      for (const { frame, active } of groups) {
        const selected = frame.getByRole('tab', { name: active, exact: true });

        await expect(selected).toHaveCSS('border-bottom-left-radius', '5px');
        await expect(selected).toHaveCSS(
          'background-color',
          'rgb(74, 86, 100)',
        );
      }

      await update(modern, false);
      for (const { frame, active } of groups) {
        const selected = frame.getByRole('tab', { name: active, exact: true });

        await expect(selected).toHaveCSS('border-top-left-radius', '0px');
        await expect(selected).toHaveCSS(
          'border-bottom-color',
          'rgb(19, 122, 194)',
        );
      }
    } finally {
      for (const { key, previous } of settings) await update(key, previous);
      await fixture.dispose();
    }
  });
});
