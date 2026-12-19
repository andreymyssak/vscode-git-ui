import { fileURLToPath } from 'node:url';

import babel from '@rolldown/plugin-babel';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import type { PluginOptions } from 'babel-plugin-react-compiler';
import { defineConfig } from 'vite';

import { extensionDefines } from './scripts/shared/extension.ts';

const compilerOptions = {
  target: '19',
  panicThreshold: 'critical_errors',
} satisfies PluginOptions;

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset(compilerOptions)] }),
  ],
  css: { transformer: 'lightningcss' },
  resolve: {
    alias: {
      '@webview': fileURLToPath(new URL('./src/webview', import.meta.url)),
      '@contracts': fileURLToPath(new URL('./src/shared', import.meta.url)),
    },
  },
  define: {
    ...extensionDefines,
    __DEV__: String(mode !== 'production'),
    'process.env.NODE_ENV': JSON.stringify(
      mode === 'production' ? 'production' : 'development',
    ),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'es2022',
    sourcemap: true,
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    modulePreload: false,
    minify: mode === 'production',
    rolldownOptions: {
      input: {
        webview: 'src/webview/app/entrypoint/main.tsx',
        'source-control': 'src/webview/app/entrypoint/source-control.tsx',
      },
      output: {
        format: 'es',
        entryFileNames: '[name].js',
        chunkFileNames: '[name].js',
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith('.css'))
            ? 'webview.css'
            : '[name][extname]',
      },
    },
  },
}));
