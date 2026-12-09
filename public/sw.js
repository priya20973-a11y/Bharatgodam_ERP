const STATIC_CACHE = 'bharatgodam-static-v9';
const OFFLINE_CACHE = 'bharatgodam-offline-v9';
const NAVIGATION_CACHE = 'bharatgodam-navigation-v9';
const AUTH_CACHE = 'bharatgodam-auth-v8';
const LOGGED_OUT_CACHE_URL = '/__bharatgodam_logged_out__';
const LAST_ROUTE_KEY = '/__bharatgodam_last_route__';
const OFFLINE_URL = '/offline';

const APP_SHELL_URLS = [
  '/',
  '/offline',
  '/cold/dashboard',
  '/cold/inward',
  '/cold/outward',
  '/cold/warehouses',
];

function isColdOfflinePath(pathname) {
  return pathname === '/' || pathname === OFFLINE_URL || pathname.startsWith('/cold/');
}

function isLocalStaticAsset(url) {
  return (
    url.origin === self.location.origin &&
    !url.pathname.endsWith('.map') &&
    (
      url.pathname.startsWith('/_next/static/') ||
      /\.(?:css|font|gif|ico|jpe?g|js|png|svg|webp|woff2?)$/i.test(url.pathname)
    )
  );
}

function addLocalStaticAsset(targetSet, candidate, baseOrigin = self.location.origin) {
  if (!candidate || typeof candidate !== 'string') return;
  const normalized = candidate.trim().replace(/\\\//g, '/');
  if (!normalized || normalized.startsWith('data:') || normalized.startsWith('blob:')) return;
  try {
    const asset = new URL(normalized, baseOrigin);
    asset.pathname = asset.pathname.replace(/\[/g, '%5B').replace(/\]/g, '%5D');
    if (isLocalStaticAsset(asset)) targetSet.add(asset.href);
  } catch {
    // Ignore malformed or external resource URLs.
  }
}

function extractAssetsFromHtml(html) {
  const required = new Set();
  const transitive = new Set();

  for (const match of html.matchAll(/(?:src|href|content)=["']([^"']+)["']/g)) {
    addLocalStaticAsset(required, match[1]);
  }

  // Also capture Next.js RSC flight payload asset hints (e.g. :HL["/_next/static/..."])
  // and inline script asset references that are not plain HTML attributes.
  for (const match of html.matchAll(/(?:\\\/|\/)_next(?:\\\/|\/)static(?:\\\/|\/)[^"'\\\s<>()]+?\.(?:css|eot|gif|ico|jpe?g|js|png|svg|ttf|webp|woff2?)/gi)) {
    addLocalStaticAsset(transitive, match[0]);
  }

  return { required, transitive };
}

function extractTransitiveAssetsFromCode(content, assetHref, contentType) {
  const discovered = new Set();
  const pathname = new URL(assetHref).pathname.toLowerCase();

  if (pathname.endsWith('.js') || (contentType && contentType.includes('javascript'))) {
    // Turbopack / Webpack runtime chunk loaders reference "static/chunks/<file>.(js|css)"
    // relative to /_next/.
    for (const match of content.matchAll(/["'`](static\/chunks\/[^"'`\s\\<>()]+\.(?:css|js))["'`]/gi)) {
      addLocalStaticAsset(discovered, `/_next/${match[1]}`);
    }
    for (const match of content.matchAll(/["'`]((?:\\\/|\/)_next(?:\\\/|\/)static(?:\\\/|\/)[^"'`\s\\<>()]+\.(?:css|eot|gif|ico|jpe?g|js|png|svg|ttf|webp|woff2?))["'`]/gi)) {
      addLocalStaticAsset(discovered, match[1]);
    }
  } else if (pathname.endsWith('.css') || (contentType && contentType.includes('text/css'))) {
    for (const match of content.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) {
      addLocalStaticAsset(discovered, match[1], assetHref);
    }
  }

  return discovered;
}

async function cacheStaticAssetGraph(
  requiredAssets,
  initialTransitiveAssets,
  sharedVisited,
  skipExisting = false,
) {
  const staticCache = await caches.open(STATIC_CACHE);
  const visited = sharedVisited || new Set();
  const queue = [];
  const queued = new Set();

  const enqueue = (href, required) => {
    if (visited.has(href)) return;
    if (queued.has(href)) {
      if (required) {
        const existing = queue.find((item) => item.href === href);
        if (existing) existing.required = true;
      }
      return;
    }
    queued.add(href);
    queue.push({ href, required });
  };

  for (const href of requiredAssets) enqueue(href, true);
  for (const href of initialTransitiveAssets) enqueue(href, false);

  let requiredAssetsCached = true;

  while (queue.length > 0) {
    const batch = queue.splice(0, 8);
    await Promise.all(
      batch.map(async ({ href: asset, required }) => {
        visited.add(asset);
        const isRequiredAsset = required && /\.(?:css|js)$/i.test(new URL(asset).pathname);
        try {
          if (skipExisting) {
            const existing = await staticCache.match(asset);
            if (existing) {
              const contentType = existing.headers.get('content-type') || '';
              const pathname = new URL(asset).pathname.toLowerCase();
              if (pathname.endsWith('.js') || pathname.endsWith('.css')) {
                const bodyText = await existing.text();
                for (const nextHref of extractTransitiveAssetsFromCode(bodyText, asset, contentType)) {
                  enqueue(nextHref, false);
                }
              }
              return;
            }
          }
          const assetResponse = await fetch(asset, { cache: 'no-store', credentials: 'same-origin' });
          if (assetResponse.ok && assetResponse.type === 'basic') {
            const contentType = assetResponse.headers.get('content-type') || '';
            const pathname = new URL(asset).pathname.toLowerCase();
            if (pathname.endsWith('.js') || pathname.endsWith('.css')) {
              const bodyText = await assetResponse.clone().text();
              await staticCache.put(asset, assetResponse);
              const discovered = extractTransitiveAssetsFromCode(bodyText, asset, contentType);
              for (const nextHref of discovered) {
                enqueue(nextHref, false);
              }
            } else {
              await staticCache.put(asset, assetResponse);
            }
          } else if (isRequiredAsset) {
            requiredAssetsCached = false;
            console.error('[Bharatgodam SW] Required app asset was not cached.', {
              asset,
              status: assetResponse.status,
              responseType: assetResponse.type,
            });
          }
        } catch {
          if (isRequiredAsset) {
            requiredAssetsCached = false;
            console.error('[Bharatgodam SW] Required app asset fetch failed.', { asset });
          }
        }
      }),
    );
  }

  return requiredAssetsCached;
}

async function cacheAppDocument(
  url,
  sharedVisited,
  skipExisting = false,
  skipExistingAssets = skipExisting,
) {
  const requestUrl = new URL(url, self.location.origin);
  const cache = await caches.open(
    requestUrl.pathname === OFFLINE_URL
      ? OFFLINE_CACHE
      : NAVIGATION_CACHE,
  );

  if (skipExisting) {
    const existingResponse = await cache.match(requestUrl);
    if (existingResponse && existingResponse.ok) {
      const existingHtml = await existingResponse.clone().text();
      const { required, transitive } = extractAssetsFromHtml(existingHtml);
      const existingAssetsCached = await cacheStaticAssetGraph(
        required,
        transitive,
        sharedVisited,
        true,
      );
      if (existingAssetsCached) {
        return true;
      }
    }
  }

  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok || response.type !== 'basic') {
    console.warn('[Bharatgodam SW] App document could not be cached.', {
      url: requestUrl.href,
      status: response.status,
      responseType: response.type,
    });
    return false;
  }

  await cache.put(requestUrl, response.clone());

  if (requestUrl.pathname !== OFFLINE_URL) {
    await cache.put(
      new URL(LAST_ROUTE_KEY, self.location.origin),
      new Response(requestUrl.pathname + requestUrl.search, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      }),
    );
  }

  const html = await response.clone().text();
  const { required, transitive } = extractAssetsFromHtml(html);
  return cacheStaticAssetGraph(required, transitive, sharedVisited, skipExistingAssets);
}

async function precacheAppShell() {
  const sharedVisited = new Set();
  if (!(await cacheAppDocument(OFFLINE_URL, sharedVisited))) {
    console.error('[Bharatgodam SW] Required offline app shell installation failed.');
    throw new Error('Unable to cache the offline app shell and its JavaScript/CSS assets.');
  }
  console.info('[Bharatgodam SW] Required offline app shell and assets cached.');
  await Promise.allSettled([
    ...APP_SHELL_URLS
      .filter((url) => url !== OFFLINE_URL)
      .map(async (url) => {
        try {
          await cacheAppDocument(url, sharedVisited);
        } catch (error) {
          console.warn('[Bharatgodam SW] Optional app document cache failed.', {
            url,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }),
  ]);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    precacheAppShell()
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                key.startsWith('bharatgodam-') &&
                key !== STATIC_CACHE &&
                key !== OFFLINE_CACHE &&
                key !== NAVIGATION_CACHE &&
                key !== AUTH_CACHE,
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'CACHE_APP_SHELL') {
    event.waitUntil(
      Promise.resolve().then(async () => {
        const urls = [
          OFFLINE_URL,
          ...APP_SHELL_URLS.filter((url) => url !== OFFLINE_URL),
          ...(Array.isArray(event.data.urls) ? event.data.urls : []),
        ];
        const sharedVisited = new Set();
        const uniqueUrls = [...new Set(urls)];
        const results = [];
        for (const url of uniqueUrls) {
          try {
            const cached = await cacheAppDocument(url, sharedVisited, url !== OFFLINE_URL, true);
            if (!cached) {
              console.warn('[Bharatgodam SW] App shell cache request was incomplete.', { url });
            }
            results.push({ url, cached });
          } catch (error) {
            console.warn('[Bharatgodam SW] App shell cache request failed.', {
              url,
              error: error instanceof Error ? error.message : String(error),
            });
            results.push({ url, cached: false });
          }
        }

        if (event.ports?.[0]) {
          event.ports[0].postMessage({ type: 'APP_SHELL_CACHED', results });
        }
      }),
    );
  }
});

async function hasValidOfflineSession() {
  const authCache = await caches.open(AUTH_CACHE);
  const loggedOut = await authCache.match(
    new URL(LOGGED_OUT_CACHE_URL, self.location.origin),
  );
  if (loggedOut) return false;
  const cachedSession = await authCache.match(
    new URL('/api/auth/session', self.location.origin),
  );
  if (!cachedSession) return false;
  try {
    const data = await cachedSession.clone().json();
    return Boolean(data && data.user && data.user.id && data.user.storagePlan === 'COLD');
  } catch {
    return false;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (
    request.method === 'GET' &&
    url.origin === self.location.origin &&
    url.pathname === '/api/auth/session'
  ) {
    event.respondWith(
      fetch(request, { cache: 'no-store', credentials: 'same-origin' }).then(async (response) => {
        if (response.ok && response.type === 'basic') {
          const authCache = await caches.open(AUTH_CACHE);
          await authCache.put(request, response.clone());
        }
        return response;
      }).catch(async () => {
        const authCache = await caches.open(AUTH_CACHE);
        const loggedOut = await authCache.match(
          new URL(LOGGED_OUT_CACHE_URL, self.location.origin),
        );
        if (loggedOut) {
          return new Response(JSON.stringify({}), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const cachedSession = await authCache.match(request);
        return cachedSession || new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    return;
  }

  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/_next/data/') ||
    request.headers.has('next-action') ||
    request.headers.has('authorization')
  ) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request, { cache: 'no-store', credentials: 'same-origin' }).then(async (response) => {
        if (response.ok && response.type === 'basic' && isColdOfflinePath(url.pathname)) {
          if (url.pathname === OFFLINE_URL) {
            const offlineCache = await caches.open(OFFLINE_CACHE);
            await offlineCache.put(new URL(OFFLINE_URL, self.location.origin), response.clone());
          }
          const navigationCache = await caches.open(NAVIGATION_CACHE);
          await navigationCache.put(request, response.clone());
          await navigationCache.put(
            new URL(LAST_ROUTE_KEY, self.location.origin),
            new Response(url.pathname + url.search, {
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            }),
          );

          const html = await response.clone().text();
          const { required, transitive } = extractAssetsFromHtml(html);
          await cacheStaticAssetGraph(required, transitive, undefined, true);
        }
        return response;
      }).catch(async () => {
        const navigationCache = await caches.open(NAVIGATION_CACHE);
        const canAccessOffline = await hasValidOfflineSession();
        if (!canAccessOffline) {
          const loginPage = await navigationCache.match(
            new URL('/', self.location.origin),
          );
          if (loginPage) return loginPage;
          return new Response(
            '<!doctype html><title>BharatGodam ERP — Sign In</title><main style="font-family:sans-serif;padding:2rem;max-width:28rem;margin:4rem auto;text-align:center;"><h1>Internet connection required</h1><p>Please connect to the internet and sign in to access BharatGodam ERP.</p></main>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
          );
        }

        const offlineCache = await caches.open(OFFLINE_CACHE);
        const offlinePage = await offlineCache.match(
          new URL(OFFLINE_URL, self.location.origin),
        );
        if (!offlinePage) {
          console.error('[Bharatgodam SW] No cached offline workspace document is available.', {
            requestedUrl: request.url,
          });
        }
        const shouldUseOfflineWorkspace =
          url.pathname === OFFLINE_URL ||
          url.pathname === '/' ||
          url.pathname.startsWith('/cold/');

        if (shouldUseOfflineWorkspace && offlinePage) {
          return offlinePage;
        }

        const cachedPage = await navigationCache.match(request);
        if (cachedPage) return cachedPage;

        const lastRouteMarker = await navigationCache.match(
          new URL(LAST_ROUTE_KEY, self.location.origin),
        );
        if (lastRouteMarker) {
          const lastRoute = (await lastRouteMarker.text()).trim();
          if (lastRoute && lastRoute !== LAST_ROUTE_KEY) {
            const lastCachedPage = await navigationCache.match(
              new URL(lastRoute, self.location.origin),
            );
            if (lastCachedPage) return lastCachedPage;
          }
        }

        const rootPage = await navigationCache.match(
          new URL('/', self.location.origin),
        );
        if (rootPage) return rootPage;
        return offlinePage || new Response(
          '<!doctype html><title>BharatGodam ERP</title><main>Offline workspace is still loading. Reconnect once, then reopen this PWA.</main>',
          { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
        );
      }),
    );
    return;
  }

  if (
    request.method === 'GET' &&
    (
      (request.headers.get('accept') || '').includes('text/x-component') ||
      (request.headers.get('rsc') || '') === '1'
    )
  ) {
    event.respondWith(
      fetch(request, { cache: 'no-store', credentials: 'same-origin' }).then(async (response) => {
        if (response.ok && response.type === 'basic' && isColdOfflinePath(url.pathname)) {
          const navigationCache = await caches.open(NAVIGATION_CACHE);
          await navigationCache.put(request, response.clone());
        }
        return response;
      }).catch(async () => {
        const navigationCache = await caches.open(NAVIGATION_CACHE);
        return (
          await navigationCache.match(request) ||
          new Response('', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          })
        );
      }),
    );
    return;
  }

  const isStaticAsset =
    url.pathname.startsWith('/_next/static/') ||
    /\.(?:css|font|gif|ico|jpe?g|js|png|svg|webp|woff2?)$/i.test(url.pathname);

  if (!isStaticAsset) return;

  event.respondWith(
    caches.open(STATIC_CACHE).then(async (cache) => {
      let cachedResponse = await cache.match(request);
      if (!cachedResponse) {
        const encodedUrl = new URL(request.url);
        encodedUrl.pathname = encodedUrl.pathname.replace(/\[/g, '%5B').replace(/\]/g, '%5D');
        cachedResponse = await cache.match(encodedUrl.href) || await cache.match(decodeURI(request.url));
      }
      if (cachedResponse) return cachedResponse;
      try {
        const response = await fetch(request);
        if (response.ok && response.type === 'basic') {
          await cache.put(request, response.clone());
        }
        return response;
      } catch (error) {
        console.error('[Bharatgodam SW] Static asset unavailable and missing from cache.', {
          asset: request.url,
          error: error instanceof Error ? error.message : String(error),
        });
        return new Response('', {
          status: 504,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    }),
  );
});
