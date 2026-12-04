const UPDATE_EVENT = 'anjani-sw-update'

let pendingWaitingWorker = null
let userRequestedReload = false
let reloadingPage = false
let guardInitialized = false

function notifyUpdateAvailable(win, worker) {
  pendingWaitingWorker = worker || null
  if (win && typeof win.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    win.dispatchEvent(
      new CustomEvent(UPDATE_EVENT, {
        detail: { hasUpdate: Boolean(pendingWaitingWorker) },
      })
    )
  }
}

/**
 * Initializes a non-intrusive Service Worker update guard.
 * Never reloads on tab focus / visibilitychange / background controller changes;
 * only reloads when the user explicitly triggers `applyPendingPwaUpdate()`.
 */
export function initServiceWorkerUpdateGuard({
  win = typeof window !== 'undefined' ? window : undefined,
  nav = typeof navigator !== 'undefined' ? navigator : undefined,
} = {}) {
  if (!win || !nav || !('serviceWorker' in nav) || guardInitialized) {
    return () => {}
  }
  guardInitialized = true

  const sw = nav.serviceWorker
  const handleControllerChange = () => {
    // Only reload if user explicitly accepted the pending update
    if (!userRequestedReload || reloadingPage) return
    reloadingPage = true
    win.location.reload()
  }

  sw.addEventListener?.('controllerchange', handleControllerChange)

  Promise.resolve(sw.ready)
    .then((reg) => {
      if (!reg) return
      if (reg.waiting && sw.controller) {
        notifyUpdateAvailable(win, reg.waiting)
      }
      reg.addEventListener?.('updatefound', () => {
        const newWorker = reg.installing
        if (!newWorker) return
        newWorker.addEventListener?.('statechange', () => {
          if (newWorker.state === 'installed' && sw.controller) {
            notifyUpdateAvailable(win, newWorker)
          }
        })
      })
    })
    .catch(() => {})

  return () => {
    sw.removeEventListener?.('controllerchange', handleControllerChange)
  }
}

export function hasPendingPwaUpdate() {
  return Boolean(pendingWaitingWorker)
}

/**
 * Explicitly applies a waiting Service Worker update and reloads once active.
 */
export function applyPendingPwaUpdate({
  win = typeof window !== 'undefined' ? window : undefined,
} = {}) {
  if (pendingWaitingWorker && typeof pendingWaitingWorker.postMessage === 'function') {
    userRequestedReload = true
    const target = pendingWaitingWorker
    pendingWaitingWorker = null
    target.postMessage({ type: 'SKIP_WAITING' })
    return true
  }
  if (win?.location?.reload) {
    win.location.reload()
    return true
  }
  return false
}

export function subscribePwaUpdate(callback, win = typeof window !== 'undefined' ? window : undefined) {
  if (!win || typeof callback !== 'function') return () => {}
  if (pendingWaitingWorker) {
    callback(true)
  }
  const handler = (ev) => {
    callback(Boolean(ev?.detail?.hasUpdate))
  }
  win.addEventListener?.(UPDATE_EVENT, handler)
  return () => {
    win.removeEventListener?.(UPDATE_EVENT, handler)
  }
}

export function __resetPwaUpdateGuardForTests() {
  pendingWaitingWorker = null
  userRequestedReload = false
  reloadingPage = false
  guardInitialized = false
}
