import { describe, it, expect, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  DEFAULT_INACTIVITY_DAYS,
  computeIstCutoffYmd,
  shouldAutoDeactivateClient,
  runInactiveClientDeactivation,
} = require('../../functions/clientLifecycle')

describe('functions/clientLifecycle (30-Day Dormant Client Deactivation)', () => {
  it('defaults inactivity window to 30 days and protects regular, due-bearing, and recent clients', () => {
    expect(DEFAULT_INACTIVITY_DAYS).toBe(30)
    const now = new Date('2026-12-08T10:00:00Z')
    const cutoff = computeIstCutoffYmd(30, now)
    expect(cutoff).toBe('2026-11-08')

    expect(
      shouldAutoDeactivateClient(
        { name: 'Old Caterer', lastOrderDate: '2026-11-01', outstanding: 0, isRegular: false },
        cutoff,
      ),
    ).toMatchObject({ deactivate: true })

    expect(
      shouldAutoDeactivateClient(
        { name: 'Regular Caterer', lastOrderDate: '2026-10-01', outstanding: 0, isRegular: true },
        cutoff,
      ),
    ).toMatchObject({ deactivate: false, reason: 'regular_client' })

    expect(
      shouldAutoDeactivateClient(
        { name: 'Due Client', lastOrderDate: '2026-10-01', outstanding: 500 },
        cutoff,
      ),
    ).toMatchObject({ deactivate: false, reason: 'outstanding_balance' })

    expect(
      shouldAutoDeactivateClient(
        { name: 'Retail', lastOrderDate: '2026-01-01', outstanding: 0 },
        cutoff,
      ),
    ).toMatchObject({ deactivate: false, reason: 'protected_master' })

    // External payment within 30 days overrides older customer createdAt
    expect(
      shouldAutoDeactivateClient(
        { name: 'Recent Payer', createdAt: '2026-09-01', outstanding: 0 },
        cutoff,
        '2026-12-01',
      ),
    ).toMatchObject({ deactivate: false, reason: 'recently_active' })
  })

  it('runInactiveClientDeactivation scans orders/payments and deactivates only 30d dormant ₹0 non-regular clients', async () => {
    const updatedRecords = []
    const customers = [
      { id: 'c-dormant', data: () => ({ name: 'Dormant Client', createdAt: '2026-09-01', outstanding: 0, active: true }) },
      { id: 'c-paid-recent', data: () => ({ name: 'Paid Recently', createdAt: '2026-09-01', outstanding: 0, active: true }) },
      { id: 'c-regular', data: () => ({ name: 'Regular Party', createdAt: '2026-09-01', outstanding: 0, isRegular: true, active: true }) },
    ]
    const makeSnap = (docs) => ({ empty: docs.length === 0, docs })
    const db = {
      batch: () => {
        const ops = []
        return {
          update: (ref, patch) => ops.push({ id: ref.id, patch }),
          commit: async () => updatedRecords.push(...ops),
        }
      },
      collection: (name) => {
        if (name === 'orders') {
          return { get: async () => makeSnap([]) }
        }
        if (name === 'payments') {
          return {
            get: async () =>
              makeSnap([
                { data: () => ({ clientId: 'c-paid-recent', date: '2026-12-01' }) },
              ]),
          }
        }
        return {
          doc: (id) => ({ id }),
          orderBy: () => ({
            limit: () => ({
              get: async () =>
                makeSnap(customers.map((c) => ({ ...c, ref: { id: c.id } }))),
            }),
          }),
        }
      },
    }

    const notifyFn = vi.fn().mockResolvedValue(undefined)
    const res = await runInactiveClientDeactivation({
      db,
      now: new Date('2026-12-08T10:00:00Z'),
      notifyFn,
    })

    expect(res.deactivatedCount).toBe(1)
    expect(updatedRecords).toHaveLength(1)
    expect(updatedRecords[0]).toMatchObject({
      id: 'c-dormant',
      patch: expect.objectContaining({
        active: false,
        deactivatedReason: 'No orders/payments in last 30 days',
      }),
    })
    expect(notifyFn).toHaveBeenCalledTimes(1)
  })
})
