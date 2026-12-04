import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  DOMAIN_TOOL_MAP,
  compactToolDeclarations,
  selectScopedDeclarations,
  filterRelevantClientNames,
  extractUsageStats,
  mergeUsageStats,
  classifyIntentMicroRouter,
  executeFastReadDomain,
} = require('../../functions/aiRouter')
const { READ_AGENT_TOOL_DECLARATIONS } = require('../../functions/aiReadTools')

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
        limit: () => ({ get: async () => makeSnap(docs) }),
        where: (field, _op, val) => ({
          get: async () => makeSnap(docs.filter((d) => d[field] === val)),
          limit: () => ({ get: async () => makeSnap(docs.filter((d) => d[field] === val)) }),
        }),
      }
    },
  }
}

describe('functions/aiRouter (Token-Reduction Micro-Router)', () => {
  it('selectScopedDeclarations restricts tools to domain subset and returns empty for CHAT', () => {
    const mockAll = [
      ...READ_AGENT_TOOL_DECLARATIONS,
      { name: 'create_order', parameters: { type: 'OBJECT', properties: {} } },
      { name: 'edit_order', parameters: { type: 'OBJECT', properties: {} } },
      { name: 'receive_payment', parameters: { type: 'OBJECT', properties: {} } },
      { name: 'record_expense', parameters: { type: 'OBJECT', properties: {} } },
      { name: 'query_stock', parameters: { type: 'OBJECT', properties: {} } },
    ]

    const orderTools = selectScopedDeclarations(mockAll, 'WRITE_ORDER')
    expect(orderTools.map((t) => t.name)).toEqual(['search_entities', 'create_order', 'edit_order'])

    const chatTools = selectScopedDeclarations(mockAll, 'CHAT')
    expect(chatTools).toEqual([])
    expect(DOMAIN_TOOL_MAP.WRITE_PAYMENT).toContain('receive_payment')
  })

  it('compactToolDeclarations attaches short followUps schema without essay bloat', () => {
    const compacted = compactToolDeclarations([
      { name: 'create_order', parameters: { type: 'OBJECT', properties: { qty: { type: 'NUMBER' } } } },
    ])
    expect(compacted[0].parameters.properties.followUps.description.length).toBeLessThan(50)
  })

  it('filterRelevantClientNames narrows 300 clients down to top matching candidates', () => {
    const list = Array.from({ length: 200 }, (_, i) => `Client ${i}`)
    list.push('Vedant Shah - Tirth Anand', 'Palm360 - Vedant Shah', 'Maruti Caterers')
    const filtered = filterRelevantClientNames(list, 'Vedant Shah', 'last 5 txns Vedant Shah', 10)
    expect(filtered.length).toBeLessThanOrEqual(10)
    expect(filtered[0]).toContain('Vedant Shah')
  })

  it('classifyIntentMicroRouter parses compact JSON route and extracts token usage', async () => {
    const mockGen = async () => ({
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  domain: 'READ_LEDGER',
                  entity: 'Vedant Shah',
                  directCard: true,
                  readPlan: { intent: 'transactions', limit: 5, dateRange: 'all' },
                }),
              },
            ],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 240, candidatesTokenCount: 38, totalTokenCount: 278 },
    })

    const route = await classifyIntentMicroRouter({
      generateWithGemini: mockGen,
      modelName: 'gemini-3.5-flash-lite',
      rawText: 'Share me last 5 transaction from Vedant Shah',
      safeHistory: [],
      istToday: '2026-12-02',
      parseStructuredJson: JSON.parse,
    })

    expect(route.domain).toBe('READ_LEDGER')
    expect(route.entity).toBe('Vedant Shah')
    expect(route.directCard).toBe(true)
    expect(route.usage).toEqual({ promptTokens: 240, outputTokens: 38, cachedTokens: 0, totalTokens: 278 })

    const merged = mergeUsageStats(route.usage, extractUsageStats({ usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 } }))
    expect(merged.totalTokens).toBe(398)
  })

  it('executeFastReadDomain resolves READ_LEDGER directly into records_view with disambiguation followUps', async () => {
    const db = makeMockDb({
      customers: [
        { id: 'c-palm', name: 'Palm360', displayName: 'Palm360 - Vedant Shah', contactPerson: 'Vedant Shah', mobile: '8511403528', outstanding: 1400, active: true },
        { id: 'c-vedant', name: 'Vedant Shah', displayName: 'Vedant Shah - Tirth Anand', contactPerson: 'Tirth Anand', mobile: '7878887838', outstanding: 2800, active: true },
      ],
      payments: [
        { id: 'p1', clientId: 'c-vedant', type: 'invoice', amount: 1400, date: '2026-11-26', narration: 'Order #1' },
        { id: 'p2', clientId: 'c-vedant', type: 'reversal', amount: -1300, date: '2026-11-25', narration: 'Order Deleted (Reversal)' },
      ],
    })

    const result = await executeFastReadDomain({
      route: {
        domain: 'READ_LEDGER',
        entity: 'Vedant Shah',
        directCard: true,
        readPlan: { intent: 'transactions', limit: 5, dateRange: 'all' },
      },
      db,
      istToday: '2026-12-02',
      modelName: 'gemini-3.5-flash-lite',
    })

    expect(result.type).toBe('records_view')
    expect(result.data.clientName).toBe('Vedant Shah - Tirth Anand')
    expect(result.data.currentDue).toBe(2800)
    expect(result.data.rows).toHaveLength(2)
    expect(result.followUps).toContain('Last 5 txns Palm360 - Vedant Shah')
  })

  it('executeFastReadDomain handles READ_ORDERS, READ_STOCK, READ_ACCOUNTS, and READ_EXPENSES directly', async () => {
    const db = makeMockDb()
    const ordRes = await executeFastReadDomain({
      route: { domain: 'READ_ORDERS', entity: '', directCard: true, readPlan: { dateRange: 'tomorrow', status: 'open' } },
      db,
      istToday: '2026-12-02',
      modelName: 'gemini-3.5-flash-lite',
    })
    expect(ordRes.type).toBe('orders_query')
    expect(ordRes.data.targetDate).toBe('2026-12-03')

    const stkRes = await executeFastReadDomain({
      route: { domain: 'READ_STOCK', entity: '', directCard: true, readPlan: {} },
      db,
      istToday: '2026-12-02',
      modelName: 'gemini-3.5-flash-lite',
    })
    expect(stkRes.type).toBe('stock_query')
    expect(stkRes.data.movementType).toBe('')
    expect(stkRes.data.limit).toBe(0)

    const stkInwardRes = await executeFastReadDomain({
      route: { domain: 'READ_STOCK', entity: '', directCard: true, readPlan: { movementType: 'inward' } },
      db,
      istToday: '2026-12-02',
      modelName: 'gemini-3.5-flash-lite',
    })
    expect(stkInwardRes.data.movementType).toBe('inward')
    expect(stkInwardRes.data.limit).toBe(5)
  })

  it('supports UI_NAV tool scoping, READ_ACCOUNTS generate_statement, READ_ORDERS query_dues, and READ_ANALYTICS fast-read', async () => {
    expect(DOMAIN_TOOL_MAP.UI_NAV).toEqual(['navigate_ui'])
    expect(DOMAIN_TOOL_MAP.READ_ACCOUNTS).toContain('generate_statement')
    expect(DOMAIN_TOOL_MAP.READ_ORDERS).toContain('query_dues')

    const db = makeMockDb({
      orders: [
        { id: 'o1', clientId: 'c1', status: 'Delivered', deliveryDate: '2026-12-01', items: [{ sku: 'Anjani 200ml', qty: 10, rate: 130 }] },
      ],
      expenses: [
        { id: 'e1', category: 'Diesel', amount: 500, date: '2026-12-01' },
      ],
      payments: [],
    })

    const pnlRes = await executeFastReadDomain({
      route: {
        domain: 'READ_ANALYTICS',
        entity: '',
        directCard: true,
        readPlan: { reportType: 'pnl', dateRange: 'month' },
      },
      db,
      istToday: '2026-12-02',
      modelName: 'gemini-3.5-flash-lite',
    })
    expect(pnlRes.type).toBe('records_view')
    expect(pnlRes.data.title).toContain('Profit & Loss')
    expect(pnlRes.data.metrics.find((m) => m.label === 'Net Surplus').value).toBe('₹800')

    const expRes = await executeFastReadDomain({
      route: {
        domain: 'READ_EXPENSES',
        entity: 'Hiteshbhai',
        directCard: true,
        readPlan: { dateRange: 'this-month' },
      },
      db,
      staffDirectory: [{ id: 'hiteshbhai', name: 'Hiteshbhai' }],
      istToday: '2026-12-02',
      modelName: 'gemini-3.5-flash-lite',
    })
    expect(expRes.type).toBe('query_expenses')
    expect(expRes.data.dateFilter).toBe('this_month')
    expect(expRes.data.accountId).toBe('hiteshbhai')
    expect(expRes.data.category).toBe('')

    const cliRes = await executeFastReadDomain({
      route: { domain: 'READ_CLIENTS', entity: '', directCard: true, readPlan: {} },
      db,
      istToday: '2026-12-02',
      modelName: 'gemini-3.5-flash-lite',
    })
    expect(cliRes.type).toBe('clients_list')

    const schedDb = makeMockDb({
      config: [
        { id: 'defaulterReminder', enabled: true, hour: 16, minute: 0, days: [5], lastRunDate: '2026-12-02', lastRunSentCount: 3 },
        { id: 'expenseCategories', categories: ['Salary', 'Maintenance'] },
      ],
    })
    const schedRes = await executeFastReadDomain({
      route: { domain: 'READ_ANALYTICS', entity: '', directCard: true, readPlan: { intent: 'sms_schedules' } },
      db: schedDb,
      istToday: '2026-12-03',
      modelName: 'gemini-3.5-flash-lite',
    })
    expect(schedRes.type).toBe('records_view')
    expect(schedRes.data.title).toBe('Active SMS & Scheduler Jobs')

    const catRes = await executeFastReadDomain({
      route: { domain: 'READ_EXPENSES', entity: '', directCard: true, readPlan: { intent: 'expense_categories' } },
      db: schedDb,
      istToday: '2026-12-03',
      modelName: 'gemini-3.5-flash-lite',
    })
    expect(catRes.type).toBe('records_view')
    expect(catRes.data.rows.map((r) => r.title)).toEqual(['Salary', 'Maintenance'])
    expect(DOMAIN_TOOL_MAP.READ_STAFF).toContain('generate_statement')
    expect(DOMAIN_TOOL_MAP.WRITE_STAFF).toContain('edit_staff_advance')
    expect(DOMAIN_TOOL_MAP.WRITE_EXPENSE).toContain('edit_staff_advance')
  })
})
