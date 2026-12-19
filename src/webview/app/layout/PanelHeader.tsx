import { classifySearch } from '@contracts/search';
import { Icon, workbenchTabs } from '@webview/shared/ui';

import type { BrowserSession } from '../model/browser-session';
import { useBrowserSelector } from '../model/useBrowserState';
import styles from './PanelHeader.module.css';

const views = ['log', 'worktrees', 'debug'] as const;
const tabNames = { log: 'Log', worktrees: 'Worktrees', debug: 'Debug' };

const setupGuidance = {
  untrusted: 'Trust this workspace through VS Code to use Git.',
  'git-disabled':
    'Enable the built-in Git extension and Git in VS Code settings, and install Git.',
  'no-repository': '',
};

export function PanelHeader({
  store,
  request,
  setActiveView,
}: Pick<BrowserSession, 'store' | 'request' | 'setActiveView'>) {
  const state = useBrowserSelector(store, (state) => ({
    repository: state.repository,
    repositories: state.repositories,
    refs: state.refs,
    filters: state.filters,
    text: state.text,
    scope: state.scope,
    activeView: state.activeView,
    loading: state.loading,
    worktreesLoading: state.worktreesLoading,
    operation: state.operation,
    restoring: state.restoring,
    setup: state.setup,
    commitCount: state.commits.length,
    retainHistory: state.retainHistory,
    error: state.error,
  }));
  const scope =
    !state.filters.regex && classifySearch(state.text) === 'hash-and-text'
      ? 'All branches search · ' + state.text
      : state.scope.kind === 'head'
        ? (state.repository?.branch ?? 'Detached HEAD')
        : state.scope.kind === 'all'
          ? 'All branches'
          : state.scope.kind === 'commit'
            ? 'Commit ' + state.scope.sha.slice(0, 8)
            : (state.refs.find(
                (ref) =>
                  ref.id ===
                  (state.scope.kind === 'ref' ? state.scope.refId : ''),
              )?.name ?? 'Reference');
  const logLabel =
    'Log' +
    (state.repository
      ? ': ' +
        (state.repositories.length > 1 ? state.repository.label + ' · ' : '') +
        scope
      : '');
  const historyLoading = state.activeView === 'log' && state.loading;
  const worktreesLoading =
    state.activeView === 'worktrees' && state.worktreesLoading;
  const section = state.activeView === 'worktrees' ? 'worktrees' : 'history';
  const queuedOperation =
    state.operation?.phase === 'waiting' && state.operation.section === section
      ? state.operation
      : state.operation?.queued?.find(
          (operation) => operation.section === section,
        );
  const activeOperation =
    state.operation?.phase === 'running' && state.operation.section === section
      ? state.operation
      : null;
  const operations = state.operation
    ? [state.operation, ...(state.operation.concurrent ?? [])]
    : [];
  const branches =
    state.activeView === 'log'
      ? operations.filter(
          (item) =>
            (item.section ?? 'branches') === 'branches' &&
            item.phase !== 'refreshing',
        )
      : [];
  const labels = [
    ...branches.map((item) =>
      item.phase === 'waiting' ? `Queued: ${item.label}` : item.label,
    ),
    ...(state.operation?.queued ?? [])
      .filter((item) => (item.section ?? 'branches') === 'branches')
      .map((item) => `Queued: ${item.label}`),
  ];
  const branchStatus =
    branches.length &&
    !queuedOperation &&
    (state.commitCount || state.retainHistory)
      ? labels[0] + (labels.length > 1 ? ` (${labels.length})` : '')
      : '';
  const status =
    branchStatus ||
    (state.activeView === 'debug'
      ? ''
      : historyLoading
        ? state.restoring
          ? 'Refreshing history…'
          : 'Loading history…'
        : worktreesLoading
          ? 'Refreshing worktrees…'
          : activeOperation
            ? activeOperation.label +
              (activeOperation.queued?.length
                ? ` · ${activeOperation.queued.length} queued`
                : '')
            : queuedOperation
              ? `Queued: ${queuedOperation.label}`
              : state.setup !== 'ready'
                ? setupGuidance[state.setup]
                : state.activeView === 'log' &&
                    state.repository &&
                    state.commitCount === 0 &&
                    !state.retainHistory &&
                    !state.error
                  ? 'No commits in these results.'
                  : '');

  return (
    <header className={`${styles.header} ${workbenchTabs.bar}`}>
      <div
        role="tablist"
        aria-label="Git views"
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))
            return;
          event.preventDefault();
          const index = views.indexOf(state.activeView);
          const next =
            event.key === 'Home'
              ? 'log'
              : event.key === 'End'
                ? 'debug'
                : (views[
                    (index +
                      (event.key === 'ArrowRight' ? 1 : -1) +
                      views.length) %
                      views.length
                  ] ?? 'log');

          setActiveView(next);
          event.currentTarget
            .querySelector<HTMLElement>(`#${next}-tab`)
            ?.focus();
        }}
      >
        {views.map((view) => (
          <button
            key={view}
            role="tab"
            id={view + '-tab'}
            className={view === 'log' ? styles.logTab : undefined}
            aria-label={tabNames[view]}
            title={view === 'log' ? logLabel : tabNames[view]}
            aria-description={view === 'log' ? logLabel : undefined}
            aria-selected={state.activeView === view}
            aria-controls={view + '-panel'}
            tabIndex={state.activeView === view ? 0 : -1}
            onClick={() => setActiveView(view)}
          >
            {view === 'log' ? (
              <>
                <span className={styles.tabName}>
                  Log{state.repository ? ': ' : ''}
                </span>
                {state.repository && (
                  <span className={styles.tabContext}>
                    {state.repositories.length > 1 &&
                      state.repository.label + ' · '}
                    <span id="scope">{scope}</span>
                  </span>
                )}
              </>
            ) : (
              tabNames[view]
            )}
          </button>
        ))}
      </div>
      <div className={styles.context}>
        <div
          id="status"
          className={
            !branchStatus &&
            (historyLoading || worktreesLoading || activeOperation)
              ? styles.loading
              : styles.status
          }
          role="status"
          hidden={!status}
          title={branchStatus ? labels.join('\n') : status}
          aria-atomic="true"
        >
          {status}
        </div>
      </div>
      {state.repositories.length > 1 && (
        <button
          id="repository"
          className={styles.repository}
          aria-label="Select repository"
          aria-description={
            'Current repository: ' + (state.repository?.label ?? '')
          }
          title={'Select repository · ' + (state.repository?.label ?? '')}
          onClick={() => request({ kind: 'choose-repository' })}
        >
          <Icon name="repo" />
          <span>{state.repository?.label ?? 'Select Repository'}</span>
          <Icon name="chevron-down" />
        </button>
      )}
      {state.setup === 'untrusted' && (
        <button
          id="trust"
          className={styles.icon}
          aria-label="Workspace Trust"
          title="Workspace Trust"
          onClick={() => request({ kind: 'trust' })}
        >
          <Icon name="trust" />
        </button>
      )}
    </header>
  );
}
