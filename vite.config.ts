import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'favicon-32.png', 'icon.svg'],
      manifest: {
        name: 'Librarian · 個人書本記錄器',
        short_name: 'Librarian',
        description: '掃描書籍條碼記錄書名與封面，支援離線與 GitHub 跨裝置同步',
        theme_color: '#020617',
        background_color: '#020617',
        display: 'standalone',
        orientation: 'portrait',
        start_url: './',
        scope: './',
        icons: [
          {
            src: 'icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,svg,png,wasm}'],
        runtimeCaching: [
          {
            // Cache ZXing WASM fetched by barcode-detector so offline camera scanning works
            urlPattern: /^https:\/\/(?:fastly\.)?jsdelivr\.net\/npm\/zxing-wasm/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'zxing-wasm-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 60,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            // Cache remote book cover images locally for faster offline browsing
            urlPattern:
              /^https:\/\/(?:books\.google\.com|covers\.openlibrary\.org|cover\.openbd\.jp)\//i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'book-covers-cache',
              expiration: {
                maxEntries: 400,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
    }),
  ],
});
