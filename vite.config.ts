import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

export default defineConfig({
  base: './',
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [react(), tailwind()],
  build: {
    license: { fileName: 'dependencies.LICENSE.txt' },
    rolldownOptions: {
      output: {
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            // Both UI libraries use Vite's preload helper. Keep it out of the
            // app chunk to avoid importing the app before its controls exist.
            { name: 'preload', test: /vite\/preload-helper\.js$/ },
            { name: 'react', test: /node_modules\/(react-dom|react|scheduler)\// },
            { name: 'ui-sdk', test: /node_modules\/@ui-sdk\// },
            { name: 'glass', test: /src\/components\/liquid-glass\// },
            { name: 'validation', test: /node_modules\/zod\// },
          ],
        },
      },
    },
  },
  test: { include: ['tests/**/*.test.ts'] },
})
