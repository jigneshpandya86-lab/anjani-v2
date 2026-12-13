const UPDATE_EVENT = 'anjani-sw-update'
const DEFAULT_UPDATE_CHECK_INTERVAL_MS = 60 * 1000

let pendingWaitingWorker = null
let userRequestedReload = false
let reloadingPage = false
let guardInitialized = false
let activeCleanup = null

function notifyUpdateAvailable(win, worker) {
  if (userRequestedReload) return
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
 * Actively checks `reg.update()` on `sw.ready` and throttled `visibilitychange` (visible) /
 * `focus` / `online` events so newly deployed versions show the "Refresh" banner promptly,
 * while NEVER reloading on tab focus / visibilitychange / background controller changes.
 * Only reloads when the user explicitly triggers `applyPendingPwaUpdate()`.
 */
export function initServiceWorkerUpdateGuard({
  win = typeof window !== 'undefined' ? window : undefined,
  nav = typeof navigator !== 'undefined' ? navigator : undefined,
  doc = win?.document ??
    (typeof window !== 'undefined' && win === window && typeof document !== 'undefined'
      ? document
      : undefined),
  updateCheckIntervalMs = DEFAULT_UPDATE_CHECK_INTERVAL_MS,
  now = () => Date.now(),
} = {}) {
  if (!win || !nav || !('serviceWorker' in nav) || guardInitialized) {
    return () => {}
  }
  guardInitialized = true

  const sw = nav.serviceWorker
  const trackedWorkers = new WeakSet()
  let disposed = false
  let activeReg = null
  let lastUpdateCheckAt = null
  let updateInFlight = false

  const handleControllerChange = () => {
    // Only reload if user explicitly accepted the pending update
    if (!userRequestedReload || reloadingPage) return
    reloadingPage = true
    win.location.reload()
  }

  const trackWorker = (worker) => {
    if (disposed || !worker || trackedWorkers.has(worker)) return
    trackedWorkers.add(worker)

    if (worker.state === 'installed' && sw.controller) {
      notifyUpdateAvailable(win, worker)
      return
    }
    if (worker.state === 'redundant' || worker.state === 'activated') {
      return
    }

    worker.addEventListener?.('statechange', () => {
      if (disposed) return
      if (worker.state === 'installed' && sw.controller) {
        notifyUpdateAvailable(win, worker)
      }
    })
  }

  const syncRegistrationState = (reg) => {
    if (disposed || !reg) return
    if (reg.waiting && sw.controller && reg.waiting !== pendingWaitingWorker) {
      notifyUpdateAvailable(win, reg.waiting)
    }
    if (reg.installing) {
      trackWorker(reg.installing)
    }
  }

  const checkForUpdates = ({ force = false } = {}) => {
    if (disposed || !activeReg || typeof activeReg.update !== 'function') return
    if (nav.onLine === false) return
    if (updateInFlight) return

    const currentTime = now()
    if (
      !force &&
      lastUpdateCheckAt !== null &&
      currentTime - lastUpdateCheckAt < updateCheckIntervalMs
    ) {
      return
    }

    lastUpdateCheckAt = currentTime
    updateInFlight = true
    Promise.resolve(activeReg.update()).then(
      () => {
        updateInFlight = false
        syncRegistrationState(activeReg)
      },
      () => {
        updateInFlight = false
        lastUpdateCheckAt = null
      }
    )
  }

  const handleUpdateFound = () => {
    if (disposed || !activeReg) return
    trackWorker(activeReg.installing)
  }

  const handleVisibilityChange = () => {
    const isVisible = doc?.visibilityState ? doc.visibilityState === 'visible' : !doc?.hidden
    if (isVisible) {
      checkForUpdates()
    }
  }

  const handleFocus = () => {
    checkForUpdates()
  }

  const handleOnline = () => {
    checkForUpdates()
  }

  sw.addEventListener?.('controllerchange', handleControllerChange)
  doc?.addEventListener?.('visibilitychange', handleVisibilityChange)
  win.addEventListener?.('focus', handleFocus)
  win.addEventListener?.('online', handleOnline)

  Promise.resolve(sw.ready)
    .then((reg) => {
      if (disposed || !reg) return
      activeReg = reg
      requestPersistentStorage({ nav }).catch(() => {})
      registerPeriodicSync({ reg }).catch(() => {})
      syncRegistrationState(reg)
      reg.addEventListener?.('updatefound', handleUpdateFound)
      checkForUpdates({ force: true })
    })
    .catch(() => {})

  const cleanup = () => {
    disposed = true
    sw.removeEventListener?.('controllerchange', handleControllerChange)
    doc?.removeEventListener?.('visibilitychange', handleVisibilityChange)
    win.removeEventListener?.('focus', handleFocus)
    win.removeEventListener?.('online', handleOnline)
    activeReg?.removeEventListener?.('updatefound', handleUpdateFound)
    if (activeCleanup === cleanup) {
      activeCleanup = null
    }
  }

  activeCleanup = cleanup
  return cleanup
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

export async function requestPersistentStorage({
  nav = typeof navigator !== 'undefined' ? navigator : undefined,
} = {}) {
  try {
    if (!nav?.storage?.persist) return false
    const alreadyPersisted = nav.storage.persisted ? await nav.storage.persisted() : false
    if (alreadyPersisted) return true
    return Boolean(await nav.storage.persist())
  } catch (_err) {
    return false
  }
}

export async function registerPeriodicSync({
  reg,
  tag = 'anjani-prewarm',
  minInterval = 6 * 60 * 60 * 1000,
} = {}) {
  try {
    if (!reg?.periodicSync?.register) return false
    await reg.periodicSync.register(tag, { minInterval })
    return true
  } catch (_err) {
    return false
  }
}

export function __resetPwaUpdateGuardForTests() {
  activeCleanup?.()
  activeCleanup = null
  pendingWaitingWorker = null
  userRequestedReload = false
  reloadingPage = false
  guardInitialized = false
}
