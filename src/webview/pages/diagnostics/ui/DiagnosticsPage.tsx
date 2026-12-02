import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import type { PanelBody } from '@contracts/messages';
import type { BrowserBridge } from '@webview/shared/api';
import { Icon } from '@webview/shared/ui';

import styles from './DiagnosticsPage.module.css';

const context = { repositoryId: '', generation: 0 };

type Snapshot = Extract<PanelBody, { kind: 'diagnostics' }>;

type CopyMode = 'copy' | 'copy-errors';

type CopyStatus = { mode: CopyMode; outcome: 'pending' | 'success' | 'error' };

const copyFeedback = {
  copy: {
    success: 'Report copied.',
    error: 'Could not copy the diagnostic report.',
  },
  'copy-errors': {
    success: 'Error details copied.',
    error: 'Could not copy the error details.',
  },
};

function atLatest(element: HTMLPreElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= 2;
}

export function DiagnosticsPage({ bridge }: { bridge: BrowserBridge }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [copy, setCopy] = useState<CopyStatus | null>(null);
  const entries = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const pendingCopy = useRef<string | null>(null);
  const hasEntries = Boolean(snapshot?.count);

  function copyReport(mode: CopyMode) {
    setCopy({ mode, outcome: 'pending' });
    pendingCopy.current = bridge.send({ kind: 'diagnostics', mode }, context);
  }

  const scrollToLatest = useCallback(() => {
    const element = entries.current;

    if (element?.clientHeight && follow.current)
      element.scrollTop = element.scrollHeight;
  }, []);

  useLayoutEffect(scrollToLatest, [scrollToLatest, snapshot]);

  useEffect(() => {
    const element = entries.current;

    if (!element) return;
    // The first snapshot can arrive before the VS Code panel has a height.
    const observer = new ResizeObserver(scrollToLatest);

    observer.observe(element);

    return () => observer.disconnect();
  }, [hasEntries, scrollToLatest]);

  useEffect(() => {
    const unsubscribe = bridge.subscribe(({ requestId, body }) => {
      if (body.kind === 'diagnostics') {
        const element = entries.current;

        // A scroll event may still be pending when another snapshot arrives.
        if (element?.clientHeight) follow.current = atLatest(element);
        setSnapshot(body);
      }

      if (
        body.kind === 'diagnostics-copy' &&
        requestId === pendingCopy.current
      ) {
        setCopy((current) => current && { ...current, outcome: body.outcome });
        pendingCopy.current = null;
      }
    });

    bridge.send({ kind: 'diagnostics', mode: 'subscribe' }, context);

    return () => {
      unsubscribe();
      bridge.send({ kind: 'diagnostics', mode: 'unsubscribe' }, context);
    };
  }, [bridge]);

  return (
    <section className={styles.page} aria-label="Git UI diagnostics">
      <div className={styles.toolbar}>
        <button
          type="button"
          className={styles.copy}
          disabled={!hasEntries || copy?.outcome === 'pending'}
          onClick={() => copyReport('copy')}
        >
          <Icon name="copy" /> Copy diagnostic report
        </button>
        {snapshot?.hasErrorDetails && (
          <button
            type="button"
            className={styles.copy}
            disabled={copy?.outcome === 'pending'}
            title="Copies recent errors. Review before sharing because they may include private paths or other repository details."
            onClick={() => copyReport('copy-errors')}
          >
            <Icon name="copy" /> Copy error details
          </button>
        )}
        <span role="status">
          {copy && copy.outcome !== 'pending'
            ? copyFeedback[copy.mode][copy.outcome]
            : ''}
        </span>
      </div>
      {snapshot?.count ? (
        <pre
          ref={entries}
          className={styles.entries}
          aria-label="Recent diagnostics"
          tabIndex={0}
          onScroll={({ currentTarget }) => {
            if (currentTarget.clientHeight)
              follow.current = atLatest(currentTarget);
          }}
        >
          {snapshot.text}
        </pre>
      ) : (
        <p className={styles.empty}>
          {snapshot
            ? 'No diagnostics recorded in this session.'
            : 'Loading diagnostics…'}
        </p>
      )}
    </section>
  );
}
