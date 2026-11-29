// Minimal service worker: makes the app installable. Always uses the network
// (fees and attendance must never come from a stale cache).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
