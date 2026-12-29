import { defineConfig } from 'vitest/config'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  build: { target: 'es2022' },
  // The end-to-end tests (e2e/) run separately, with a browser.
  test: { include: ['src/**/*.test.ts'] },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Boceto',
        short_name: 'Boceto',
        description: 'Sketchbook with brushes, layers and simple shapes that works offline.',
        lang: 'en',
        start_url: '/',
        display: 'standalone',
        background_color: '#19191b',
        theme_color: '#19191b',
        categories: ['graphics', 'productivity'],
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: { globPatterns: ['**/*.{js,css,html,png,svg,woff2}'] },
    }),
  ],
})
