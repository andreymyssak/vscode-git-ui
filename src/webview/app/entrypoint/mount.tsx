import { type ReactElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { extensionIdentity } from '@contracts/extension-identity';
import type { BrowserBridge } from '@webview/shared/api';

export function mountWebview(
  app: ReactElement,
  bridge: BrowserBridge,
  dispose?: () => void,
) {
  const mount = document.getElementById('app');

  if (!mount)
    throw new Error(`${extensionIdentity.displayName} root is unavailable.`);
  const stopTabStyle = bridge.subscribe(({ body }) => {
    if (body.kind === 'workbench-tab-style')
      document.body.dataset.tabStyle = body.style;
  });
  const root = createRoot(mount);

  root.render(__DEV__ ? <StrictMode>{app}</StrictMode> : app);

  function teardown(event: PageTransitionEvent) {
    if (event.persisted) return;
    window.removeEventListener('pagehide', teardown);
    root.unmount();
    stopTabStyle();
    bridge.dispose();
    dispose?.();
  }

  window.addEventListener('pagehide', teardown);
}
