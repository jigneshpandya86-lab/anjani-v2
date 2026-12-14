/**
 * Shared AI routing and prompt utilities.
 *
 * Production askAnjaniAi uses Gemini 4 Hydrogen directly with the shared tool catalog;
 * it does not call the legacy micro-router or domain-to-tool map in this module.
 * Keep generic prompt normalization, endpoint, thinking, and context helpers here.
 */

const crypto = require('node:crypto')
const {
  executeSearchEntities,
  executeQueryRecords,
  executeBusinessReport,
  toIstYmd,
} = require('./aiReadTools')

const DOMAIN_TOOL_MAP = {
  READ_LEDGER: ['query_transactions', 'query_dues', 'generate_statement', 'search_entities', 'query_records', 'present_records_view'],
  READ_ORDERS: ['query_orders', 'query_dues', 'search_entities', 'query_records', 'present_records_view'],
  READ_STOCK: ['query_stock', 'query_records', 'present_records_view'],
  READ_EXPENSES: ['query_expenses', 'query_records', 'present_records_view'],
  READ_ACCOUNTS: ['query_accounts', 'generate_statement', 'query_records', 'present_records_view'],
  READ_ANALYTICS: ['query_records', 'present_records_view'],
  READ_CLIENTS: ['query_clients', 'search_entities'],
  READ_STAFF: ['query_tasks', 'query_staff_balance', 'manage_staff', 'generate_statement', 'search_entities', 'query_records', 'present_records_view'],
  READ_LEADS: ['query_leads', 'search_entities'],
  READ_CELEBRATIONS: ['query_celebrations'],
  UI_NAV: ['navigate_ui'],
  WRITE_ORDER: ['create_order', 'edit_order', 'update_draft', 'mark_orders_delivered', 'create_client_and_order', 'location_update', 'generate_invoice', 'send_roster', 'search_entities'],
  WRITE_PAYMENT: ['receive_payment', 'edit_payment', 'cancel_payment', 'update_draft', 'update_price', 'query_dues', 'search_entities'],
  WRITE_EXPENSE: ['record_expense', 'edit_expense', 'cancel_expense', 'update_draft', 'record_staff_advance', 'edit_staff_advance', 'cancel_staff_advance', 'settle_staff_salary', 'search_entities'],
  WRITE_TRANSFER: ['record_transfer', 'edit_transfer', 'cancel_transfer', 'update_draft', 'query_accounts'],
  WRITE_STOCK: ['add_stock', 'record_stock_damage', 'cancel_stock_entry', 'record_vendor_bill', 'query_stock'],
  WRITE_CLIENT: ['create_client', 'edit_client', 'update_draft', 'create_client_and_order', 'update_price', 'search_entities'],
  WRITE_STAFF: ['staff_reminder', 'update_staff_task', 'manage_staff', 'update_draft', 'record_staff_advance', 'edit_staff_advance', 'cancel_staff_advance', 'settle_staff_salary', 'generate_statement', 'send_roster'],
  WRITE_LEAD: ['create_lead', 'update_lead', 'convert_lead', 'discover_leads', 'query_leads'],
  WRITE_CELEBRATION: ['add_celebration', 'update_celebration', 'send_celebration_wish', 'query_celebrations'],
  COMPOUND: [
    'create_order',
    'edit_order',
    'mark_orders_delivered',
    'create_client',
    'create_client_and_order',
    'receive_payment',
    'record_expense',
    'record_transfer',
    'search_entities',
    'query_orders',
    'query_dues',
  ],
  MESSAGE: ['send_client_message', 'staff_reminder', 'send_roster', 'generate_invoice', 'generate_statement', 'send_celebration_wish', 'search_entities'],
  FEEDBACK_MEMORY: ['submit_ai_feedback', 'manage_ai_memory'],
  PRIOR_IMAGE: ['inspect_prior_image'],
  CHAT: [],
}

function compactDescriptionText(text = '') {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
}

function compactToolDeclarations(declarations = []) {
  return declarations.map((decl) => ({
    ...decl,
    ...(decl.description ? { description: compactDescriptionText(decl.description) } : {}),
    parameters: {
      type: 'OBJECT',
      ...(decl.parameters || {}),
      properties: {
        ...(decl.parameters?.properties || {}),
        followUps: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: '2-3 short next actions',
        },
      },
    },
  }))
}

/**
 * Computes a deterministic cache key for static model + system instruction + tool schemas
 * so Vertex AI explicit context caching reuses pre-tokenized prefixes without hardwiring.
 */
function buildStaticCacheKey({ modelName = '', systemInstruction = '', tools = [] } = {}) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([String(modelName || ''), String(systemInstruction || ''), tools || []]))
    .digest('hex')
}

/**
 * Non-blocking in-memory manager for Vertex AI explicit Context Caching (`cachedContents`).
 * Turn 1 never waits for cache creation; subsequent warm turns reuse the cached prefix
 * and automatically fall back inline if a cache handle is missing or evicted.
 */
function createStaticContextCacheManager({ now = () => Date.now() } = {}) {
  const handles = new Map()
  const inFlight = new Map()
  let disabledUntilMs = 0

  const getReadyCacheName = (key) => {
    if (!key) return ''
    const entry = handles.get(key)
    if (!entry) return ''
    if (entry.expiresAtMs - now() <= 120_000) {
      handles.delete(key)
      return ''
    }
    return entry.name || ''
  }

  const invalidate = (key) => {
    if (key) handles.delete(key)
  }

  const warmInBackground = ({
    client,
    key,
    model,
    systemInstruction,
    tools,
    ttlSeconds = 3600,
    logger = null,
  } = {}) => {
    if (
      !key ||
      !client?.caches?.create ||
      !model ||
      !systemInstruction ||
      !Array.isArray(tools) ||
      tools.length === 0
    ) {
      return null
    }
    if (getReadyCacheName(key) || inFlight.has(key) || disabledUntilMs > now()) {
      return null
    }

    const promise = Promise.resolve()
      .then(() =>
        client.caches.create({
          model,
          config: {
            systemInstruction,
            tools,
            ttl: `${ttlSeconds}s`,
            displayName: `anjani-${key.slice(0, 12)}`,
          },
        }),
      )
      .then((created) => {
        if (created?.name) {
          const parsedExpire = created.expireTime ? Date.parse(created.expireTime) : NaN
          const expiresAtMs = Number.isFinite(parsedExpire)
            ? parsedExpire
            : now() + ttlSeconds * 1000
          handles.set(key, { key, name: created.name, expiresAtMs })
          logger?.info?.('Anjani AI static context cache warmed', {
            model,
            cacheKeyPrefix: key.slice(0, 12),
          })
        }
        return created?.name || ''
      })
      .catch((err) => {
        disabledUntilMs = now() + 15 * 60 * 1000
        logger?.warn?.('Anjani AI explicit context cache unavailable; falling back inline', {
          model,
          error: err?.message || String(err),
        })
        return ''
      })
      .finally(() => {
        inFlight.delete(key)
      })

    inFlight.set(key, promise)
    return promise
  }

  return {
    getReadyCacheName,
    warmInBackground,
    invalidate,
    _handles: handles,
  }
}

function selectScopedDeclarations(allDeclarations = [], domain = '') {
  const allowed = DOMAIN_TOOL_MAP[domain]
  if (!Array.isArray(allowed)) return allDeclarations
  if (allowed.length === 0) return []
  const allowedSet = new Set(allowed)
  const filtered = allDeclarations.filter((d) => allowedSet.has(d.name))
  return filtered.length > 0 ? filtered : allDeclarations
}

function filterRelevantClientNames(clientNames = [], entity = '', rawText = '', maxCount = 15) {
  if (!Array.isArray(clientNames) || clientNames.length === 0) return []
  const searchSource = `${entity || ''} ${rawText || ''}`.toLowerCase()
  const mobileMatches = []
  const mobRx = /(?:\+?91[\s.-]*)?([6-9](?:[\s.-]*\d){9})(?!\d)/g
  let mm
  while ((mm = mobRx.exec(searchSource)) !== null) {
    const digits = mm[1].replace(/\D/g, '')
    if (digits.length === 10) mobileMatches.push(digits)
  }
  const tokens = Array.from(
    new Set([
      ...mobileMatches,
      ...searchSource
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3),
    ]),
  )

  if (tokens.length === 0) {
    return clientNames.slice(0, maxCount)
  }

  const scored = clientNames.map((name) => {
    const nLower = String(name || '').toLowerCase()
    let score = 0
    if (entity && nLower.includes(entity.toLowerCase())) score += 10
    for (const t of tokens) {
      if (nLower.includes(t)) score += 3
    }
    return { name, score }
  })

  const matched = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.name)

  return (matched.length > 0 ? matched : clientNames).slice(0, maxCount)
}

function resolveDateRangeWindow(dateRange, istToday) {
  const today = istToday || toIstYmd(new Date())
  const baseMs = Date.parse(`${today}T00:00:00Z`)
  if (!dateRange || dateRange === 'all') return { dateFrom: '', dateTo: '' }
  if (dateRange === 'today') return { dateFrom: today, dateTo: today }
  if (dateRange === 'tomorrow') {
    const tm = new Date(baseMs + 86400000).toISOString().slice(0, 10)
    return { dateFrom: tm, dateTo: tm }
  }
  if (dateRange === 'yesterday') {
    const yd = new Date(baseMs - 86400000).toISOString().slice(0, 10)
    return { dateFrom: yd, dateTo: yd }
  }
  if (dateRange === 'this-month') {
    return { dateFrom: `${today.slice(0, 7)}-01`, dateTo: today }
  }
  if (dateRange === 'last-month') {
    const [y, m] = today.split('-').map(Number)
    const prevStart = new Date(Date.UTC(y, m - 2, 1))
    const prevEnd = new Date(Date.UTC(y, m - 1, 0))
    return { dateFrom: prevStart.toISOString().slice(0, 10), dateTo: prevEnd.toISOString().slice(0, 10) }
  }
  return { dateFrom: '', dateTo: '' }
}

function extractUsageStats(res) {
  const u = res?.usageMetadata || {}
  const promptTokens = Number(u.promptTokenCount || 0)
  const outputTokens = Number(u.candidatesTokenCount || 0)
  const cachedTokens = Number(u.cachedContentTokenCount || 0)
  const totalTokens = Number(u.totalTokenCount || promptTokens + outputTokens)
  return { promptTokens, outputTokens, cachedTokens, totalTokens }
}

function mergeUsageStats(a = {}, b = {}) {
  return {
    promptTokens: (a.promptTokens || 0) + (b.promptTokens || 0),
    outputTokens: (a.outputTokens || 0) + (b.outputTokens || 0),
    cachedTokens: (a.cachedTokens || 0) + (b.cachedTokens || 0),
    totalTokens: (a.totalTokens || 0) + (b.totalTokens || 0),
  }
}

async function classifyIntentMicroRouter({
  generateWithGemini,
  modelName,
  rawText,
  safeHistory = [],
  istToday,
  hasRecentImages = false,
  parseStructuredJson,
}) {
  const lastTurnHint = safeHistory
    .slice(-2)
    .map((m) => `${m.role === 'user' ? 'U' : 'A'}: ${String(m.parts?.[0]?.text || '').slice(0, 120)}`)
    .join('\n')

  const routerPrompt = `Classify Anjani Water ERP query into strict JSON. Today=${istToday}${hasRecentImages ? ', HasPriorImage=true' : ''}.
Domains:
READ_LEDGER(customer transactions/payments history/dues/statement)
READ_ORDERS(view orders/deliveries/boxes, OR total sales queries like "Total sale today?", "Today's sales", "Total sales this month" -> set status:"all")
READ_STOCK(inventory/stock logs)
READ_EXPENSES(expense logs/totals)
READ_ACCOUNTS(cash/bank/driver custody balances)
READ_ANALYTICS(ONLY explicit profit/loss P&L/margin/net surplus queries, Intelligence Hub segments, recurring expenses, active SMS schedules & last run, expense categories list — NEVER use pnl for "Total sale today?")
READ_CLIENTS(list/search customers)
READ_STAFF(staff tasks, salary advances taken/pending, salary slips, settlements, directory)
READ_LEADS(B2B leads)
READ_CELEBRATIONS(birthdays/anniversaries)
UI_NAV(open any UI tab or modal like Settings, Intelligence Hub, Customer/Accounts Ledger modal, Stock Report modal, New Order/Client/Payment/Expense modal)
WRITE_ORDER(new/edit/deliver/cancel order, any customer/website/WhatsApp order request or inquiry with customer + qty/date/SKU even if asking to confirm price/stock/availability, update unconfirmed sales/order draft, invoice PDF, roster)
WRITE_PAYMENT(payment received, edit/cancel payment, update rate)
WRITE_EXPENSE(record/edit/cancel expense/recurring expense/fuel KM, salary advance/edit/settlement/undo)
WRITE_TRANSFER(cash handover/transfer or direct account balance adjustment)
WRITE_STOCK(add/damage/reverse stock, vendor bill)
WRITE_CLIENT(create/edit client)
WRITE_STAFF(assign/update staff task/reminder/profile, salary advance record/edit/cancel, settle/edit/delete salary, salary slip)
WRITE_LEAD(create/update/convert/discover/WhatsApp/SMS leads)
WRITE_CELEBRATION(add/update/wish celebration)
COMPOUND(single message spanning 2+ actions across different domains, e.g. delivery marked + payment collected + fuel/expense, or multi-step voice wrap-up -> always set directCard:false)
MESSAGE(send WhatsApp/SMS to client)
FEEDBACK_MEMORY(add/check AI feedback or memory rule)
PRIOR_IMAGE(reclassify prior uploaded image)
CHAT(greeting/general/unsupported capability question)

Rules:
- Set "directCard":true ONLY for simple READ_LEDGER (transactions/payments list), simple READ_STOCK, simple READ_ACCOUNTS, simple READ_EXPENSES (single filter, NOT combined staff + category), simple READ_ANALYTICS (pnl/intelligence/segments/recurring_expenses/sms_schedules/expense_categories), or simple READ_ORDERS (date/client lookup, NOT complex multi-filter comparisons).
- For READ_STOCK: keep "movementType":"" and "limit":0 for balance checks (e.g. "Check stock"); set "movementType":"inward"|"outward"|"all" ONLY if user explicitly asks for movements/entries/history.
- Never guess or swap a customer/staff name; copy the entity phrase verbatim.
- For unpaid-box/bill breakdowns (e.g. "Related to outstanding?", "For how many boxes?", "How many boxes pending?"), ALWAYS use domain READ_LEDGER with directCard:false so full tool runs.
CHAT DIRECT RESPONSE: When domain is CHAT, answer the greeting/general question directly in chatReply, in the user's language, under 60 words. For unsupported capabilities, state "This is beyond my current AI capabilities" and suggest submitting feedback. For every other domain set chatReply to an empty string.
JSON: {"domain":string,"entity":string,"directCard":boolean,"chatReply":string,"readPlan":{"intent":"transactions"|"dues"|"orders"|"stock"|"expenses"|"accounts"|"pnl"|"intelligence"|"segments"|"recurring_expenses"|"sms_schedules"|"expense_categories","movementType":""|"inward"|"outward"|"all","limit":number,"status":"open"|"delivered"|"all","type":"invoice"|"payment"|"reversal"|"all","dateRange":"today"|"tomorrow"|"yesterday"|"this-month"|"last-month"|"all"}}
${lastTurnHint ? `Context:\n${lastTurnHint}\n` : ''}Query: ${String(rawText || '').slice(0, 400)}`

  const genConfig = normalizeGenerationConfigForModel(modelName, {
    maxOutputTokens: 450,
    temperature: 0,
    responseMimeType: 'application/json',
  })

  const res = await generateWithGemini({
    model: modelName,
    contents: [{ role: 'user', parts: [{ text: routerPrompt }] }],
    generationConfig: genConfig,
  })

  const usage = extractUsageStats(res)
  const rawJson = (res.candidates?.[0]?.content?.parts?.[0]?.text || res.text || '').trim()
  const parsed = parseStructuredJson(rawJson)
  return {
    domain: parsed?.domain && DOMAIN_TOOL_MAP[parsed.domain] ? parsed.domain : '',
    entity: String(parsed?.entity || '').trim(),
    directCard: Boolean(parsed?.directCard),
    chatReply: String(parsed?.chatReply || '').trim(),
    readPlan: parsed?.readPlan && typeof parsed.readPlan === 'object' ? parsed.readPlan : {},
    usage,
  }
}

async function executeFastReadDomain({
  route,
  db,
  staffDirectory = [],
  istToday,
  modelName,
}) {
  const { domain, entity, readPlan = {} } = route || {}
  if (!route?.directCard || !db) return null

  const limitCount = Math.min(25, Math.max(1, Number(readPlan.limit) || 5))
  const { dateFrom, dateTo } = resolveDateRangeWindow(readPlan.dateRange || 'all', istToday)

  if (domain === 'READ_LEDGER') {
    const intent = readPlan.intent || 'transactions'
    if (intent === 'dues') {
      return {
        type: 'dues_query',
        modelUsed: modelName,
        text: '',
        data: { clientName: entity || '', includeOrdersBreakdown: false },
      }
    }

    let matchedClient = null
    let altFollowUps = []
    if (entity) {
      const searchRes = await executeSearchEntities({
        db,
        args: { query: entity, entityTypes: ['client'], limit: 5 },
        staffDirectory,
      })
      if (!searchRes.matches || searchRes.matches.length === 0) {
        return {
          type: 'records_view',
          modelUsed: modelName,
          text: `📒 No customer found matching "${entity}".`,
          data: {
            title: `Transactions — ${entity}`,
            clientName: entity,
            metrics: [],
            rows: [],
          },
        }
      }
      matchedClient = searchRes.matches[0]
      if (searchRes.matches.length > 1) {
        altFollowUps = searchRes.matches.slice(1, 3).map(
          (alt) => `Last ${limitCount} txns ${alt.displayName || alt.name}`,
        )
      }
    }

    const qRes = await executeQueryRecords({
      db,
      args: {
        collection: 'payments',
        clientId: matchedClient?.id || '',
        type: readPlan.type || 'all',
        dateFrom,
        dateTo,
        sortOrder: 'desc',
        limit: limitCount,
      },
    })

    const clientLabel = matchedClient ? (matchedClient.displayName || matchedClient.name) : 'All Customers'
    const currentDue = matchedClient ? Number(matchedClient.outstanding || 0) : undefined
    const rows = (qRes.records || []).map((r) => {
      const isDebit = Number(r.delta || 0) > 0
      const badge =
        r.type === 'invoice'
          ? 'Billed'
          : r.type === 'reversal' || r.type === 'adjustment'
            ? 'Reversal'
            : (r.method && r.method !== 'SYSTEM' ? String(r.method).toUpperCase() : 'Paid')
      return {
        date: r.date || '-',
        badge,
        title: r.narration || (r.orderId ? `Order #${r.orderId}` : 'Transaction'),
        subtitle: matchedClient ? '' : (r.clientName || ''),
        amount: `${isDebit ? '+' : '-'}₹${Number(r.amount || 0).toLocaleString('en-IN')}`,
        tone: isDebit ? 'negative' : 'positive',
      }
    })

    const metrics = []
    if (qRes.summary?.totalDr > 0) {
      metrics.push({ label: 'Billed (+Dr)', value: `₹${Number(qRes.summary.totalDr).toLocaleString('en-IN')}`, tone: 'negative' })
    }
    if (qRes.summary?.totalCr > 0) {
      metrics.push({ label: 'Credited (-Cr)', value: `₹${Number(qRes.summary.totalCr).toLocaleString('en-IN')}`, tone: 'positive' })
    }

    return {
      type: 'records_view',
      modelUsed: modelName,
      text: '',
      data: {
        title: `Last ${rows.length} Transaction${rows.length === 1 ? '' : 's'} — ${clientLabel}`,
        subtitle: readPlan.dateRange && readPlan.dateRange !== 'all' ? readPlan.dateRange : 'All Time',
        clientId: matchedClient?.id || '',
        clientName: matchedClient ? clientLabel : '',
        clientMobile: matchedClient?.mobile || '',
        currentDue,
        metrics,
        rows,
      },
      followUps: altFollowUps.length > 0 ? altFollowUps : [`Check ${clientLabel} dues`, 'Generate statement PDF'],
    }
  }

  if (domain === 'READ_ORDERS') {
    const dr = readPlan.dateRange || (entity ? 'all' : 'today')
    let dateFilter = 'all'
    let targetDate = ''
    let startDate = ''
    let endDate = ''
    if (dr === 'today' || dr === 'tomorrow') {
      dateFilter = dr
      targetDate = resolveDateRangeWindow(dr, istToday).dateFrom
    } else if (dr !== 'all') {
      dateFilter = 'range'
      const win = resolveDateRangeWindow(dr, istToday)
      startDate = win.dateFrom
      endDate = win.dateTo
    }
    return {
      type: 'orders_query',
      modelUsed: modelName,
      text: '',
      data: {
        dateFilter,
        targetDate,
        startDate,
        endDate,
        clientName: entity || '',
        status: readPlan.status === 'delivered' ? 'completed' : (readPlan.status === 'all' ? 'all' : (readPlan.status || 'open')),
      },
      followUps: entity ? [`Check ${entity} dues`, 'Send dispatch roster'] : ['Send dispatch roster', 'Check stock'],
    }
  }

  if (domain === 'READ_STOCK') {
    const rawMove = String(readPlan.movementType || '').toLowerCase().trim()
    const moveType = ['inward', 'outward', 'all'].includes(rawMove) ? rawMove : ''
    const stockLimit = Number(readPlan.limit) > 0 ? limitCount : (moveType ? 5 : 0)
    return {
      type: 'stock_query',
      modelUsed: modelName,
      text: '',
      data: { sku: entity || 'all', movementType: moveType, limit: stockLimit },
      followUps: ['Add inward stock', 'View today orders'],
    }
  }

  if (domain === 'READ_ACCOUNTS') {
    return {
      type: 'accounts_query',
      modelUsed: modelName,
      text: '',
      data: { staffName: entity || '' },
      followUps: ['Record cash handover', 'Check today expenses'],
    }
  }

  if (domain === 'READ_EXPENSES') {
    if (readPlan.intent === 'expense_categories') {
      const report = await executeBusinessReport({ db, reportType: 'expense_categories' })
      return {
        type: 'records_view',
        modelUsed: modelName,
        text: '',
        data: { title: report.title, subtitle: report.subtitle, metrics: report.metrics || [], rows: report.rows || [] },
        followUps: ['Check today expenses', 'Record expense'],
      }
    }
    const rawRange = String(readPlan.dateRange || 'today').replace(/-/g, '_')
    const entityLower = String(entity || '').toLowerCase().trim()
    const matchedStaff = entityLower
      ? (staffDirectory || []).find((s) => {
          const idL = String(s.id || '').toLowerCase()
          const nameL = String(s.name || '').toLowerCase()
          return (idL && (idL === entityLower || entityLower.includes(idL))) ||
            (nameL && (nameL.includes(entityLower) || entityLower.includes(nameL)))
        })
      : null
    return {
      type: 'query_expenses',
      modelUsed: modelName,
      text: '',
      data: {
        dateFilter: rawRange === 'all' ? 'today' : rawRange,
        category: matchedStaff ? '' : (entity || ''),
        accountId: matchedStaff ? matchedStaff.id : '',
      },
      followUps: ['Check accounts balance', 'Record expense'],
    }
  }

  if (domain === 'READ_CLIENTS') {
    return {
      type: 'clients_list',
      modelUsed: modelName,
      text: '',
      data: {
        searchTerm: entity || '',
        status: 'active',
      },
      followUps: ['Check pending dues', 'View today orders'],
    }
  }

  if (domain === 'READ_ANALYTICS') {
    const reportType = ['intelligence', 'segments', 'recurring_expenses', 'sms_schedules', 'expense_categories', 'pnl'].includes(readPlan.intent)
      ? readPlan.intent
      : 'pnl'
    const dr = readPlan.dateRange || 'this-month'
    const win = resolveDateRangeWindow(dr, istToday)
    const report = await executeBusinessReport({
      db,
      reportType,
      dateFrom: win.dateFrom,
      dateTo: win.dateTo,
      periodLabel: dr === 'last-month' ? 'Last Month' : dr === 'today' ? 'Today' : dr === 'all' ? 'All Time' : 'This Month',
    })
    return {
      type: 'records_view',
      modelUsed: modelName,
      text: '',
      data: {
        title: report.title,
        subtitle: report.subtitle,
        metrics: report.metrics || [],
        rows: report.rows || [],
      },
      followUps: reportType === 'sms_schedules'
        ? ['Open Settings', 'Check today deliveries']
        : reportType === 'expense_categories'
          ? ['Check today expenses', 'Record expense']
          : reportType === 'pnl'
            ? ['Open Intelligence Hub', 'Check today expenses']
            : ['Show this month P&L', 'Open Intelligence Hub'],
    }
  }

  return null
}

const IMMEDIATE_DELIVERY_TIME_REGEX =
  /(?:\b(?:now|immediately|immediate|urgent|asap|right\s*now|abhi(?:\s*bhejna)?|turant|hamna)\b|અત્યારે|હમણાં)/i

function normalizeDeliveryTime(rawTime, fallbackNow = '11 AM') {
  if (!rawTime || typeof rawTime !== 'string' || !rawTime.trim() || rawTime.trim() === 'N/A') {
    return '11 AM'
  }
  const t = rawTime.trim()
  if (IMMEDIATE_DELIVERY_TIME_REGEX.test(t)) {
    return fallbackNow || '11 AM'
  }
  // Explicit 12-hour clock time (e.g. "8 PM", "evening 8 PM", "7:30 am", "4:00 PM – 5:00 PM") beats vague shift words
  const amPmMatches = t.match(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/gi)
  if (amPmMatches && amPmMatches.length > 0) {
    const target = amPmMatches.length === 1 ? amPmMatches[0] : t
    return target
      .replace(/\s+/g, ' ')
      .replace(/(\d+)\s*(am|pm)/gi, '$1 $2')
      .replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase())
  }
  // Exact 24-hour clock format (e.g. "20:00" -> "8 PM", "16:30" -> "4:30 PM", "09:00" -> "9 AM")
  const m24 = t.match(/^([01]?\d|2[0-3]):([0-5]\d)$/)
  if (m24) {
    const h24 = parseInt(m24[1], 10)
    const mins = m24[2]
    const suffix = h24 >= 12 ? 'PM' : 'AM'
    const h12 = h24 % 12 || 12
    return mins === '00' ? `${h12} ${suffix}` : `${h12}:${mins} ${suffix}`
  }
  if (/(?:\b(?:sanje|saanj|saanje|evening|shyam)\b|સાંજે|સાંજ)/i.test(t)) {
    return '4 PM'
  }
  if (/(?:\b(?:savare|sakal|morning)\b|સવારે|સવાર)/i.test(t)) {
    return '9 AM'
  }
  if (/(?:\b(?:bapore|dupahar|afternoon)\b|બપોરે|બપોર)/i.test(t)) {
    return '1 PM'
  }
  return t
}

function normalizeOrderCreateArgs(rawArgs = {}, { fallbackNow = '11 AM' } = {}) {
  const args = { ...(rawArgs || {}) }
  const rawTimeVal = args.deliveryTime || args.time || ''
  const canonicalTime = normalizeDeliveryTime(rawTimeVal, fallbackNow)
  args.deliveryTime = canonicalTime
  args.time = canonicalTime
  return args
}

const CLIENT_CONTEXT_DOMAINS = new Set([
  'READ_LEDGER',
  'READ_ORDERS',
  'READ_CLIENTS',
  'READ_LEADS',
  'READ_CELEBRATIONS',
  'WRITE_ORDER',
  'WRITE_PAYMENT',
  'WRITE_CLIENT',
  'WRITE_LEAD',
  'WRITE_CELEBRATION',
  'COMPOUND',
  'MESSAGE',
])

function resolveGeminiEndpointLocation(model = '') {
  return /gemini-4/i.test(String(model || '')) || /gemini-3\.(?:6|8)-flash/i.test(String(model || ''))
    ? 'global'
    : 'asia-south1'
}

function resolveRouterModelName({ configuredModel = '', fallbackModelName = '', primaryModelName = '' } = {}) {
  return [configuredModel, fallbackModelName, primaryModelName]
    .map((name) => String(name || '').trim())
    .find(Boolean) || ''
}

function resolveAgentModelName({ domain = '', primaryModelName = '', fallbackModelName = '' } = {}) {
  const normalizedDomain = String(domain || '').trim().toUpperCase()
  const primaryOnlyDomains = new Set(['COMPOUND', 'READ_ANALYTICS', 'READ_LEDGER'])
  if (primaryOnlyDomains.has(normalizedDomain) || !normalizedDomain) {
    return primaryModelName || fallbackModelName || ''
  }
  return fallbackModelName || primaryModelName || ''
}

/**
 * Selects Gemini 4 thinking depth dynamically per turn:
 * keeps fast LOW thinking on normal single-domain actions, and escalates
 * selectively to MEDIUM for multi-domain compound commands, analytical P&L /
 * ledger audits, multi-slip images, or multi-turn ReAct tool reasoning.
 */
function resolveAdaptiveThinkingLevel({
  domain = '',
  directCard = false,
  modelName = '',
  isMultimodal = false,
  attachmentCount = 1,
  reactTurnIdx = 0,
} = {}) {
  if (!/gemini-4/i.test(String(modelName || ''))) {
    return undefined
  }
  const d = String(domain || '').trim()
  if (
    d === 'COMPOUND' ||
    d === 'READ_ANALYTICS' ||
    (d === 'READ_LEDGER' && !directCard) ||
    Number(attachmentCount) > 1 ||
    (isMultimodal && d === 'COMPOUND') ||
    Number(reactTurnIdx) > 0
  ) {
    return 'MEDIUM'
  }
  return 'LOW'
}

function normalizeGenerationConfigForModel(model = '', generationConfig = {}) {
  const m = String(model || '')
  const config = { ...(generationConfig || {}) }
  if (/gemini-4/i.test(m)) {
    // Gemini 4 uses thinkingLevel (LOW..XHIGH) instead of legacy temperature/thinkingBudget
    delete config.temperature
    if (!config.thinkingConfig) {
      config.thinkingConfig = { thinkingLevel: 'LOW' }
    }
    if (typeof config.maxOutputTokens === 'number') {
      config.maxOutputTokens = Math.max(450, config.maxOutputTokens)
    }
  } else if (/gemini-3\.8/i.test(m)) {
    if (!config.thinkingConfig) {
      config.thinkingConfig = { thinkingLevel: 'LOW' }
    }
  } else if (/gemini-3/i.test(m)) {
    if (!config.thinkingConfig) {
      config.thinkingConfig = { thinkingLevel: 'MINIMAL' }
    }
  } else if (/gemini-2\.5-flash/i.test(m)) {
    if (!config.thinkingConfig) {
      config.thinkingConfig = { thinkingBudget: 0 }
    }
  }
  return config
}

function capPromptSegment(text = '', maxChars = 1200) {
  const s = String(text || '').trim()
  if (!s || maxChars <= 0 || s.length <= maxChars) return s
  const head = s.slice(0, Math.max(40, maxChars - 16)).trimEnd()
  return `${head}\n...[truncated]`
}

function buildBoundedRuntimeContext({
  baseHeader = '',
  recentImagesBlock = '',
  memoriesBlock = '',
  clientsBlock = '',
  tasksBlock = '',
  maxChars = 4200,
} = {}) {
  const core = `${String(baseHeader || '')}${String(recentImagesBlock || '')}`
  if (core.length >= maxChars) {
    return core.slice(0, maxChars)
  }
  let out = core
  const optionalBlocks = [memoriesBlock, clientsBlock, tasksBlock]
  for (const blk of optionalBlocks) {
    const str = String(blk || '')
    if (!str) continue
    const remaining = maxChars - out.length
    if (remaining <= 40) break
    if (str.length <= remaining) {
      out += str
    } else {
      const sliced = str.slice(0, remaining)
      const lastNewline = sliced.lastIndexOf('\n')
      out += lastNewline > 80 ? sliced.slice(0, lastNewline) : sliced
      break
    }
  }
  return out
}

module.exports = {
  DOMAIN_TOOL_MAP,
  CLIENT_CONTEXT_DOMAINS,
  compactToolDeclarations,
  buildStaticCacheKey,
  createStaticContextCacheManager,
  selectScopedDeclarations,
  filterRelevantClientNames,
  resolveDateRangeWindow,
  extractUsageStats,
  mergeUsageStats,
  classifyIntentMicroRouter,
  executeFastReadDomain,
  normalizeDeliveryTime,
  normalizeOrderCreateArgs,
  resolveGeminiEndpointLocation,
  resolveRouterModelName,
  resolveAgentModelName,
  resolveAdaptiveThinkingLevel,
  normalizeGenerationConfigForModel,
  capPromptSegment,
  buildBoundedRuntimeContext,
}
