import type { ReviewedAction } from './actions';
import type { QuerySession } from './queries';

/** Freeze displayed targets; a queued intent must never adopt replacement history. */
export function queuedActionCurrent(
  action: ReviewedAction,
  session: QuerySession,
): () => boolean {
  const snapshot = () => {
    const ref =
      'refId' in action && action.refId
        ? session.refs.get(action.refId)
        : undefined;

    // Optional tracking counts can arrive after the displayed target is usable.
    const reference = ref ? [ref.id, ref.sha] : null;
    const head = [
      session.repositoryInfo?.branch,
      session.repositoryInfo?.headSha,
    ];

    switch (action.kind) {
      case 'delete-worktrees':
        return action.worktreeIds.map((id) => session.worktrees.get(id));
      case 'cherry-pick-files':
      case 'revert-files':
        return [
          head,
          session.selection,
          action.fileIds.map((id) => session.files.get(id)),
        ];
      case 'copy-sha':
      case 'cherry-pick':
      case 'branch-from-commit':
      case 'tag-from-commit':
      case 'edit-commit-message':
      case 'cherry-pick-commits':
      case 'squash-commits':
      case 'drop-commits':
        return [
          head,
          session.selectedSha,
          session.selectedShas,
          ('shas' in action ? action.shas : [action.sha]).map((sha) =>
            session.commits.get(sha),
          ),
        ];
      case 'merge-branch':
      case 'rebase-branch':
        return [head, reference];
      case 'create-worktree':
        return action.refId ? reference : head;
      case 'checkout':
      case 'create-branch':
      case 'create-branch-checkout':
      case 'rename-branch':
      case 'copy-branch':
        return reference;
      case 'fetch-all':
        return null;
      default: {
        const exhaustive: never = action;

        return exhaustive;
      }
    }
  };

  const captured = JSON.stringify(snapshot());

  return () => JSON.stringify(snapshot()) === captured;
}
