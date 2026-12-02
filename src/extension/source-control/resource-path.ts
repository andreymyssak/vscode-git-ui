import { isAbsolute, relative, sep } from 'node:path';

import { Uri } from 'vscode';

import type { RepositorySession, SourceControlModel } from './model';

export function repositoryPath(
  resource: Uri,
  repositories: Iterable<RepositorySession>,
): { repository: RepositorySession; path: string } | undefined {
  if (resource.scheme !== 'file') return undefined;
  let match: { repository: RepositorySession; path: string } | undefined;
  let rootLength = -1;

  for (const repository of repositories) {
    const root = Uri.parse(repository.info.rootUri);

    if (root.scheme !== resource.scheme || root.fsPath.length <= rootLength)
      continue;
    const path = relative(root.fsPath, resource.fsPath);

    if (
      !path ||
      isAbsolute(path) ||
      path === '..' ||
      path.startsWith(`..${sep}`)
    )
      continue;
    rootLength = root.fsPath.length;
    match = { repository, path: path.split(sep).join('/') };
  }

  return match;
}

export async function workingResourceSelection(options: {
  model: SourceControlModel;
  resources: readonly Uri[];
  read: (id: string) => Promise<void>;
}): Promise<{ repository: RepositorySession; paths: string[] }[]> {
  const { model, resources, read } = options;
  const byRepository = new Map<RepositorySession, Set<string>>();

  for (const resource of resources) {
    const match = repositoryPath(resource, model.repositories.values());

    if (!match) continue;
    const { repository, path } = match;
    const paths = byRepository.get(repository) ?? new Set<string>();

    paths.add(path);
    byRepository.set(repository, paths);
  }

  const missing = [...byRepository].flatMap(([repository, paths]) => {
    const { id } = repository.info;
    const { changes } = repository;

    if (changes.kind !== 'ready') return [id];
    const available = new Set(changes.items.map(({ path }) => path));

    return [...paths].some((path) => !available.has(path)) ? [id] : [];
  });

  if (missing.length) await Promise.all(missing.map(read));

  return [...model.repositories.values()].flatMap((repository) => {
    const paths = byRepository.get(repository);

    if (!paths || repository.changes.kind !== 'ready') return [];
    const selected = repository.changes.items
      .filter(({ path }) => paths.has(path))
      .map(({ path }) => path);

    return selected.length ? [{ repository, paths: selected }] : [];
  });
}
