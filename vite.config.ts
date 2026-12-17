import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

const ROOT = import.meta.dirname ?? path.resolve();

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
  server: {
    port: 5173,
    // Fixed port so the double-click launcher can always open the same URL.
    strictPort: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
});
