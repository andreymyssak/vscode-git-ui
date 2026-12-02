import { createHash } from 'node:crypto';
import { lstat, readFile, readlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import * as vscode from 'vscode';

import type { WorkingFile } from '../../../shared/source-control';
import { hasErrorCode } from '../../../shared/validation';
import { createWorktreeIdentityResolver } from '../worktree-identity';
import type { BeforeWrite, RepositoryLease } from './repository';
import { readWorkingChanges, readWorkingSnapshot } from './working-changes';
import { pathsOverlap } from './working-paths';

export type FileWriteAction =
  | 'delete-files'
  | 'accept-current'
  | 'accept-incoming'
  | 'stage-files'
  | 'unstage-files';

/** A deleted Git leaf may now be a directory. Never delete or stage its children. */
async function fileIdentity(
  root: string,
  path: string,
  kind: FileWriteAction,
  conflict = false,
): Promise<string | null> {
  const parts = path.split('/');

  if (
    isAbsolute(path) ||
    parts.some(
      (part) =>
        !part ||
        part.includes('\0') ||
        part === '.' ||
        part === '..' ||
        part.toLowerCase() === '.git',
    ) ||
    (process.platform === 'win32' && path.includes('\\'))
  )
    throw new Error(
      'Invalid changed file path. Refresh and review your selection.',
    );
  try {
    for (let end = 1; end < parts.length; end++) {
      const parent = await lstat(join(root, ...parts.slice(0, end)));

      if (parent.isFile() && !parent.isSymbolicLink()) return null;
      if (!parent.isDirectory() || parent.isSymbolicLink())
        throw new Error(
          'A selected file has a symbolic-link parent. Open its repository directly before continuing.',
        );
    }

    const absolute = join(root, ...parts);
    const stat = await lstat(absolute);
    const hash = createHash('sha256');

    hash.update(JSON.stringify([stat.dev, stat.ino, stat.mode]));
    if (stat.isSymbolicLink()) {
      if (kind === 'accept-current' || kind === 'accept-incoming')
        throw new Error(
          'Accept All supports regular text files. Resolve symbolic-link conflicts in native Source Control.',
        );
      hash.update(await readlink(absolute));
    } else if (stat.isFile()) {
      const content = await readFile(absolute);

      if (
        kind === 'accept-current' ||
        kind === 'accept-incoming' ||
        (kind === 'stage-files' && conflict)
      ) {
        let text: string | null;

        try {
          text = await vscode.workspace.decode(content, {
            uri: vscode.Uri.file(absolute),
          });
        } catch (error) {
          if (kind === 'stage-files' && content.includes(0)) text = null;
          else
            throw new Error(
              'Accept All supports text files. Resolve binary conflicts in native Source Control.',
              { cause: error },
            );
        }

        if (
          kind === 'stage-files' &&
          text !== null &&
          /^<{7,}\s|^={7,}\r?$|^>{7,}\s/m.test(text)
        )
          throw new Error(
            'Resolve the selected files before staging. Use Resolve in Merge Editor or Accept All Current/Incoming.',
          );
      }

      hash.update(content);
    } else
      throw new Error(
        'Select ordinary changed files, not directories or submodules.',
      );

    return hash.digest('hex');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return null;
    throw error;
  }
}

export async function prepareFileAction(
  lease: RepositoryLease,
  options: {
    id: string;
    files: readonly WorkingFile[];
    kind: FileWriteAction;
    protectionPaths: () => readonly string[];
  },
) {
  const { id, kind } = options;
  const files = [
    ...new Map(options.files.map((file) => [file.path, { ...file }])).values(),
  ];

  if (!files.length) throw new Error('Select at least one changed file.');
  if (
    (kind === 'accept-current' || kind === 'accept-incoming') &&
    files.some((file) => !/U|AA|DD/.test(file.status))
  )
    throw new Error(
      'Select only conflicted files. Refresh and review your selection.',
    );
  if (
    (kind === 'accept-current' || kind === 'accept-incoming') &&
    files.some((file) => !['UU', 'AA'].includes(file.status))
  )
    throw new Error(
      'Open deletion conflicts in native Source Control to choose which file to keep.',
    );
  if (
    kind === 'stage-files' &&
    files.some((file) => !file.working && !file.untracked)
  )
    throw new Error('Select files with working changes to stage.');
  if (
    kind === 'unstage-files' &&
    files.some((file) => !file.staged || /U|AA|DD/.test(file.status))
  )
    throw new Error(
      'Select staged files to unstage. Resolve conflicts in native Source Control.',
    );
  const paths = [
    ...new Set(
      files.flatMap((file) =>
        (kind === 'unstage-files' && /R/.test(file.status[0] ?? '')) ||
        (kind === 'stage-files' && /R/.test(file.status[1] ?? ''))
          ? [file.path, file.originalPath]
          : [file.path],
      ),
    ),
  ];

  for (const path of paths)
    if (
      isAbsolute(path) ||
      path.includes('\0') ||
      path
        .split('/')
        .some(
          (part) =>
            !part ||
            part === '.' ||
            part === '..' ||
            part.toLowerCase() === '.git',
        ) ||
      (process.platform === 'win32' && path.includes('\\'))
    )
      throw new Error(
        'Invalid changed file path. Refresh and review your selection.',
      );
  const checksIndex = kind === 'stage-files' || kind === 'unstage-files';
  const symbolicBranch = () =>
    lease.cli
      .run(id, ['symbolic-ref', '--quiet', 'HEAD'])
      .then((ref) => ref.replace(/\r?\n$/, ''));
  const symbolicBranchOrDetached = () =>
    symbolicBranch().catch((error: unknown) => {
      if (!hasErrorCode(error, 1)) throw error;

      return null;
    });
  const checkoutState = async () => {
    if (checksIndex) {
      const [head, ref, extra] = (
        await lease.cli.run(id, [
          'rev-parse',
          '--revs-only',
          'HEAD',
          '--symbolic-full-name',
          'HEAD',
        ])
      )
        .replace(/\r?\n$/, '')
        .split(/\r?\n/);

      if (
        extra === undefined &&
        head !== undefined &&
        /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)
      ) {
        if (ref === 'HEAD') return { head, branch: null };
        if (ref?.startsWith('refs/heads/') && ref !== 'refs/heads/HEAD')
          return { head, branch: ref };
      }

      // Use the full symbolic ref for an unborn or ambiguous HEAD.
      const branch = await symbolicBranchOrDetached();
      const target = branch ?? 'HEAD';
      const resolved = await lease.cli.run(id, [
        'rev-parse',
        '--revs-only',
        target,
      ]);

      return { head: resolved.trimEnd() || null, branch };
    }

    const head = (
      await lease.cli
        .run(id, ['rev-parse', '--verify', 'HEAD'])
        .catch(symbolicBranch)
    ).trimEnd();
    const branch = await symbolicBranchOrDetached();

    return { head, branch };
  };

  const selectedIndex = () =>
    lease.cli.run(id, [
      'ls-files',
      '--stage',
      '-v',
      '-z',
      '--',
      ...paths.map((path) => `:(literal)${path}`),
    ]);
  const checkoutChanged = () =>
    new Error(
      'The checked-out branch, HEAD or staged files changed. Refresh and review the selected files.',
    );
  const [capturedCheckout, indexBeforeStatus] = await Promise.all([
    checkoutState(),
    checksIndex ? selectedIndex() : null,
  ]);
  const readStagePreparation = async () => {
    const {
      head,
      branch,
      files: current,
    } = await readWorkingSnapshot(lease.cli, id);
    // Git shortens refs/heads/ and prints (detached) as a marker. A valid
    // branch name can be spelled the same as either of those outputs.
    const ref =
      branch === '(detached)' ||
      branch === '(unknown)' ||
      branch.startsWith('refs/')
        ? await symbolicBranchOrDetached()
        : `refs/heads/${branch}`;

    if (ref !== capturedCheckout.branch) throw checkoutChanged();
    if (head !== capturedCheckout.head) {
      // `status` can use another ref named HEAD when the checkout is unborn.
      const actual = await checkoutState();

      if (actual.head !== capturedCheckout.head || actual.branch !== ref)
        throw checkoutChanged();
    }

    if ((await selectedIndex()) !== indexBeforeStatus) throw checkoutChanged();

    return current;
  };

  const preparation = checksIndex ? await readStagePreparation() : null;
  const capturedState = JSON.stringify([
    capturedCheckout.head,
    capturedCheckout.branch,
    indexBeforeStatus,
  ]);

  const requireSavedSelection = async () => {
    if (kind !== 'delete-files' && kind !== 'stage-files') return;
    const protectedPaths = options.protectionPaths();

    if (!protectedPaths.length) return;
    const canonical = createWorktreeIdentityResolver();
    const protectedIdentities = new Set(
      await Promise.all(protectedPaths.map(canonical)),
    );

    if (
      (
        await Promise.all(
          paths.map((path) => canonical(join(lease.root.fsPath, path))),
        )
      ).some((path) => protectedIdentities.has(path))
    )
      throw new Error(
        'Selected files have unsaved edits. Save them and review your selection before continuing.',
      );
  };

  const requireSelection = async (captured?: readonly WorkingFile[]) => {
    lease.current();
    const current = captured ?? (await readWorkingChanges(lease.cli, id));

    if (
      files.some(
        (file) =>
          !current.some(
            (entry) => JSON.stringify(entry) === JSON.stringify(file),
          ),
      )
    )
      throw new Error(
        'Selected files changed. Refresh and review them before continuing.',
      );
    if (!captured) {
      // Check the checkout after reading status, before examining the final index.
      const { head, branch } = await checkoutState();
      const index = checksIndex ? await selectedIndex() : null;

      if (JSON.stringify([head, branch, index]) !== capturedState)
        throw checkoutChanged();
    }

    if (
      (kind === 'stage-files' || kind === 'unstage-files') &&
      current.some(
        (entry) =>
          !files.some(
            (file) =>
              file.path === entry.path &&
              file.originalPath === entry.originalPath,
          ) &&
          [
            entry.path,
            ...(/R/.test(entry.status[kind === 'stage-files' ? 1 : 0] ?? '')
              ? [entry.originalPath]
              : []),
          ].some((path) =>
            paths.some((selected) => pathsOverlap(path, selected)),
          ),
      )
    )
      throw new Error(
        'Selected paths overlap other changes. Select all affected files before staging or unstaging.',
      );
    lease.current();
  };

  await requireSelection(preparation ?? undefined);
  await requireSavedSelection();
  const identities = await Promise.all(
    kind === 'unstage-files'
      ? []
      : paths.map((path) =>
          fileIdentity(
            lease.root.fsPath,
            path,
            kind,
            files.some(
              (file) => file.path === path && /U|AA|DD/.test(file.status),
            ),
          ),
        ),
  );

  if (
    kind === 'delete-files' &&
    identities.every((identity) => identity === null)
  )
    throw new Error(
      'The selected files have no working copies to move to Trash.',
    );

  return {
    async write({ beforeWrite }: { beforeWrite: BeforeWrite }) {
      return lease.write(beforeWrite, async (_cli, repository) => {
        await requireSelection();
        for (const [index, path] of (kind === 'unstage-files'
          ? []
          : paths
        ).entries())
          if (
            (await fileIdentity(
              lease.root.fsPath,
              path,
              kind,
              files.some(
                (file) => file.path === path && /U|AA|DD/.test(file.status),
              ),
            )) !== identities[index]
          )
            throw new Error(
              'A selected file changed while confirming. Review it before continuing.',
            );
        beforeWrite();
        await requireSavedSelection();
        const resources = files.map((file) =>
          vscode.Uri.joinPath(lease.root, ...file.path.split('/')),
        );

        switch (kind) {
          case 'delete-files':
            for (const [index, uri] of resources.entries()) {
              if (identities[index] === null) continue;
              const file = files[index];

              if (
                !file ||
                (await fileIdentity(lease.root.fsPath, file.path, kind)) !==
                  identities[index]
              )
                throw new Error(
                  'A selected file changed before deletion. Remaining files were kept; review them before continuing.',
                );
              lease.current();
              beforeWrite();
              await requireSavedSelection();
              await vscode.workspace.fs.delete(uri, {
                useTrash: true,
                recursive: false,
              });
            }

            return;
          case 'stage-files':
          case 'unstage-files': {
            // The public Git API treats wildcard names as pathspecs and rewrites Unix backslashes.
            // Choose literal pathspecs before dispatch for these names; never retry a failed write.
            if (
              paths.some(
                (path) => path.startsWith(':') || /[\\*?[\]]/.test(path),
              )
            ) {
              const args =
                kind === 'stage-files'
                  ? ['add', '-A']
                  : capturedCheckout.head !== null
                    ? ['reset', '-q', 'HEAD']
                    : ['rm', '--cached', '-r'];

              await _cli.run(id, [
                '--literal-pathspecs',
                ...args,
                '--',
                ...paths,
              ]);
              await repository.status();
            } else {
              const absolute = paths.map(
                (path) =>
                  vscode.Uri.joinPath(lease.root, ...path.split('/')).fsPath,
              );

              if (kind === 'stage-files') await repository.add(absolute);
              else await repository.revert(absolute);
            }

            return;
          }

          case 'accept-current':
          case 'accept-incoming':
            // The built-in merge-conflict extension accepts resource objects, not bare URIs.
            await vscode.commands.executeCommand(
              kind === 'accept-current'
                ? 'merge-conflict.accept.all-current'
                : 'merge-conflict.accept.all-incoming',
              ...resources.map((resourceUri) => ({ resourceUri })),
            );
        }
      });
    },
  };
}
