// On a server that does not send the two Cross-Origin headers, public/sw.js puts them on. That works from the next time on
// that the page is loaded, so the first visit loads it once more: only as long as nothing has been opened.
const KEY = 'fpcr.isolated'

export async function isolate(untouched: () => boolean): Promise<void> {
  if (!import.meta.env.PROD || crossOriginIsolated || !isSecureContext || !('serviceWorker' in navigator)) return
  try {
    await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
    await navigator.serviceWorker.ready
    if (sessionStorage.getItem(KEY) || !untouched()) return      // once: a browser that will not have it goes on without
    sessionStorage.setItem(KEY, '1')
    location.reload()
  } catch { /* without it every worker has a copy of its own: slower to start, and it works */ }
}
