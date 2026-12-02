import type { PanelBody, RunningLogOperation } from '../../shared/messages';
import { diagnostics } from '../diagnostics';

type Progress = Omit<RunningLogOperation, 'requestId'>;

type Publication = {
  repositoryId: string;
  requestId: string;
  body: Extract<PanelBody, { kind: 'operation-progress' }>;
};

interface Operation {
  repositoryId: string;
  requestId: string;
  description: Pick<Progress, 'label' | 'refIds' | 'section'> | null;
  key?: string;
  independent?: boolean;
  concurrent?: boolean;
  work(this: void, progress: OperationProgress): Promise<void>;
}

export interface OperationProgress {
  refreshing(this: void): Promise<void>;
  git(this: void, phase: 'waiting' | 'running'): Promise<void>;
}

interface PendingOperation {
  operation: Operation;
  phase: 'queued' | Progress['phase'];
}

/** Git writes stay ordered; captured targets can proceed during earlier UI reads. */
export class PanelOperations {
  private readonly active = new Map<string, Map<string, RunningLogOperation>>();

  private readonly completion = new Map<string, Promise<void>>();
  private readonly concurrentWrites = new Map<string, Set<Promise<void>>>();
  private readonly settlements = new Map<string, Set<Promise<void>>>();
  private readonly pending = new Map<string, Map<string, PendingOperation>>();
  private readonly publications = new Map<string, Promise<void>>();

  constructor(
    private readonly deliver: (message: Publication) => Promise<void>,
  ) {}

  private async send(message: Publication): Promise<void> {
    const previous =
      this.publications.get(message.repositoryId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => this.deliver(message));

    this.publications.set(message.repositoryId, next);
    try {
      await next;
    } finally {
      if (this.publications.get(message.repositoryId) === next)
        this.publications.delete(message.repositoryId);
    }
  }

  has(repositoryId: string, key: string): boolean {
    return this.pending.get(repositoryId)?.has(key) ?? false;
  }

  isRefreshing(repositoryId: string): boolean {
    return [...(this.pending.get(repositoryId)?.values() ?? [])].some(
      (item) => item.phase === 'refreshing',
    );
  }

  async run(operation: Operation): Promise<void> {
    const { repositoryId, description, work } = operation;

    if (!description)
      return work({ refreshing: async () => {}, git: async () => {} });
    const key = operation.key ?? operation.requestId;
    const pending =
      this.pending.get(repositoryId) ?? new Map<string, PendingOperation>();

    if (pending.has(key)) {
      diagnostics.record('operation.duplicate', {
        repositoryId,
        requestId: operation.requestId,
      });

      return;
    }

    diagnostics.record('operation.accepted', {
      repositoryId,
      requestId: operation.requestId,
    });
    pending.set(key, { operation, phase: 'queued' });
    this.pending.set(repositoryId, pending);
    const previous = this.completion.get(repositoryId);
    const concurrent =
      this.concurrentWrites.get(repositoryId) ?? new Set<Promise<void>>();
    const settlements =
      this.settlements.get(repositoryId) ?? new Set<Promise<void>>();
    const predecessors = operation.independent ? [] : [...settlements];
    let release: () => void = () => {};

    const writing = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = Promise.allSettled([
      ...(previous ? [previous] : []),
      ...(operation.concurrent ? [] : concurrent),
      ...predecessors,
    ]);
    const completion = ready.then(() => this.perform(operation, key, release));
    const writeCompletion = ready.then(() => writing);

    settlements.add(completion);
    this.settlements.set(repositoryId, settlements);
    if (operation.concurrent) {
      concurrent.add(writeCompletion);
      this.concurrentWrites.set(repositoryId, concurrent);
    } else this.completion.set(repositoryId, writeCompletion);
    try {
      try {
        if (previous || concurrent.size) await this.publish(repositoryId);
      } finally {
        // A failed webview publication cannot release an accepted write's place.
        await completion;
      }
    } finally {
      settlements.delete(completion);
      if (!settlements.size) this.settlements.delete(repositoryId);
      if (operation.concurrent) {
        concurrent.delete(writeCompletion);
        if (!concurrent.size) this.concurrentWrites.delete(repositoryId);
      }

      if (this.completion.get(repositoryId) === writeCompletion)
        this.completion.delete(repositoryId);
    }
  }

  /** Native Restore can be chosen while the deletion is still refreshing. */
  afterCurrent(operation: Operation): Promise<void> {
    return this.run(operation);
  }

  private async perform(
    { repositoryId, requestId, description, work }: Operation,
    key: string,
    release: () => void,
  ): Promise<void> {
    if (!description) return;
    const started = performance.now();

    diagnostics.record('operation.started', { repositoryId, requestId });
    const pending = this.pending.get(repositoryId);
    const entry = pending?.get(key);
    const active =
      this.active.get(repositoryId) ?? new Map<string, RunningLogOperation>();

    if (entry) entry.phase = 'running';
    active.set(key, { ...description, requestId, phase: 'running' });
    this.active.set(repositoryId, active);
    try {
      await this.publish(repositoryId);
      await work({
        refreshing: async () => {
          if (!active.has(key)) return;
          if (entry) entry.phase = 'refreshing';
          active.set(key, { ...description, requestId, phase: 'refreshing' });
          try {
            await this.publish(repositoryId);
          } finally {
            diagnostics.record('operation.write-finished', {
              repositoryId,
              requestId,
            });
            release();
          }
        },
        git: async (phase) => {
          if (!active.has(key)) return;
          if (entry) entry.phase = phase;
          active.set(key, { ...description, requestId, phase });
          await this.publish(repositoryId);
        },
      });
    } finally {
      diagnostics.record('operation.finished', {
        repositoryId,
        requestId,
        elapsedMs: performance.now() - started,
      });
      pending?.delete(key);
      active.delete(key);
      try {
        if (active.size) await this.publish(repositoryId);
        else {
          this.active.delete(repositoryId);
          await this.send({
            repositoryId,
            requestId,
            body: { kind: 'operation-progress', operation: null },
          });
        }
      } finally {
        if (!pending?.size) this.pending.delete(repositoryId);
        release();
      }
    }
  }

  async publish(repositoryId: string): Promise<void> {
    const active = [...(this.active.get(repositoryId)?.entries() ?? [])];
    const primary = active.at(-1);

    if (!primary) return;
    const [key, { requestId, ...progress }] = primary;
    const pending = this.pending.get(repositoryId);
    const concurrent = pending?.get(key)?.operation.concurrent
      ? active
          .slice(0, -1)
          .flatMap(([other, operation]) =>
            pending.get(other)?.operation.concurrent ? [operation] : [],
          )
      : [];
    const queued = [...(pending?.values() ?? [])]
      .filter((item) => item.phase === 'queued')
      .flatMap((item) =>
        item.operation.description ? [item.operation.description] : [],
      );

    await this.send({
      repositoryId,
      requestId,
      body: {
        kind: 'operation-progress',
        operation: {
          ...progress,
          ...(queued.length ? { queued } : {}),
          ...(concurrent.length ? { concurrent } : {}),
        },
      },
    });
  }
}
