// Service worker: keeps a copy of the app's files on the device so it opens without signal.
// Your tasks are cached separately by Firebase; this only handles the app itself.
const CACHE = "utilis-app-v2";

// Hosts whose files make up the app (page, code, fonts). Firebase's database and sign-in
// traffic are deliberately not listed — those must always go to the network.
const STATIC_HOSTS = [self.location.host, "www.gstatic.com", "fonts.googleapis.com", "fonts.gstatic.com"];

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    // Every app on douglewis4.github.io shares one set of caches, so only clear Utilis's own old ones
    for (const key of await caches.keys()) if (key.startsWith("utilis-app-") && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (!STATIC_HOSTS.includes(url.host)) return;
  // Only this app's own files on the shared address, plus the family's shared files (theme.css);
  // never Firma's
  const ownPath = new URL("./", self.location).pathname;
  const sharedPath = new URL("../shared/", self.location).pathname;
  if (url.host === self.location.host && !url.pathname.startsWith(ownPath) && !url.pathname.startsWith(sharedPath)) return;

  // The page itself: newest version first, saved copy when offline
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req, { cache: "no-cache" });
        const cache = await caches.open(CACHE);
        cache.put("./", fresh.clone());
        return fresh;
      } catch (e) {
        return (await caches.match("./")) || Response.error();
      }
    })());
    return;
  }

  // Everything else: serve the saved copy instantly and refresh it in the background
  const network = (async () => {
    const cache = await caches.open(CACHE);
    const res = await fetch(req);
    if (res.ok || res.type === "opaque") {
      if (url.host === self.location.host) {
        for (const old of await cache.keys()) {
          const o = new URL(old.url);
          if (o.pathname === url.pathname && o.search !== url.search) await cache.delete(old);
        }
      }
      await cache.put(req, res.clone());
    }
    return res;
  })();
  event.waitUntil(network.catch(() => {}));
  event.respondWith((async () => {
    const cached = await caches.match(req);
    if (cached) return cached;
    try { return await network; } catch (e) { return Response.error(); }
  })());
});
