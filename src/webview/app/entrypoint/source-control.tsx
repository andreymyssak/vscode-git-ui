import '@vscode/codicons/dist/codicon.css';
import '../styles/global.css';

import { SourceControlPage } from '@webview/pages/source-control';
import { getSourceControlBridge, getVsCodeBridge } from '@webview/shared/api';
import { FileIconThemeProvider } from '@webview/shared/ui';

import { mountWebview } from './mount';

const bridge = getVsCodeBridge();
const sourceControl = getSourceControlBridge();

mountWebview(
  <FileIconThemeProvider bridge={bridge}>
    <SourceControlPage bridge={sourceControl} />
  </FileIconThemeProvider>,
  bridge,
  () => sourceControl.dispose(),
);
