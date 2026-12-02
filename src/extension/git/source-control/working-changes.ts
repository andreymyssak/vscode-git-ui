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

async function readChangesWithHead(
  cli: GitCli,
  id: string,
): Promise<WorkingFile[]> {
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
  let head: string | null = null;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];

    if (!entry) continue;
    if (entry.startsWith('# ')) {
      if (entry.startsWith('# branch.oid ')) {
        const oid = entry.slice('# branch.oid '.length);

        if (oid !== '(initial)') head = oid;
      }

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

  return files;
}

export async function readWorkingChanges(
  cli: GitCli,
  id: string,
  { captureHead = false } = {},
): Promise<WorkingFile[]> {
  if (captureHead) return readChangesWithHead(cli, id);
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
