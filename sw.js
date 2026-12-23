// Keeps the whole app on the device so it opens without a connection.
// Raise VERSION with every release: the new files are fetched as one set.
const VERSION = "3";
const CACHE = "pixel-desk-" + VERSION;
const FILES = ["./", "style.css", "manifest.webmanifest", "js/app.js", "js/core.js", "js/png.js", "js/store.js", "js/sync.js", "js/editor.js", "js/ui.js", "icons/icon-180.png", "icons/icon-512.png"];

// ?v= gets past any cache between here and the server, so versions never mix.
addEventListener("install", (e) => e.waitUntil((async () => {
  const c = await caches.open(CACHE);
  await Promise.all(FILES.map(async (f) => {
    const r = await fetch(`${f}?v=${VERSION}`, { cache: "reload" });
    if (!r.ok) throw new Error(f);
    await c.put(f, r);
  }));
})()));
addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("pixel-desk-") && k !== CACHE) await caches.delete(k);
  await clients.claim();
})()));
addEventListener("message", (e) => { if (e.data === "update") skipWaiting(); });
addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    return await c.match(e.request.mode === "navigate" ? "./" : e.request, { ignoreSearch: true }) || fetch(e.request);
  })());
});
