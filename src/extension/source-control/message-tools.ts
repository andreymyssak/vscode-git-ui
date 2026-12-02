import type { SourceControlBackend } from '../git/source-control/index';
import type { SourceControlModel } from './model';
import { requireLiveRepository } from './writes';

export async function toggleAmend({
  runtime,
  model,
  id,
  enabled,
  isCurrent = () => true,
}: {
  runtime: SourceControlBackend;
  model: SourceControlModel;
  id: string;
  enabled: boolean;
  isCurrent?: () => boolean;
}): Promise<void> {
  if (!isCurrent() || model.isWriting(id)) return;
  const repo = requireLiveRepository(runtime, model, id);

  if (!enabled) {
    model.setAmend(id, null);

    return;
  }

  const draft = model.draft(id);
  const mode = repo.commitMode;
  const unchanged = () =>
    isCurrent() &&
    !model.isWriting(id) &&
    model.repositories.get(id)?.commitMode === mode &&
    model.draft(id) === draft;

  try {
    const commit = await runtime.headCommit(id);

    if (!unchanged()) return;
    const message = commit.message.trimEnd();

    requireLiveRepository(runtime, model, id);
    if (message.length > 65536)
      throw new Error(
        'The last commit message is too long for the commit editor.',
      );
    model.setAmend(id, {
      headSha: commit.hash,
      message,
    });
  } catch (error) {
    if (unchanged()) throw error;
  }
}
