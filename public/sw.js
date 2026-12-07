// Service worker sans dépendance : l'application s'ouvre et fonctionne sans Internet.
//   * À l'installation, tous les fichiers de la version (liste écrite au build par
//     vite.config.js) sont mis en cache : même un écran jamais ouvert marche hors ligne.
//   * Navigation : réseau d'abord, mais copie en cache au bout de 3 s si le réseau traîne
//     (connexion faible), et copie en cache si le réseau est absent.
//   * Fichiers de la version (noms hashés) : cache d'abord.
//   * Le reste de l'origine : copie en cache tout de suite, mise à jour en arrière-plan.
// Les appels à Supabase (autre origine) ne passent pas par ici.
// Portée = dossier où ce fichier est servi (respecte VITE_BASE_PATH, ex. GitHub Pages).
const VERSION = '__PRECACHE_VERSION__'
const PRECACHE = [] /* __PRECACHE_LIST__ */
const CACHE_NAME = `pharmaopt-${VERSION}`
const NAVIGATION_TIMEOUT_MS = 3000
// Les fichiers sont mis en cache sans en-tête Origin ; la page les demande parfois avec
// (préchargement crossorigin). Sans ignoreVary, « Vary: Origin » empêcherait de les retrouver.
const MATCH = { ignoreVary: true }

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE.map(url => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith('pharmaopt-') && key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  )
})

function putInCache(request, response) {
  if (!response || !response.ok || response.type === 'opaque') return
  const copy = response.clone()
  caches.open(CACHE_NAME).then(cache => cache.put(request, copy))
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    promise.then(value => { clearTimeout(timer); resolve(value) }, error => { clearTimeout(timer); reject(error) })
  })
}

self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  if (request.mode === 'navigate') {
    const network = fetch(request).then(response => { putInCache(request, response); return response })
    event.respondWith(
      withTimeout(network, NAVIGATION_TIMEOUT_MS)
        .catch(async () => (await caches.match(request, MATCH)) || (await caches.match('./index.html', MATCH)) || network)
    )
    return
  }

  if (url.pathname.includes('/assets/')) {
    event.respondWith(
      caches.match(request, MATCH).then(cached => cached || fetch(request).then(response => { putInCache(request, response); return response }))
    )
    return
  }

  event.respondWith(
    caches.match(request, MATCH).then(cached => {
      const network = fetch(request)
        .then(response => { putInCache(request, response); return response })
        .catch(() => cached)
      return cached || network
    })
  )
})
