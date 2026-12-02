import { isBranchDeletionSelection } from '../../shared/branch-selection';
import { extensionIdentity } from '../../shared/extension-identity';
import type {
  BranchDeletionTarget,
  OperationResult,
  Reference,
} from '../../shared/model';
import { diagnostics } from '../diagnostics';
import type { GitApiAccess } from './api';
import type { BranchRestores, DeletedBranch } from './branch-restore';
import type { GitCli } from './cli';
import { readReference, readReferences } from './resolve';

async function readDeletionTarget(
  access: GitApiAccess,
  id: string,
  target: BranchDeletionTarget,
): Promise<Reference> {
  const ref = await readReference(access, id, target.refId);

  if (!ref || ref.sha !== target.expectedSha)
    throw new Error(
      'The selected reference changed. Refresh and select it again.',
    );
  if (ref.kind !== 'local') throw new Error('Delete requires a local branch.');

  return ref;
}

export async function deleteBranch(
  access: GitApiAccess,
  cli: Pick<GitCli, 'run'>,
  restores: BranchRestores,
  id: string,
  target: BranchDeletionTarget,
  context?: AbortSignal,
): Promise<{ record: DeletedBranch; backend: 'api' | 'cli' }> {
  const ref = await readDeletionTarget(access, id, target);

  return deleteReference(access, cli, restores, id, ref, context);
}

async function deleteReference(
  access: GitApiAccess,
  cli: Pick<GitCli, 'run'>,
  restores: BranchRestores,
  id: string,
  ref: Reference,
  context?: AbortSignal,
): Promise<{ record: DeletedBranch; backend: 'api' | 'cli' }> {
  const record = await restores.capture(id, ref);

  await readDeletionTarget(access, id, {
    refId: ref.id,
    expectedSha: ref.sha,
  });
  context?.throwIfAborted();
  if (ref.name.startsWith('-'))
    await cli.run(id, ['branch', '-d', '--', ref.name]);
  else await access.repository(id).deleteBranch(ref.name, false);

  return { record, backend: ref.name.startsWith('-') ? 'cli' : 'api' };
}

export async function deleteBranches(
  access: GitApiAccess,
  cli: Pick<GitCli, 'run'>,
  restores: BranchRestores,
  id: string,
  targets: readonly BranchDeletionTarget[],
  context?: AbortSignal,
): Promise<OperationResult> {
  if (!isBranchDeletionSelection(targets.map((target) => target.refId)))
    throw new Error('Select between 2 and 400 distinct local branches.');
  const repo = access.repository(id);

  await repo.status();
  const refs = new Map(
    (await readReferences(access, id)).map((ref) => [ref.id, ref]),
  );

  const selected = targets.map((target) => {
    const ref = refs.get(target.refId);

    if (!ref || ref.kind !== 'local' || ref.sha !== target.expectedSha)
      throw new Error(
        'A selected branch changed. Refresh and select the branches again.',
      );
    if (ref.name === repo.state.HEAD?.name)
      throw new Error(
        'The current branch cannot be deleted. Select other local branches.',
      );

    return ref;
  });

  const deleted: DeletedBranch[] = [];
  const failures: string[] = [];
  const backends = new Set<'api' | 'cli'>();

  for (const ref of selected) {
    if (context?.aborted) {
      failures.push(
        'The remaining branches were not deleted because the action was cancelled.',
      );
      break;
    }

    try {
      const result = await deleteReference(
        access,
        cli,
        restores,
        id,
        ref,
        context,
      );

      deleted.push(result.record);
      backends.add(result.backend);
    } catch (error) {
      diagnostics.record('operation.failed', {
        area: 'log',
        repositoryId: id,
        action: 'delete-branches',
        outcome: 'error',
        error,
      });
      failures.push(
        `"${ref.name}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const branchRestore = deleted.length
    ? restores.rememberMany(deleted)
    : undefined;
  let refresh = '';

  try {
    await access.repository(id).status();
  } catch {
    refresh = ` ${extensionIdentity.displayName} could not refresh. Use Refresh to reload it.`;
  }

  const message = `${deleted.length ? `Deleted ${deleted.length} branch${deleted.length === 1 ? '' : 'es'}.` : 'No branches were deleted.'}${failures.length ? ` Could not delete: ${failures.join('; ')}` : ''}${refresh}`;

  return {
    kind: failures.length ? 'error' : 'success',
    backend: backends.size === 1 ? [...backends][0]! : null,
    ...(branchRestore ? { branchRestore } : {}),
    message,
  };
}
