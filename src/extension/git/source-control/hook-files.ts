import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function shellPath(path: string): string {
  return process.platform === 'win32' ? path.replaceAll('\\', '/') : path;
}

export async function originalHooks(
  directory: string,
): Promise<Map<string, string>> {
  const hooks = new Map<string, string>();
  let names: string[];

  try {
    names = await readdir(directory);
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    )
      return hooks;
    throw error;
  }

  for (const name of names) {
    const path = join(directory, name);
    const info = await stat(path).catch((error: unknown) => {
      if (
        error instanceof Error &&
        'code' in error &&
        (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      )
        return null;
      throw error;
    });

    if (
      info?.isFile() &&
      (process.platform === 'win32' || (info.mode & 0o111) !== 0)
    )
      hooks.set(name, shellPath(path));
  }

  return hooks;
}
