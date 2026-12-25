// GitHub Pages cannot be told which headers to send. The page needs two of them for the workers of a bake to share the
// memory of one model (src/worker/farm.ts), so they are put on here. Nothing is kept: every file comes from the server.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', event => {
  const { request } = event
  if (new URL(request.url).origin !== self.location.origin || (request.cache === 'only-if-cached' && request.mode !== 'same-origin')) return
  event.respondWith(fetch(request).then(answer => {
    if (answer.status === 0) return answer
    const headers = new Headers(answer.headers)
    headers.set('Cross-Origin-Opener-Policy', 'same-origin')
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp')
    return new Response([101, 204, 205, 304].includes(answer.status) ? null : answer.body, { status: answer.status, statusText: answer.statusText, headers })
  }))
})
