import { APP_NAME } from './config.ts'

/** Where the build (and the dev server) serves the manifest; `index.html` links to it. */
export const MANIFEST_PATH = '/manifest.webmanifest'

/**
 * The web app manifest: what a phone needs to install the app on its home screen and open it
 * without the browser bar. The icons are the files in `frontend/public/`.
 */
export function webManifest() {
  return {
    name: APP_NAME,
    short_name: APP_NAME,
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    // The top bar (as the theme-color of index.html) and the page behind it (ink-50).
    theme_color: '#ffffff',
    background_color: '#f6f7fb',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      // The mark with room around it: Android cuts this one to a circle or another shape.
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}
