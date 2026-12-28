// Bump on each GitHub Pages (/NoxFlow-app/) deploy to invalidate stale app-shell caches without touching saved user data.
const CACHE_VERSION = "noxbudget-v13-pwa-4";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./icon.svg",
  "./pwa-192x192.png",
  "./pwa-512x512.png",
  "./pwa-maskable-512x512.png",
  "./apple-touch-icon.png"
];
const APP_MODULES = [
  "./styles.css",
  "./config.js",
  "./sync-schema.js",
  "./sync-engine.js",
  "./sync-adapter.js",
  "./storage-idb.js",
  "./tax-engine.js",
  "./app.js"
];

function isCacheableSameOriginResponse(res) {
  return Boolean(res && res.ok && (res.type === "basic" || res.type === "default"));
}

async function precacheAppShell() {
  const cache = await caches.open(CACHE_VERSION);
  await Promise.allSettled(
    CORE_ASSETS.map(async (assetUrl) => {
      try {
        const res = await fetch(assetUrl, { cache: "no-cache" });
        if (isCacheableSameOriginResponse(res)) {
          await cache.put(assetUrl, res.clone());
        }
      } catch (_) {}
    })
  );

  // Cache unbundled dev files if available (styles.css, config.js, tax-engine.js, app.js)
  await Promise.allSettled(
    APP_MODULES.map(async (assetUrl) => {
      try {
        const isCss = assetUrl.endsWith(".css");
        const fetchOpts = isCss
          ? { cache: "no-cache", headers: { Accept: "text/css,*/*;q=0.1" } }
          : { cache: "no-cache" };
        const res = await fetch(assetUrl, fetchOpts);
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        const validType = isCss ? ct.includes("text/css") : !ct.includes("text/html");
        if (isCacheableSameOriginResponse(res) && validType) {
          await cache.put(assetUrl, res.clone());
        }
      } catch (_) {}
    })
  );

  // Also precache hashed Vite bundle assets referenced by index.html in production builds
  try {
    const htmlRes = await cache.match("./index.html");
    if (htmlRes) {
      const html = await htmlRes.text();
      const assetRefs = new Set();
      const re = /(?:src|href)=["'](\.?\/assets\/[^"']+)["']/gi;
      let match;
      while ((match = re.exec(html)) !== null) {
        assetRefs.add(match[1]);
      }
      await Promise.allSettled(
        Array.from(assetRefs).map(async (ref) => {
          try {
            const res = await fetch(ref, { cache: "no-cache" });
            if (isCacheableSameOriginResponse(res)) {
              await cache.put(ref, res.clone());
            }
          } catch (_) {}
        })
      );
    }
  } catch (_) {}
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    precacheAppShell().then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (!request || request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch (_) {
    return;
  }

  // Do not interfere with external/cross-origin requests
  if (url.origin !== self.location.origin) return;

  // Skip internal Vite dev tooling endpoints if present
  if (url.pathname.startsWith("/@") || url.pathname.startsWith("/node_modules/")) return;

  const isStyleReq = request.destination === "style" || url.pathname.endsWith(".css");
  const isValidForReq = (res) => {
    if (!isCacheableSameOriginResponse(res)) return false;
    if (isStyleReq) {
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      return ct.includes("text/css");
    }
    return true;
  };

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    const isNav = request.mode === "navigate";
    const cached = await cache.match(request, isNav ? { ignoreSearch: true } : undefined);
    const validCached = cached && isValidForReq(cached) ? cached : null;

    const revalidatePromise = fetch(request)
      .then(async (networkRes) => {
        if (isValidForReq(networkRes)) {
          await cache.put(request, networkRes.clone());
        }
        return networkRes;
      })
      .catch(() => null);

    if (validCached) {
      event.waitUntil(revalidatePromise);
      return validCached;
    }

    const fresh = await revalidatePromise;
    if (fresh) return fresh;

    if (isNav) {
      const fallback = (await cache.match("./index.html")) || (await cache.match("./"));
      if (fallback) return fallback;
    }

    return new Response("", { status: 503, statusText: "Offline" });
  })());
});
