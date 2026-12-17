import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

const ROOT = import.meta.dirname ?? path.resolve();

/**
 * Vitest uses its own config so the Tailwind and Netlify dev-server plugins
 * (irrelevant to tests) do not run during test collection.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': path.resolve(ROOT, 'shared'),
      '@lib': path.resolve(ROOT, 'src/lib'),
      '@components': path.resolve(ROOT, 'src/components'),
      '@hooks': path.resolve(ROOT, 'src/hooks'),
      '@engine': path.resolve(ROOT, 'src/engine'),
      '@speech': path.resolve(ROOT, 'src/speech'),
      '@': path.resolve(ROOT, 'src'),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
    exclude: ['node_modules', 'dist'],
    restoreMocks: true,
    clearMocks: true,
    testTimeout: 15000,
    css: false,
  },
});
