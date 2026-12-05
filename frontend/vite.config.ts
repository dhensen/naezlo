import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

import { BACKEND_PATHS } from './src/backendPaths.ts'
import { MANIFEST_PATH, webManifest } from './src/manifest.ts'

// Where the FastAPI backend listens in development.
const BACKEND = 'http://localhost:8000'

/** Writes the web app manifest into the build, and answers it on the dev server. */
function webManifestPlugin(): Plugin {
  const source = () => JSON.stringify(webManifest(), null, 2)
  return {
    name: 'web-manifest',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: MANIFEST_PATH.slice(1), source: source() })
    },
    configureServer(server) {
      server.middlewares.use(MANIFEST_PATH, (_request, response) => {
        response.setHeader('Content-Type', 'application/manifest+json')
        response.end(source())
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), webManifestPlugin()],
  server: {
    // The origin stays localhost:5173 for the browser (the session cookie is first-party);
    // the Host header is not rewritten, absolute URLs come from PUBLIC_BASE_URL.
    proxy: Object.fromEntries(BACKEND_PATHS.map((path) => [path, { target: BACKEND }])),
  },
  test: {
    environment: 'jsdom',
    // Not e2e/*.spec.ts: those are Playwright's (npm run e2e).
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
    restoreMocks: true,
    unstubGlobals: true,
  },
})
