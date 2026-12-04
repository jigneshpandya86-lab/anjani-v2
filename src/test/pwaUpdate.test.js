import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  initServiceWorkerUpdateGuard,
  applyPendingPwaUpdate,
  hasPendingPwaUpdate,
  subscribePwaUpdate,
  __resetPwaUpdateGuardForTests,
} from '../utils/pwaUpdate'

describe('pwaUpdate guard (prevents unwanted tab-switch/app-switch reloads)', () => {
  beforeEach(() => {
    __resetPwaUpdateGuardForTests()
  })

  function createFakeEnv({ waitingWorker = null } = {}) {
    const winListeners = {}
    const swListeners = {}
    const regListeners = {}

    const win = {
      location: { reload: vi.fn() },
      addEventListener: vi.fn((type, fn) => {
        winListeners[type] = winListeners[type] || []
        winListeners[type].push(fn)
      }),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn((ev) => {
        for (const fn of winListeners[ev.type] || []) fn(ev)
      }),
    }

    const registration = {
      waiting: waitingWorker,
      installing: null,
      update: vi.fn(() => Promise.resolve()),
      addEventListener: vi.fn((type, fn) => {
        regListeners[type] = regListeners[type] || []
        regListeners[type].push(fn)
      }),
    }

    const nav = {
      serviceWorker: {
        controller: { state: 'activated' },
        ready: Promise.resolve(registration),
        addEventListener: vi.fn((type, fn) => {
          swListeners[type] = swListeners[type] || []
          swListeners[type].push(fn)
        }),
        removeEventListener: vi.fn(),
      },
    }

    return {
      win,
      nav,
      registration,
      triggerControllerChange: () => {
        for (const fn of swListeners.controllerchange || []) fn()
      },
      triggerUpdateFound: (worker) => {
        registration.installing = worker
        for (const fn of regListeners.updatefound || []) fn()
      },
    }
  }

  it('never registers visibilitychange reg.update() or reloads automatically on background controllerchange', async () => {
    const waitingWorker = { postMessage: vi.fn(), state: 'installed' }
    const { win, nav, registration, triggerControllerChange } = createFakeEnv({ waitingWorker })

    const onUpdate = vi.fn()
    subscribePwaUpdate(onUpdate, win)
    initServiceWorkerUpdateGuard({ win, nav })

    await nav.serviceWorker.ready
    await Promise.resolve()

    expect(registration.update).not.toHaveBeenCalled()
    expect(waitingWorker.postMessage).not.toHaveBeenCalled()
    expect(hasPendingPwaUpdate()).toBe(true)
    expect(onUpdate).toHaveBeenCalledWith(true)

    // Even if controllerchange fires unexpectedly without user confirmation, do NOT reload mid-session
    triggerControllerChange()
    expect(win.location.reload).not.toHaveBeenCalled()
  })

  it('reloads only once after the user explicitly calls applyPendingPwaUpdate()', async () => {
    const workerListeners = {}
    const newWorker = {
      state: 'installing',
      postMessage: vi.fn(),
      addEventListener: vi.fn((type, fn) => {
        workerListeners[type] = workerListeners[type] || []
        workerListeners[type].push(fn)
      }),
    }

    const { win, nav, triggerUpdateFound, triggerControllerChange } = createFakeEnv()
    initServiceWorkerUpdateGuard({ win, nav })
    await nav.serviceWorker.ready

    triggerUpdateFound(newWorker)
    newWorker.state = 'installed'
    for (const fn of workerListeners.statechange || []) fn()

    expect(hasPendingPwaUpdate()).toBe(true)
    expect(win.location.reload).not.toHaveBeenCalled()

    // User clicks Refresh
    expect(applyPendingPwaUpdate({ win })).toBe(true)
    expect(newWorker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })

    triggerControllerChange()
    triggerControllerChange()
    expect(win.location.reload).toHaveBeenCalledTimes(1)
  })
})
