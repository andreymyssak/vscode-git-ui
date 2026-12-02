import type { SourceControlModel } from './model';
import type { RefreshTargets } from './refresh-targets';

/** Only the affected repository's file and conflict reads own Changes activity. */
export class SourceControlReadProgress {
  private readonly pending = new Map<string, Set<string>>();

  constructor(
    private readonly model: SourceControlModel,
    private readonly publish: () => void,
  ) {}

  start(repositoryId: string) {
    const remaining = new Set(['changes', 'operation']);

    this.pending.set(repositoryId, remaining);
    this.model.readActivities.set(repositoryId, {
      repositoryId,
      title: 'Refreshing changes…',
    });

    return () => this.pending.get(repositoryId) === remaining;
  }

  cancel(repositoryId: string): boolean {
    this.model.readActivities.delete(repositoryId);

    return this.pending.delete(repositoryId);
  }

  begin(targets: RefreshTargets): void {
    for (const [repositoryId, sections] of targets) {
      const pending = this.pending.get(repositoryId);

      if (!pending) continue;
      for (const section of sections)
        if (section === 'changes' || section === 'operation')
          pending.add(section);
    }
  }

  settled(repositoryId: string, source: string): void {
    const pending = this.pending.get(repositoryId);

    if (!pending) return;
    pending.delete(source);
    if (!pending.size) this.finish(repositoryId);
  }

  retain(ids: ReadonlySet<string>): void {
    for (const id of this.pending.keys()) if (!ids.has(id)) this.finish(id);
  }

  finish(repositoryId?: string): void {
    if (repositoryId !== undefined) {
      if (this.cancel(repositoryId)) this.publish();

      return;
    }

    const hadPending = this.pending.size > 0;

    this.pending.clear();
    this.model.readActivities.clear();
    if (hadPending) this.publish();
  }
}
