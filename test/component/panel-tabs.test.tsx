import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { Request, RequestBody } from '../../src/shared/messages';
import { App } from '../../src/webview/app/layout/App';
import { createBrowserBridge } from '../../src/webview/shared/api';

beforeEach(() =>
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  ),
);
afterEach(() => vi.unstubAllGlobals());

test('Log, Worktrees and Debug share one tab stop and arrow/Home/End navigation', () => {
  const bridge = createBrowserBridge(
    { getState: () => null, setState() {}, postMessage() {} },
    new EventTarget(),
  );
  const { unmount } = render(<App bridge={bridge} />);
  const log = screen.getByRole('tab', { name: 'Log' });
  const worktrees = screen.getByRole('tab', { name: 'Worktrees' });
  const debug = screen.getByRole('tab', { name: 'Debug' });
  const logPanel = screen.getByRole('tabpanel', { name: 'Log' });
  const worktreesPanel = screen
    .getAllByRole('tabpanel', { hidden: true })
    .find((panel) => panel.id === 'worktrees-panel');
  const debugPanel = screen
    .getAllByRole('tabpanel', { hidden: true })
    .find((panel) => panel.id === 'debug-panel');

  expect(worktreesPanel).toBeInTheDocument();
  expect(log).toHaveAttribute('aria-controls', logPanel.id);
  expect(worktrees).toHaveAttribute('aria-controls', worktreesPanel?.id);
  expect(debug).toHaveAttribute('aria-controls', debugPanel?.id);
  expect(logPanel).toHaveAttribute('aria-labelledby', log.id);
  expect(worktreesPanel).toHaveAttribute('aria-labelledby', worktrees.id);
  expect(log).toHaveAttribute('tabindex', '0');
  expect(worktrees).toHaveAttribute('tabindex', '-1');
  expect(worktreesPanel).not.toBeVisible();

  log.focus();
  for (const [key, selected, other] of [
    ['ArrowRight', worktrees, log],
    ['ArrowRight', debug, worktrees],
    ['ArrowRight', log, debug],
    ['ArrowLeft', debug, log],
    ['Home', log, debug],
    ['End', debug, log],
  ] satisfies [string, HTMLElement, HTMLElement][]) {
    fireEvent.keyDown(document.activeElement ?? log, { key });
    expect(selected).toHaveFocus();
    expect(selected).toHaveAttribute('aria-selected', 'true');
    expect(selected).toHaveAttribute('tabindex', '0');
    expect(other).toHaveAttribute('aria-selected', 'false');
    expect(other).toHaveAttribute('tabindex', '-1');
  }

  expect(screen.getByRole('tabpanel', { name: 'Debug' })).toBe(debugPanel);
  expect(logPanel).toBeInTheDocument();
  expect(logPanel).not.toBeVisible();
  fireEvent.click(log);
  expect(screen.getByRole('tabpanel', { name: 'Log' })).toBe(logPanel);
  expect(worktreesPanel).toBeInTheDocument();
  unmount();
  bridge.dispose();
});

test('Debug requests diagnostics only while selected and confirms a clipboard copy', () => {
  const target = new EventTarget();
  const postMessage = vi.fn<(message: Request<RequestBody>) => void>();
  const bridge = createBrowserBridge(
    { getState: () => null, setState() {}, postMessage },
    target,
  );
  const { unmount } = render(<App bridge={bridge} />);
  const deliver = (body: object, requestId = 'diagnostics') =>
    act(() => {
      target.dispatchEvent(
        new MessageEvent('message', {
          data: {
            requestId,
            repositoryId: '',
            generation: 0,
            body,
          },
        }),
      );
    });

  expect(postMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({
      body: expect.objectContaining({ kind: 'diagnostics' }),
    }),
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Debug' }));
  expect(postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      body: { kind: 'diagnostics', mode: 'subscribe' },
    }),
  );
  expect(
    screen.getByRole('button', { name: 'Copy diagnostic report' }),
  ).toBeDisabled();
  expect(
    screen.queryByRole('button', { name: 'Copy error details' }),
  ).toBeNull();
  const text =
    'Git UI diagnostics\n08:00:00.000 ERROR commit\n    pre-commit: node: command not found';

  deliver({ kind: 'diagnostics', text, count: 1, hasErrorDetails: true });
  expect(screen.getByText(/node: command not found/)).toBeVisible();
  fireEvent.click(
    screen.getByRole('button', { name: 'Copy diagnostic report' }),
  );
  expect(postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ body: { kind: 'diagnostics', mode: 'copy' } }),
  );
  const copyRequestId = postMessage.mock.lastCall?.[0].requestId;

  expect(copyRequestId).toBeDefined();
  deliver({ kind: 'diagnostics-copy', outcome: 'success' }, 'earlier-copy');
  expect(
    screen.getByRole('button', { name: 'Copy diagnostic report' }),
  ).toBeDisabled();
  expect(screen.queryByText('Report copied.')).toBeNull();
  deliver({ kind: 'diagnostics-copy', outcome: 'success' }, copyRequestId);
  expect(screen.getByText('Report copied.')).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: 'Copy error details' }));
  expect(postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      body: { kind: 'diagnostics', mode: 'copy-errors' },
    }),
  );
  deliver(
    { kind: 'diagnostics-copy', outcome: 'success' },
    postMessage.mock.lastCall?.[0].requestId,
  );
  expect(screen.getByRole('status')).toHaveTextContent('Error details copied.');

  fireEvent.click(screen.getByRole('tab', { name: 'Log' }));
  expect(postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      body: { kind: 'diagnostics', mode: 'unsubscribe' },
    }),
  );
  unmount();
  bridge.dispose();
});
