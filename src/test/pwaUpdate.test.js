import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  initServiceWorkerUpdateGuard,
  applyPendingPwaUpdate,
  hasPendingPwaUpdate,
  subscribePwaUpdate,
  requestPersistentStorage,
  registerPeriodicSync,
  __resetPwaUpdateGuardForTests,
} from '../utils/pwaUpdate'
import { readIdbCache, writeIdbCache } from '../utils/idbCache'

describe('pwaUpdate guard (checks for updates safely without unwanted reloads)', () => {
  beforeEach(() => {
    __resetPwaUpdateGuardForTests()
  })

  function createFakeEnv({
    waitingWorker = null,
    installingWorker = null,
    controller = { state: 'activated' },
    visibilityState = 'visible',
    onLine = true,
  } = {}) {
    const winListeners = {}
    const docListeners = {}
    const swListeners = {}
    const regListeners = {}

    const doc = {
      visibilityState,
      addEventListener: vi.fn((type, fn) => {
        docListeners[type] = docListeners[type] || []
        docListeners[type].push(fn)
      }),
      removeEventListener: vi.fn((type, fn) => {
        docListeners[type] = (docListeners[type] || []).filter((cb) => cb !== fn)
      }),
    }

    const win = {
      document: doc,
      location: { reload: vi.fn() },
      addEventListener: vi.fn((type, fn) => {
        winListeners[type] = winListeners[type] || []
        winListeners[type].push(fn)
      }),
      removeEventListener: vi.fn((type, fn) => {
        winListeners[type] = (winListeners[type] || []).filter((cb) => cb !== fn)
      }),
      dispatchEvent: vi.fn((ev) => {
        for (const fn of winListeners[ev.type] || []) fn(ev)
      }),
    }

    const registration = {
      waiting: waitingWorker,
      installing: installingWorker,
      update: vi.fn(() => Promise.resolve()),
      addEventListener: vi.fn((type, fn) => {
        regListeners[type] = regListeners[type] || []
        regListeners[type].push(fn)
      }),
      removeEventListener: vi.fn((type, fn) => {
        regListeners[type] = (regListeners[type] || []).filter((cb) => cb !== fn)
      }),
    }

    const nav = {
      onLine,
      serviceWorker: {
        controller,
        ready: Promise.resolve(registration),
        addEventListener: vi.fn((type, fn) => {
          swListeners[type] = swListeners[type] || []
          swListeners[type].push(fn)
        }),
        removeEventListener: vi.fn((type, fn) => {
          swListeners[type] = (swListeners[type] || []).filter((cb) => cb !== fn)
        }),
      },
    }

    return {
      win,
      doc,
      nav,
      registration,
      triggerControllerChange: () => {
        for (const fn of swListeners.controllerchange || []) fn()
      },
      triggerUpdateFound: (worker) => {
        registration.installing = worker
        for (const fn of regListeners.updatefound || []) fn()
      },
      triggerVisibilityChange: (nextState) => {
        doc.visibilityState = nextState
        for (const fn of docListeners.visibilitychange || []) fn()
      },
      triggerFocus: () => {
        for (const fn of winListeners.focus || []) fn()
      },
      triggerOnline: () => {
        nav.onLine = true
        for (const fn of winListeners.online || []) fn()
      },
    }
  }

  function makeWorker(initialState = 'installing') {
    const workerListeners = {}
    const worker = {
      state: initialState,
      postMessage: vi.fn(),
      addEventListener: vi.fn((type, fn) => {
        workerListeners[type] = workerListeners[type] || []
        workerListeners[type].push(fn)
      }),
      emitStateChange: (nextState) => {
        worker.state = nextState
        for (const fn of workerListeners.statechange || []) fn()
      },
    }
    return worker
  }

  it('checks reg.update() on sw.ready and notifies waiting worker without auto-reloading on background controllerchange', async () => {
    const waitingWorker = { postMessage: vi.fn(), state: 'installed' }
    const { win, nav, registration, triggerControllerChange } = createFakeEnv({ waitingWorker })

    const onUpdate = vi.fn()
    subscribePwaUpdate(onUpdate, win)
    initServiceWorkerUpdateGuard({ win, nav })

    await nav.serviceWorker.ready
    await Promise.resolve()

    expect(registration.update).toHaveBeenCalledTimes(1)
    expect(waitingWorker.postMessage).not.toHaveBeenCalled()
    expect(hasPendingPwaUpdate()).toBe(true)
    expect(onUpdate).toHaveBeenCalledWith(true)
    // Duplicate sync after reg.update() should not re-emit for the same waiting worker
    expect(onUpdate).toHaveBeenCalledTimes(1)

    // Even if controllerchange fires unexpectedly without user confirmation, do NOT reload mid-session
    triggerControllerChange()
    expect(win.location.reload).not.toHaveBeenCalled()
  })

  it('throttles reg.update() across visibilitychange (visible only), focus, and online without auto-reloading', async () => {
    let clock = 100_000
    const {
      win,
      nav,
      registration,
      triggerVisibilityChange,
      triggerFocus,
      triggerOnline,
      triggerControllerChange,
    } = createFakeEnv()

    initServiceWorkerUpdateGuard({
      win,
      nav,
      updateCheckIntervalMs: 60_000,
      now: () => clock,
    })

    await nav.serviceWorker.ready
    await Promise.resolve()
    expect(registration.update).toHaveBeenCalledTimes(1)

    // Within throttle window: focus, online, and visibilitychange should NOT call update()
    clock += 10_000
    triggerFocus()
    triggerOnline()
    triggerVisibilityChange('visible')
    expect(registration.update).toHaveBeenCalledTimes(1)

    // Past throttle window, hiding tab should NOT check for updates
    clock += 60_000
    triggerVisibilityChange('hidden')
    expect(registration.update).toHaveBeenCalledTimes(1)

    // Returning to visible tab triggers reg.update()
    triggerVisibilityChange('visible')
    await Promise.resolve()
    expect(registration.update).toHaveBeenCalledTimes(2)

    // Subsequent focus immediately after is throttled again
    triggerFocus()
    expect(registration.update).toHaveBeenCalledTimes(2)

    // Past throttle window, focus and online trigger reg.update()
    clock += 60_000
    triggerFocus()
    await Promise.resolve()
    expect(registration.update).toHaveBeenCalledTimes(3)

    clock += 60_000
    triggerOnline()
    await Promise.resolve()
    expect(registration.update).toHaveBeenCalledTimes(4)

    // Background controllerchange still never reloads automatically
    triggerControllerChange()
    expect(win.location.reload).not.toHaveBeenCalled()
  })

  it('skips reg.update() when offline and allows immediate retry when back online after a failed update check', async () => {
    let clock = 100_000
    const { win, nav, registration, triggerOnline, triggerFocus } = createFakeEnv({ onLine: false })

    initServiceWorkerUpdateGuard({
      win,
      nav,
      updateCheckIntervalMs: 60_000,
      now: () => clock,
    })

    await nav.serviceWorker.ready
    await Promise.resolve()
    expect(registration.update).not.toHaveBeenCalled()

    // Coming online triggers update(), and if it rejects, resets throttle so retry works immediately
    registration.update.mockRejectedValueOnce(new Error('network blip'))
    triggerOnline()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(registration.update).toHaveBeenCalledTimes(1)

    clock += 1_000
    triggerFocus()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(registration.update).toHaveBeenCalledTimes(2)
  })

  it('tracks reg.installing present before sw.ready resolves (both installing and already-installed)', async () => {
    // Case 1: already installing when sw.ready resolves, transitions later
    const installingWorker = makeWorker('installing')
    const env1 = createFakeEnv({ installingWorker })
    const onUpdate1 = vi.fn()
    subscribePwaUpdate(onUpdate1, env1.win)
    initServiceWorkerUpdateGuard({ win: env1.win, nav: env1.nav })

    await env1.nav.serviceWorker.ready
    await Promise.resolve()
    expect(hasPendingPwaUpdate()).toBe(false)

    installingWorker.emitStateChange('installed')
    expect(hasPendingPwaUpdate()).toBe(true)
    expect(onUpdate1).toHaveBeenCalledWith(true)

    // Case 2: reg.installing already reached 'installed' before sw.ready resolved
    __resetPwaUpdateGuardForTests()
    const alreadyInstalledWorker = makeWorker('installed')
    const env2 = createFakeEnv({ installingWorker: alreadyInstalledWorker })
    const onUpdate2 = vi.fn()
    subscribePwaUpdate(onUpdate2, env2.win)
    initServiceWorkerUpdateGuard({ win: env2.win, nav: env2.nav })

    await env2.nav.serviceWorker.ready
    await Promise.resolve()
    expect(hasPendingPwaUpdate()).toBe(true)
    expect(onUpdate2).toHaveBeenCalledWith(true)
  })

  it('handles updatefound worker already in installed state without missing the banner', async () => {
    const { win, nav, triggerUpdateFound } = createFakeEnv()
    const onUpdate = vi.fn()
    subscribePwaUpdate(onUpdate, win)
    initServiceWorkerUpdateGuard({ win, nav })

    await nav.serviceWorker.ready
    await Promise.resolve()

    const preInstalledWorker = makeWorker('installed')
    triggerUpdateFound(preInstalledWorker)

    expect(hasPendingPwaUpdate()).toBe(true)
    expect(onUpdate).toHaveBeenCalledWith(true)
  })

  it('does not show update banner on initial SW install when sw.controller is null', async () => {
    const firstInstallWorker = makeWorker('installing')
    const { win, nav, triggerUpdateFound } = createFakeEnv({ controller: null })
    const onUpdate = vi.fn()
    subscribePwaUpdate(onUpdate, win)
    initServiceWorkerUpdateGuard({ win, nav })

    await nav.serviceWorker.ready
    await Promise.resolve()

    triggerUpdateFound(firstInstallWorker)
    firstInstallWorker.emitStateChange('installed')

    expect(hasPendingPwaUpdate()).toBe(false)
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('reloads only once after the user explicitly calls applyPendingPwaUpdate()', async () => {
    const newWorker = makeWorker('installing')

    const { win, nav, triggerUpdateFound, triggerControllerChange } = createFakeEnv()
    initServiceWorkerUpdateGuard({ win, nav })
    await nav.serviceWorker.ready
    await Promise.resolve()

    triggerUpdateFound(newWorker)
    newWorker.emitStateChange('installed')

    expect(hasPendingPwaUpdate()).toBe(true)
    expect(win.location.reload).not.toHaveBeenCalled()

    // User clicks Refresh
    expect(applyPendingPwaUpdate({ win })).toBe(true)
    expect(newWorker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })

    triggerControllerChange()
    triggerControllerChange()
    expect(win.location.reload).toHaveBeenCalledTimes(1)
  })

  it('detaches all listeners on cleanup', async () => {
    const { win, doc, nav, registration, triggerFocus, triggerVisibilityChange, triggerOnline } =
      createFakeEnv()
    const cleanup = initServiceWorkerUpdateGuard({
      win,
      nav,
      updateCheckIntervalMs: 0,
    })

    await nav.serviceWorker.ready
    await Promise.resolve()
    expect(registration.update).toHaveBeenCalledTimes(1)

    cleanup()
    triggerFocus()
    triggerVisibilityChange('visible')
    triggerOnline()

    expect(registration.update).toHaveBeenCalledTimes(1)
    expect(doc.removeEventListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(win.removeEventListener).toHaveBeenCalledWith('focus', expect.any(Function))
    expect(win.removeEventListener).toHaveBeenCalledWith('online', expect.any(Function))
    expect(nav.serviceWorker.removeEventListener).toHaveBeenCalledWith(
      'controllerchange',
      expect.any(Function)
    )
    expect(registration.removeEventListener).toHaveBeenCalledWith(
      'updatefound',
      expect.any(Function)
    )
  })

  it('requests persistent storage and registers periodic sync safely when supported', async () => {
    const persist = vi.fn().mockResolvedValue(true)
    const persisted = vi.fn().mockResolvedValue(false)
    const register = vi.fn().mockResolvedValue(undefined)

    const persistedOk = await requestPersistentStorage({ nav: { storage: { persist, persisted } } })
    const syncOk = await registerPeriodicSync({ reg: { periodicSync: { register } } })

    expect(persistedOk).toBe(true)
    expect(persist).toHaveBeenCalledTimes(1)
    expect(syncOk).toBe(true)
    expect(register).toHaveBeenCalledWith('anjani-prewarm', { minInterval: 6 * 60 * 60 * 1000 })
  })

  it('reads and writes local-first cache entries safely even when IndexedDB is unavailable', async () => {
    expect(await readIdbCache('clients_cache_v1', null)).toBeNull()
    expect(await writeIdbCache('clients_cache_v1', [{ id: 'c1' }], null)).toBe(false)
  })
})

describe('PWA refresh & deployment configuration contract', () => {
  const __filename = fileURLToPath(import.meta.url)
  const __dirname = path.dirname(__filename)
  const repoRoot = path.resolve(__dirname, '../..')

  it('keeps prompt-based non-intrusive Workbox settings in vite.config.js', () => {
    const viteCfg = fs.readFileSync(path.join(repoRoot, 'vite.config.js'), 'utf8')
    expect(viteCfg).toContain("registerType: 'prompt'")
    expect(viteCfg).toContain('skipWaiting: false')
    expect(viteCfg).toContain('clientsClaim: false')
    expect(viteCfg).toContain("navigateFallback: '/index.html'")
  })

  it('prevents stale sw.js and index.html caching in firebase.json', () => {
    const firebaseCfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'firebase.json'), 'utf8'))
    const headers = firebaseCfg?.hosting?.headers || []
    const rootHeader = headers.find((h) => h.source === '**')
    expect(rootHeader).toBeTruthy()
    const cacheControl = rootHeader.headers?.find((h) => h.key === 'Cache-Control')?.value || ''
    expect(cacheControl).toContain('no-cache')
    expect(cacheControl).toContain('no-store')
    expect(cacheControl).toContain('must-revalidate')
  })

  it('wires initServiceWorkerUpdateGuard, subscribePwaUpdate, and Refresh UI across main.jsx and App.jsx', () => {
    const mainSrc = fs.readFileSync(path.join(repoRoot, 'src/main.jsx'), 'utf8')
    const appSrc = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8')
    expect(mainSrc).toContain('initServiceWorkerUpdateGuard()')
    expect(appSrc).toContain('subscribePwaUpdate')
    expect(appSrc).toContain('applyPendingPwaUpdate')
    expect(appSrc).toContain('New app update ready')
    expect(appSrc).toContain('Refresh')
    expect(appSrc).toContain('Update / Reload Latest App')
  })
})
