import { hasErrorCode } from '../../shared/validation';
import type { BranchUpdateExecution } from './branch-update';
import type { BranchUpdate } from './branch-update-target';
import type { GitCli } from './cli';
import { repositoryOperations } from './operation-queue';
import {
  repositoryOperationDirectory,
  withRepositoryFetch,
  withRepositoryOperation,
} from './repository-operations';

export class BranchUpdateOperations {
  private readonly upstreams = new Map<string, Promise<string>>();

  constructor(private readonly cli: Pick<GitCli, 'run'>) {}

  async run<T>(
    id: string,
    target: BranchUpdate,
    action: (execution: BranchUpdateExecution) => Promise<T>,
    signal?: AbortSignal,
    progress?: (phase: 'waiting' | 'running') => Promise<void>,
  ): Promise<T> {
    const directory = await repositoryOperationDirectory(this.cli, id, signal);
    const key = JSON.stringify([directory, target.refId]);

    return repositoryOperations.run(`update:${key}`, async () => {
      signal?.throwIfAborted();
      await progress?.('running');

      return action({
        write: async (write) => {
          await progress?.('waiting');

          return withRepositoryOperation(this.cli, id, write, signal, () =>
            progress?.('running'),
          );
        },
        fetch: async (remote, ref, load) => {
          signal?.throwIfAborted();
          await progress?.('waiting');
          const fetched = await this.fetch(
            id,
            directory,
            remote,
            ref,
            target.expectedUpstream,
            async () => {
              await progress?.('running');

              return load();
            },
          );

          signal?.throwIfAborted();
          await progress?.('running');

          return fetched;
        },
      });
    });
  }

  private async fetch(
    id: string,
    directory: string,
    remote: string,
    ref: string,
    upstream: string,
    load: () => Promise<string>,
  ): Promise<string> {
    // Linked worktrees can configure different URLs for a remote of the same name.
    const key = JSON.stringify([directory, id, remote, ref, upstream]);
    const existing = this.upstreams.get(key);

    if (existing) return existing;
    const pending = withRepositoryFetch(directory, async () => {
      if (await this.canRunOutsideWriteQueue(id, remote, upstream))
        return load();

      return withRepositoryOperation(this.cli, id, load);
    });

    this.upstreams.set(key, pending);
    try {
      return await pending;
    } finally {
      this.upstreams.delete(key);
    }
  }

  // A targeted native fetch can also use configured ref mappings and prune tags.
  private async canRunOutsideWriteQueue(
    id: string,
    remote: string,
    upstream: string,
  ) {
    if (!upstream.startsWith('refs/remotes/')) return false;
    try {
      const keys = (
        await this.cli.run(id, [
          'config',
          '--null',
          '--get-regexp',
          '^(fetch\\.prunetags|remote\\..*\\.(fetch|prunetags))$',
        ])
      )
        .split('\0')
        .map((entry) => entry.split('\n', 2));
      const hasTagPruning = keys.some(
        ([key, value]) =>
          (key === 'fetch.prunetags' || key === `remote.${remote}.prunetags`) &&
          !/^(?:false|no|off|0)$/i.test(value ?? ''),
      );
      const specs = keys.flatMap(([key, value]) =>
        key === `remote.${remote}.fetch` && value ? [value] : [],
      );

      return (
        !hasTagPruning &&
        specs.length > 0 &&
        specs.every(
          (spec) =>
            spec.startsWith('^') ||
            spec.split(':')[1]?.startsWith('refs/remotes/'),
        )
      );
    } catch (error) {
      if (!hasErrorCode(error, 1)) throw error;

      return false;
    }
  }
}
