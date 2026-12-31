const SHARE_CACHE = "epubcc-share";
const APP_CACHE = "epubcc-app-v4";

function scopePath() {
  return new URL(self.registration.scope).pathname;
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      for (const key of keys) {
        if (key.startsWith("epubcc-app-") && key !== APP_CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const base = scopePath();

  if (event.request.method === "POST" && url.pathname === `${base}share`) {
    event.respondWith(storeShare(event.request, base));
    return;
  }

  if (event.request.method === "GET" && url.origin === self.location.origin && url.pathname.startsWith(base)) {
    event.respondWith(networkFirstCache(event.request));
  }
});

async function networkFirstCache(request) {
  const cache = await caches.open(APP_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw new Error("Offline and not cached");
  }
}

async function storeShare(request, base) {
  const formData = await request.formData();
  const incoming = formData.getAll("files").filter((file) => file && file.name);
  const cache = await caches.open(SHARE_CACHE);
  for (const key of await cache.keys()) await cache.delete(key);
  for (let i = 0; i < incoming.length; i++) {
    const file = incoming[i];
    await cache.put(
      `${base}shared-file/${i}/${encodeURIComponent(file.name)}`,
      new Response(file, { headers: { "Content-Type": file.type || "application/octet-stream" } }),
    );
  }
  return Response.redirect(base, 303);
}
