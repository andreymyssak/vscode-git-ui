import '@vscode/codicons/dist/codicon.css';
import '../styles/global.css';

import { getVsCodeBridge } from '@webview/shared/api';

import { App } from '../layout/App';
import { mountWebview } from './mount';

const bridge = getVsCodeBridge();

mountWebview(<App bridge={bridge} />, bridge);
