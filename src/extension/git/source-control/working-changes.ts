import type { WorkingFile } from '../../../shared/source-control';
import type { GitCli } from '../cli';

export type { WorkingFile } from '../../../shared/source-control';

const originalEntries = new WeakMap<
  WorkingFile,
  { head: string; present: boolean }
>();

export function originalEntryAtHead(
  file: WorkingFile,
  head: string,
): boolean | undefined {
  const entry = originalEntries.get(file);

  return entry?.head === head ? entry.present : undefined;
}

export async function readWorkingSnapshot(cli: GitCli, id: string) {
  const output = await cli.run(id, [
    'status',
    '--porcelain=v2',
    '-z',
    '--untracked-files=all',
    '--branch',
    '--no-ahead-behind',
  ]);
  const entries = output.split('\0');
  const files: WorkingFile[] = [];
  let head: string | null | undefined;
  let branch: string | undefined;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];

    if (!entry) continue;
    if (entry.startsWith('# ')) {
      if (entry.startsWith('# branch.oid ')) {
        const oid = entry.slice('# branch.oid '.length);

        head = oid === '(initial)' ? null : oid;
      } else if (entry.startsWith('# branch.head '))
        branch = entry.slice('# branch.head '.length);

      continue;
    }

    const type = entry[0];
    const pathFields =
      type === '1' ? 8 : type === '2' ? 9 : type === 'u' ? 10 : 0;
    const fields = entry.split(' ', pathFields);
    const status = type === '?' ? '??' : fields[1]?.replaceAll('.', ' ');
    const path = entry.slice(
      type === '?'
        ? 2
        : fields.reduce((length, field) => length + field.length + 1, 0),
    );
    const originalPath = type === '2' ? entries[++i] : path;

    if (
      entry[1] !== ' ' ||
      fields.length !== pathFields ||
      !path ||
      !originalPath ||
      status?.length !== 2
    )
      throw new Error('Invalid Git status response.');
    const file = {
      path,
      originalPath,
      status,
      staged: status[0] !== ' ' && status[0] !== '?',
      working: status[1] !== ' ',
      untracked: status === '??',
    };

    // Ordinary records include the path's mode in this exact HEAD tree.
    // A rename, an unmerged entry, or an untracked path may need a lookup.
    const mode = fields[3];

    if (head && type === '1' && mode)
      originalEntries.set(file, { head, present: mode !== '000000' });
    files.push(file);
  }

  if (
    head === undefined ||
    (head !== null && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) ||
    !branch
  )
    throw new Error('Invalid Git status checkout response.');

  return { files, head, branch };
}

export async function readWorkingChanges(
  cli: GitCli,
  id: string,
  { captureHead = false } = {},
): Promise<WorkingFile[]> {
  if (captureHead) return (await readWorkingSnapshot(cli, id)).files;
  const output = await cli.run(id, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
  ]);
  const entries = output.split('\0');
  const files: WorkingFile[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];

    if (!entry) continue;
    const status = entry.slice(0, 2);
    const path = entry.slice(3);

    if (entry[2] !== ' ' || !path)
      throw new Error('Invalid Git status response.');
    const renamed = /[RC]/.test(status);
    const originalPath = renamed ? entries[++i] : path;

    if (!originalPath) throw new Error('Missing original path in Git status.');
    files.push({
      path,
      originalPath,
      status,
      staged: status[0] !== ' ' && status[0] !== '?',
      working: status[1] !== ' ',
      untracked: status === '??',
    });
  }

  return files;
}
