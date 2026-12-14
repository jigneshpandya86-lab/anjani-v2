import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  DOMAIN_TOOL_MAP,
  compactToolDeclarations,
  buildStaticCacheKey,
  createStaticContextCacheManager,
  selectScopedDeclarations,
  filterRelevantClientNames,
  extractUsageStats,
  mergeUsageStats,
  classifyIntentMicroRouter,
  executeFastReadDomain,
  normalizeDeliveryTime,
  normalizeOrderCreateArgs,
  CLIENT_CONTEXT_DOMAINS,
  resolveGeminiEndpointLocation,
  resolveRouterModelName,
  resolveAgentModelName,
  resolveAdaptiveThinkingLevel,
  normalizeGenerationConfigForModel,
  capPromptSegment,
  buildBoundedRuntimeContext,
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
    expect(DOMAIN_TOOL_MAP.WRITE_TRANSFER).toContain('update_draft')
  })

  it('compactToolDeclarations attaches short followUps schema without essay bloat', () => {
    const compacted = compactToolDeclarations([
      { name: 'create_order', parameters: { type: 'OBJECT', properties: { qty: { type: 'NUMBER' } } } },
    ])
    expect(compacted[0].parameters.properties.followUps.description.length).toBeLessThan(50)
  })

  it('uses the configured router model, then the fallback model, before the primary model', () => {
    expect(resolveRouterModelName({
      configuredModel: 'gemini-router-custom',
      fallbackModelName: 'gemini-3.6-flash',
      primaryModelName: 'gemini-4-hydrogen',
    })).toBe('gemini-router-custom')
    expect(resolveRouterModelName({
      fallbackModelName: 'gemini-3.6-flash',
      primaryModelName: 'gemini-4-hydrogen',
    })).toBe('gemini-3.6-flash')
    expect(resolveRouterModelName({ primaryModelName: 'gemini-4-hydrogen' })).toBe('gemini-4-hydrogen')
  })

  it('uses the faster fallback agent for ordinary domains and the primary agent for complex work', () => {
    expect(resolveAgentModelName({
      domain: 'WRITE_ORDER',
      primaryModelName: 'gemini-4-hydrogen',
      fallbackModelName: 'gemini-3.6-flash',
    })).toBe('gemini-3.6-flash')
    expect(resolveAgentModelName({
      domain: 'COMPOUND',
      primaryModelName: 'gemini-4-hydrogen',
      fallbackModelName: 'gemini-3.6-flash',
    })).toBe('gemini-4-hydrogen')
    expect(resolveAgentModelName({
      domain: 'READ_LEDGER',
      primaryModelName: 'gemini-4-hydrogen',
      fallbackModelName: 'gemini-3.6-flash',
    })).toBe('gemini-4-hydrogen')
    expect(resolveAgentModelName({
      domain: 'CHAT',
      primaryModelName: 'gemini-4-hydrogen',
      fallbackModelName: 'gemini-3.6-flash',
    })).toBe('gemini-3.6-flash')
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

  it('returns a direct concise reply when the micro-router classifies a chat message', async () => {
    const route = await classifyIntentMicroRouter({
      generateWithGemini: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          domain: 'CHAT',
          entity: '',
          directCard: false,
          chatReply: 'Hello! How can I help with Anjani today?',
          readPlan: {},
        }) }] } }],
      }),
      modelName: 'gemini-4-hydrogen',
      rawText: 'Hi',
      safeHistory: [],
      istToday: '2026-12-13',
      parseStructuredJson: JSON.parse,
    })

    expect(route.domain).toBe('CHAT')
    expect(route.chatReply).toBe('Hello! How can I help with Anjani today?')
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

    const totalSaleRes = await executeFastReadDomain({
      route: { domain: 'READ_ORDERS', entity: '', directCard: true, readPlan: { intent: 'orders', status: 'all', dateRange: 'today' } },
      db: makeMockDb(),
      istToday: '2026-12-05',
      modelName: 'gemini-3.5-flash-lite',
    })
    expect(totalSaleRes.type).toBe('orders_query')
    expect(totalSaleRes.data.status).toBe('all')
    expect(totalSaleRes.data.dateFilter).toBe('today')
  })

  it('instructs micro-router LLM to classify order inquiries into WRITE_ORDER without regex hardwiring', async () => {
    let capturedPrompt = ''
    const mockGen = async ({ contents }) => {
      capturedPrompt = contents?.[0]?.parts?.[0]?.text || ''
      return {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    domain: 'WRITE_ORDER',
                    entity: 'AMBE CATERING SERVICE KALOL',
                    directCard: false,
                    readPlan: {},
                  }),
                },
              ],
            },
          },
        ],
      }
    }

    const route = await classifyIntentMicroRouter({
      generateWithGemini: mockGen,
      modelName: 'gemini-3.5-flash-lite',
      rawText: `Hi Anjani Water, I would like to submit this request:
Request: Water Order
SKU Code: EVT-WED-200
Quantity: 7000 Pieces
Required date: 2027-02-22
Name: AMBE CATERING  SERVICE KALOL
Phone: 9426534298
Please confirm price, stock and delivery availability.`,
      safeHistory: [],
      istToday: '2026-12-07',
      parseStructuredJson: JSON.parse,
    })

    expect(capturedPrompt).toContain('order request or inquiry with customer + qty/date/SKU')
    expect(route.domain).toBe('WRITE_ORDER')
    expect(route.directCard).toBe(false)
  })

  it('normalizeDeliveryTime and normalizeOrderCreateArgs preserve explicit clock times over generic shift defaults', () => {
    expect(normalizeDeliveryTime('8 PM')).toBe('8 PM')
    expect(normalizeDeliveryTime('evening 8 PM')).toBe('8 PM')
    expect(normalizeDeliveryTime('20:00')).toBe('8 PM')
    expect(normalizeDeliveryTime('16:30')).toBe('4:30 PM')
    expect(normalizeDeliveryTime('sanje')).toBe('4 PM')
    expect(normalizeDeliveryTime('')).toBe('11 AM')

    const fromDeliveryTime = normalizeOrderCreateArgs({
      clientName: 'Upendrabhai - Unnati Caterers',
      qty: 80,
      deliveryTime: '8 PM',
    })
    expect(fromDeliveryTime.deliveryTime).toBe('8 PM')
    expect(fromDeliveryTime.time).toBe('8 PM')

    const from24HourTime = normalizeOrderCreateArgs({
      clientName: 'Upendrabhai - Unnati Caterers',
      qty: 80,
      time: '20:00',
    })
    expect(from24HourTime.deliveryTime).toBe('8 PM')
    expect(from24HourTime.time).toBe('8 PM')
  })

  it('routes gemini-4-hydrogen to global with LOW thinking and strips legacy temperature', () => {
    expect(resolveGeminiEndpointLocation('gemini-4-hydrogen')).toBe('global')
    expect(resolveGeminiEndpointLocation('gemini-3.6-flash')).toBe('global')
    expect(resolveGeminiEndpointLocation('gemini-3.8-flash')).toBe('global')
    expect(resolveGeminiEndpointLocation('gemini-3.5-flash-lite')).toBe('asia-south1')

    const hConfig = normalizeGenerationConfigForModel('gemini-4-hydrogen', {
      maxOutputTokens: 140,
      temperature: 0.1,
      responseMimeType: 'application/json',
    })
    expect(hConfig.temperature).toBeUndefined()
    expect(hConfig.thinkingConfig).toEqual({ thinkingLevel: 'LOW' })
    expect(hConfig.maxOutputTokens).toBe(450)
    expect(hConfig.responseMimeType).toBe('application/json')

    const g3Config = normalizeGenerationConfigForModel('gemini-3.6-flash', {
      maxOutputTokens: 600,
      temperature: 0.15,
    })
    expect(g3Config.temperature).toBe(0.15)
    expect(g3Config.thinkingConfig).toEqual({ thinkingLevel: 'MINIMAL' })

    const g38Config = normalizeGenerationConfigForModel('gemini-3.8-flash', {
      maxOutputTokens: 450,
      responseMimeType: 'application/json',
    })
    expect(g38Config.thinkingConfig).toEqual({ thinkingLevel: 'LOW' })
    expect(g38Config.responseMimeType).toBe('application/json')
  })

  it('enforces reasonable input token caps via capPromptSegment, client gating, and buildBoundedRuntimeContext', () => {
    expect(CLIENT_CONTEXT_DOMAINS.has('WRITE_ORDER')).toBe(true)
    expect(CLIENT_CONTEXT_DOMAINS.has('WRITE_PAYMENT')).toBe(true)
    expect(CLIENT_CONTEXT_DOMAINS.has('READ_STOCK')).toBe(false)
    expect(CLIENT_CONTEXT_DOMAINS.has('WRITE_EXPENSE')).toBe(false)

    const longText = 'word '.repeat(400)
    const capped = capPromptSegment(longText, 120)
    expect(capped.length).toBeLessThanOrEqual(120)
    expect(capped).toContain('[truncated]')

    const bounded = buildBoundedRuntimeContext({
      baseHeader: '[RUNTIME CONTEXT]\n- Current Date: 2026-12-08',
      recentImagesBlock: '\n- Images: None',
      memoriesBlock: '\nRule A\nRule B',
      clientsBlock: `\n${Array.from({ length: 100 }, (_, i) => `Client ${i} - Very Long Caterer Line`).join('\n')}`,
      tasksBlock: '\nTasks block',
      maxChars: 350,
    })
    expect(bounded.length).toBeLessThanOrEqual(350)
    expect(bounded).toContain('Current Date: 2026-12-08')
    expect(bounded).toContain('Rule A')
  })

  it('routes multi-domain COMPOUND commands and escalates Hydrogen thinkingLevel selectively', () => {
    expect(DOMAIN_TOOL_MAP.COMPOUND).toContain('mark_orders_delivered')
    expect(DOMAIN_TOOL_MAP.COMPOUND).toContain('receive_payment')
    expect(DOMAIN_TOOL_MAP.COMPOUND).toContain('record_expense')
    expect(CLIENT_CONTEXT_DOMAINS.has('COMPOUND')).toBe(true)

    expect(
      resolveAdaptiveThinkingLevel({ domain: 'WRITE_ORDER', directCard: false, modelName: 'gemini-4-hydrogen' }),
    ).toBe('LOW')
    expect(
      resolveAdaptiveThinkingLevel({ domain: 'COMPOUND', directCard: false, modelName: 'gemini-4-hydrogen' }),
    ).toBe('MEDIUM')
    expect(
      resolveAdaptiveThinkingLevel({ domain: 'READ_ANALYTICS', directCard: false, modelName: 'gemini-4-hydrogen' }),
    ).toBe('MEDIUM')
    expect(
      resolveAdaptiveThinkingLevel({ domain: 'READ_LEDGER', directCard: false, modelName: 'gemini-4-hydrogen' }),
    ).toBe('MEDIUM')
    expect(
      resolveAdaptiveThinkingLevel({ domain: 'WRITE_ORDER', attachmentCount: 2, modelName: 'gemini-4-hydrogen' }),
    ).toBe('MEDIUM')
    expect(
      resolveAdaptiveThinkingLevel({ domain: 'WRITE_ORDER', reactTurnIdx: 1, modelName: 'gemini-4-hydrogen' }),
    ).toBe('MEDIUM')
    expect(
      resolveAdaptiveThinkingLevel({ domain: 'COMPOUND', modelName: 'gemini-3.6-flash' }),
    ).toBeUndefined()
  })

  it('manages Vertex AI explicit static context caches non-blockingly with safe invalidation & cooldown', async () => {
    const keyA = buildStaticCacheKey({
      modelName: 'gemini-4-hydrogen',
      systemInstruction: 'Rules v1',
      tools: [{ functionDeclarations: [{ name: 'create_order' }] }],
    })
    const keyB = buildStaticCacheKey({
      modelName: 'gemini-4-hydrogen',
      systemInstruction: 'Rules v2',
      tools: [{ functionDeclarations: [{ name: 'create_order' }] }],
    })
    expect(keyA).toHaveLength(64)
    expect(keyA).not.toBe(keyB)

    let fakeNow = 1_000_000
    const createdCalls = []
    const mgr = createStaticContextCacheManager({ now: () => fakeNow })
    const fakeClient = {
      caches: {
        create: async (payload) => {
          createdCalls.push(payload)
          return {
            name: 'projects/anjaniappnew/locations/global/cachedContents/c-123',
            expireTime: new Date(fakeNow + 3600_000).toISOString(),
          }
        },
      },
    }

    expect(mgr.getReadyCacheName(keyA)).toBe('')
    await mgr.warmInBackground({
      client: fakeClient,
      key: keyA,
      model: 'gemini-4-hydrogen',
      systemInstruction: 'Rules v1',
      tools: [{ functionDeclarations: [{ name: 'create_order' }] }],
    })
    expect(createdCalls).toHaveLength(1)
    expect(mgr.getReadyCacheName(keyA)).toBe('projects/anjaniappnew/locations/global/cachedContents/c-123')

    // Invalidating clears stale cache handle cleanly
    mgr.invalidate(keyA)
    expect(mgr.getReadyCacheName(keyA)).toBe('')

    // Failures enter a 15-minute cooldown instead of failing requests
    const failingClient = {
      caches: {
        create: async () => {
          throw new Error('UNIMPLEMENTED')
        },
      },
    }
    const res = await mgr.warmInBackground({
      client: failingClient,
      key: keyB,
      model: 'gemini-4-hydrogen',
      systemInstruction: 'Rules v2',
      tools: [{ functionDeclarations: [{ name: 'create_order' }] }],
    })
    expect(res).toBe('')
    expect(
      mgr.warmInBackground({
        client: fakeClient,
        key: keyB,
        model: 'gemini-4-hydrogen',
        systemInstruction: 'Rules v2',
        tools: [{ functionDeclarations: [{ name: 'create_order' }] }],
      }),
    ).toBeNull()
  })
})
