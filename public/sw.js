const SHARE_CACHE = "epubcc-share";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "POST" || url.pathname !== "/epubcc/share") return;
  event.respondWith(storeShare(event.request));
});

async function storeShare(request) {
  const formData = await request.formData();
  const incoming = formData.getAll("files").filter((file) => file && file.name);
  const cache = await caches.open(SHARE_CACHE);
  for (const key of await cache.keys()) await cache.delete(key);
  for (let i = 0; i < incoming.length; i++) {
    const file = incoming[i];
    await cache.put(
      `/epubcc/shared-file/${i}/${encodeURIComponent(file.name)}`,
      new Response(file, { headers: { "Content-Type": file.type || "application/octet-stream" } }),
    );
  }
  return Response.redirect("/epubcc/", 303);
}
