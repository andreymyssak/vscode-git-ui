import type { GitCli } from '../cli';
import { GitProcessFailure } from '../process-failure';
import {
  GitRequiresSourceControl,
  requireNoGitOperation,
} from '../working-tree-state';
import { deleteStashEntry } from './delete-stash';
import type { Stash, StashFile } from './stashes';
import { readStashes, readStashFiles, requireStashIdentity } from './stashes';

type Reader = Pick<GitCli, 'run'>;

type Writer = Pick<GitCli, 'run' | 'runBytes' | 'runWithInput'>;

interface PatchBatch {
  oldRef: string;
  newRef: string;
  paths: string[];
  argumentBytes: number;
  batchable: boolean;
}

// Leave room for fixed arguments and for quoting on Windows.
const maxPatchPathArgumentBytes = 8 * 1024;

async function currentStash(
  cli: Reader,
  id: string,
  sha: string,
): Promise<Stash> {
  requireStashIdentity(sha);
  const stash = (await readStashes(cli, id)).find((item) => item.sha === sha);

  if (!stash)
    throw new Error(
      'The selected stash is unavailable or disappeared. Refresh and select it again.',
    );

  return stash;
}

async function requireReadyForRestore(cli: Reader, id: string): Promise<void> {
  await requireNoGitOperation(cli, id, 'applying stash');
  if (await cli.run(id, ['ls-files', '--unmerged', '-z']))
    throw new GitRequiresSourceControl(
      'Resolve conflicts in Source Control before applying stash.',
    );
}

export async function applyStash(
  cli: Reader,
  id: string,
  sha: string,
): Promise<void> {
  await currentStash(cli, id, sha);
  await requireReadyForRestore(cli, id);
  // Source Control refreshes after the write. Skip Git's status report.
  await cli.run(id, ['stash', 'apply', '--quiet', sha]);
}

export async function deleteStash(
  cli: Reader,
  id: string,
  sha: string,
): Promise<void> {
  const stash = await currentStash(cli, id, sha);
  const actual = (
    await cli.run(id, ['rev-parse', '--verify', stash.selector])
  ).trim();

  if (actual !== sha)
    throw new Error('The selected stash changed. Refresh and select it again.');
  await deleteStashEntry(cli, id, sha);
}

function sameFile(left: StashFile, right: StashFile): boolean {
  return (
    left.path === right.path &&
    left.originalPath === right.originalPath &&
    left.status === right.status &&
    left.snapshot === right.snapshot &&
    left.oldRef === right.oldRef &&
    left.newRef === right.newRef &&
    left.deleted === right.deleted
  );
}

function patchBatches(
  files: readonly StashFile[],
  emptyTree: string | null,
): PatchBatch[] {
  const batches: PatchBatch[] = [];

  for (const file of files) {
    const oldRef = file.oldRef ?? emptyTree;

    if (!oldRef) throw new Error('The saved file has no comparison tree.');
    // A deletion can have a replacement directory. Renames and copies need
    // their own path scope for Git's rename detection.
    const batchable = file.status === 'A' || file.status === 'M';
    const paths = [...new Set([file.originalPath, file.path])];
    const argumentBytes = paths.reduce(
      (bytes, path) => bytes + 2 * Buffer.byteLength(path) + 3,
      0,
    );
    const previous = batches.at(-1);

    if (
      batchable &&
      previous?.batchable &&
      previous.oldRef === oldRef &&
      previous.newRef === file.newRef &&
      previous.argumentBytes + argumentBytes <= maxPatchPathArgumentBytes
    ) {
      previous.paths.push(...paths);
      previous.argumentBytes += argumentBytes;
    } else {
      batches.push({
        oldRef,
        newRef: file.newRef,
        paths,
        argumentBytes,
        batchable,
      });
    }
  }

  return batches;
}

async function readPatch(
  cli: Writer,
  id: string,
  batch: Omit<PatchBatch, 'argumentBytes'>,
): Promise<Buffer> {
  const { oldRef, newRef, paths, batchable } = batch;

  try {
    return await cli.runBytes(id, [
      '--literal-pathspecs',
      '-c',
      'core.quotePath=true',
      'diff',
      '--binary',
      '--full-index',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--no-relative',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      '-M',
      oldRef,
      newRef,
      '--',
      ...paths,
    ]);
  } catch (error) {
    if (
      !batchable ||
      paths.length < 2 ||
      !(error instanceof GitProcessFailure) ||
      error.reason !== 'output-limit'
    )
      throw error;
    const middle = Math.floor(paths.length / 2);

    // Keep rename pairs together. Only a batch of ordinary files can be split.
    const left = await readPatch(cli, id, {
      ...batch,
      paths: paths.slice(0, middle),
    });
    const right = await readPatch(cli, id, {
      ...batch,
      paths: paths.slice(middle),
    });

    return Buffer.concat([left, right]);
  }
}

export async function restoreStashFiles(
  cli: Writer,
  id: string,
  sha: string,
  files: readonly StashFile[],
): Promise<void> {
  const stash = await currentStash(cli, id, sha);

  if (!files.length) throw new Error('Select saved files to apply.');
  await requireReadyForRestore(cli, id);
  const available = await readStashFiles(cli, id, stash);
  const paths = new Set<string>();

  for (const file of files) {
    if (!available.some((item) => sameFile(item, file)))
      throw new Error(
        'The selected saved file changed. Refresh and select it again.',
      );
    for (const path of new Set([file.path, file.originalPath])) {
      if (paths.has(path))
        throw new Error(
          'Select only one saved snapshot version for each file.',
        );
      paths.add(path);
    }
  }

  const emptyTree = files.some((file) => file.oldRef === null)
    ? (
        await cli.runWithInput(id, ['hash-object', '-t', 'tree', '--stdin'], '')
      ).trim()
    : null;

  if (emptyTree !== null) requireStashIdentity(emptyTree);
  const patches: Buffer[] = [];

  for (const batch of patchBatches(files, emptyTree))
    patches.push(await readPatch(cli, id, batch));

  const patch = Buffer.concat(patches);

  if (!patch.length) throw new Error('The selected saved changes are empty.');
  await currentStash(cli, id, sha);
  await requireReadyForRestore(cli, id);
  // Git checks the entire patch before writing when --reject is absent.
  await cli.runWithInput(id, ['apply', '--whitespace=nowarn', '-'], patch);
}
