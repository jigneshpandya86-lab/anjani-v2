import { collection, query, where, getDocs, limit, startAfter } from 'firebase/firestore'
import { resolveTimestamp } from './pdf/pdfCore'
import { getOrderBoxes, getOrderTotalAmount } from './orderUtils'

export const LEDGER_QUERY_PAGE_SIZE = 500

/**
 * Returns the signed customer balance delta for a ledger entry:
 * positive (+Dr) increases customer due; negative (-Cr) decreases customer due.
 */
export function getLedgerTxDelta(tx, overrideType = null) {
  const rawAmt = Number(tx?.rawAmount ?? tx?.amount ?? 0) || 0
  const absAmt = Math.abs(rawAmt)
  if (absAmt === 0) return 0

  const type = overrideType || tx?.type
  if (type === 'invoice') return absAmt
  if (type === 'payment') return -absAmt
  if (type === 'reversal') {
    // Order-deletion/un-deliver reversals carry negative amount (e.g. -1300) and reduce customer due.
    return rawAmt < 0 ? rawAmt : -absAmt
  }
  if (type === 'adjustment') {
    // Adjustments decrease customer balance unless explicitly negative? Wait: in PaymentDashboard,
    // adjustment displays '-' ("Reversals decrease the client's balance").
    return rawAmt < 0 ? rawAmt : -absAmt
  }
  return rawAmt < 0 ? rawAmt : -absAmt
}

/**
 * Resolves a ledger date-range preset into `{ startDate, endDate, label }`.
 * Supports both UI modal presets and AI tool `dateRange` enum values.
 */
export function resolveLedgerDateRange(
  dateRangePreset = 'current-month',
  customStartDate = '',
  customEndDate = '',
) {
  const now = new Date()
  const end = new Date(now)
  end.setHours(23, 59, 59, 999)

  const start = new Date(now)
  start.setHours(0, 0, 0, 0)

  if (dateRangePreset === 'today') {
    return {
      startDate: start,
      endDate: end,
      label: `Today (${now.toLocaleDateString('en-IN')})`,
    }
  }

  if (dateRangePreset === 'current-month') {
    start.setDate(1)
    return {
      startDate: start,
      endDate: end,
      label: `Current Month (${start.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })})`,
    }
  }

  if (dateRangePreset === 'last-month') {
    start.setMonth(start.getMonth() - 1, 1)
    const lastMonthEnd = new Date(start.getFullYear(), start.getMonth() + 1, 0, 23, 59, 59, 999)
    return {
      startDate: start,
      endDate: lastMonthEnd,
      label: `Last Month (${start.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })})`,
    }
  }

  if (dateRangePreset === 'past-6-months') {
    start.setMonth(start.getMonth() - 6)
    return {
      startDate: start,
      endDate: end,
      label: `Past 6 Months (${start.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })} - Present)`,
    }
  }

  if (dateRangePreset === 'past-1-year') {
    start.setFullYear(start.getFullYear() - 1)
    return {
      startDate: start,
      endDate: end,
      label: `Past 1 Year (${start.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })} - Present)`,
    }
  }

  if (dateRangePreset === 'this-fy' || dateRangePreset === 'financial-year') {
    const curYear = now.getFullYear()
    const fyStartYear = now.getMonth() >= 3 ? curYear : curYear - 1
    const fyStartDate = new Date(fyStartYear, 3, 1, 0, 0, 0, 0)
    return {
      startDate: fyStartDate,
      endDate: end,
      label: `FY ${fyStartYear}-${String(fyStartYear + 1).slice(2)}`,
    }
  }

  if (dateRangePreset === 'all-time' || dateRangePreset === 'all') {
    const allStart = new Date(2020, 0, 1, 0, 0, 0, 0)
    return { startDate: allStart, endDate: end, label: 'All Time' }
  }

  if (dateRangePreset === 'custom' && customStartDate && customEndDate) {
    const s = new Date(`${customStartDate}T00:00:00`)
    const e = new Date(`${customEndDate}T23:59:59.999`)
    return {
      startDate: s,
      endDate: e,
      label: `${s.toLocaleDateString('en-IN')} to ${e.toLocaleDateString('en-IN')}`,
    }
  }

  start.setDate(1)
  return {
    startDate: start,
    endDate: end,
    label: `Current Month (${start.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })})`,
  }
}

/**
 * Fetches paginated Firestore docs matching single-field/no-index constraints.
 */
export async function fetchPaginatedDocs(db, collectionName, baseConstraints = [], pageSize = LEDGER_QUERY_PAGE_SIZE) {
  const results = []
  let lastVisible = null

  while (true) {
    const constraints = [...baseConstraints, limit(pageSize)]
    if (lastVisible) constraints.push(startAfter(lastVisible))
    const snap = await getDocs(query(collection(db, collectionName), ...constraints))
    if (snap.empty) break
    results.push(...snap.docs.map((d) => ({ id: d.id, ...d.data() })))
    if (snap.docs.length < pageSize) break
    lastVisible = snap.docs[snap.docs.length - 1]
  }

  return results
}

function formatOrderBoxesLabel(order) {
  const qty = getOrderBoxes(order)
  if (qty <= 0) return ''
  const unitWord = qty === 1 ? 'Box' : 'Boxes'
  const firstSku = order.items?.[0]?.sku || order.sku || ''
  if (firstSku && (!Array.isArray(order.items) || order.items.length <= 1)) {
    return `${qty} ${unitWord} ${firstSku}`
  }
  return `${qty} ${unitWord}`
}

export function getTxDate(tx) {
  return (
    resolveTimestamp(tx.date) ||
    resolveTimestamp(tx.paymentDate) ||
    resolveTimestamp(tx.deliveryDate) ||
    resolveTimestamp(tx.orderDate) ||
    resolveTimestamp(tx.createdAt)
  )
}

/**
 * Fetches payments + delivered orders (using single-field clientId queries so no composite
 * `(clientId, status)` index is required), synthesizes missing order invoices, computes
 * opening/closing Dr/Cr balances, and returns chronological transactions for `[startDate, endDate]`.
 */
export async function fetchCustomerLedgerData({ db, client, startDate, endDate }) {
  if (!db || !client) {
    return {
      inRangeTxns: [],
      openingBalance: 0,
      totalBilled: 0,
      totalPaid: 0,
      closingBalance: 0,
      entriesCount: 0,
    }
  }

  const isAll = client.id === 'all'
  const paymentConstraints = isAll ? [] : [where('clientId', '==', client.id)]
  // Query orders by clientId ONLY (single-field auto-index) and filter Delivered in JS
  // to avoid Firestore composite index errors on `(clientId, status)`.
  const orderConstraints = isAll
    ? [where('status', '==', 'Delivered')]
    : [where('clientId', '==', client.id)]

  const [allPayments, rawOrders] = await Promise.all([
    fetchPaginatedDocs(db, 'payments', paymentConstraints),
    fetchPaginatedDocs(db, 'orders', orderConstraints),
  ])

  const deliveredOrders = rawOrders.filter(
    (o) => String(o.status || '').trim().toLowerCase() === 'delivered',
  )

  // Map raw orders by orderId & doc id so invoice rows can always include box quantities
  const ordersByRef = new Map()
  rawOrders.forEach((o) => {
    if (o.id) ordersByRef.set(String(o.id), o)
    if (o.orderId) {
      ordersByRef.set(String(o.orderId), o)
      ordersByRef.set(String(o.orderId).toUpperCase(), o)
    }
  })

  // Index orders already represented in payments so we never double-count invoices
  const invoiceOrderIds = new Set()
  allPayments.forEach((p) => {
    if (p.orderId) invoiceOrderIds.add(String(p.orderId))
    const match = (p.narration || p.note || '').match(/ORD-\d+/i)
    if (match) invoiceOrderIds.add(match[0].toUpperCase())
  })

  // Enrich existing invoice payment docs with box counts when narration lacks qty/box info
  const enrichedPayments = allPayments.map((p) => {
    if (p.type !== 'invoice') return p
    const existingText = String(p.narration || p.note || '')
    const alreadyHasQty = /\b\d+\s*(?:box|boxes|case|cases|pcs|pieces)\b/i.test(existingText)
    if (alreadyHasQty) return p
    const match = existingText.match(/ORD-[A-Za-z0-9_-]+/i)
    const refKey = String(p.orderId || (match ? match[0] : '') || '')
    const linkedOrder =
      ordersByRef.get(refKey) ||
      ordersByRef.get(refKey.toUpperCase()) ||
      null
    const boxLabel = formatOrderBoxesLabel(linkedOrder)
    if (!boxLabel) return p
    const baseRef = linkedOrder?.orderId || refKey || ''
    const nextNarration = !isAll && baseRef
      ? `Order #${baseRef} (${boxLabel})`
      : existingText
        ? `${existingText} (${boxLabel})`
        : `Order #${baseRef} (${boxLabel})`
    return {
      ...p,
      qty: getOrderBoxes(linkedOrder),
      items: linkedOrder?.items,
      narration: nextNarration,
    }
  })

  const syntheticInvoices = []
  deliveredOrders.forEach((o) => {
    const oId = String(o.orderId || o.id)
    if (!invoiceOrderIds.has(oId) && !invoiceOrderIds.has(oId.toUpperCase())) {
      const amt = getOrderTotalAmount(o)
      if (amt > 0) {
        const rawDate = o.deliveryDate || o.orderDate || o.date || o.createdAt
        const boxLabel = formatOrderBoxesLabel(o)
        const boxTag = boxLabel ? ` (${boxLabel})` : ''
        const clientTag = isAll && (o.clientName || o.customer) ? ` - ${o.clientName || o.customer}` : ''
        syntheticInvoices.push({
          id: `ord_${o.id}`,
          clientId: o.clientId,
          clientName: o.clientName || o.customer || '',
          amount: amt,
          qty: getOrderBoxes(o),
          items: o.items,
          type: 'invoice',
          method: 'SYSTEM',
          narration: `Order #${oId}${boxTag}${clientTag}`,
          orderId: oId,
          date: rawDate,
          createdAt: rawDate,
        })
      }
    }
  })

  const combinedTxns = [...enrichedPayments, ...syntheticInvoices].map((tx) => {
    const rawAmt = Number(tx.amount || 0)
    let resolvedType = tx.type
    if (!resolvedType) {
      if (tx.mode || tx.method) resolvedType = 'payment'
      else if (rawAmt < 0) resolvedType = 'reversal'
      else resolvedType = 'payment'
    }
    return {
      ...tx,
      type: resolvedType,
      amount: Math.abs(rawAmt),
      rawAmount: rawAmt,
    }
  })

  combinedTxns.sort((a, b) => {
    const ta = (getTxDate(a) || new Date(0)).getTime()
    const tb = (getTxDate(b) || new Date(0)).getTime()
    return ta - tb
  })

  let baselineOpening = 0
  if (!isAll) {
    const canonicalOutstanding = Number(client.outstanding || 0)
    const lifetimeNet = combinedTxns.reduce((sum, t) => sum + getLedgerTxDelta(t), 0)
    const diff = canonicalOutstanding - lifetimeNet
    if (Math.abs(diff) >= 1) {
      baselineOpening = diff
    }
  }

  let openingBalance = baselineOpening
  if (!isAll) {
    openingBalance = combinedTxns.reduce((acc, tx) => {
      const d = getTxDate(tx)
      if (!d || d >= startDate) return acc
      return acc + getLedgerTxDelta(tx)
    }, baselineOpening)
  }

  const inRangeTxns = combinedTxns.filter((tx) => {
    const d = getTxDate(tx)
    return d && d >= startDate && d <= endDate
  })

  let running = openingBalance
  let totalBilled = 0
  let totalPaid = 0

  inRangeTxns.forEach((tx) => {
    const delta = getLedgerTxDelta(tx)
    running += delta
    if (delta >= 0) {
      totalBilled += delta
    } else {
      totalPaid += Math.abs(delta)
    }
  })

  return {
    inRangeTxns,
    openingBalance,
    totalBilled,
    totalPaid,
    closingBalance: running,
    entriesCount: inRangeTxns.length,
  }
}
