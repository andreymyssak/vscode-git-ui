import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { hasErrorCode } from '../../../shared/validation';
import type { GitCli } from '../cli';
import { GitProcessFailure } from '../process-failure';
import { originalHooks, quote, shellPath } from './hook-files';
import type { BeforeWrite, RepositoryLease } from './repository';

const heads = 'refs/heads/';
const legacyPrePush = 'pre-push';

async function readConfig(
  cli: GitCli,
  id: string,
  key: string,
  value?: string,
) {
  try {
    return await cli.run(id, [
      'config',
      '--null',
      '--get-regexp',
      key,
      ...(value === undefined ? [] : [value]),
    ]);
  } catch (error) {
    if (hasErrorCode(error, 1)) return '';
    throw new Error('Could not read Git configuration for Force Push.', {
      cause: error,
    });
  }
}

async function remoteTransportConfig(cli: GitCli, id: string, remote: string) {
  const remoteRegex = remote.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const config = await readConfig(
    cli,
    id,
    `^remote\\.${remoteRegex}\\.(proxy|proxyauthmethod|receivepack|vcs)$`,
  );

  return config.split('\0').flatMap((entry) => {
    const newline = entry.indexOf('\n');

    if (newline < 0) return [];

    return [
      [
        entry.slice(`remote.${remote}.`.length, newline),
        entry.slice(newline + 1),
      ] as const,
    ];
  });
}

async function assertPrePushHooksSupported(cli: GitCli, id: string) {
  const configured = await readConfig(
    cli,
    id,
    '^hook\\..*\\.event$',
    '^pre-push$',
  );

  if (configured)
    throw new Error(
      'Force Push cannot forward a config-defined pre-push hook. Use your Git CLI so its hook receives the configured remote name.',
    );
}

async function withPrePushHook(
  cli: GitCli,
  id: string,
  root: string,
  names: { remote: string; transport: string },
  push: (configArgs: readonly string[]) => Promise<string>,
) {
  const hooks = (
    await cli.run(id, ['rev-parse', '--git-path', 'hooks'])
  ).replace(/\r?\n$/, '');
  const originals = await originalHooks(resolve(root, hooks));

  if (!originals.has(legacyPrePush)) return push([]);

  const directory = await mkdtemp(join(tmpdir(), 'git-ui-push-hooks-'));

  try {
    for (const [name, original] of originals) {
      const script = [
        '#!/bin/sh',
        ...(name === legacyPrePush
          ? [
              `if [ "$1" = ${quote(names.transport)} ]; then`,
              '  shift',
              `  set -- ${quote(names.remote)} "$@"`,
              'fi',
            ]
          : []),
        `exec ${quote(original)} "$@"`,
        '',
      ].join('\n');

      await writeFile(join(directory, name), script, { mode: 0o755 });
    }

    return await push(['-c', `core.hooksPath=${shellPath(directory)}`]);
  } finally {
    // A temporary hook directory can outlive the process on Windows. Its
    // cleanup cannot change the result of a push that already ran.
    await rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 3,
    }).catch(() => {});
  }
}

async function forcePushTarget(cli: GitCli, id: string) {
  const branches = await cli.run(id, [
    'for-each-ref',
    '--format=%(HEAD)%00%(refname:lstrip=2)%00%(objectname)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)',
    heads,
  ]);
  const [, branch, sha, trackingRef, remote, remoteRef] =
    branches
      .split('\n')
      .find((row) => row.startsWith('*\0'))
      ?.split('\0') ?? [];

  if (!branch || !sha)
    throw new Error(
      'Check out a local branch with a commit before force-pushing.',
    );
  if (
    !trackingRef ||
    !remote ||
    remote === '.' ||
    remote.startsWith('-') ||
    !remoteRef?.startsWith(heads)
  )
    throw new Error(
      'Set a remote upstream for this branch before force-pushing.',
    );

  const [expectedSha, pushUrl, transportConfig] = await Promise.all([
    cli
      .run(id, [
        'rev-parse',
        '--verify',
        '--quiet',
        '--end-of-options',
        trackingRef,
      ])
      .catch((error: unknown) => {
        if (hasErrorCode(error, 1))
          throw new Error('Fetch the remote branch before force-pushing.');
        throw error;
      }),
    cli
      .runBytes(id, ['remote', 'get-url', '--push', '--all', '--', remote])
      .catch((error: unknown) => {
        throw new Error('Could not determine the force-push destination.', {
          cause: error,
        });
      }),
    remoteTransportConfig(cli, id, remote),
    assertPrePushHooksSupported(cli, id),
  ]);
  let destination: string;

  try {
    destination = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    })
      .decode(pushUrl)
      .replace(process.platform === 'win32' ? /\r?\n$/ : /\n$/, '');
  } catch (error) {
    throw new Error('Git returned an invalid force-push destination.', {
      cause: error,
    });
  }

  if (!destination || destination.includes('\n'))
    throw new Error('Force Push requires a remote with one push URL.');

  return {
    branch,
    sha,
    trackingRef,
    remote,
    remoteRef,
    expectedSha: expectedSha.trim(),
    destination,
    transportConfig,
  };
}

export async function prepareForcePush(lease: RepositoryLease, id: string) {
  const target = await forcePushTarget(lease.cli.readOnly(), id);
  const {
    branch,
    sha,
    trackingRef,
    remote,
    remoteRef,
    expectedSha,
    destination,
    transportConfig,
  } = target;
  const upstream = `${remote}/${remoteRef.slice(heads.length)}`;

  return {
    branch,
    upstream,
    write: (beforeWrite: BeforeWrite) =>
      lease.write(beforeWrite, async (cli) => {
        const current = await forcePushTarget(cli.readOnly(), id);

        if (JSON.stringify(current) !== JSON.stringify(target))
          throw new Error(
            'The branch or its upstream changed. Review it before force-pushing.',
          );
        beforeWrite();
        const transport = `git-ui-force-push-${randomUUID()}`;
        const placeholder = `git-ui:${transport}`;

        // Configure a fresh remote for this invocation. Git applies insteadOf
        // once, so the placeholder pins the resolved URL even if aliases change.
        try {
          await withPrePushHook(
            cli.readOnly(),
            id,
            lease.root.fsPath,
            { remote, transport },
            (hookArgs) =>
              cli.runWithConfig(
                id,
                [
                  ...hookArgs,
                  'push',
                  '--porcelain',
                  '--no-follow-tags',
                  '--recurse-submodules=no',
                  `--force-with-lease=${remoteRef}:${expectedSha}`,
                  '--',
                  transport,
                  `${sha}:${remoteRef}`,
                ],
                [
                  [`remote.${transport}.url`, placeholder],
                  [`remote.${transport}.pushurl`, placeholder],
                  [`remote.${transport}.fetch`, `${remoteRef}:${trackingRef}`],
                  [`url.${destination}.insteadOf`, placeholder],
                  ...transportConfig.map(
                    ([key, value]) =>
                      [`remote.${transport}.${key}`, value] as const,
                  ),
                ],
              ),
          );
        } catch (error) {
          if (
            error instanceof GitProcessFailure &&
            /^!\t[^\n]+\t\[rejected\] \(stale info\)\r?$/m.test(error.stdout)
          )
            throw new Error(
              'The remote branch changed. Fetch and review its commits before force-pushing.',
              { cause: error },
            );
          throw new Error(
            `Could not force-push "${branch}" to "${upstream}".`,
            {
              cause: error,
            },
          );
        }
      }),
  };
}
