import * as vscode from 'vscode';

import { EXTENSION_ID } from '../../shared/extension-identity';
import type { PanelBody, RequestBody, Result } from '../../shared/messages';
import { isRecord } from '../../shared/validation';
import { diagnostics } from '../diagnostics';

type DiagnosticMode = Extract<RequestBody, { kind: 'diagnostics' }>['mode'];

type DiagnosticBody = Extract<
  PanelBody,
  { kind: 'diagnostics' | 'diagnostics-copy' }
>;

function reportHeader(): string {
  const manifest: unknown =
    vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON;
  const version =
    isRecord(manifest) && typeof manifest.version === 'string'
      ? manifest.version
      : 'unknown';

  return `Git UI ${version} | VS Code ${vscode.version} | ${process.platform} ${process.arch}`;
}

export function attachPanelDiagnostics(view: vscode.WebviewView) {
  let selected = false;
  let unsubscribe: (() => void) | undefined;
  let pending: NodeJS.Timeout | undefined;
  let closed = false;
  let header: string | undefined;
  const report = (
    mode: NonNullable<Parameters<typeof diagnostics.snapshot>[0]>,
  ) => {
    header ??= reportHeader();
    const snapshot = diagnostics.snapshot(mode);

    return { ...snapshot, text: `${header}\n\n${snapshot.text}` };
  };

  const send = (requestId: string, body: DiagnosticBody) => {
    if (closed) return;
    const message: Result<DiagnosticBody> = {
      requestId,
      repositoryId: '',
      generation: 0,
      body,
    };

    void Promise.resolve(view.webview.postMessage(message)).catch(
      () => undefined,
    );
  };

  const publish = () => {
    if (!closed && selected && view.visible)
      send('diagnostics', { kind: 'diagnostics', ...report('view') });
  };

  const updateSubscription = () => {
    if (!closed && selected && view.visible) {
      unsubscribe ??= diagnostics.subscribe(() => {
        pending ??= setTimeout(() => {
          pending = undefined;
          publish();
        }, 250);
      });
      publish();
    } else {
      unsubscribe?.();
      unsubscribe = undefined;
      if (pending) clearTimeout(pending);
      pending = undefined;
    }
  };

  return {
    handle(requestId: string, mode: DiagnosticMode) {
      if (mode === 'copy' || mode === 'copy-errors') {
        if (closed) return;
        if (!selected || !view.visible) {
          send(requestId, { kind: 'diagnostics-copy', outcome: 'error' });

          return;
        }

        const snapshot = report(mode === 'copy' ? 'report' : 'errors');

        if (mode === 'copy-errors' && !snapshot.hasErrorDetails) {
          send(requestId, { kind: 'diagnostics-copy', outcome: 'error' });

          return;
        }

        void vscode.env.clipboard.writeText(snapshot.text).then(
          () =>
            send(requestId, { kind: 'diagnostics-copy', outcome: 'success' }),
          () => send(requestId, { kind: 'diagnostics-copy', outcome: 'error' }),
        );

        return;
      }

      selected = mode === 'subscribe';
      updateSubscription();
    },
    visibility: updateSubscription,
    dispose() {
      closed = true;
      updateSubscription();
    },
  };
}
