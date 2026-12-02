import * as vscode from 'vscode';

import type {
  SourceControlActivity,
  SourceControlRequest,
} from '../../shared/source-control';
import { diagnostics } from '../diagnostics';
import type { SourceControlBackend } from '../git/source-control/index';
import { showOperationError } from '../native/operation-feedback';
import { publishSourceControlContexts } from './context';
import type { SourceControlModel } from './model';
import type { SourceControlReadProgress } from './read-progress';
import { errorMessage } from './state';
import {
  requireLiveRepository,
  type SourceControlWriteOutcome,
} from './writes';

export type SourceControlWriteDescription =
  | string
  | (Pick<SourceControlActivity, 'kind' | 'title'> & {
      refreshNativeStatus?: false;
    });

let writeSequence = 0;

/** Native command completion releases editing; status refresh owns separate activity. */
export async function runSourceControlWrite({
  request,
  description,
  action,
  model,
  reads,
  beforeWrite,
  initialize,
  closed,
  publish,
  refresh,
}: {
  request: { repositoryId: string; kind: SourceControlRequest['kind'] };
  description: SourceControlWriteDescription;
  action: (runtime: SourceControlBackend) => Promise<SourceControlWriteOutcome>;
  model: SourceControlModel;
  reads: SourceControlReadProgress;
  beforeWrite(this: void, id: string): void;
  initialize(this: void): Promise<SourceControlBackend>;
  closed(this: void): boolean;
  publish(this: void): void;
  refresh(this: void, id: string): Promise<void>;
}): Promise<void> {
  const { repositoryId: id, kind: actionKind } = request;
  const { title, kind } =
    typeof description === 'string'
      ? { title: description, kind: undefined }
      : description;

  const metadata = {
    repositoryId: id,
    requestId: `source-control:${++writeSequence}`,
    area: 'source-control',
    action: actionKind,
  } satisfies Parameters<typeof diagnostics.record>[1];
  const accepted = performance.now();

  if (model.isWriting(id)) {
    diagnostics.record('operation.duplicate', {
      ...metadata,
      outcome: 'superseded',
    });

    return;
  }

  diagnostics.record('operation.accepted', metadata);
  model.writeActivities.set(id, {
    repositoryId: id,
    title,
    ...(kind && { kind }),
  });
  reads.cancel(id);
  beforeWrite(id);
  model.error = null;
  publish();
  let runtime: SourceControlBackend | null = null;
  let completed = false;
  let outcome: Exclude<SourceControlWriteOutcome, void> | 'success' | 'error' =
    'cancelled';
  let failure: unknown;
  let queueMs: number | undefined;
  let writeMs: number | undefined;

  const finish = (refreshMs?: number, refreshError?: unknown) =>
    diagnostics.record('operation.finished', {
      ...metadata,
      outcome: refreshError === undefined ? outcome : 'error',
      error: failure ?? refreshError,
      includeErrorDetail: failure !== undefined && failure !== null,
      elapsedMs: performance.now() - accepted,
      queueMs,
      writeMs,
      refreshMs,
    });

  try {
    await publishSourceControlContexts(model);
    runtime = await initialize();
    if (closed()) return;
    requireLiveRepository(runtime, model, id);
    const current = runtime;

    const result = await vscode.window.withProgress(
      {
        location:
          kind === 'push'
            ? vscode.ProgressLocation.Notification
            : vscode.ProgressLocation.SourceControl,
        title,
      },
      async () => {
        const started = performance.now();

        queueMs = started - accepted;
        diagnostics.record('operation.started', { ...metadata, queueMs });
        try {
          return await action(current);
        } finally {
          writeMs = performance.now() - started;
        }
      },
    );

    outcome = result ?? 'success';
    completed = true;
  } catch (error) {
    outcome = 'error';
    failure = error;
    throw error;
  } finally {
    if (writeMs !== undefined)
      diagnostics.record('operation.write-finished', {
        ...metadata,
        outcome,
        error: failure,
        writeMs,
      });
    // Native menus must be enabled before the webview exposes editable rows.
    model.writeActivities.delete(id);
    const current = !closed() && runtime ? reads.start(id) : null;

    let refreshOwnsCompletion = false;

    try {
      await publishSourceControlContexts(model);
      if (runtime && current?.() && !closed()) {
        const backend = runtime;

        refreshOwnsCompletion = true;
        void (async () => {
          const started = performance.now();
          let refreshError: unknown;

          try {
            if (
              !completed ||
              typeof description === 'string' ||
              description.refreshNativeStatus !== false
            ) {
              try {
                await backend.status(id);
              } catch (error) {
                /* A repository can close during its command. */
                refreshError = error;
              }
            }

            if (closed() || !current()) return;
            await refresh(id);
          } catch (error) {
            refreshError = error;
            if (closed() || !current()) return;
            model.error = errorMessage(error);
            reads.finish(id);
            publish();
            void showOperationError(model.error, true);
          } finally {
            finish(performance.now() - started, refreshError);
          }
        })();
      }

      publish();
    } finally {
      if (!refreshOwnsCompletion) finish();
    }
  }
}
