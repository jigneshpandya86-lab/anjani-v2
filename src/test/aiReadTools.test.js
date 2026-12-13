import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  SERVER_READ_TOOLS,
  READ_AGENT_TOOL_DECLARATIONS,
  executeSearchEntities,
  executeQueryRecords,
  executeBusinessReport,
  executeServerReadTool,
} = require('../../functions/aiReadTools')

function makeMockDb(collections = {}) {
  const makeSnap = (docs) => ({
    size: docs.length,
    empty: docs.length === 0,
    forEach: (cb) => docs.forEach((d) => cb({ id: d.id, data: () => d })),
  })

  return {
    collection: (name) => {
      const docs = collections[name] || []
      return {
        limit: () => ({
          get: async () => makeSnap(docs),
        }),
        where: (field, _op, val) => ({
          get: async () => makeSnap(docs.filter((d) => d[field] === val)),
          limit: () => ({
            get: async () => makeSnap(docs.filter((d) => d[field] === val)),
          }),
        }),
      }
    },
  }
}

describe('functions/aiReadTools (Composable ReAct Read Engine)', () => {
  it('exposes search_entities, query_records, and present_records_view declarations', () => {
    expect(SERVER_READ_TOOLS.has('search_entities')).toBe(true)
    expect(SERVER_READ_TOOLS.has('query_records')).toBe(true)
    expect(SERVER_READ_TOOLS.has('present_records_view')).toBe(false)
    expect(READ_AGENT_TOOL_DECLARATIONS.map((d) => d.name)).toEqual([
      'search_entities',
      'query_records',
      'present_records_view',
    ])
  })

  it('search_entities ranks official name ahead of contactPerson and flags ambiguous matches', async () => {
    const db = makeMockDb({
      customers: [
        { id: 'c-palm', name: 'Palm360', displayName: 'Palm360 - Vedant Shah', contactPerson: 'Vedant Shah', mobile: '8511403528', outstanding: 1400, active: true },
        { id: 'c-vedant', name: 'Vedant Shah', displayName: 'Vedant Shah - Tirth Anand', contactPerson: 'Tirth Anand', mobile: '7878887838', outstanding: 2800, active: true },
        { id: 'c-other', name: 'Maruti Caterers', mobile: '9876543210', outstanding: 0, active: true },
      ],
    })

    const res = await executeSearchEntities({
      db,
      args: { query: 'Vedant Shah', entityTypes: ['client'] },
    })

    expect(res.ambiguous).toBe(true)
    expect(res.matches).toHaveLength(2)
    expect(res.matches[0].id).toBe('c-vedant')
    expect(res.matches[1].id).toBe('c-palm')
  })

  it('query_records filters payments by clientId, credits negative reversals, and returns accurate summary', async () => {
    const db = makeMockDb({
      payments: [
        { id: 'p1', clientId: 'c-vedant', type: 'invoice', amount: 1400, date: '2026-10-26', narration: 'Order #1' },
        { id: 'p2', clientId: 'c-vedant', type: 'invoice', amount: 1300, date: '2026-11-23', narration: 'Order #2' },
        { id: 'p3', clientId: 'c-vedant', type: 'reversal', amount: -1300, date: '2026-11-25', narration: 'Order Deleted (Reversal): #2' },
        { id: 'p4', clientId: 'c-vedant', type: 'invoice', amount: 1400, date: '2026-11-26', narration: 'Order #3' },
        { id: 'p-other', clientId: 'c-palm', type: 'invoice', amount: 9999, date: '2026-11-26' },
      ],
    })

    const res = await executeQueryRecords({
      db,
      args: { collection: 'payments', clientId: 'c-vedant', limit: 5, sortOrder: 'desc' },
    })

    expect(res.summary.count).toBe(4)
    expect(res.summary.totalDr).toBe(4100)
    expect(res.summary.totalCr).toBe(1300)
    expect(res.summary.netDelta).toBe(2800)
    expect(res.records[0].id).toBe('p4')
    expect(res.records).toHaveLength(4)
  })

  it('query_records aggregates orders by SKU and filters by date range & status', async () => {
    const db = makeMockDb({
      orders: [
        { id: 'o1', clientId: 'c1', status: 'Delivered', deliveryDate: '2026-11-10', items: [{ sku: 'Anjani 200ml', qty: 30, rate: 130 }] },
        { id: 'o2', clientId: 'c1', status: 'Delivered', deliveryDate: '2026-11-20', items: [{ sku: 'Bailey 500ml', qty: 10, rate: 100 }] },
        { id: 'o3', clientId: 'c1', status: 'Pending', deliveryDate: '2026-12-03', items: [{ sku: 'Anjani 200ml', qty: 20, rate: 130 }] },
      ],
    })

    const res = await executeServerReadTool(
      'query_records',
      {
        collection: 'orders',
        clientId: 'c1',
        status: 'delivered',
        dateFrom: '2026-11-01',
        dateTo: '2026-11-30',
      },
      { db },
    )

    expect(res.summary.count).toBe(2)
    expect(res.summary.totalBoxes).toBe(40)
    expect(res.summary.totalAmount).toBe(4900)
    expect(res.summary.bySku).toEqual({
      'Anjani 200ml': 30,
      'Bailey 500ml': 10,
    })
  })

  it('executeBusinessReport computes P&L, Intelligence Hub summary, and Recurring Expenses', async () => {
    const db = makeMockDb({
      orders: [
        { id: 'o1', clientId: 'c1', status: 'Delivered', deliveryDate: '2026-12-01', items: [{ sku: 'Anjani 200ml', qty: 100, rate: 130 }] },
      ],
      expenses: [
        { id: 'e1', category: 'Fuel & Diesel', amount: 3000, date: '2026-12-01' },
      ],
      payments: [
        { id: 'p1', clientId: 'c1', type: 'payment', amount: -5000, date: '2026-12-01' },
      ],
      recurringExpenses: [
        { id: 'r1', category: 'Plant Rent', amount: 15000, status: 'active', accountId: 'icici_bank' },
      ],
      intelligence_reports: [
        {
          id: 'rep-1',
          timestamp: { _seconds: 1700000000 },
          sales: { month: { revenue: 120000, count: 40 } },
          customerSegments: [
            { clientName: 'Vedant Shah', segment: 'Champion', monetary: 45000, frequency: 12, recency: 2 },
            { clientName: 'At Risk Client', segment: 'At Risk', monetary: 8000, frequency: 2, recency: 45 },
          ],
        },
      ],
    })

    const pnl = await executeBusinessReport({
      db,
      reportType: 'pnl',
      dateFrom: '2026-12-01',
      dateTo: '2026-12-02',
      periodLabel: 'Dec 2026',
    })
    expect(pnl.title).toBe('Profit & Loss (Dec 2026)')
    expect(pnl.metrics.find((m) => m.label === 'Billed Revenue').value).toBe('₹13,000')
    expect(pnl.metrics.find((m) => m.label === 'Net Surplus').value).toBe('₹10,000')

    const intel = await executeBusinessReport({ db, reportType: 'intelligence' })
    expect(intel.title).toBe('Intelligence Hub Summary')
    expect(intel.metrics.find((m) => m.label === 'Champions').value).toBe('1')
    expect(intel.rows[0].title).toBe('Vedant Shah')

    const rec = await executeBusinessReport({ db, reportType: 'recurring_expenses' })
    expect(rec.title).toBe('Recurring Expenses')
    expect(rec.rows[0].title).toBe('Plant Rent')

    const cfgDb = makeMockDb({
      config: [
        { id: 'defaulterReminder', enabled: true, hour: 16, minute: 0, days: [5], lastRunDate: '2026-12-02', lastRunStatus: 'sent', lastRunSentCount: 4 },
        { id: 'regularReminder', enabled: false, hour: 15, minute: 0, days: [1] },
        { id: 'expenseCategories', categories: ['Salary', 'Fuel / Transport', 'Maintenance'] },
      ],
    })
    const schedRep = await executeBusinessReport({ db: cfgDb, reportType: 'sms_schedules' })
    expect(schedRep.title).toBe('Active SMS & Scheduler Jobs')
    expect(schedRep.rows.find((r) => r.title.includes('Defaulter Payment')).subtitle).toContain('Last Run: 2026-12-02 (sent, 4 sent)')

    const catRep = await executeBusinessReport({ db: cfgDb, reportType: 'expense_categories' })
    expect(catRep.title).toBe('Expense Categories')
    expect(catRep.rows.map((r) => r.title)).toEqual(['Salary', 'Fuel / Transport', 'Maintenance'])

    const intelDb = makeMockDb({
      intelligence_reports: [
        {
          id: 'rep-1',
          timestamp: { seconds: 1700000000 },
          sales: { today: { revenue: 4500, count: 3 }, week: { revenue: 32000, count: 18 }, month: { revenue: 140000, count: 95 } },
          topSkus: [{ sku: 'Anjani 200ml', qty: 600 }],
          customerSegments: [
            { name: 'Jay Ambe', segment: 'Champion', frequency: 12, recency: 2, monetary: 54000 },
            { name: 'Royal Palace', segment: 'At Risk', frequency: 4, recency: 35, monetary: 22000 },
          ],
        },
      ],
    })
    const intelRecs = await executeQueryRecords({ db: intelDb, args: { collection: 'intelligence_reports' } })
    expect(intelRecs.records[0].topSkus[0].sku).toBe('Anjani 200ml')
    expect(intelRecs.records[0].customerSegments).toHaveLength(2)

    const intelRep = await executeBusinessReport({ db: intelDb, reportType: 'intelligence' })
    expect(intelRep.subtitle).toContain('Anjani 200ml: 600')
    expect(intelRep.metrics.find((m) => m.label === 'Champions')?.value).toBe('1')
    expect(intelRep.metrics.find((m) => m.label === 'At Risk')?.value).toBe('1')
  })

  it('supports sms_schedules and expense_categories directly via Stage 2 query_records', async () => {
    const cfgDb = makeMockDb({
      config: [
        { id: 'defaulterReminder', enabled: true, hour: 16, minute: 0, days: [5], lastRunDate: '2026-12-11', lastRunStatus: 'sent', lastRunSentCount: 2 },
        { id: 'expenseCategories', categories: ['Salary', 'Fuel / Transport', 'Maintenance'] },
      ],
    })

    const schedRes = await executeServerReadTool('query_records', { collection: 'sms_schedules' }, { db: cfgDb })
    expect(schedRes.error).toBeUndefined()
    expect(schedRes.collection).toBe('sms_schedules')
    expect(schedRes.records.some((r) => r.title.includes('Defaulter Payment') && r.badge === 'Active')).toBe(true)

    const catRes = await executeServerReadTool('query_records', { collection: 'expense_categories' }, { db: cfgDb })
    expect(catRes.error).toBeUndefined()
    expect(catRes.collection).toBe('expense_categories')
    expect(catRes.records.map((r) => r.title)).toEqual(['Salary', 'Fuel / Transport', 'Maintenance'])

    const intelDb = makeMockDb({
      intelligence_reports: [
        { id: 'rep-old', timestamp: { _seconds: 1700000000 }, sales: { month: { revenue: 50000 } } },
        { id: 'rep-new', timestamp: { _seconds: 1797070000 }, sales: { month: { revenue: 120000 } } },
      ],
    })
    const intelFiltered = await executeServerReadTool(
      'query_records',
      { collection: 'intelligence_reports', dateFrom: '2026-01-01', dateTo: '2027-01-01' },
      { db: intelDb },
    )
    expect(intelFiltered.records).toHaveLength(1)
    expect(intelFiltered.records[0].id).toBe('rep-new')
  })
})
