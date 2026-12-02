import * as vscode from 'vscode';

import type {
  PanelBody,
  Result,
  WorkbenchTabStyle,
} from '../../shared/messages';

const modern = 'experimental.modernUI';
const style = 'experimental.modernUIEditorTabStyle';

function tabStyle(): WorkbenchTabStyle {
  const config = vscode.workspace.getConfiguration('workbench');

  if (config.get<boolean>(modern) !== true) return 'classic';

  return config.get<string>(style) === 'pill' ? 'pill' : 'connected';
}

export function attachWorkbenchTabs(webview: vscode.Webview) {
  const initial = tabStyle();
  const publish = (current: WorkbenchTabStyle) => {
    const result: Result<PanelBody> = {
      requestId: 'workbench-tab-style',
      repositoryId: '',
      generation: 0,
      body: { kind: 'workbench-tab-style', style: current },
    };

    void Promise.resolve(webview.postMessage(result)).catch(() => undefined);
  };

  const subscription = vscode.workspace.onDidChangeConfiguration((event) => {
    if (
      event.affectsConfiguration(`workbench.${modern}`) ||
      event.affectsConfiguration(`workbench.${style}`)
    )
      publish(tabStyle());
  });

  return {
    initial,
    ready: () => {
      const current = tabStyle();

      if (current !== initial) publish(current);
    },
    dispose: () => {
      subscription.dispose();
    },
  };
}
