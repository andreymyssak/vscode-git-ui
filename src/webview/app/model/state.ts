import { normalizeHistoryFilters } from '@contracts/history-filters';
import { readHistoryPresentation } from '@contracts/history-presentation';
import type {
  ActiveLogOperation,
  PanelBody,
  Result,
  SetupState,
} from '@contracts/messages';
import type {
  CommitRecord,
  FileChange,
  HistoryAnnotations,
  HistoryFilters,
  HistoryPresentation,
  PanelView,
  Reference,
  RepositoryInfo,
  Scope,
  ScrollAnchor,
  WorktreeInfo,
} from '@contracts/model';
import type { CommitGesture, CommitRange } from '@webview/pages/log/model';
import { selectCommitRange, singleCommitRange } from '@webview/pages/log/model';

export interface ViewState {
  repository: RepositoryInfo | null;
  repositories: RepositoryInfo[];
  refs: Reference[];
  referencesReady: boolean;
  worktrees: WorktreeInfo[];
  worktreesLoading: boolean;
  worktreesError: string | null;
  commits: CommitRecord[];
  historyScopeId: string | null;
  scope: Scope;
  selectedRefId: string | null;
  selectedSha: string | null;
  commitRange: CommitRange;
  selectedParentSha: string | null;
  selectedFilePath: string | null;
  anchor: ScrollAnchor | null;
  details: CommitRecord | null;
  files: Record<string, FileChange[]>;
  fileErrors: Record<string, string | undefined>;
  generation: number;
  nextCursor: string | null;
  loading: boolean;
  operation: ActiveLogOperation | null;
  restoring: boolean;
  retainHistory: boolean;
  error: string | null;
  setup: SetupState;
  text: string;
  filters: HistoryFilters;
  showHash: boolean;
  presentation: HistoryPresentation;
  annotations: HistoryAnnotations;
  hashColumnWidth: number;
  activeView: PanelView;
  scrollTop: number;
  paneWidths: [number, number];
  branchesCollapsed: boolean;
  historyColumnWidths: [number, number] | null;
}
export type ViewEvent =
  | { kind: 'update'; patch: Partial<ViewState> }
  | { kind: 'host'; message: Result<PanelBody> }
  | {
      kind: 'restore-error';
      repositoryId: string;
      generation: number;
      message: string;
    }
  | { kind: 'select-ref'; refId: string | null }
  | { kind: 'apply-scope'; scope: Scope }
  | {
      kind: 'select-commit';
      sha: string;
      gesture?: CommitGesture;
      scrollTop?: number;
    }
  | { kind: 'view'; view: PanelView };
export function initialView(): ViewState {
  return {
    repository: null,
    repositories: [],
    refs: [],
    referencesReady: false,
    worktrees: [],
    worktreesLoading: false,
    worktreesError: null,
    commits: [],
    historyScopeId: null,
    scope: { kind: 'head' },
    selectedRefId: null,
    selectedSha: null,
    commitRange: singleCommitRange(null),
    selectedParentSha: null,
    selectedFilePath: null,
    anchor: null,
    details: null,
    files: {},
    fileErrors: {},
    generation: 0,
    nextCursor: null,
    loading: false,
    operation: null,
    restoring: false,
    retainHistory: false,
    error: null,
    setup: 'ready',
    text: '',
    filters: normalizeHistoryFilters(),
    showHash: false,
    presentation: readHistoryPresentation(),
    annotations: { user: null, currentBranch: [] },
    hashColumnWidth: 100,
    activeView: 'log',
    scrollTop: 0,
    paneWidths: [220, 350],
    branchesCollapsed: false,
    historyColumnWidths: null,
  };
}

function referencesWithCheckout(
  refs: Reference[],
  { branch, headSha }: RepositoryInfo,
): Reference[] {
  if (!branch || !headSha) return refs;
  const id = `refs/heads/${branch}`;

  if (refs.some((ref) => ref.id === id)) return refs;

  return [
    ...refs,
    { id, name: branch, kind: 'local', sha: headSha, remote: null },
  ];
}

export function reduceView(state: ViewState, event: ViewEvent): ViewState {
  switch (event.kind) {
    case 'update':
      return { ...state, ...event.patch };
    case 'select-ref':
      return { ...state, selectedRefId: event.refId };
    case 'apply-scope':
      return {
        ...state,
        scope: event.scope,
        generation: state.generation + 1,
        loading: true,
        worktreesLoading: false,
        referencesReady: false,
        restoring: false,
        retainHistory: false,
        error: null,
        commits: [],
        selectedSha: null,
        commitRange: singleCommitRange(null),
        selectedParentSha: null,
        selectedFilePath: null,
        details: null,
        files: {},
        fileErrors: {},
        nextCursor: null,
        scrollTop: 0,
      };
    case 'select-commit': {
      const commitRange = selectCommitRange(
        state.commitRange,
        state.commits.map((commit) => commit.sha),
        event.sha,
        event.gesture ?? 'plain',
      );

      if (commitRange === state.commitRange) return state;

      return {
        ...state,
        selectedSha: event.sha,
        commitRange,
        scrollTop: event.scrollTop ?? state.scrollTop,
        ...(state.selectedSha === event.sha
          ? {}
          : {
              details: null,
              files: {},
              fileErrors: {},
              selectedParentSha: null,
              selectedFilePath: null,
            }),
        error: null,
      };
    }

    case 'view':
      return { ...state, activeView: event.view };
    case 'restore-error':
      return event.repositoryId === state.repository?.id &&
        event.generation >= state.generation
        ? {
            ...state,
            generation: event.generation,
            error: event.message,
            loading: false,
            restoring: false,
          }
        : state;
    case 'host': {
      const { body, generation } = event.message;

      if (body.kind === 'setup') {
        if (body.state !== 'ready' || event.message.repositoryId === '')
          return {
            ...initialView(),
            activeView: state.activeView,
            setup: body.state,
            repositories: body.repositories,
            generation,
            error: body.message || null,
            historyColumnWidths: state.historyColumnWidths,
            branchesCollapsed: state.branchesCollapsed,
            showHash: state.showHash,
            presentation: state.presentation,
            hashColumnWidth: state.hashColumnWidth,
          };

        return { ...state, setup: body.state, repositories: body.repositories };
      }

      // A write outlives the history queries the user can start while it runs.
      if (body.kind === 'operation-progress') {
        if (event.message.repositoryId !== state.repository?.id) return state;
        if (body.operation === null)
          return state.operation?.requestId === event.message.requestId
            ? { ...state, operation: null }
            : state;
        // Completion ends Git activity before the replacement metadata arrives.
        // Replayed progress must not invalidate an already refreshed snapshot.
        const operation = {
          requestId: event.message.requestId,
          ...body.operation,
        };
        const previous = state.operation
          ? [state.operation, ...(state.operation.concurrent ?? [])]
          : [];
        const writeFinished = [operation, ...(operation.concurrent ?? [])].some(
          ({ requestId, phase }) =>
            phase === 'refreshing' &&
            !previous.some(
              (entry) =>
                entry.requestId === requestId && entry.phase === 'refreshing',
            ),
        );

        return {
          ...state,
          referencesReady: state.referencesReady && !writeFinished,
          operation,
        };
      }

      if (generation < state.generation) return state;
      if (
        state.repository &&
        body.kind !== 'loading' &&
        body.kind !== 'history' &&
        event.message.repositoryId !== state.repository.id
      )
        return state;
      switch (body.kind) {
        case 'loading': {
          const sameRepository = body.repository.id === state.repository?.id;
          const preserveSelection = body.preserve && sameRepository;

          return {
            ...(sameRepository
              ? state
              : {
                  ...initialView(),
                  activeView: state.activeView,
                  paneWidths: state.paneWidths,
                  branchesCollapsed: state.branchesCollapsed,
                  historyColumnWidths: state.historyColumnWidths,
                  showHash: state.showHash,
                  presentation: state.presentation,
                  hashColumnWidth: state.hashColumnWidth,
                }),
            repositories: state.repositories,
            repository: body.repository,
            // The native checkout is known while the full ref list is still loading.
            refs: sameRepository
              ? referencesWithCheckout(state.refs, body.repository)
              : [],
            scope: body.scope,
            text: body.text,
            filters: normalizeHistoryFilters(body.filters),
            generation,
            loading: true,
            worktreesLoading:
              generation === state.generation && sameRepository
                ? state.worktreesLoading
                : false,
            referencesReady: false,
            restoring: body.preserve === true,
            retainHistory: false,
            error: null,
            commits: [],
            historyScopeId: null,
            selectedSha: preserveSelection ? state.selectedSha : null,
            commitRange: singleCommitRange(null),
            selectedParentSha: preserveSelection
              ? state.selectedParentSha
              : null,
            selectedFilePath: preserveSelection ? state.selectedFilePath : null,
            anchor: preserveSelection ? state.anchor : null,
            details: null,
            files: {},
            fileErrors: {},
            scrollTop: preserveSelection ? state.scrollTop : 0,
          };
        }

        case 'history': {
          if (
            body.page.refs === undefined &&
            (!state.referencesReady ||
              generation !== state.generation ||
              body.repository.id !== state.repository?.id)
          )
            return state;
          const refs = body.page.refs ?? state.refs;
          const append =
            body.append &&
            body.repository.id === state.repository?.id &&
            generation === state.generation;
          const existing = append ? state.commits : [];
          const seen = new Set(existing.map((commit) => commit.sha));
          const commits = [
            ...existing,
            ...body.page.commits.filter((commit) => !seen.has(commit.sha)),
          ];
          const selectedSha =
            body.repository.id === state.repository?.id &&
            commits.some((commit) => commit.sha === state.selectedSha)
              ? state.selectedSha
              : null;
          const commitRange =
            append && selectedSha
              ? state.commitRange
              : singleCommitRange(selectedSha);

          return {
            ...state,
            setup: 'ready',
            repository: body.repository,
            refs,
            referencesReady: true,
            selectedRefId:
              state.selectedRefId &&
              refs.some((ref) => ref.id === state.selectedRefId)
                ? state.selectedRefId
                : !state.refs.length
                  ? (refs.find(
                      (ref) =>
                        ref.kind === 'local' &&
                        ref.name === body.repository.branch,
                    )?.id ?? null)
                  : null,
            commits,
            historyScopeId: body.page.scopeId,
            annotations: {
              user:
                body.page.annotations?.user ??
                (append ? state.annotations.user : null),
              currentBranch: [
                ...(append ? state.annotations.currentBranch : []),
                ...(body.page.annotations?.currentBranch ?? []),
              ],
            },
            selectedSha,
            commitRange,
            ...(selectedSha
              ? {}
              : {
                  details: null,
                  files: {},
                  fileErrors: {},
                  selectedParentSha: null,
                  selectedFilePath: null,
                }),
            nextCursor: body.page.nextCursor,
            scope: body.scope,
            text: body.text,
            filters: normalizeHistoryFilters(body.filters),
            generation,
            loading: body.restoring === true,
            restoring: body.restoring === true,
            retainHistory: false,
            error: null,
          };
        }

        case 'history-enrichment': {
          const { enrichment } = body;
          const loaded = new Set(state.commits.map((commit) => commit.sha));

          if (
            generation !== state.generation ||
            !state.referencesReady ||
            state.historyScopeId !== enrichment.scopeId ||
            !enrichment.shas.every((sha) => loaded.has(sha))
          )
            return state;
          const page = new Set(enrichment.shas);
          const current = new Set([
            ...state.annotations.currentBranch.filter((sha) => !page.has(sha)),
            ...enrichment.annotations.currentBranch.filter((sha) =>
              page.has(sha),
            ),
          ]);

          return {
            ...state,
            refs: enrichment.refs ?? state.refs,
            annotations: {
              user: enrichment.annotations.user,
              currentBranch: state.commits
                .map((commit) => commit.sha)
                .filter((sha) => current.has(sha)),
            },
          };
        }

        case 'history-settled':
          return generation === state.generation && state.restoring
            ? { ...state, loading: false, restoring: false }
            : state;
        case 'history-interrupted':
          return generation === state.generation
            ? {
                ...state,
                loading: false,
                restoring: false,
                retainHistory: true,
                referencesReady: false,
                nextCursor: null,
              }
            : state;
        case 'focus-log':
          return { ...state, activeView: 'log' };
        case 'notice':
          return state;
        case 'references':
          return generation === state.generation &&
            (!body.repository ||
              body.repository.id === event.message.repositoryId)
            ? {
                ...state,
                refs: body.references,
                referencesReady: true,
                repository: body.repository ?? state.repository,
              }
            : state;
        case 'selection': {
          const selectedSha = state.commits.some(
            (commit) => commit.sha === body.sha,
          )
            ? body.sha
            : null;
          const index = body.anchor
            ? state.commits.findIndex(
                (commit) => commit.sha === body.anchor?.sha,
              )
            : -1;
          const changed = state.selectedSha !== selectedSha;

          return {
            ...state,
            selectedSha,
            commitRange: singleCommitRange(selectedSha),
            selectedParentSha: selectedSha ? body.parentSha : null,
            selectedFilePath: selectedSha ? body.filePath : null,
            anchor: body.anchor,
            scrollTop: index >= 0 ? index * 22 + (body.anchor?.offset ?? 0) : 0,
            ...(changed ? { details: null, files: {}, fileErrors: {} } : {}),
          };
        }

        case 'worktrees':
          return { ...state, worktrees: body.worktrees, worktreesError: null };
        case 'worktrees-loading':
          return {
            ...state,
            worktreesLoading: body.loading,
            ...(body.loading ? { worktreesError: null } : {}),
          };
        case 'worktrees-error':
          return { ...state, worktreesError: body.message };
        case 'reveal':
          if (!state.commits.some((commit) => commit.sha === body.sha))
            return state;

          return {
            ...state,
            selectedSha: body.sha,
            commitRange: singleCommitRange(body.sha),
            selectedParentSha: null,
            selectedFilePath: null,
            files: {},
            fileErrors: {},
            details: null,
          };
        case 'details':
          return body.commit.sha === state.selectedSha
            ? { ...state, details: body.commit }
            : state;
        case 'files':
        case 'files-error':
          return body.sha === state.selectedSha &&
            (body.parentSha === null
              ? state.details?.parents.length === 0
              : state.details?.parents.includes(body.parentSha))
            ? {
                ...state,
                ...(body.kind === 'files'
                  ? {
                      files: {
                        ...state.files,
                        [body.parentSha ?? 'root']: body.files,
                      },
                    }
                  : {}),
                fileErrors: {
                  ...state.fileErrors,
                  [body.parentSha ?? 'root']:
                    body.kind === 'files-error' ? body.message : undefined,
                },
              }
            : state;
        case 'error':
          return { ...state, error: body.message, loading: state.restoring };
        case 'operation':
          return state;
        case 'file-icon-theme':
        case 'diagnostics':
        case 'diagnostics-copy':
        case 'workbench-tab-style':
        case 'filters':
          return state;
        default: {
          const exhaustive: never = body;

          return exhaustive;
        }
      }
    }
  }
}
