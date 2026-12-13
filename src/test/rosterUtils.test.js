import { describe, it, expect } from 'vitest'
import { resolveOrderCorridor, buildDispatchRosterPlan } from '../utils/rosterUtils'

describe('rosterUtils (Area-Clustered Dispatch Roster)', () => {
  it('detects Vadodara corridors from text addresses and explicit areas without regex', () => {
    expect(resolveOrderCorridor({ location: 'Near Tulsi Dham, Manjalpur' })).toBe('Manjalpur')
    expect(resolveOrderCorridor({ address: 'Gotri Sevasi Road, Vadodara' })).toBe('Gotri Sevasi Road')
    expect(resolveOrderCorridor({ area: 'Alkapuri', location: 'Ring Road' })).toBe('Alkapuri')
    expect(resolveOrderCorridor({ location: 'Unknown lane 5' })).toBe('Other Locations')
  })

  it('clusters multi-area deliveries by corridor and sorts stops chronologically within each corridor', () => {
    const orders = [
      { id: '1', clientName: 'Late Gotri', location: 'Gotri, Vadodara', time: '5 PM', qty: 10, rate: 130, sku: 'Anjani 200ml' },
      { id: '2', clientName: 'Manjalpur Stop', location: 'Manjalpur', time: '11 AM', qty: 15, rate: 130, sku: 'Anjani 200ml' },
      { id: '3', clientName: 'Early Gotri', location: 'Gotri, Vadodara', time: '9 AM', qty: 5, rate: 130, sku: 'Anjani 200ml' },
    ]

    const plan = buildDispatchRosterPlan(orders, {
      headerTitle: 'DELIVERY DISPATCH PLAN',
      dateLabel: '2026-12-09',
    })

    expect(plan.totalBoxes).toBe(30)
    expect(plan.grandTotalAmount).toBe(3900)
    expect(plan.clusters.map((c) => c.corridor)).toEqual(['Gotri', 'Manjalpur'])
    expect(plan.orderedOrders.map((o) => o.clientName)).toEqual([
      'Early Gotri',
      'Late Gotri',
      'Manjalpur Stop',
    ])
    expect(plan.rosterText).toContain('Area: Gotri (2 stops)')
    expect(plan.rosterText).toContain('Area: Manjalpur (1 stop)')
  })
})
