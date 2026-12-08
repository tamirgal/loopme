import { readdirSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: process.env.PAGES_BASE || './',
  define: {
    __VIDEO_PREVIEW_PAGES__: JSON.stringify(readdirSync(new URL('./public/v/', import.meta.url))),
  },
  plugins: [react()],
  test: { globals: true, environment: 'jsdom', maxWorkers: 4 },
});
