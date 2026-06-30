import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig(({ command }) => ({
  build:
    command === 'build'
      ? {
          outDir: 'dist',
          emptyOutDir: true,
          lib: {
            entry: resolve(import.meta.dirname, 'src/index.ts'),
            formats: ['es'],
            fileName: 'mapml-maplibre'
          },
          rollupOptions: {
            external: ['maplibre-gl', 'pmtiles', 'proj4']
          },
          sourcemap: true
        }
      : undefined,
  server: {
    open: '/demo/'
  }
}));
