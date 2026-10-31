// Service worker: zorgt dat het dashboard als app te installeren is en de
// "schil" (HTML/CSS/JS) ook bij slecht bereik opent. Data van Supabase wordt
// NOOIT gecachet — alleen statische bestanden van dit dashboard.
//
// Verhoog CACHE bij een wijziging in SHELL, dan worden oude caches opgeruimd.
const CACHE = "smoke-checks-v1";
const SHELL = [
  "./",
  "index.html",
  "sites.html",
  "styles.css",
  "app.js",
  "sites.js",
  "pwa.js",
  "config.js",
  "manifest.webmanifest",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
];
const NETWORK_TIMEOUT_MS = 4000;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Eigen bestanden: eerst het netwerk (zodat een nieuwe deploy direct zichtbaar is),
// met de cache als terugval bij offline of een trage verbinding.
async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await Promise.race([
      fetch(req),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), NETWORK_TIMEOUT_MS)),
    ]);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(req, { ignoreSearch: true });
    return hit || Response.error();
  }
}

// Supabase-JS van de CDN: uit de cache, op de achtergrond verversen.
async function staleWhileRevalidate(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  const refresh = fetch(req)
    .then((res) => {
      if (res.ok || res.type === "opaque") cache.put(req, res.clone());
      return res;
    })
    .catch(() => null);
  return hit || (await refresh) || Response.error();
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(req));
  } else if (url.hostname === "cdn.jsdelivr.net") {
    event.respondWith(staleWhileRevalidate(req));
  }
  // Alles anders (Supabase API/storage) gaat ongemoeid naar het netwerk.
});
