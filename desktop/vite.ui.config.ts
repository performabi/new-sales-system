// Builds the same screens as the website into the app. envDir points at this folder,
// which has no .env, so no keys of any kind end up in the installer.
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const here = import.meta.dirname;
export default defineConfig({
  root: path.join(here, '..'), envDir: here, plugins: [react(), {
    name: 'offline-html', // no web fonts: the app must look right without the internet
    transformIndexHtml: (html: string) => html.replace(/<link[^>]*(googleapis|gstatic)[^>]*>\s*/g, ''),
  }],
  build: { outDir: path.join(here, 'ui'), emptyOutDir: true },
});
