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

function atLatest(element: HTMLPreElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= 2;
}

export function DiagnosticsPage({ bridge }: { bridge: BrowserBridge }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [copy, setCopy] = useState<'idle' | 'pending' | 'success' | 'error'>(
    'idle',
  );
  const entries = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const pendingCopy = useRef<string | null>(null);
  const hasEntries = Boolean(snapshot?.count);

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
        pendingCopy.current = null;
        setCopy(body.outcome);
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
          disabled={!hasEntries || copy === 'pending'}
          onClick={() => {
            setCopy('pending');
            pendingCopy.current = bridge.send(
              { kind: 'diagnostics', mode: 'copy' },
              context,
            );
          }}
        >
          <Icon name="copy" /> Copy diagnostic report
        </button>
        <span role="status">
          {copy === 'success'
            ? 'Report copied.'
            : copy === 'error'
              ? 'Could not copy the diagnostic report.'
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
