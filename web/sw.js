// Simpan tampilan aplikasi supaya tetap bisa dibuka saat offline.
// Data (Supabase) tidak disimpan di sini; data offline ada di localStorage aplikasi.
const CACHE = "island-web-__VERSION__";
const SHELL = [
  "./", "index.html", "app.css", "app.js", "manifest.webmanifest", "vendor/supabase.js",
  "shared/tasks.js", "shared/schedule.js", "shared/syncmerge.js", "shared/config.js", "shared/askclaude.js",
  "fonts/schibsted-grotesk-latin-400-normal.woff2", "fonts/schibsted-grotesk-latin-500-normal.woff2",
  "fonts/schibsted-grotesk-latin-600-normal.woff2", "fonts/schibsted-grotesk-latin-700-normal.woff2",
  "icons/icon-192.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  // Jaringan dulu (supaya versi baru langsung terpakai), cache bila offline.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        if (res.ok) caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("index.html")))
  );
});
