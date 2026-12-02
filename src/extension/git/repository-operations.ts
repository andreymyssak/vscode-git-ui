import { realpath } from 'node:fs/promises';

import { readWithCancellation } from '../read-cancellation';
import type { GitCli } from './cli';
import { repositoryOperations } from './operation-queue';

export async function repositoryOperationDirectory(
  cli: Pick<GitCli, 'run'>,
  id: string,
  signal?: AbortSignal,
): Promise<string> {
  const directory = await readWithCancellation(
    async () =>
      realpath(
        (
          await cli.run(
            id,
            ['rev-parse', '--path-format=absolute', '--git-common-dir'],
            signal,
          )
        ).replace(/\r?\n$/, ''),
      ),
    signal,
  );

  return process.platform === 'win32' ? directory.toLowerCase() : directory;
}

export function withRepositoryFetch<T>(
  directory: string,
  action: () => Promise<T>,
): Promise<T> {
  return repositoryOperations.run(`fetch:${directory}`, action);
}

export async function withRepositoryOperation<T>(
  cli: Pick<GitCli, 'run'>,
  id: string,
  action: () => Promise<T>,
  signal?: AbortSignal,
  acquired?: () => void | Promise<void>,
): Promise<T> {
  return repositoryOperations.run(id, async () => {
    signal?.throwIfAborted();
    const directory = await repositoryOperationDirectory(cli, id, signal);

    return repositoryOperations.run(`common:${directory}`, async () => {
      signal?.throwIfAborted();
      await acquired?.();

      return action();
    });
  });
}
