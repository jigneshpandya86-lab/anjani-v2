/**
 * Server-side composable Read Tools & Multi-Turn ReAct execution helpers for askAnjaniAi.
 * Allows Gemini to inspect entities (clients/staff/leads) and query/aggregate live Firestore
 * collections (`orders`, `payments`, `expenses`, `account_transfers`, `stock`, `staff_transactions`)
 * without needing a bespoke tool declaration per ad-hoc query shape.
 */

const { searchCompactDirectory } = require('./clientSearchIndex')

const SERVER_READ_TOOLS = new Set(['search_entities', 'query_records'])

const READ_AGENT_TOOL_DECLARATIONS = [
  {
    name: 'search_entities',
    description:
      'Searches live customers, staff members, or leads by name, business alias, contact person, or mobile number. ALWAYS call this when a customer or staff name might match multiple accounts (e.g. "Vedant Shah" vs "Palm360 - Vedant Shah") or when you need exact clientId/staffId/mobile/outstanding before answering or querying records.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'Name, shop/business name, contact person, or 10-digit phone number to search',
        },
        entityTypes: {
          type: 'ARRAY',
          items: { type: 'STRING', enum: ['client', 'staff', 'lead'] },
          description: 'Entity directories to search (defaults to ["client", "staff"])',
        },
        limit: {
          type: 'INTEGER',
          description: 'Max candidates to return (default 8, max 20)',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'query_records',
    description:
      'Reads, filters, sorts, and aggregates live Firestore business records (`orders`, `payments`, `expenses`, `account_transfers`, `stock`, `staff_transactions`, `salary_settlements`, `staff`, `recurringExpenses`, `intelligence_reports`, `sms_schedules`, `expense_categories`). Use this for ANY ad-hoc analytical, historical, multi-criteria, or comparison question across dates, customers, staff, SKUs, categories, SMS schedules, or expense categories. Prefer calling `search_entities` first if you need a customer/staff ID.',
    parameters: {
      type: 'OBJECT',
      properties: {
        collection: {
          type: 'STRING',
          enum: ['orders', 'payments', 'expenses', 'account_transfers', 'stock', 'staff_transactions', 'salary_settlements', 'staff', 'recurringExpenses', 'intelligence_reports', 'sms_schedules', 'expense_categories'],
          description: 'Firestore collection or config report to query',
        },
        clientId: { type: 'STRING', description: 'Exact customer document ID from search_entities' },
        clientName: { type: 'STRING', description: 'Fallback customer name filter if clientId unknown' },
        staffId: { type: 'STRING', description: 'Staff/employee ID for staff_transactions, salary_settlements, or custody filters' },
        accountId: { type: 'STRING', description: 'Account ID ("counter", "bank", or staff custody ID)' },
        status: {
          type: 'STRING',
          description: 'Status filter: for orders use "open" | "delivered" | "cancelled" | "all"; for staff_transactions use "active" | "settled" | "all"',
        },
        type: {
          type: 'STRING',
          description: 'Record type filter (e.g. for payments: "invoice" | "payment" | "reversal" | "all"; for stock: "inward" | "outward" | "all")',
        },
        category: { type: 'STRING', description: 'Expense category filter (substring match)' },
        sku: { type: 'STRING', description: 'SKU filter (substring match on order items or stock)' },
        dateFrom: { type: 'STRING', description: 'Inclusive start date (YYYY-MM-DD in IST)' },
        dateTo: { type: 'STRING', description: 'Inclusive end date (YYYY-MM-DD in IST)' },
        sortOrder: { type: 'STRING', enum: ['desc', 'asc'], description: 'Sort by date ("desc" newest first, "asc" oldest first; default "desc")' },
        limit: { type: 'INTEGER', description: 'Max individual rows to return (default 10, max 50)' },
      },
      required: ['collection'],
    },
  },
  {
    name: 'present_records_view',
    description:
      'Presents synthesized query results from `search_entities` / `query_records` as a clean interactive card with key metrics, compact transaction/record rows, and 1-tap Share (WhatsApp/Copy) / Statement PDF actions. Use after completing your read queries when displaying a list, comparison, or customer summary.',
    parameters: {
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING', description: 'Concise card title (e.g. "Last 5 Transactions — Vedant Shah")' },
        subtitle: { type: 'STRING', description: 'Optional period or filter subtitle' },
        clientId: { type: 'STRING', description: 'Matched customer ID if applicable (enables 1-tap Statement PDF)' },
        clientName: { type: 'STRING', description: 'Matched customer or entity display name' },
        clientMobile: { type: 'STRING', description: '10-digit mobile number if known (enables direct WhatsApp)' },
        currentDue: { type: 'NUMBER', description: 'Current outstanding due in INR if applicable' },
        metrics: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              label: { type: 'STRING' },
              value: { type: 'STRING' },
              tone: { type: 'STRING', enum: ['neutral', 'positive', 'negative', 'info'] },
            },
            required: ['label', 'value'],
          },
          description: 'Up to 4 concise KPI pills (e.g. Total Billed, Total Paid, Boxes)',
        },
        rows: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              date: { type: 'STRING', description: 'Display date (e.g. 26 Nov 2026)' },
              badge: { type: 'STRING', description: 'Short uppercase pill (e.g. UPI, Billed, Delivered, Reversal)' },
              title: { type: 'STRING', description: 'Primary line (narration, order ID, or category)' },
              subtitle: { type: 'STRING', description: 'Optional secondary detail (SKU, qty, account)' },
              amount: { type: 'STRING', description: 'Formatted amount/value (e.g. +₹1,400, -₹2,800, 30 Boxes)' },
              tone: { type: 'STRING', enum: ['neutral', 'positive', 'negative'] },
            },
            required: ['title'],
          },
          description: 'Compact rows to display inside the card',
        },
        shareText: {
          type: 'STRING',
          description: 'Optional pre-formatted plain/WhatsApp summary message when user asks to share',
        },
      },
      required: ['title'],
    },
  },
]

function toIstYmd(raw) {
  if (raw === null || raw === undefined || raw === '') return ''
  let d = null
  if (typeof raw?.toDate === 'function') {
    d = raw.toDate()
  } else if (typeof raw?.seconds === 'number') {
    d = new Date(raw.seconds * 1000)
  } else if (typeof raw?._seconds === 'number') {
    d = new Date(raw._seconds * 1000)
  } else if (raw instanceof Date) {
    d = raw
  } else if (typeof raw === 'number') {
    d = new Date(raw)
  } else if (typeof raw === 'string') {
    const s = raw.trim()
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
    const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/)
    if (dmy) {
      const yr = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]
      return `${yr}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`
    }
    const parsed = new Date(s)
    if (!Number.isNaN(parsed.getTime())) d = parsed
  }
  if (!d || Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d)
}

function getRecordYmd(col, doc) {
  if (col === 'orders') {
    return toIstYmd(doc.deliveryDate || doc.orderDate || doc.date || doc.createdAt)
  }
  if (col === 'salary_settlements') {
    return toIstYmd(doc.payoutDate || doc.settledAt || doc.date || doc.createdAt)
  }
  if (col === 'intelligence_reports') {
    return toIstYmd(doc.date || doc.timestamp || doc.createdAt)
  }
  return toIstYmd(doc.date || doc.paymentDate || doc.deliveryDate || doc.createdAt)
}

function getOrderTotalBoxes(order) {
  if (Array.isArray(order.items) && order.items.length > 0) {
    return order.items.reduce((s, it) => s + (Number(it.qty) || 0), 0)
  }
  return Number(order.qty || order.boxes || order.totalQty || 0)
}

function getOrderAmount(order) {
  if (Number(order.totalAmount) > 0) return Number(order.totalAmount)
  if (Number(order.amount) > 0) return Number(order.amount)
  if (Array.isArray(order.items) && order.items.length > 0) {
    return order.items.reduce((s, it) => s + (Number(it.qty) || 0) * (Number(it.rate) || 0), 0)
  }
  return (Number(order.qty || order.boxes || 0) || 0) * (Number(order.rate) || 0)
}

function scoreEntityMatch(queryLower, queryTokens, queryDigits, candidateFields) {
  const { name = '', displayName = '', contactPerson = '', mobile = '', phone = '', alternateMobile = '' } = candidateFields
  const cleanMobiles = [mobile, phone, alternateMobile]
    .filter(Boolean)
    .map((m) => String(m).replace(/\D/g, '').slice(-10))

  if (queryDigits.length >= 8 && cleanMobiles.some((m) => m.endsWith(queryDigits) || queryDigits.endsWith(m))) {
    return 100
  }

  const nLower = String(name).toLowerCase().trim()
  const dLower = String(displayName).toLowerCase().trim()
  const cLower = String(contactPerson).toLowerCase().trim()
  const baseDisplay = dLower.replace(/\s*\([^)]*\)/g, '').trim()

  if ((nLower && nLower === queryLower) || (dLower && dLower === queryLower) || (baseDisplay && baseDisplay === queryLower)) {
    return 95
  }
  if (cLower && cLower === queryLower) {
    return 85
  }

  const combined = `${nLower} ${dLower} ${cLower}`
  if (queryLower.length >= 3 && (nLower.includes(queryLower) || dLower.includes(queryLower))) {
    return 78
  }
  if (queryLower.length >= 3 && cLower.includes(queryLower)) {
    return 72
  }
  if (queryTokens.length > 0) {
    const matchedCount = queryTokens.filter((t) => combined.includes(t)).length
    if (matchedCount === queryTokens.length) return 70
    if (matchedCount > 0) return Math.round((matchedCount / queryTokens.length) * 55)
  }
  return 0
}

async function executeSearchEntities({ db, args = {}, staffDirectory = [], clientDirectory = [] }) {
  const rawQuery = String(args.query || '').trim()
  const queryLower = rawQuery.toLowerCase()
  const queryTokens = queryLower.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((t) => t.length >= 2)
  const queryDigits = rawQuery.replace(/\D/g, '').slice(-10)
  const entityTypes = Array.isArray(args.entityTypes) && args.entityTypes.length > 0
    ? args.entityTypes
    : ['client', 'staff']
  const maxResults = Math.min(20, Math.max(1, Number(args.limit) || 8))

  const results = []

  if (entityTypes.includes('client')) {
    if (Array.isArray(clientDirectory) && clientDirectory.length > 0) {
      // 10,000+ capable fast path: < 2ms search over full compressed RAM directory
      const hits = searchCompactDirectory(clientDirectory, rawQuery, maxResults)
      hits.forEach((t, idx) => {
        results.push({
          entityType: 'client',
          id: t.id,
          name: t.n || t.d || '',
          displayName: t.d || t.n || '',
          contactPerson: t.c || '',
          mobile: Array.isArray(t.m) && t.m.length > 0 ? t.m[0] : '',
          outstanding: Number(t.o || 0),
          rate: Number(t.r || 0),
          isRegular: Boolean(t.reg),
          _score: 100 - idx,
        })
      })
    } else if (db) {
      // Indexed Firestore path first (mobiles / searchTokens), falling back to legacy limit(400) for tests/unindexed DBs
      let usedIndexed = false
      const seenClientIds = new Set()
      try {
        const col = db.collection('customers')
        const indexedSnaps = []
        if (queryDigits && queryDigits.length === 10 && typeof col.where === 'function') {
          indexedSnaps.push(await col.where('mobiles', 'array-contains', queryDigits).limit(10).get())
        }
        if (queryTokens.length > 0 && typeof col.where === 'function') {
          indexedSnaps.push(await col.where('searchTokens', 'array-contains-any', queryTokens.slice(0, 10)).limit(25).get())
        }
        for (const snap of indexedSnaps) {
          if (snap && !snap.empty) {
            usedIndexed = true
            snap.forEach((doc) => {
              if (seenClientIds.has(doc.id)) return
              seenClientIds.add(doc.id)
              const d = doc.data() || {}
              if (d.active === false) return
              const score = scoreEntityMatch(queryLower, queryTokens, queryDigits, d)
              if (score > 0 || !rawQuery) {
                results.push({
                  entityType: 'client',
                  id: doc.id,
                  name: d.name || '',
                  displayName: d.displayName || d.name || '',
                  contactPerson: d.contactPerson || '',
                  mobile: d.mobile || d.phone || '',
                  outstanding: Number(d.outstanding ?? d.balance ?? 0),
                  rate: Number(d.rate || 0),
                  isRegular: Boolean(d.isRegular),
                  _score: score,
                })
              }
            })
          }
        }
      } catch {
        // Ignore if mock DB or unindexed environment doesn't support array-contains
      }

      if (!usedIndexed) {
        const snap = await db.collection('customers').limit(400).get()
        snap.forEach((doc) => {
          const d = doc.data() || {}
          if (d.active === false) return
          const score = scoreEntityMatch(queryLower, queryTokens, queryDigits, d)
          if (score > 0 || !rawQuery) {
            results.push({
              entityType: 'client',
              id: doc.id,
              name: d.name || '',
              displayName: d.displayName || d.name || '',
              contactPerson: d.contactPerson || '',
              mobile: d.mobile || d.phone || '',
              outstanding: Number(d.outstanding ?? d.balance ?? 0),
              rate: Number(d.rate || 0),
              isRegular: Boolean(d.isRegular),
              _score: score,
            })
          }
        })
      }
    }
  }

  if (entityTypes.includes('staff')) {
    const staffPool = new Map()
    if (Array.isArray(staffDirectory)) {
      staffDirectory.forEach((s) => {
        if (s && (s.id || s.name)) {
          staffPool.set(String(s.id || s.name), { id: s.id || '', ...s })
        }
      })
    }
    if (db) {
      try {
        const snap = await db.collection('staff').limit(100).get()
        snap.forEach((doc) => {
          const d = doc.data() || {}
          staffPool.set(doc.id, { id: doc.id, ...d })
        })
      } catch {
        // staffDirectory fallback is already populated
      }
    }
    for (const s of staffPool.values()) {
      if (s.active === false) continue
      const score = scoreEntityMatch(queryLower, queryTokens, queryDigits, s)
      if (score > 0 || !rawQuery) {
        results.push({
          entityType: 'staff',
          id: s.id,
          name: s.name || s.id,
          displayName: s.name || s.id,
          mobile: s.mobile || '',
          role: s.role || 'Staff',
          baseSalary: Number(s.baseSalary || 0),
          advanceBalance: Number(s.advanceBalance || 0),
          _score: score,
        })
      }
    }
  }

  if (entityTypes.includes('lead') && db) {
    const snap = await db.collection('leads').limit(200).get()
    snap.forEach((doc) => {
      const d = doc.data() || {}
      const score = scoreEntityMatch(queryLower, queryTokens, queryDigits, d)
      if (score > 0 || !rawQuery) {
        results.push({
          entityType: 'lead',
          id: doc.id,
          name: d.name || '',
          displayName: d.name || '',
          mobile: d.mobile || '',
          area: d.area || '',
          status: d.status || d.Tag || 'new',
          _score: score,
        })
      }
    })
  }

  results.sort((a, b) => b._score - a._score)
  const trimmed = results.slice(0, maxResults).map(({ _score, ...rest }) => rest)
  const highScoreCount = results.filter((r) => r._score >= 70).length
  return {
    query: rawQuery,
    totalMatches: results.length,
    ambiguous: highScoreCount > 1,
    matches: trimmed,
  }
}

async function executeQueryRecords({ db, args = {} }) {
  if (!db) return { error: 'Database unavailable', records: [], summary: { count: 0 } }

  const rawCol = String(args.collection || '').trim()
  const colName = rawCol === 'transfers'
    ? 'account_transfers'
    : (rawCol === 'recurring_expenses' ? 'recurringExpenses' : rawCol)
  const allowedCols = new Set(['orders', 'payments', 'expenses', 'account_transfers', 'stock', 'staff_transactions', 'salary_settlements', 'staff', 'recurringExpenses', 'intelligence_reports', 'sms_schedules', 'expense_categories'])
  if (!allowedCols.has(colName)) {
    return { error: `Unsupported collection: ${rawCol}`, records: [], summary: { count: 0 } }
  }

  if (colName === 'sms_schedules' || colName === 'expense_categories') {
    const report = await executeBusinessReport({ db, reportType: colName })
    const rows = Array.isArray(report.rows) ? report.rows : []
    return {
      collection: colName,
      title: report.title,
      subtitle: report.subtitle,
      summary: {
        count: rows.length,
        metrics: Array.isArray(report.metrics) ? report.metrics : [],
      },
      returnedCount: rows.length,
      records: rows,
    }
  }

  const clientId = String(args.clientId || '').trim()
  const clientNameLower = String(args.clientName || '').trim().toLowerCase()
  const staffId = String(args.staffId || '').trim()
  const accountId = String(args.accountId || '').trim()
  const statusFilter = String(args.status || '').trim().toLowerCase()
  const typeFilter = String(args.type || '').trim().toLowerCase()
  const categoryLower = String(args.category || '').trim().toLowerCase()
  const skuLower = String(args.sku || '').trim().toLowerCase()
  const dateFrom = toIstYmd(args.dateFrom)
  const dateTo = toIstYmd(args.dateTo)
  const sortOrder = args.sortOrder === 'asc' ? 'asc' : 'desc'
  const limitCount = Math.min(50, Math.max(1, Number(args.limit) || 10))

  // Use single-field auto-indexed filter when possible to avoid composite Firestore index failures
  let qRef = db.collection(colName)
  if ((colName === 'orders' || colName === 'payments') && clientId) {
    qRef = qRef.where('clientId', '==', clientId)
  } else if ((colName === 'staff_transactions' || colName === 'salary_settlements') && staffId) {
    qRef = qRef.where('employeeId', '==', staffId)
  } else {
    qRef = qRef.limit(500)
  }

  const snap = await qRef.get()
  const rows = []
  snap.forEach((doc) => rows.push({ id: doc.id, ...doc.data() }))

  const filtered = rows.filter((r) => {
    const ymd = getRecordYmd(colName, r)
    if (dateFrom && (!ymd || ymd < dateFrom)) return false
    if (dateTo && (!ymd || ymd > dateTo)) return false

    if (clientId && (colName === 'orders' || colName === 'payments') && r.clientId !== clientId) {
      return false
    }
    if (!clientId && clientNameLower) {
      const hay = `${r.clientName || ''} ${r.customer || ''} ${r.name || ''} ${r.narration || ''}`.toLowerCase()
      if (!hay.includes(clientNameLower)) return false
    }

    if (accountId) {
      const acc = String(r.accountId || '').toLowerCase()
      const fromAcc = String(r.fromAccountId || '').toLowerCase()
      const toAcc = String(r.toAccountId || '').toLowerCase()
      const targetAcc = accountId.toLowerCase()
      if (colName === 'account_transfers') {
        if (fromAcc !== targetAcc && toAcc !== targetAcc) return false
      } else if (acc !== targetAcc) {
        return false
      }
    }

    if (staffId && (colName === 'staff_transactions' || colName === 'salary_settlements' || colName === 'staff')) {
      const rEmpId = String(r.employeeId || r.staffId || (colName === 'staff' ? r.id : '') || '')
      if (rEmpId !== staffId) return false
    }

    if (statusFilter && statusFilter !== 'all') {
      const st = String(r.status || '').toLowerCase()
      if (colName === 'orders') {
        const isCancelled = st === 'cancelled' || r.isCancelled === true
        const isDelivered = st === 'delivered'
        if (statusFilter === 'open' && (isCancelled || isDelivered)) return false
        if ((statusFilter === 'delivered' || statusFilter === 'completed') && !isDelivered) return false
        if (statusFilter === 'cancelled' && !isCancelled) return false
      } else if (colName === 'staff_transactions') {
        const activeSt = st || 'active'
        if (statusFilter !== activeSt) return false
      } else if (st !== statusFilter) {
        return false
      }
    }

    if (typeFilter && typeFilter !== 'all') {
      const rt = String(r.type || '').toLowerCase()
      if (colName === 'stock') {
        const isOut = rt === 'out' || rt === 'outward' || rt === 'dispatch' || Number(r.qty || 0) < 0
        if (typeFilter === 'inward' && isOut) return false
        if (typeFilter === 'outward' && !isOut) return false
      } else if (rt !== typeFilter) {
        return false
      }
    }

    if (categoryLower && colName === 'expenses') {
      const cat = `${r.category || ''} ${r.note || ''}`.toLowerCase()
      if (!cat.includes(categoryLower)) return false
    }

    if (skuLower) {
      if (colName === 'orders') {
        const items = Array.isArray(r.items) ? r.items : [{ sku: r.sku || 'Anjani 200ml' }]
        if (!items.some((it) => String(it.sku || '').toLowerCase().includes(skuLower))) return false
      } else if (colName === 'stock') {
        if (!String(r.sku || '').toLowerCase().includes(skuLower)) return false
      }
    }

    return true
  })

  filtered.sort((a, b) => {
    const da = getRecordYmd(colName, a) || ''
    const dbDate = getRecordYmd(colName, b) || ''
    if (da !== dbDate) {
      return sortOrder === 'asc' ? da.localeCompare(dbDate) : dbDate.localeCompare(da)
    }
    const ta = a.createdAt?._seconds || a.createdAt?.seconds || a.timestamp?._seconds || a.timestamp?.seconds || 0
    const tb = b.createdAt?._seconds || b.createdAt?.seconds || b.timestamp?._seconds || b.timestamp?.seconds || 0
    return sortOrder === 'asc' ? ta - tb : tb - ta
  })

  // Compute accurate summary across all matched rows before slicing
  const summary = { count: filtered.length }
  if (colName === 'orders') {
    let totalAmount = 0
    let totalBoxes = 0
    const bySku = {}
    filtered.forEach((o) => {
      totalAmount += getOrderAmount(o)
      const items = Array.isArray(o.items) && o.items.length > 0
        ? o.items
        : [{ sku: o.sku || 'Anjani 200ml', qty: getOrderTotalBoxes(o) }]
      items.forEach((it) => {
        const q = Number(it.qty) || 0
        const label = it.sku || 'Anjani 200ml'
        totalBoxes += q
        bySku[label] = (bySku[label] || 0) + q
      })
    })
    summary.totalAmount = totalAmount
    summary.totalBoxes = totalBoxes
    summary.bySku = bySku
  } else if (colName === 'payments') {
    let totalDr = 0
    let totalCr = 0
    filtered.forEach((p) => {
      const raw = Number(p.amount || 0)
      const abs = Math.abs(raw)
      if (p.type === 'invoice') totalDr += abs
      else if (p.type === 'payment') totalCr += abs
      else if (p.type === 'reversal' || p.type === 'adjustment') totalCr += abs
      else if (raw < 0) totalCr += abs
      else totalCr += abs
    })
    summary.totalDr = totalDr
    summary.totalCr = totalCr
    summary.netDelta = totalDr - totalCr
  } else if (colName === 'salary_settlements') {
    summary.totalAmount = filtered.reduce((s, r) => s + Math.abs(Number(r.netPaid ?? r.grossEarnings ?? r.amount ?? 0)), 0)
    summary.totalAdvancesDeducted = filtered.reduce((s, r) => s + Math.abs(Number(r.advancesDeducted || 0)), 0)
  } else if (colName === 'staff') {
    summary.totalAdvanceBalance = filtered.reduce((s, r) => s + Math.abs(Number(r.advanceBalance || 0)), 0)
  } else {
    summary.totalAmount = filtered.reduce((s, r) => s + Math.abs(Number(r.amount || 0)), 0)
    if (colName === 'stock') {
      summary.totalQty = filtered.reduce((s, r) => s + Number(r.qty || 0), 0)
    }
  }

  const compactRecords = filtered.slice(0, limitCount).map((r) => {
    const ymd = getRecordYmd(colName, r)
    if (colName === 'orders') {
      return {
        id: r.id,
        orderId: r.orderId || r.id,
        date: ymd,
        deliveryTime: r.deliveryTime || r.time || '',
        clientId: r.clientId || '',
        clientName: r.clientName || r.customer || '',
        status: r.status || 'Pending',
        boxes: getOrderTotalBoxes(r),
        amount: getOrderAmount(r),
        items: Array.isArray(r.items) ? r.items.map((it) => ({ sku: it.sku, qty: it.qty, rate: it.rate })) : undefined,
        location: r.location || r.address || '',
      }
    }
    if (colName === 'payments') {
      const raw = Number(r.amount || 0)
      return {
        id: r.id,
        date: ymd,
        clientId: r.clientId || '',
        clientName: r.clientName || '',
        type: r.type || 'payment',
        amount: Math.abs(raw),
        delta: r.type === 'invoice' ? Math.abs(raw) : -Math.abs(raw),
        method: r.method || r.mode || 'SYSTEM',
        accountId: r.accountId || '',
        orderId: r.orderId || '',
        narration: r.narration || r.note || '',
      }
    }
    if (colName === 'intelligence_reports') {
      const segs = Array.isArray(r.customerSegments) ? r.customerSegments : []
      return {
        id: r.id,
        date: ymd,
        sales: r.sales || {},
        topSkus: Array.isArray(r.topSkus) ? r.topSkus.slice(0, 6) : [],
        customerSegments: segs.slice(0, 15).map((c) => ({
          name: c.name || c.clientName || '',
          segment: c.segment || '',
          frequency: c.frequency || 0,
          recencyDays: c.recency ?? null,
          monetary: Number(c.monetary || 0),
        })),
      }
    }
    if (colName === 'account_transfers') {
      return {
        id: r.id,
        date: ymd,
        fromAccountId: r.fromAccountId || '',
        toAccountId: r.toAccountId || '',
        amount: Number(r.amount || 0),
        notes: r.notes || '',
      }
    }
    if (colName === 'salary_settlements') {
      return {
        id: r.id,
        date: ymd,
        month: r.month || '',
        employeeId: r.employeeId || '',
        employeeName: r.employeeName || '',
        baseSalary: Number(r.baseSalary || 0),
        incentives: Number(r.incentives || 0),
        overtime: Number(r.overtime || 0),
        advancesDeducted: Number(r.advancesDeducted || 0),
        otherDeductions: Number(r.otherDeductions || 0),
        grossEarnings: Number(r.grossEarnings || 0),
        netPaid: Number(r.netPaid || 0),
        payoutAccountId: r.payoutAccountId || 'counter',
        status: r.status || 'paid',
        note: r.note || '',
      }
    }
    if (colName === 'staff') {
      return {
        id: r.id,
        name: r.name || r.id,
        role: r.role || '',
        mobile: r.mobile || '',
        baseSalary: Number(r.baseSalary || 0),
        advanceBalance: Number(r.advanceBalance || 0),
        active: r.active !== false,
        lastSettlementMonth: r.lastSettlementMonth || '',
      }
    }
    return {
      id: r.id,
      date: ymd,
      type: r.type || '',
      category: r.category || '',
      sku: r.sku || '',
      qty: r.qty !== undefined ? Number(r.qty) : undefined,
      amount: r.amount !== undefined ? Number(r.amount) : undefined,
      accountId: r.accountId || r.sourceAccountId || '',
      employeeId: r.employeeId || '',
      employeeName: r.employeeName || '',
      status: r.status || '',
      narration: r.narration || r.note || r.notes || '',
    }
  })

  return {
    collection: colName,
    summary,
    returnedCount: compactRecords.length,
    records: compactRecords,
  }
}

async function executeBusinessReport({ db, reportType = 'pnl', dateFrom = '', dateTo = '', periodLabel = 'This Month' }) {
  if (!db) return { error: 'Database unavailable' }

  if (reportType === 'intelligence' || reportType === 'segments') {
    const snap = await db.collection('intelligence_reports').limit(5).get()
    let latest = null
    snap.forEach((doc) => {
      const d = doc.data() || {}
      const ts = d.timestamp?._seconds || d.timestamp?.seconds || 0
      if (!latest || ts > (latest._ts || 0)) {
        latest = { id: doc.id, ...d, _ts: ts }
      }
    })
    if (!latest) {
      return {
        title: 'Intelligence Hub Report',
        subtitle: 'No report generated yet',
        metrics: [],
        rows: [],
      }
    }
    const segs = Array.isArray(latest.customerSegments) ? latest.customerSegments : []
    const segCounts = {}
    segs.forEach((c) => {
      const s = c.segment || 'Other'
      segCounts[s] = (segCounts[s] || 0) + 1
    })
    const topClients = [...segs]
      .sort((a, b) => Number(b.monetary || 0) - Number(a.monetary || 0))
      .slice(0, 8)
    const todaySales = latest.sales?.today || {}
    const weekSales = latest.sales?.week || {}
    const monthSales = latest.sales?.month || {}
    const topSkusText = Array.isArray(latest.topSkus) && latest.topSkus.length > 0
      ? latest.topSkus.slice(0, 3).map((s) => `${s.sku || s.name}: ${s.qty || s.boxes || 0}`).join(', ')
      : ''
    return {
      title: reportType === 'segments' ? 'Customer Segments (Intelligence Hub)' : 'Intelligence Hub Summary',
      subtitle: topSkusText ? `Week: ₹${Number(weekSales.revenue || 0).toLocaleString('en-IN')} • Top SKUs: ${topSkusText}` : `Today: ₹${Number(todaySales.revenue || 0).toLocaleString('en-IN')} • Week: ₹${Number(weekSales.revenue || 0).toLocaleString('en-IN')}`,
      metrics: [
        { label: 'Month Revenue', value: `₹${Number(monthSales.revenue || 0).toLocaleString('en-IN')}`, tone: 'positive' },
        { label: 'Month Orders', value: String(monthSales.count || 0), tone: 'info' },
        { label: 'Champions', value: String(segCounts.Champion || 0), tone: 'positive' },
        { label: 'At Risk', value: String(segCounts['At Risk'] || 0), tone: 'negative' },
      ],
      rows: topClients.map((c) => ({
        badge: c.segment || 'Client',
        title: c.name || c.clientName || 'Customer',
        subtitle: `Orders: ${c.frequency || 0} • Recency: ${c.recency ?? '-'}d`,
        amount: `₹${Number(c.monetary || 0).toLocaleString('en-IN')}`,
        tone: c.segment === 'At Risk' ? 'negative' : 'positive',
      })),
    }
  }

  if (reportType === 'sms_schedules') {
    const SCHEDULE_DEFS = [
      { id: 'defaulterReminder', label: 'Defaulter Payment Reminder SMS' },
      { id: 'regularReminder', label: 'Regular Client Weekly SMS' },
      { id: 'stockReminder', label: 'Daily Stock Summary SMS' },
      { id: 'defaulterStaffAlert', label: 'Defaulter Staff Call Alert SMS' },
      { id: 'greetingsConfig', label: 'Birthday & Anniversary Greetings' },
      { id: 'staffTasksFollowUp', label: 'Staff Tasks Daytime Follow-Up' },
      { id: 'leadDiscoveryConfig', label: 'Lead Radar Discovery' },
      { id: 'feedbackSchedulerConfig', label: 'AI Feedback Auto-Check Scheduler' },
    ]
    const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    const colRef = db.collection('config')
    let docsById = {}
    if (typeof colRef.doc === 'function') {
      const snaps = await Promise.all(SCHEDULE_DEFS.map((s) => colRef.doc(s.id).get()))
      SCHEDULE_DEFS.forEach((s, idx) => {
        if (snaps[idx]?.exists) docsById[s.id] = snaps[idx].data() || {}
      })
    } else if (typeof colRef.limit === 'function') {
      const snap = await colRef.limit(30).get()
      snap.forEach((d) => { docsById[d.id] = d.data() || {} })
    }

    let activeCount = 0
    let offCount = 0
    const rows = SCHEDULE_DEFS.map((def) => {
      const cfg = docsById[def.id] || null
      const enabled = cfg ? cfg.enabled !== false : false
      if (enabled) activeCount++
      else offCount++

      let scheduleStr = 'Not configured'
      if (cfg) {
        if (Array.isArray(cfg.hours) && cfg.hours.length > 0) {
          scheduleStr = cfg.hours.map((h) => `${Number(h)}:00 IST`).join(', ')
        } else if (cfg.hour !== undefined) {
          const hr = Number(cfg.hour) || 0
          const min = String(Number(cfg.minute || 0)).padStart(2, '0')
          const ampm = hr >= 12 ? 'PM' : 'AM'
          const hr12 = hr % 12 || 12
          const daysStr = Array.isArray(cfg.days) && cfg.days.length > 0
            ? (cfg.days.length === 7 ? 'Daily' : cfg.days.map((d) => DAY_NAMES[d] ?? d).join(', '))
            : 'Daily'
          scheduleStr = `${hr12}:${min} ${ampm} (${daysStr})`
        } else {
          scheduleStr = enabled ? 'Active (Hourly check)' : 'Disabled'
        }
      }

      const lastRunDate = cfg?.lastRunDate || (cfg?.lastRunAt?.toDate ? toIstYmd(cfg.lastRunAt.toDate()) : '')
      const lastStatus = cfg?.lastRunStatus || (lastRunDate ? 'ran' : 'no run logged yet')
      const lastCount = cfg?.lastRunSentCount !== undefined ? `, ${cfg.lastRunSentCount} sent` : (cfg?.lastRunCount !== undefined ? `, ${cfg.lastRunCount} added` : '')
      const lastRunText = lastRunDate ? `Last Run: ${lastRunDate} (${lastStatus}${lastCount})` : `Last Run: ${lastStatus}`

      return {
        badge: enabled ? 'Active' : 'Off',
        title: def.label,
        subtitle: `${scheduleStr} • ${lastRunText}`,
        amount: lastRunDate || (enabled ? 'Scheduled' : 'Paused'),
        tone: enabled ? 'positive' : 'neutral',
      }
    })

    return {
      title: 'Active SMS & Scheduler Jobs',
      subtitle: `${activeCount} active • ${offCount} off (IST)`,
      metrics: [
        { label: 'Active', value: String(activeCount), tone: 'positive' },
        { label: 'Paused / Off', value: String(offCount), tone: 'neutral' },
      ],
      rows,
    }
  }

  if (reportType === 'expense_categories') {
    const colRef = db.collection('config')
    let categories = []
    if (typeof colRef.doc === 'function') {
      const catSnap = await colRef.doc('expenseCategories').get()
      if (catSnap?.exists && Array.isArray(catSnap.data()?.categories)) {
        categories = catSnap.data().categories
      }
    } else if (typeof colRef.limit === 'function') {
      const snap = await colRef.limit(30).get()
      snap.forEach((d) => {
        if (d.id === 'expenseCategories' && Array.isArray(d.data()?.categories)) {
          categories = d.data().categories
        }
      })
    }
    if (categories.length === 0) {
      categories = ['Salary', 'Rent', 'Electricity', 'Fuel / Transport', 'Maintenance', 'Raw Material', 'Packaging', 'Miscellaneous']
    }
    return {
      title: 'Expense Categories',
      subtitle: `${categories.length} configured categories`,
      metrics: [
        { label: 'Total Categories', value: String(categories.length), tone: 'info' },
      ],
      rows: categories.map((cat, idx) => ({
        badge: `#${idx + 1}`,
        title: String(cat),
        subtitle: 'Available for recording & filtering expenses',
        tone: 'info',
      })),
    }
  }

  if (reportType === 'recurring_expenses') {
    const res = await executeQueryRecords({
      db,
      args: { collection: 'recurringExpenses', limit: 20 },
    })
    return {
      title: 'Recurring Expenses',
      subtitle: `${res.summary?.count || 0} templates`,
      metrics: [
        { label: 'Total Monthly/Base', value: `₹${Number(res.summary?.totalAmount || 0).toLocaleString('en-IN')}`, tone: 'negative' },
      ],
      rows: (res.records || []).map((r) => ({
        badge: r.status || 'Active',
        title: r.category || r.narration || 'Recurring Expense',
        subtitle: r.accountId ? `Account: ${r.accountId}` : '',
        amount: `₹${Number(r.amount || 0).toLocaleString('en-IN')}`,
        tone: 'negative',
      })),
    }
  }

  // Default: P&L Summary (Delivered Revenue vs Expenses)
  const [ordRes, expRes, payRes] = await Promise.all([
    executeQueryRecords({
      db,
      args: { collection: 'orders', status: 'delivered', dateFrom, dateTo, limit: 50 },
    }),
    executeQueryRecords({
      db,
      args: { collection: 'expenses', dateFrom, dateTo, limit: 25 },
    }),
    executeQueryRecords({
      db,
      args: { collection: 'payments', type: 'payment', dateFrom, dateTo, limit: 25 },
    }),
  ])

  const revenue = Number(ordRes.summary?.totalAmount || 0)
  const expenses = Number(expRes.summary?.totalAmount || 0)
  const collected = Number(payRes.summary?.totalCr || 0)
  const netProfit = revenue - expenses

  const expByCategory = {}
  ;(expRes.records || []).forEach((e) => {
    const cat = e.category || 'General'
    expByCategory[cat] = (expByCategory[cat] || 0) + Number(e.amount || 0)
  })
  const rows = Object.entries(expByCategory)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([cat, amt]) => ({
      badge: 'Expense',
      title: cat,
      amount: `-₹${Number(amt).toLocaleString('en-IN')}`,
      tone: 'negative',
    }))

  return {
    title: `Profit & Loss (${periodLabel})`,
    subtitle: `${ordRes.summary?.count || 0} delivered orders (${ordRes.summary?.totalBoxes || 0} boxes)`,
    metrics: [
      { label: 'Billed Revenue', value: `₹${revenue.toLocaleString('en-IN')}`, tone: 'positive' },
      { label: 'Expenses', value: `₹${expenses.toLocaleString('en-IN')}`, tone: 'negative' },
      { label: 'Net Surplus', value: `${netProfit < 0 ? '-' : ''}₹${Math.abs(netProfit).toLocaleString('en-IN')}`, tone: netProfit >= 0 ? 'positive' : 'negative' },
      { label: 'Collected', value: `₹${collected.toLocaleString('en-IN')}`, tone: 'info' },
    ],
    rows,
  }
}

async function executeServerReadTool(name, args, context = {}) {
  try {
    if (name === 'search_entities') {
      return await executeSearchEntities({
        db: context.db,
        args,
        staffDirectory: context.staffDirectory,
        clientDirectory: context.clientDirectory,
      })
    }
    if (name === 'query_records') {
      return await executeQueryRecords({
        db: context.db,
        args,
      })
    }
    return { error: `Unknown server read tool: ${name}` }
  } catch (err) {
    return { error: err?.message || 'Tool execution failed' }
  }
}

module.exports = {
  SERVER_READ_TOOLS,
  READ_AGENT_TOOL_DECLARATIONS,
  toIstYmd,
  executeSearchEntities,
  executeQueryRecords,
  executeBusinessReport,
  executeServerReadTool,
}
