import { describe, expect, it, vi } from 'vitest';

import type { GitApiAccess, GitRef } from '../../src/extension/git/api';
import { GitCli } from '../../src/extension/git/cli';
import { resolveCommit } from '../../src/extension/git/resolve';

const a = '1234' + 'a'.repeat(36);
const b = '1234' + 'b'.repeat(36);
const c = '1234' + 'c'.repeat(36);

function fixture(refs: GitRef[] = []) {
  const getRefs = vi.fn(async () => refs);
  const getCommit = vi.fn(async (hash: string) => ({
    hash,
    parents: [c],
    message: 'Commit',
  }));
  const access = {
    repository: () => ({ getRefs, getCommit }),
  } as unknown as GitApiAccess;
  const cli = new GitCli(access);
  const run = vi.spyOn(cli, 'run').mockResolvedValue('');
  const batch = vi.spyOn(cli, 'runWithInput').mockResolvedValue('');

  return {
    getRefs,
    getCommit,
    run,
    batch,
    resolve: (input: string) => resolveCommit(access, cli, 'repo', input),
  };
}

describe('go to commit lookup', () => {
  it('limits a qualified label lookup while retaining exact-ID and literal-name collisions', async () => {
    const f = fixture([
      { type: 0, name: 'topic', commit: a },
      { type: 0, name: 'refs/heads/topic', commit: b },
      { type: 0, name: 'topic/nested', commit: c },
    ]);

    const result = await f.resolve('refs/heads/topic');

    expect(f.getRefs).toHaveBeenCalledExactlyOnceWith({
      pattern: [
        'refs/heads/refs/heads/topic',
        'refs/remotes/refs/heads/topic',
        'refs/tags/refs/heads/topic',
        'refs/heads/topic',
      ],
    });
    expect(result).toMatchObject({
      kind: 'choices',
      references: [{ sha: a }, { sha: b }],
    });
    expect(f.run).not.toHaveBeenCalled();
  });

  it('gives an exact hexadecimal label priority over object lookup', async () => {
    const f = fixture([{ type: 2, name: '1234', commit: b }]);

    expect(await f.resolve('1234')).toMatchObject({
      kind: 'commit',
      commit: { sha: b },
    });
    expect(f.run).not.toHaveBeenCalled();
  });

  it('classifies a mixed prefix in one Git object type query', async () => {
    const f = fixture();

    f.run.mockResolvedValueOnce(`${a}\n${b}\n${c}\n`);
    f.batch.mockResolvedValue(`${a} blob\n${b} commit\n${c} tag\n`);

    expect(await f.resolve('1234')).toMatchObject({
      kind: 'commit',
      commit: { sha: b },
    });
    expect(f.run).toHaveBeenCalledExactlyOnceWith('repo', [
      'rev-parse',
      '--disambiguate=1234',
    ]);
    expect(f.batch).toHaveBeenCalledExactlyOnceWith(
      'repo',
      ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
      `${a}\n${b}\n${c}\n`,
    );
  });

  it('preserves a Git error when a candidate is inaccessible', async () => {
    const f = fixture();
    const error = new Error('fatal: git cat-file: could not get object info');

    f.run.mockResolvedValueOnce(`${a}\n${b}\n`).mockRejectedValueOnce(error);
    f.batch.mockResolvedValue(`${a} missing\n${b} commit\n`);

    await expect(f.resolve('1234')).rejects.toBe(error);
    expect(f.run).toHaveBeenLastCalledWith('repo', ['cat-file', '-t', a]);
    expect(f.getCommit).not.toHaveBeenCalled();
  });
});
