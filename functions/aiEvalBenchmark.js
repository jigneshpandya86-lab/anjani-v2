const {
  DOMAIN_TOOL_MAP,
  CLIENT_CONTEXT_DOMAINS,
  selectScopedDeclarations,
  classifyIntentMicroRouter,
  executeFastReadDomain,
  normalizeDeliveryTime,
  buildBoundedRuntimeContext,
} = require('./aiRouter')
const { READ_AGENT_TOOL_DECLARATIONS, executeQueryRecords } = require('./aiReadTools')
const {
  CANONICAL_SKUS_FALLBACK,
  getCachedSkillInstructions,
  getCoreSkillRules,
  getTextAgentSkillRules,
  getVisionSkillRules,
  formatSkuSlangForPrompt,
  buildStaticSystemInstruction,
} = require('./aiSkillPrompt')

const GOLDEN_EVAL_PROMPTS = [
  {
    id: 'fast_read_ledger',
    prompt: 'Last 5 transactions for Party Alpha',
    expectedDomain: 'READ_LEDGER',
    expectedDirectCard: true,
    mockRoute: {
      domain: 'READ_LEDGER',
      entity: 'Party Alpha',
      directCard: true,
      readPlan: { intent: 'transactions', limit: 5, dateRange: 'all' },
    },
    expectedResultType: 'records_view',
  },
  {
    id: 'fast_read_stock',
    prompt: 'Check stock',
    expectedDomain: 'READ_STOCK',
    expectedDirectCard: true,
    mockRoute: {
      domain: 'READ_STOCK',
      entity: '',
      directCard: true,
      readPlan: { intent: 'stock', movementType: '', limit: 0 },
    },
    expectedResultType: 'stock_query',
  },
  {
    id: 'fast_read_sms_schedules',
    prompt: 'Show active SMS schedules and last run',
    expectedDomain: 'READ_ANALYTICS',
    expectedDirectCard: true,
    mockRoute: {
      domain: 'READ_ANALYTICS',
      entity: '',
      directCard: true,
      readPlan: { intent: 'sms_schedules' },
    },
    expectedResultType: 'records_view',
  },
  {
    id: 'fast_read_expense_categories',
    prompt: 'Show expense categories',
    expectedDomain: 'READ_EXPENSES',
    expectedDirectCard: true,
    mockRoute: {
      domain: 'READ_EXPENSES',
      entity: '',
      directCard: true,
      readPlan: { intent: 'expense_categories' },
    },
    expectedResultType: 'records_view',
  },
  {
    id: 'order_explicit_time_venue',
    prompt: 'Customer Beta 80 Box 8 PM Grand Hall',
    expectedDomain: 'WRITE_ORDER',
    expectedDirectCard: false,
    expectedTools: ['create_order'],
    includeSkuContext: true,
    mockRoute: { domain: 'WRITE_ORDER', entity: 'Customer Beta', directCard: false, readPlan: {} },
    timeInput: '8 PM',
    expectedNormalizedTime: '8 PM',
  },
  {
    id: 'order_unspecified_time',
    prompt: 'Customer Beta 20 box',
    expectedDomain: 'WRITE_ORDER',
    expectedDirectCard: false,
    expectedTools: ['create_order'],
    includeSkuContext: true,
    mockRoute: { domain: 'WRITE_ORDER', entity: 'Customer Beta', directCard: false, readPlan: {} },
    timeInput: '',
    expectedNormalizedTime: '11 AM',
  },
  {
    id: 'order_immediate_time',
    prompt: 'Customer Beta 20 box abhi',
    expectedDomain: 'WRITE_ORDER',
    expectedDirectCard: false,
    expectedTools: ['create_order'],
    includeSkuContext: true,
    mockRoute: { domain: 'WRITE_ORDER', entity: 'Customer Beta', directCard: false, readPlan: {} },
    timeInput: 'abhi',
    expectedNormalizedTime: '2:15 PM',
  },
  {
    id: 'order_multi_sku_9',
    prompt: 'Customer Gamma 10 Bisleri 1 Liter and 5 Rushi 500ml',
    expectedDomain: 'WRITE_ORDER',
    expectedDirectCard: false,
    expectedTools: ['create_order'],
    includeSkuContext: true,
    mockRoute: { domain: 'WRITE_ORDER', entity: 'Customer Gamma', directCard: false, readPlan: {} },
  },
  {
    id: 'draft_edit_update_draft',
    prompt: 'Make it 40 box and 4 PM',
    expectedDomain: 'WRITE_ORDER',
    expectedDirectCard: false,
    expectedTools: ['update_draft'],
    includeSkuContext: true,
    conversationHistory: [
      { sender: 'user', text: 'Customer Beta 20 box' },
      { sender: 'assistant', text: 'Drafted order for Customer Beta: 20 Box Anjani 200ml' },
    ],
    mockRoute: { domain: 'WRITE_ORDER', entity: '', directCard: false, readPlan: {} },
  },
  {
    id: 'draft_confirm_edit_order',
    prompt: 'Confirm order now',
    expectedDomain: 'WRITE_ORDER',
    expectedDirectCard: false,
    expectedTools: ['edit_order'],
    includeSkuContext: true,
    conversationHistory: [
      { sender: 'user', text: 'Customer Beta 20 box' },
      { sender: 'assistant', text: 'Drafted order for Customer Beta: 20 Box Anjani 200ml' },
    ],
    mockRoute: { domain: 'WRITE_ORDER', entity: '', directCard: false, readPlan: {} },
  },
  {
    id: 'payment_gujlish',
    prompt: 'Party Alpha na 5000 avya che cash',
    expectedDomain: 'WRITE_PAYMENT',
    expectedDirectCard: false,
    expectedTools: ['receive_payment'],
    includeSkuContext: false,
    mockRoute: { domain: 'WRITE_PAYMENT', entity: 'Party Alpha', directCard: false, readPlan: {} },
  },
  {
    id: 'staff_advance',
    prompt: '5000 Driver A salary advance',
    expectedDomain: 'WRITE_EXPENSE',
    expectedDirectCard: false,
    expectedTools: ['record_staff_advance'],
    includeSkuContext: false,
    mockRoute: { domain: 'WRITE_EXPENSE', entity: 'Driver A', directCard: false, readPlan: {} },
  },
  {
    id: 'compound_multi_domain',
    prompt: 'Customer Beta delivered 20 box, collected 2600 cash, 300 petrol expense',
    expectedDomain: 'COMPOUND',
    expectedDirectCard: false,
    expectedTools: ['mark_orders_delivered', 'receive_payment', 'record_expense'],
    includeSkuContext: false,
    mockRoute: { domain: 'COMPOUND', entity: 'Customer Beta', directCard: false, readPlan: {} },
  },
  {
    id: 'capability_boundary_chat',
    prompt: 'Export Tally XML automatically every night',
    expectedDomain: 'CHAT',
    expectedDirectCard: false,
    expectedTools: [],
    includeSkuContext: false,
    mockRoute: { domain: 'CHAT', entity: '', directCard: false, readPlan: {} },
  },
]

function estimateTokens(text = '') {
  return Math.ceil(String(text || '').length / 4)
}

function auditPromptTokenBudget({
  rawSkillText,
  resolvedSkus = CANONICAL_SKUS_FALLBACK,
  clientsBlock = '',
  memoriesBlock = '',
  tasksBlock = '',
} = {}) {
  const skill = rawSkillText !== undefined ? String(rawSkillText) : getCachedSkillInstructions()
  const coreRules = getCoreSkillRules(skill)
  const textAgentRules = getTextAgentSkillRules(skill)
  const visionRules = getVisionSkillRules(skill)
  const skuSlang = formatSkuSlangForPrompt(resolvedSkus)

  const staticForOrder = buildStaticSystemInstruction(skill)
  const staticForChat = buildStaticSystemInstruction(skill)
  const staticForExpense = buildStaticSystemInstruction(skill)

  const sampleClients =
    clientsBlock ||
    `\n\n## KNOWN EXISTING CUSTOMERS:\n${Array.from({ length: 12 }, (_, i) => `• "Sample Client ${i + 1} [Alias | 130 | 98000000${String(i).padStart(2, '0')}]"`).join(', ')}`

  const opsHeader = `\n- Active Staff Directory: Driver A [9800000010], Driver B [9800000011]\n- Active Custody & Cash Accounts: "counter": Counter Cash; "bank": Bank / UPI`
  const boundedContext = buildBoundedRuntimeContext({
    baseHeader: `[RUNTIME CONTEXT]\n- Current Date: 2026-12-12 (Today), Current Time: 2:15 PM (IST). Tomorrow: 2026-12-13. Day after: 2026-12-14.${opsHeader}`,
    recentImagesBlock: '\n- Recent User-Uploaded Images in This Chat: None',
    memoriesBlock: memoriesBlock || '\n\n## PERMANENT BUSINESS MEMORIES:\n1. Sample rule',
    clientsBlock: sampleClients,
    tasksBlock: tasksBlock || '',
    maxChars: 4200,
  })

  const canonicalLabels = (Array.isArray(resolvedSkus) && resolvedSkus.length > 0 ? resolvedSkus : CANONICAL_SKUS_FALLBACK)
    .map((s) => String(s?.label || s?.name || '').trim())
    .filter(Boolean)

  const missingSkus = canonicalLabels.filter((lbl) => !skuSlang.includes(lbl))
  const coreLeakedTokens = ['update_draft', 'edit_order', '---NEXT---', 'inspect_prior_image', 'submit_ai_feedback'].filter(
    (tok) => coreRules.includes(tok),
  )
  const clientsPreservedInBoundedContext = clientsBlock
    ? boundedContext.includes(String(clientsBlock).trim().split('\n').pop().trim().slice(0, 24))
    : (boundedContext.includes('KNOWN EXISTING CUSTOMERS') && boundedContext.includes('Sample Client 12'))

  return {
    skillBytes: Buffer.byteLength(skill, 'utf8'),
    skillTokens: estimateTokens(skill),
    coreRulesBytes: Buffer.byteLength(coreRules, 'utf8'),
    coreRulesTokens: estimateTokens(coreRules),
    coreHasNoToolOrUiLeak: coreLeakedTokens.length === 0,
    coreLeakedTokens,
    textAgentBytes: Buffer.byteLength(textAgentRules, 'utf8'),
    textAgentTokens: estimateTokens(textAgentRules),
    textExcludesVisionSection: !textAgentRules.includes('\n## 4.'),
    visionRulesBytes: Buffer.byteLength(visionRules, 'utf8'),
    visionRulesTokens: estimateTokens(visionRules),
    visionExcludesAgentAndTools: !visionRules.includes('\n## 2.') && !visionRules.includes('\n## 3.'),
    skuSlangBytes: Buffer.byteLength(skuSlang, 'utf8'),
    skuSlangTokens: estimateTokens(skuSlang),
    skuSlangCoversAll9Skus: canonicalLabels.length === 9 && missingSkus.length === 0,
    missingSkus,
    staticSystemInstructionStable: staticForOrder === staticForChat && staticForChat === staticForExpense,
    staticSystemInstructionBytes: Buffer.byteLength(staticForOrder, 'utf8'),
    staticSystemInstructionTokens: estimateTokens(staticForOrder),
    boundedContextChars: boundedContext.length,
    boundedContextWithinLimit: boundedContext.length <= 4200,
    clientsPreservedInBoundedContext,
  }
}

function summarizeAiUsageTelemetry(docs = []) {
  const validDocs = (Array.isArray(docs) ? docs : [])
    .filter((d) => d && typeof d === 'object')
    .map((d) => ({
      date: String(d.date || d.id?.replace(/^aiUsage_/, '') || 'unknown'),
      requests: Number(d.requests || 0),
      promptTokens: Number(d.promptTokens || 0),
      outputTokens: Number(d.outputTokens || 0),
      cachedTokens: Number(d.cachedTokens || 0),
      totalTokens: Number(d.totalTokens || 0),
      models: d.models && typeof d.models === 'object' ? d.models : {},
    }))
    .sort((a, b) => a.date.localeCompare(b.date))

  const totals = {
    days: validDocs.length,
    totalRequests: 0,
    promptTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    models: {},
    daily: validDocs,
  }

  for (const d of validDocs) {
    totals.totalRequests += d.requests
    totals.promptTokens += d.promptTokens
    totals.outputTokens += d.outputTokens
    totals.cachedTokens += d.cachedTokens
    totals.totalTokens += d.totalTokens
    for (const [mKey, mStats] of Object.entries(d.models)) {
      if (!mStats || typeof mStats !== 'object') continue
      if (!totals.models[mKey]) {
        totals.models[mKey] = { requests: 0, promptTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0 }
      }
      totals.models[mKey].requests += Number(mStats.requests || 0)
      totals.models[mKey].promptTokens += Number(mStats.promptTokens || 0)
      totals.models[mKey].outputTokens += Number(mStats.outputTokens || 0)
      totals.models[mKey].cachedTokens += Number(mStats.cachedTokens || 0)
      totals.models[mKey].totalTokens += Number(mStats.totalTokens || 0)
    }
  }

  const reqs = totals.totalRequests
  totals.cacheHitRatePct =
    totals.promptTokens > 0 ? Number(((totals.cachedTokens / totals.promptTokens) * 100).toFixed(2)) : 0
  totals.avgPromptTokens = reqs > 0 ? Math.round(totals.promptTokens / reqs) : 0
  totals.avgOutputTokens = reqs > 0 ? Math.round(totals.outputTokens / reqs) : 0
  totals.avgTotalTokens = reqs > 0 ? Math.round(totals.totalTokens / reqs) : 0

  for (const mStats of Object.values(totals.models)) {
    mStats.cacheHitRatePct =
      mStats.promptTokens > 0 ? Number(((mStats.cachedTokens / mStats.promptTokens) * 100).toFixed(2)) : 0
  }

  return totals
}

function makeDefaultOfflineDb() {
  const collections = {
    customers: [
      { id: 'c-alpha', name: 'Party Alpha', displayName: 'Party Alpha', mobile: '9800000001', outstanding: 2500, active: true },
      { id: 'c-beta', name: 'Customer Beta', displayName: 'Customer Beta', mobile: '9800000002', outstanding: 0, active: true },
    ],
    payments: [
      { id: 'p-1', clientId: 'c-alpha', type: 'invoice', amount: 2500, date: '2026-12-10', narration: 'Order #101' },
    ],
    config: [
      { id: 'defaulterReminder', enabled: true, hour: 16, minute: 0, days: [5], lastRunDate: '2026-12-11', lastRunSentCount: 2 },
      { id: 'expenseCategories', categories: ['Salary', 'Fuel / Transport', 'Maintenance', 'Miscellaneous'] },
    ],
    intelligence_reports: [
      {
        id: 'rep-2026-12',
        timestamp: { _seconds: 1797070000 },
        sales: { month: { revenue: 125000, count: 80 } },
        topSkus: [{ sku: 'Anjani 200ml', qty: 500 }],
        customerSegments: [{ name: 'Party Alpha', segment: 'Champion', monetary: 45000, frequency: 12, recency: 2 }],
      },
    ],
  }
  const makeSnap = (docs) => ({
    size: docs.length,
    empty: docs.length === 0,
    forEach: (cb) => docs.forEach((d) => cb({ id: d.id, data: () => d })),
  })
  return {
    collection: (name) => {
      const docs = collections[name] || []
      return {
        doc: (docId) => ({
          get: async () => {
            const hit = docs.find((d) => d.id === docId)
            return { exists: Boolean(hit), id: docId, data: () => hit }
          },
        }),
        limit: () => ({ get: async () => makeSnap(docs) }),
        where: (field, _op, val) => ({
          get: async () => makeSnap(docs.filter((d) => d[field] === val)),
          limit: () => ({ get: async () => makeSnap(docs.filter((d) => d[field] === val)) }),
        }),
      }
    },
  }
}

async function evaluateOfflineGoldenSuite({ db = makeDefaultOfflineDb(), istToday = '2026-12-12', fallbackNow = '2:15 PM' } = {}) {
  const allMockTools = [
    ...READ_AGENT_TOOL_DECLARATIONS,
    ...Array.from(
      new Set(Object.values(DOMAIN_TOOL_MAP).flat()),
    )
      .filter((name) => !READ_AGENT_TOOL_DECLARATIONS.some((d) => d.name === name))
      .map((name) => ({ name, parameters: { type: 'OBJECT', properties: {} } })),
  ]

  const budgetAudit = auditPromptTokenBudget()
  const cases = []

  for (const item of GOLDEN_EVAL_PROMPTS) {
    let ok = true
    const notes = []

    const route = await classifyIntentMicroRouter({
      generateWithGemini: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify(item.mockRoute) }] } }],
        usageMetadata: { promptTokenCount: 220, candidatesTokenCount: 35, totalTokenCount: 255 },
      }),
      modelName: 'gemini-4-hydrogen',
      rawText: item.prompt,
      safeHistory: [],
      istToday,
      parseStructuredJson: JSON.parse,
    })

    if (route.domain !== item.expectedDomain) {
      ok = false
      notes.push(`domain mismatch: got ${route.domain}, expected ${item.expectedDomain}`)
    }
    if (Boolean(route.directCard) !== Boolean(item.expectedDirectCard)) {
      ok = false
      notes.push(`directCard mismatch: got ${route.directCard}, expected ${item.expectedDirectCard}`)
    }

    if (item.expectedDirectCard) {
      const fastRes = await executeFastReadDomain({
        route,
        db,
        staffDirectory: [{ id: 'driver_a', name: 'Driver A' }],
        istToday,
        modelName: 'gemini-4-hydrogen',
      })
      if (!fastRes || fastRes.type !== item.expectedResultType) {
        ok = false
        notes.push(`fast_read type mismatch: got ${fastRes?.type}, expected ${item.expectedResultType}`)
      }
    } else {
      const scoped = selectScopedDeclarations(allMockTools, route.domain)
      const scopedNames = scoped.map((t) => t.name)
      if (item.expectedTools.length === 0 && scopedNames.length !== 0) {
        ok = false
        notes.push(`expected 0 tools for ${route.domain}, got ${scopedNames.length}`)
      }
      for (const reqTool of item.expectedTools) {
        if (!scopedNames.includes(reqTool)) {
          ok = false
          notes.push(`missing expected tool "${reqTool}" in ${route.domain}`)
        }
      }
      if (item.timeInput !== undefined) {
        const norm = normalizeDeliveryTime(item.timeInput, fallbackNow)
        if (norm !== item.expectedNormalizedTime) {
          ok = false
          notes.push(`deliveryTime mismatch: got "${norm}", expected "${item.expectedNormalizedTime}"`)
        }
      }
      if (item.expectedDomain === 'WRITE_ORDER') {
        const needsClients = CLIENT_CONTEXT_DOMAINS.has(route.domain)
        if (!needsClients) {
          ok = false
          notes.push('WRITE_ORDER missing from CLIENT_CONTEXT_DOMAINS')
        }
      }
    }

    cases.push({ id: item.id, prompt: item.prompt, domain: route.domain, passed: ok, notes })
  }

  // Stage 2 query_records parity check for sms_schedules, expense_categories, intelligence_reports
  const schedRec = await executeQueryRecords({ db, args: { collection: 'sms_schedules' } })
  const catRec = await executeQueryRecords({ db, args: { collection: 'expense_categories' } })
  const intelRec = await executeQueryRecords({ db, args: { collection: 'intelligence_reports' } })
  cases.push({
    id: 'stage2_query_records_sms_schedules',
    prompt: 'Stage 2 query_records(sms_schedules)',
    domain: 'READ_ANALYTICS',
    passed: Array.isArray(schedRec.records) && schedRec.records.length > 0 && !schedRec.error,
    notes: schedRec.error ? [schedRec.error] : [],
  })
  cases.push({
    id: 'stage2_query_records_expense_categories',
    prompt: 'Stage 2 query_records(expense_categories)',
    domain: 'READ_EXPENSES',
    passed: Array.isArray(catRec.records) && catRec.records.length === 4 && !catRec.error,
    notes: catRec.error ? [catRec.error] : [],
  })
  cases.push({
    id: 'stage2_query_records_intelligence_reports',
    prompt: 'Stage 2 query_records(intelligence_reports)',
    domain: 'READ_ANALYTICS',
    passed: Array.isArray(intelRec.records) && intelRec.records.length === 1 && Boolean(intelRec.records[0].date) && !intelRec.error,
    notes: intelRec.error ? [intelRec.error] : [],
  })

  const passed = cases.filter((c) => c.passed).length
  const total = cases.length
  return {
    passed,
    failed: total - passed,
    total,
    passRatePct: total > 0 ? Number(((passed / total) * 100).toFixed(1)) : 0,
    budgetAudit,
    cases,
  }
}

function formatTelemetryReport(summary) {
  const lines = [
    '=== Anjani AI Usage & Cached-Token Telemetry ===',
    `Days: ${summary.days} | Requests: ${summary.totalRequests}`,
    `Prompt Tokens: ${summary.promptTokens.toLocaleString('en-IN')} (avg ${summary.avgPromptTokens}/req)`,
    `Cached Tokens: ${summary.cachedTokens.toLocaleString('en-IN')} (${summary.cacheHitRatePct}% cache hit rate)`,
    `Output Tokens: ${summary.outputTokens.toLocaleString('en-IN')} (avg ${summary.avgOutputTokens}/req)`,
    `Total Tokens:  ${summary.totalTokens.toLocaleString('en-IN')} (avg ${summary.avgTotalTokens}/req)`,
  ]
  const modelEntries = Object.entries(summary.models || {})
  if (modelEntries.length > 0) {
    lines.push('--- By Model ---')
    for (const [m, st] of modelEntries) {
      lines.push(
        `  ${m}: ${st.requests} reqs | prompt ${st.promptTokens} | cached ${st.cachedTokens} (${st.cacheHitRatePct}%) | out ${st.outputTokens}`,
      )
    }
  }
  return lines.join('\n')
}

function formatEvalReport(evalResult) {
  const b = evalResult.budgetAudit || {}
  const lines = [
    '=== Anjani AI Golden Eval & Prompt Budget ===',
    `Cases: ${evalResult.passed}/${evalResult.total} passed (${evalResult.passRatePct}%)`,
    `SKILL.md: ${b.skillBytes} bytes (~${b.skillTokens} tok)`,
    `Core Rules (JSON extractors): ${b.coreRulesBytes} bytes (~${b.coreRulesTokens} tok) | Zero tool/UI leak: ${b.coreHasNoToolOrUiLeak}`,
    `Text Agent Rules (Stage 2):   ${b.textAgentBytes} bytes (~${b.textAgentTokens} tok) | Static across domains: ${b.staticSystemInstructionStable}`,
    `Vision Rules (Multimodal):    ${b.visionRulesBytes} bytes (~${b.visionRulesTokens} tok) | Excludes tool/UI: ${b.visionExcludesAgentAndTools}`,
    `SKU Slang (9 Canonical SKUs): ${b.skuSlangBytes} bytes (~${b.skuSlangTokens} tok) | All 9 covered: ${b.skuSlangCoversAll9Skus}`,
    `Bounded Turn Context: ${b.boundedContextChars}/4200 chars | Clients preserved: ${b.clientsPreservedInBoundedContext}`,
  ]
  for (const c of evalResult.cases || []) {
    lines.push(`  [${c.passed ? 'PASS' : 'FAIL'}] ${c.id} (${c.domain})${c.notes?.length ? ` -> ${c.notes.join('; ')}` : ''}`)
  }
  return lines.join('\n')
}

module.exports = {
  GOLDEN_EVAL_PROMPTS,
  estimateTokens,
  auditPromptTokenBudget,
  summarizeAiUsageTelemetry,
  evaluateOfflineGoldenSuite,
  formatTelemetryReport,
  formatEvalReport,
}
