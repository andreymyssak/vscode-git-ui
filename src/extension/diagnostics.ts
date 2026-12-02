import { createHmac, randomBytes } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';

import type { Backend, GitAction } from '../shared/model';
import {
  sourceControlRepositoryActions,
  type SourceControlRequest,
} from '../shared/source-control';
import { isRecord } from '../shared/validation';
import { GitProcessFailure } from './git/process-failure';

export type DiagnosticEvent =
  | 'queue.accepted'
  | 'queue.started'
  | 'queue.finished'
  | 'operation.accepted'
  | 'operation.duplicate'
  | 'operation.started'
  | 'operation.write-finished'
  | 'operation.failed'
  | 'operation.finished'
  | 'command.started'
  | 'command.finished'
  | 'read.started'
  | 'read.finished'
  | 'read.discarded'
  | 'draft.storage-failed'
  | 'draft.storage-recovered';

type Level = 'debug' | 'warn' | 'info';

type WriteEntry = (level: Level, entry: string) => void;

type Outcome =
  'success' | 'error' | 'cancelled' | 'superseded' | 'conflict' | 'unverified';

type Area = 'log' | 'source-control';

interface Metadata {
  repositoryId?: string;
  requestId?: string | undefined;
  generation?: number;
  source?:
    | 'history'
    | 'references'
    | 'changes'
    | 'stashes'
    | 'operation'
    | 'worktrees'
    | 'authors'
    | 'blame'
    | 'resolve';
  elapsedMs?: number;
  queueMs?: number | undefined;
  writeMs?: number | undefined;
  refreshMs?: number | undefined;
  area?: Area;
  action?: string | undefined;
  backend?: Backend | null | undefined;
  command?: string | undefined;
  outcome?: Outcome;
  error?: unknown;
  includeErrorDetail?: boolean;
}

const capacity = 600;
const errorDetailLimit = 1024;
const listeners = new Set<() => void>();

type DiagnosticRecord = ReturnType<typeof createRecord>;

type SnapshotMode = 'report' | 'view' | 'errors';

interface Session {
  write: WriteEntry;
  key: Buffer;
  // Keep local error text outside the structured record written to Output.
  entries: { entry: DiagnosticRecord; errorDetail: string | undefined }[];
  written: number;
}

let session: Session | null = null;
const logActions = new Set<string>([
  'branch-from-commit',
  'checkout',
  'cherry-pick',
  'cherry-pick-commits',
  'cherry-pick-files',
  'continue-update',
  'create-branch',
  'create-branch-checkout',
  'create-worktree',
  'delete-branch',
  'delete-branches',
  'delete-worktrees',
  'drop-commits',
  'edit-commit-message',
  'fetch-all',
  'merge-branch',
  'rebase-branch',
  'rename-branch',
  'restore-branch',
  'revert-files',
  'squash-commits',
  'tag-from-commit',
  'update-branch',
] satisfies GitAction['kind'][]);
const sourceControlActions = new Set<string>([
  ...sourceControlRepositoryActions,
  'abort-operation',
  'accept-current',
  'accept-incoming',
  'commit',
  'commit-selected',
  'delete-files',
  'delete-stash',
  'delete-stash-files',
  'discard-working',
  'rename-stash',
  'restore-stash',
  'restore-stash-files',
  'rollback',
  'stage-files',
  'stash',
  'stash-selected',
  'stash-silently',
  'unstage-files',
] satisfies SourceControlRequest['kind'][]);
const commands = new Set([
  'add',
  'apply',
  'blame',
  'branch',
  'cat-file',
  'check-attr',
  'check-ref-format',
  'checkout',
  'cherry-pick',
  'commit',
  'commit-tree',
  'config',
  'diff',
  'diff-tree',
  'fetch',
  'for-each-ref',
  'hash-object',
  'log',
  'ls-files',
  'ls-tree',
  'merge',
  'merge-base',
  'push',
  'read-tree',
  'rebase',
  'remote',
  'reset',
  'restore',
  'revert',
  'rev-list',
  'rev-parse',
  'show',
  'show-ref',
  'stash',
  'status',
  'switch',
  'symbolic-ref',
  'tag',
  'update-index',
  'update-ref',
  'version',
  'worktree',
  'write-tree',
]);
const errorNames = new Set([
  'AbortError',
  'TimeoutError',
  'Error',
  'TypeError',
  'RangeError',
]);
// Codes published by the VS Code Git API. Unknown codes can contain command text.
const gitErrorCodes = new Set([
  'AuthenticationFailed',
  'BadRevision',
  'BranchAlreadyExists',
  'BranchFastForwardRejected',
  'BranchNotFullyMerged',
  'CantAccessRemote',
  'CantLockRef',
  'CherryPickConflict',
  'Conflict',
  'DirtyWorkTree',
  'ForcePushWithLeaseRejected',
  'ForcePushWithLeaseIfIncludesRejected',
  'InvalidBranchName',
  'LocalChangesOverwritten',
  'NoUpstreamBranch',
  'NotASafeGitRepository',
  'PermissionDenied',
  'PushRejected',
  'RemoteConnectionError',
  'RepositoryIsLocked',
  'RepositoryNotFound',
  'StashConflict',
  'UnmergedChanges',
  'WorktreeAlreadyExists',
  'WorktreeBranchAlreadyUsed',
  'WorktreeContainsChanges',
]);

function correlation(key: Buffer, value: string | undefined) {
  if (value === undefined) return undefined;

  return createHmac('sha256', key).update(value).digest('hex').slice(0, 12);
}

function rounded(duration: number | undefined) {
  return duration !== undefined && Number.isFinite(duration)
    ? Math.round(duration)
    : undefined;
}

function observerLevel(event: DiagnosticEvent, outcome: Outcome | undefined) {
  if (outcome === 'error') return 'error';
  if (outcome === 'conflict' || event === 'draft.storage-failed') return 'warn';
  if (event === 'operation.finished' || event === 'draft.storage-recovered')
    return 'info';

  return 'debug';
}

function numericExitCode(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : undefined;
}

function gitFailureDetails(error: unknown) {
  for (const cause of [
    error,
    error instanceof Error ? error.cause : undefined,
  ]) {
    if (cause instanceof GitProcessFailure)
      return {
        processFailure: cause.reason,
        exitCode: numericExitCode(cause.code),
      };
    if (!isRecord(cause)) continue;
    const { gitErrorCode, exitCode } = cause;

    if (typeof gitErrorCode === 'string' && gitErrorCodes.has(gitErrorCode))
      return { gitErrorCode, exitCode: numericExitCode(exitCode) };
  }

  return {};
}

/** No raw paths, user text, command arguments or Error.message cross this boundary. */
function createRecord(event: DiagnosticEvent, metadata: Metadata, key: Buffer) {
  const { action, area, command, error, outcome } = metadata;
  const actions = area === 'log' ? logActions : sourceControlActions;
  const errorName = error instanceof Error ? error.name : undefined;
  const errorKind =
    errorName !== undefined
      ? errorNames.has(errorName)
        ? errorName
        : 'Error'
      : error === undefined
        ? undefined
        : 'unknown';

  return {
    timestamp: new Date().toISOString(),
    level: observerLevel(event, outcome),
    event,
    repository: correlation(key, metadata.repositoryId),
    request: correlation(key, metadata.requestId),
    generation: metadata.generation,
    source: metadata.source,
    area,
    action: area && action && actions.has(action) ? action : undefined,
    elapsedMs: rounded(metadata.elapsedMs),
    queueMs: rounded(metadata.queueMs),
    writeMs: rounded(metadata.writeMs),
    refreshMs: rounded(metadata.refreshMs),
    command:
      command === undefined
        ? undefined
        : commands.has(command)
          ? command
          : 'other',
    backend: metadata.backend,
    outcome,
    errorKind,
    ...gitFailureDetails(error),
  };
}

function timing(label: string, milliseconds: number | undefined) {
  return milliseconds === undefined ? undefined : `${label}=${milliseconds}ms`;
}

function formatRecord(entry: DiagnosticRecord): string {
  const command = entry.command && `git ${entry.command}`;
  const subject = entry.action ?? command ?? entry.source;
  const event = subject ? `${subject} (${entry.event})` : entry.event;
  const outcome = entry.outcome === 'success' ? 'OK' : entry.outcome;
  const error =
    entry.errorKind &&
    (entry.errorKind !== 'Error' ||
      (!entry.gitErrorCode && !entry.processFailure))
      ? `error=${entry.errorKind}`
      : undefined;
  const details = [
    outcome === 'error' ? undefined : outcome,
    timing('elapsed', entry.elapsedMs),
    timing('queue', entry.queueMs),
    timing('write', entry.writeMs),
    timing('refresh', entry.refreshMs),
    entry.gitErrorCode,
    entry.processFailure && `process=${entry.processFailure}`,
    entry.exitCode !== undefined ? `exit=${entry.exitCode}` : undefined,
    error,
    entry.backend && `backend=${entry.backend}`,
    entry.area && `area=${entry.area}`,
    entry.action && entry.command && `command=${entry.command}`,
    (entry.action || command) && entry.source && `source=${entry.source}`,
    entry.request && `req=${entry.request}`,
    entry.repository && `repo=${entry.repository}`,
    entry.generation !== undefined ? `gen=${entry.generation}` : undefined,
  ].filter(Boolean);
  const prefix = `${entry.timestamp.slice(11, 23)}  ${entry.level.toUpperCase().padEnd(5)}  ${event}`;

  return details.length ? `${prefix}  ${details.join(' ')}` : prefix;
}

function gitErrorOutput(error: unknown): string {
  if (
    isRecord(error) &&
    typeof error.stderr === 'string' &&
    error.stderr.trim()
  )
    return error.stderr.trim();

  return error instanceof GitProcessFailure ? error.stdout.trim() : '';
}

function operationErrorDetail(entry: DiagnosticRecord, error: unknown) {
  if (
    entry.outcome !== 'error' ||
    !entry.action ||
    (entry.event !== 'operation.failed' &&
      entry.event !== 'operation.write-finished' &&
      entry.event !== 'operation.finished')
  )
    return undefined;

  const message =
    error instanceof Error
      ? error.message.trim()
      : typeof error === 'string'
        ? error.trim()
        : '';
  const output = gitErrorOutput(error);
  const causeOutput = error instanceof Error ? gitErrorOutput(error.cause) : '';
  const text =
    output || [...new Set([message, causeOutput].filter(Boolean))].join('\n');
  const detail = stripVTControlCharacters(text.slice(0, errorDetailLimit))
    .replace(/\r\n?/g, '\n')
    .replaceAll('\n', '\n    ')
    .trimEnd();

  if (!detail) return undefined;

  return text.length > errorDetailLimit || detail.length > errorDetailLimit
    ? `${detail.slice(0, errorDetailLimit)}…`
    : detail;
}

export const diagnostics = {
  record(event: DiagnosticEvent, metadata: Metadata = {}): void {
    const active = session;

    if (!active) return;
    let entry: DiagnosticRecord;

    try {
      entry = createRecord(event, metadata, active.key);
      const errorDetail =
        metadata.includeErrorDetail === false
          ? undefined
          : operationErrorDetail(entry, metadata.error);

      active.entries[active.written++ % capacity] = { entry, errorDetail };
    } catch {
      return;
    }

    try {
      active.write(
        event === 'draft.storage-failed'
          ? 'warn'
          : event === 'draft.storage-recovered'
            ? 'info'
            : 'debug',
        JSON.stringify(entry),
      );
    } catch {
      /* Logging is observational and cannot affect product operations. */
    }

    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* The native channel and other listeners continue independently. */
      }
    }
  },

  snapshot(mode: SnapshotMode = 'report') {
    if (!session) return { text: '', count: 0, hasErrorDetails: false };
    const { entries, written } = session;
    const lines: string[] = [];
    const omitted = written - entries.length;
    const start = omitted > 0 ? written % capacity : 0;
    const displayedErrors = new Map<string, string>();
    let date = '';
    let hasErrorDetails = false;

    if (omitted > 0 && mode !== 'errors')
      lines.push(`${omitted} older entries omitted`);
    for (let offset = 0; offset < entries.length; offset++) {
      const record = entries[(start + offset) % capacity];

      if (!record) continue;
      const { entry, errorDetail } = record;
      const { request } = entry;
      const showDetail =
        mode !== 'report' &&
        errorDetail &&
        (!request || displayedErrors.get(request) !== errorDetail);

      hasErrorDetails ||= errorDetail !== undefined;
      if (mode === 'errors' && !showDetail) continue;
      const entryDate = entry.timestamp.slice(0, 10);

      if (entryDate !== date) {
        date = entryDate;
        lines.push(`${date} UTC`);
      }

      lines.push(formatRecord(entry));
      if (showDetail) {
        lines.push(`    ${errorDetail}`);
        if (request) displayedErrors.set(request, errorDetail);
      }
    }

    return { text: lines.join('\n'), count: entries.length, hasErrorDetails };
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  },
};

export function installDiagnostics(write: WriteEntry) {
  const installed: Session = {
    write,
    key: randomBytes(32),
    entries: [],
    written: 0,
  };

  session = installed;

  return {
    dispose() {
      if (session === installed) session = null;
    },
  };
}
