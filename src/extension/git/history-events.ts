import type { GitRef, GitRepository } from './api';
import { backgroundRead } from './background-read';

type HistoryRepository = Pick<GitRepository, 'getRefs'> & {
  state: Pick<GitRepository['state'], 'HEAD' | 'worktrees' | 'remotes'>;
};

/** Status also fires for editor/index activity; only history metadata revokes a query. */
export function historyChangeFilter(
  repository: HistoryRepository,
  changed: () => void,
  shallow: (signal: AbortSignal) => Promise<string | null> = () =>
    Promise.resolve('complete'),
): { check(): Promise<void>; settled(): Promise<void>; dispose(): void } {
  const owner = new AbortController();
  const ref = (value: GitRef | undefined) =>
    value
      ? [value.type, value.name, value.commit, value.remote, value.upstream]
      : null;
  const snapshot = () => {
    const metadata = {
      head: ref(repository.state.HEAD),
      worktrees: [...repository.state.worktrees].sort((left, right) =>
        left.path.localeCompare(right.path),
      ),
      remotes: [...repository.state.remotes].sort((left, right) =>
        left.name.localeCompare(right.name),
      ),
    };

    // state.refs is deprecated and returns an empty array in the supported VS Code.
    return backgroundRead(async (signal) => {
      const [refs, ancestry] = await Promise.all([
        repository.getRefs({}),
        shallow(signal),
      ]);

      if (ancestry === null) return null;

      return JSON.stringify({
        ...metadata,
        shallow: ancestry,
        // Git ref names that collate equally can still identify different refs.
        refs: refs.map((value) => JSON.stringify(ref(value))).sort(),
      });
    }, owner.signal).catch(() => null);
  };

  let previous: string | null | undefined;
  let pending: Promise<void> | null = null;
  let dirty = true;
  let active = true;
  let branch = repository.state.HEAD?.name;
  let checkoutNotified = false;
  const schedule = () => {
    if (pending || !active) return;
    pending = Promise.resolve()
      .then(async () => {
        while (dirty && active) {
          dirty = false;
          const current = await snapshot();

          if (!active) return;
          const notify =
            !checkoutNotified &&
            previous !== undefined &&
            (previous === null || current === null || previous !== current);

          previous = current;
          if (!dirty) checkoutNotified = false;
          if (notify) changed();
        }
      })
      .finally(() => {
        pending = null;
        if (dirty && active) schedule();
      });
  };

  const settled = async () => {
    while (active && pending) await pending;
  };

  schedule();

  return {
    settled,
    check() {
      if (active) {
        dirty = true;
        schedule();
        const current = repository.state.HEAD?.name;

        if (current !== branch) {
          branch = current;
          // Start the checkout refresh before scanning refs. History still waits for settlement.
          checkoutNotified = true;
          changed();
        }
      }

      return settled();
    },
    dispose() {
      active = false;
      owner.abort();
      dirty = false;
      previous = undefined;
    },
  };
}
