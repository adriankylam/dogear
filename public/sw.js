// Offline: the shared engine caches the app shell (never /api/, so private notes stay in IndexedDB only).
self.MINI_SW = { name: 'dogear', version: 'v1', pages: ['/', '/share/', '/list/'], files: ['/manifest.webmanifest'] };
importScripts('/shared/mini-sw.1.0.0.js');
