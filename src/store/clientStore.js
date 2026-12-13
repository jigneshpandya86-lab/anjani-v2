import { create } from 'zustand'
import {
  collection,
  addDoc,
  onSnapshot,
  query,
  where,
  doc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  orderBy,
  getDoc,
  getDocFromCache,
  limit,
  increment,
  setDoc,
  getDocs,
  deleteField,
  Timestamp,
  startAfter,
} from 'firebase/firestore'
import { db } from '../firebase-config'
import { DEFAULT_SKU, getSkuMeta, WATER_SKUS } from '../constants/skus'
import { findMatchingSku } from '../utils/skuAliasUtils'
import { consolidateRetailSales, normalizeDeliveryTime } from '../utils/salesBatchUtils'
import { DEFAULT_ACCOUNTS } from '../constants/accounts'
import {
  normalizeOrderWriteData,
  normalizeOrderDoc,
  getOrderSortTime,
  formatPaymentNarration,
} from '../utils/orderUtils'

export { normalizeOrderWriteData, normalizeOrderDoc, getOrderSortTime }
import { ensureEnglishText, normalizeDigits } from '../utils/textUtils'
import { normalizeCoordinate } from '../utils/locationUtils'
import { findMatchingClient } from '../utils/clientMatchingUtils'
import { buildClientSearchIndexFields, extractSearchTermsForRemoteQuery } from '../utils/clientIndexUtils'
import { readIdbCache, writeIdbCache } from '../utils/idbCache'
import { detectRuleConflict } from '../utils/aiMemoryUtils'
import {
  DEFAULT_STAFF,
  getStaffList,
  updateStaffProfile as updateStaffProfileApi,
  addStaffMember as addStaffMemberApi,
  deleteStaffMember as deleteStaffMemberApi,
  recordStaffAdvance as recordStaffAdvanceApi,
  updateStaffTransaction as updateStaffTransactionApi,
  deleteStaffTransaction as deleteStaffTransactionApi,
  settleStaffSalary as settleStaffSalaryApi,
  updateSalarySettlement as updateSalarySettlementApi,
  deleteSalarySettlement as deleteSalarySettlementApi,
  restoreExcessAdvance as restoreExcessAdvanceApi,
} from '../services/staffSalaryService'
import {
  createStaffTaskInDb,
  sendTaskFollowUpSms,
} from '../services/taskService'

const digitsOnly = (value) =>
  Array.from(normalizeDigits(String(value || '')))
    .filter((ch) => ch >= '0' && ch <= '9')
    .join('')

const isOfflineMode = () =>
  typeof navigator !== 'undefined' && navigator.onLine === false

const awaitOfflineAwareWrite = async (writePromise, fallbackResult = { offlineQueued: true }) => {
  if (!isOfflineMode()) {
    return await writePromise
  }
  Promise.resolve(writePromise).catch(() => {})
  return await Promise.race([
    writePromise,
    new Promise((resolve) => setTimeout(() => resolve({ ...fallbackResult, offlineQueued: true }), 250)),
  ])
}

/**
 * Verifies how much active invoiced balance remains in `payments` for a given order
 * before posting a reversal or decrementing `customers/{id}.outstanding`.
 * Prevents double-reversal when an order's invoice was already deleted or never posted.
 */
async function resolveReversibleOrderInvoiceAmount({
  clientId,
  orderId,
  docId,
  expectedAmount,
}) {
  const targetAmt = Math.max(0, Number(expectedAmount) || 0)
  if (!clientId || targetAmt <= 0) return 0

  const matchKeys = [orderId, docId]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
  if (matchKeys.length === 0) return targetAmt

  try {
    const snap = await getDocs(
      query(collection(db, 'payments'), where('clientId', '==', clientId)),
    )
    if (!snap || (typeof snap.forEach !== 'function' && !Array.isArray(snap.docs))) {
      return targetAmt
    }

    let invoiced = 0
    let reversed = 0
    const inspectRow = (raw) => {
      const p = typeof raw?.data === 'function' ? raw.data() : raw
      if (!p) return
      const pOrderId = String(p.orderId || '').trim()
      const pNarr = String(p.narration || p.note || '')
      const matches = matchKeys.some(
        (key) => (pOrderId && pOrderId === key) || (pNarr && pNarr.includes(key)),
      )
      if (!matches) return
      const amt = Math.abs(Number(p.amount) || 0)
      if (p.type === 'invoice') invoiced += amt
      else if (p.type === 'reversal') reversed += amt
    }

    if (typeof snap.forEach === 'function') snap.forEach(inspectRow)
    else snap.docs.forEach(inspectRow)

    const remaining = Math.max(0, invoiced - reversed)
    return Math.min(targetAmt, remaining)
  } catch (err) {
    console.warn('[OrderReversal] Failed checking existing order invoices:', err)
    return targetAmt
  }
}

let stockUnsubscribe = null
let stockSubscriberCount = 0
let hasAutoReconciledStock = false
let leadsUnsubscribe = null
let leadsSubscriberCount = 0
let accountsUnsubscribe = null
let accountsSubscriberCount = 0
let aiMemoriesUnsubscribe = null
let aiMemoriesSubscriberCount = 0
let aiFeedbacksUnsubscribe = null
let aiFeedbacksSubscriberCount = 0
let staffUnsubscribe = null
let staffSubscriberCount = 0
let staffTransactionsUnsubscribe = null
let staffTransactionsSubscriberCount = 0
let salarySettlementsUnsubscribe = null
let salarySettlementsSubscriberCount = 0
let jobsUnsubscribe = null
let jobsSubscriberCount = 0
let expensesDataUnsubscribe = null
let expensesDataSubscriberCount = 0

export const DEFAULT_EXPENSE_CATEGORIES = [
  'Salary',
  'Rent',
  'Electricity',
  'Fuel / Transport',
  'Maintenance',
  'Raw Material',
  'Packaging',
  'Miscellaneous',
]
const STOCK_SUMMARY_DOC = doc(db, 'meta', 'stockSummary')
const ACCOUNTS_SUMMARY_DOC = doc(db, 'meta', 'accountsSummary')
const RECENT_STOCK_ENTRIES_LIMIT = 300
let liveStockEntriesCache = []
let olderStockEntriesCache = []

const getStockSortTime = (value) => {
  if (!value) return 0
  if (value?.toMillis) return value.toMillis()
  if (value?.seconds) return value.seconds * 1000
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'string') {
    const ddmmyyyy = value.match(/^(\d{2})-(\d{2})-(\d{4})$/)
    if (ddmmyyyy) {
      const [, dd, mm, yyyy] = ddmmyyyy
      return new Date(`${yyyy}-${mm}-${dd}T00:00:00`).getTime()
    }
    return new Date(value).getTime()
  }
  return 0
}

const normalizeStockEntry = (raw) => {
  const hasLegacyProducedDelivered =
    raw.produced !== undefined || raw.delivered !== undefined
  const hasDirectQty =
    raw.qty !== undefined || raw.boxes !== undefined || raw.quantity !== undefined

  if (hasLegacyProducedDelivered && !hasDirectQty) {
    const producedCount = Number(raw.produced) || 0
    const deliveredCount = Number(raw.delivered) || 0
    const title = raw.customer || raw.clientName || 'Legacy Entry'
    return {
      ...raw,
      narration:
        raw.narration || `${title} - Produced ${producedCount} Delivered ${deliveredCount}`,
      produced: producedCount,
      delivered: deliveredCount,
      qty: producedCount - deliveredCount,
      type: 'old_job',
      date: raw.date,
    }
  }

  return {
    ...raw,
    narration: raw.narration || raw.note || '',
    qty: Number(raw.qty || raw.boxes || raw.quantity) || 0,
    sku: raw.sku || 'Anjani 200ml',
    rate: Number(raw.rate) || 0,
    date: raw.date || raw.createdAt,
    type: raw.type || 'entry',
  }
}

const mergeAndSortStockEntries = (liveEntries, olderEntries) => {
  const byId = new Map()
  olderEntries.forEach((e) => { if (e?.id) byId.set(e.id, e) })
  liveEntries.forEach((e) => { if (e?.id) byId.set(e.id, e) })
  return Array.from(byId.values()).sort((a, b) => {
    const primaryDiff = getStockSortTime(b.date) - getStockSortTime(a.date)
    if (primaryDiff !== 0) return primaryDiff
    return getStockSortTime(b.createdAt) - getStockSortTime(a.createdAt)
  })
}

const getOrderClientName = async (order, clients = []) => {
  const normalizeName = (value) => {
    if (typeof value !== 'string') return ''
    return value.trim()
  }

  const fromOrder = [
    order?.clientName,
    order?.customerName,
    order?.client?.name,
    order?.customer?.name,
    typeof order?.customer === 'string' ? order.customer : '',
    typeof order?.client === 'string' ? order.client : '',
    order?.name,
  ]
    .map(normalizeName)
    .find(Boolean)

  if (fromOrder) return fromOrder

  const rawClientId =
    order?.clientId ||
    order?.customerId ||
    order?.client?.id ||
    order?.customer?.id ||
    order?.client_id ||
    order?.customer_id

  const clientId = rawClientId ? String(rawClientId).trim() : ''
  if (!clientId) return ''

  const fromStore = clients.find((client) => String(client.id).trim() === clientId)?.name
  if (fromStore) return normalizeName(fromStore)

  const customerSnap = await getDoc(doc(db, 'customers', clientId))
  return customerSnap.exists() ? normalizeName(customerSnap.data()?.name) : ''
}

const formatOrderNarration = (prefix, orderRef, clientName, totalQty = 0) => {
  const qtyTag = Number(totalQty) > 0 ? ` (${Number(totalQty)} Box)` : ''
  return clientName
    ? `${prefix}: ${orderRef}${qtyTag} • ${clientName}`
    : `${prefix}: ${orderRef}${qtyTag}`
}

const buildClientShortId = (clientDocId) => {
  const safeId = String(clientDocId || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
  return `CLT-${safeId.slice(0, 6).padEnd(6, '0')}`
}

const getLegacyLocationCleanupPatch = () => ({
  googleMap: deleteField(),
  googleLocation: deleteField(),
  locationName: deleteField(),
})

const normalizeClientDoc = (id, raw = {}) => ({
  id,
  ...raw,
  name: raw.name || 'Unnamed',
  outstanding: raw.outstanding || 0,
  rate: Number(raw.rate) || 0,
  location: String(
    raw.location ||
      raw.googleLocation ||
      raw.locationName ||
      raw.mapLink ||
      raw.googleMap ||
      '',
  ).trim(),
  mapLink: String(raw.mapLink || raw.googleMap || '').trim(),
  locationLat: normalizeCoordinate(raw.locationLat ?? raw.lat),
  locationLng: normalizeCoordinate(raw.locationLng ?? raw.lng),
})

export const useClientStore = create((set, get) => ({
  userRole: null,
  clients: [],
  hasMoreClients: false,
  loadingMoreClients: false,
  searchingClientsRemote: false,
  _lastClientDoc: null,
  orders: [],
  hasMoreOrders: true,
  loadingOlderOrders: false,
  _lastOrderDoc: null,
  stockEntries: [],
  hasMoreStock: true,
  loadingMoreStock: false,
  _lastStockDoc: null,
  stockTotal: 0,
  stockSummary: {},
  leads: [],
  loading: false,
  paymentSettings: {
    qrImageDataUrl: null,
    upiId: '',
    payeeName: 'Annapurna Foods',
  },
  aiDrawerOpen: false,
  aiPrefillPrompt: '',
  aiPrefillFile: null,
  aiSettings: {
    activeModel: 'gemini-4-hydrogen',
    fallbackModel: 'gemini-3.6-flash',
    maxOutputTokens: 1200,
  },
  aiMemories: [],
  aiMemoriesLoading: false,
  aiFeedbacks: [],
  aiFeedbacksLoading: false,
  placedAiDrafts: {},
  markAiDraftPlaced: (draftMsgId, orderObj) =>
    set((state) => ({
      placedAiDrafts: {
        ...(state.placedAiDrafts || {}),
        [draftMsgId]: orderObj,
      },
    })),
  accountsList: DEFAULT_ACCOUNTS,
  accountsSummary: {
    nilesh: 0,
    hiteshbhai: 0,
    counter: 0,
    bank: 0,
  },
  accountsLoading: false,
  staffList: DEFAULT_STAFF,
  staffLoading: false,
  staffTransactions: [],
  staffTransactionsLoading: false,
  salarySettlements: [],
  salarySettlementsLoading: false,
  jobs: [],
  jobsLoading: false,
  expenses: [],
  expensesLoading: true,
  expensesLoaded: false,
  recurringExpenses: [],
  recurringExpensesLoading: true,
  recurringExpensesLoaded: false,
  expenseCategories: [],
  expenseCategoriesLoading: true,
  expenseCategoriesLoaded: false,
  expenseFinanceOrders: [],
  expenseFinancePayments: [],
  expenseFinanceLoading: true,
  expenseFinanceLoaded: false,

  fetchUserRole: async (uid) => {
    if (!uid) {
      set({ userRole: null })
      return
    }

    // 1. Fast path: check localStorage cache
    try {
      const cached = window.localStorage.getItem(`anjani_user_role_${uid}`)
      if (cached) {
        set({ userRole: cached })
      }
    } catch (_e) {
      // Ignore localStorage read errors
    }

    const userRef = doc(db, 'users', uid)

    // 2. Fast path: check local Firestore IndexedDB cache
    try {
      const cachedDoc = await getDocFromCache(userRef)
      if (cachedDoc.exists()) {
        const role = cachedDoc.data().role || 'staff'
        set({ userRole: role })
        try {
          window.localStorage.setItem(`anjani_user_role_${uid}`, role)
        } catch (_storageErr) {
          // Ignore localStorage write errors
        }
      }
    } catch (_cacheErr) {
      // Document not yet in IndexedDB cache, will fetch from server
    }

    // 3. Server sync with a fast 2.5s timeout (never block for 1-2 minutes)
    try {
      const fetchPromise = getDoc(userRef)
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('fetchUserRole timeout')), 2500),
      )
      const userDoc = await Promise.race([fetchPromise, timeoutPromise])
      if (userDoc.exists()) {
        const role = userDoc.data().role || 'staff'
        set({ userRole: role })
        try {
          window.localStorage.setItem(`anjani_user_role_${uid}`, role)
        } catch (_storageErr) {
          // Ignore localStorage write errors
        }
      } else {
        const currentRole = get().userRole
        if (!currentRole) set({ userRole: 'staff' })
      }
    } catch (_err) {
      const currentRole = get().userRole
      if (!currentRole) {
        set({ userRole: 'staff' })
      }
    }
  },

  fetchStock: () => {
    stockSubscriberCount += 1

    if (!stockUnsubscribe) {
      if ((get().stockEntries || []).length === 0) {
        readIdbCache('stock_cache_v1')
          .then((cached) => {
            if (Array.isArray(cached) && cached.length > 0 && (get().stockEntries || []).length === 0) {
              set({ stockEntries: cached })
            }
          })
          .catch(() => {})
      }
      const q = query(
        collection(db, 'stock'),
        orderBy('createdAt', 'desc'),
        limit(RECENT_STOCK_ENTRIES_LIMIT),
      )
      stockUnsubscribe = onSnapshot(q, (snapshot) => {
        liveStockEntriesCache = snapshot.docs.map((d) =>
          normalizeStockEntry({ id: d.id, ...d.data() }),
        )
        const lastDoc = snapshot.docs[snapshot.docs.length - 1] || null
        const merged = mergeAndSortStockEntries(liveStockEntriesCache, olderStockEntriesCache)
        if (liveStockEntriesCache.length > 0) {
          writeIdbCache('stock_cache_v1', liveStockEntriesCache.slice(0, 100)).catch(() => {})
        }
        set((state) => ({
          stockEntries: merged,
          _lastStockDoc: state._lastStockDoc || lastDoc,
          hasMoreStock: state.hasMoreStock && snapshot.docs.length === RECENT_STOCK_ENTRIES_LIMIT,
        }))
      })
    }

    return () => {
      stockSubscriberCount = Math.max(0, stockSubscriberCount - 1)
      if (stockSubscriberCount === 0 && stockUnsubscribe) {
        stockUnsubscribe()
        stockUnsubscribe = null
      }
    }
  },

  fetchStockRange: async (targetStartDate) => {
    const state = get()
    if (!targetStartDate || state.loadingMoreStock || !state.hasMoreStock) return

    const toDateKey = (val) => {
      const ms = getStockSortTime(val)
      if (!ms || Number.isNaN(ms)) return ''
      const d = new Date(ms)
      const y = d.getFullYear()
      const m = String(d.getMonth() + 1).padStart(2, '0')
      const day = String(d.getDate()).padStart(2, '0')
      return `${y}-${m}-${day}`
    }

    const currentEntries = state.stockEntries || []
    const earliestLoaded = currentEntries
      .map((e) => toDateKey(e.date || e.createdAt))
      .filter(Boolean)
      .sort()[0]

    if (earliestLoaded && earliestLoaded <= targetStartDate) return

    let cursor = state._lastStockDoc
    if (!cursor) return

    set({ loadingMoreStock: true })
    try {
      let pagesFetched = 0
      let hasMore = true
      let reachedTarget = false

      while (cursor && hasMore && !reachedTarget && pagesFetched < 10) {
        const q = query(
          collection(db, 'stock'),
          orderBy('createdAt', 'desc'),
          startAfter(cursor),
          limit(RECENT_STOCK_ENTRIES_LIMIT),
        )
        const snap = await getDocs(q)
        pagesFetched += 1
        if (snap.empty) {
          hasMore = false
          break
        }

        const pageEntries = snap.docs.map((d) =>
          normalizeStockEntry({ id: d.id, ...d.data() }),
        )
        olderStockEntriesCache = [...olderStockEntriesCache, ...pageEntries]
        cursor = snap.docs[snap.docs.length - 1]
        hasMore = snap.docs.length === RECENT_STOCK_ENTRIES_LIMIT

        const pageEarliest = pageEntries
          .map((e) => toDateKey(e.date || e.createdAt))
          .filter(Boolean)
          .sort()[0]
        if (pageEarliest && pageEarliest <= targetStartDate) {
          reachedTarget = true
        }
      }

      set({
        stockEntries: mergeAndSortStockEntries(liveStockEntriesCache, olderStockEntriesCache),
        _lastStockDoc: cursor,
        hasMoreStock: hasMore,
        loadingMoreStock: false,
      })
    } catch (err) {
      console.warn('Failed to fetch historical stock range:', err)
      set({ loadingMoreStock: false })
    }
  },

  fetchStockTotal: () => {
    return onSnapshot(STOCK_SUMMARY_DOC, async (summarySnap) => {
      if (summarySnap.exists()) {
        const data = summarySnap.data() || {}
        let storedTotal = Number(data.totalQty) || 0
        const bySku = data.bySku || data.skus || {}
        const sumBySku = Object.values(bySku).reduce((s, v) => s + (Number(v) || 0), 0)
        if (storedTotal === 0 && sumBySku > 0) {
          storedTotal = sumBySku
        }
        console.log('[Stock] Current summary doc:', {
          totalQty: storedTotal,
          bySku,
        })
        set({ stockTotal: storedTotal, stockSummary: bySku })

        // Auto-reconcile in background once per session, or if SKUs are missing, or total has drifted
        const isMissingSkus = WATER_SKUS.some((s) => bySku[s.label] === undefined)
        const hasDrift = Math.abs(storedTotal - sumBySku) > 0.001
        if (!hasAutoReconciledStock || isMissingSkus || hasDrift) {
          hasAutoReconciledStock = true
          setTimeout(() => {
            get().recalculateStockTotal().catch((err) => {
              console.warn('[Stock] Auto-reconciliation check failed:', err)
            })
          }, 600)
        }
        return
      }
      hasAutoReconciledStock = true
      get().recalculateStockTotal()
    })
  },

  recalculateStockTotal: async () => {
    set({ loading: true })
    try {
      const fullSnap = await getDocs(query(collection(db, 'stock')))
      const bySku = WATER_SKUS.reduce((acc, s) => {
        acc[s.label] = 0
        return acc
      }, {})
      let computedTotal = 0

      fullSnap.docs.forEach((d) => {
        const raw = d.data()
        const hasLegacyProducedDelivered = raw.produced !== undefined || raw.delivered !== undefined
        let qty = 0
        if (hasLegacyProducedDelivered && raw.qty === undefined) {
          qty = (Number(raw.produced) || 0) - (Number(raw.delivered) || 0)
        } else {
          qty = Number(raw.qty || raw.boxes || raw.quantity) || 0
        }
        computedTotal += qty
        const meta = getSkuMeta(raw.sku || raw.product || DEFAULT_SKU)
        const skuLabel = meta?.label || DEFAULT_SKU
        bySku[skuLabel] = (bySku[skuLabel] || 0) + qty
      })

      console.log(
        '[Stock] Auto-reconciled summary from',
        fullSnap.docs.length,
        'entries:',
        computedTotal,
        bySku,
      )
      await setDoc(
        STOCK_SUMMARY_DOC,
        { totalQty: computedTotal, bySku, lastReconciledAt: serverTimestamp() },
        { merge: true },
      )
      set({ stockTotal: computedTotal, stockSummary: bySku, loading: false })
      return { computedTotal, bySku }
    } catch (error) {
      console.error('Failed to recalculate stock:', error)
      set({ loading: false })
      throw error
    }
  },

  fetchAccountsSummary: () => {
    accountsSubscriberCount += 1
    if (!accountsUnsubscribe) {
      readIdbCache('accounts_summary_v1')
        .then((cached) => {
          if (cached && typeof cached === 'object') {
            set({ accountsSummary: cached, accountsLoading: false })
          }
        })
        .catch(() => {})
      set({ accountsLoading: true })
      accountsUnsubscribe = onSnapshot(
        ACCOUNTS_SUMMARY_DOC,
        (snapshot) => {
          if (snapshot.exists()) {
            const data = snapshot.data() || {}
            const rawBalances = data.balances || data || {}
            const balances = {
              nilesh: Number(rawBalances.nilesh) || 0,
              hiteshbhai: Number(rawBalances.hiteshbhai) || 0,
              counter: Number(rawBalances.counter) || 0,
              bank: Number(rawBalances.bank) || 0,
            }
            writeIdbCache('accounts_summary_v1', balances).catch(() => {})
            set({ accountsSummary: balances, accountsLoading: false })
          } else {
            const initialBalances = { nilesh: 0, hiteshbhai: 0, counter: 0, bank: 0 }
            setDoc(
              ACCOUNTS_SUMMARY_DOC,
              { balances: initialBalances, updatedAt: serverTimestamp() },
              { merge: true },
            ).catch((err) => {
              console.error('Failed to init accounts summary doc:', err)
            })
            set({ accountsSummary: initialBalances, accountsLoading: false })
          }
        },
        (error) => {
          console.error('Error fetching accounts summary:', error)
          set({ accountsLoading: false })
        },
      )
    }

    return () => {
      accountsSubscriberCount = Math.max(0, accountsSubscriberCount - 1)
      if (accountsSubscriberCount === 0 && accountsUnsubscribe) {
        accountsUnsubscribe()
        accountsUnsubscribe = null
      }
    }
  },

  recordAccountTransfer: async ({ fromAccountId, toAccountId, amount, notes, date }) => {
    const numAmount = Number(amount)
    if (!fromAccountId || !toAccountId) {
      throw new Error('Both Source and Destination accounts are required')
    }
    if (fromAccountId === toAccountId) {
      throw new Error('Source and destination accounts must be different')
    }
    if (!numAmount || numAmount <= 0) {
      throw new Error('Please enter a valid transfer amount')
    }

    const transferDate = date ? new Date(date) : new Date()

    const transferPayload = {
      fromAccountId,
      toAccountId,
      amount: numAmount,
      notes: notes ? notes.trim() : '',
      date: Timestamp.fromDate(transferDate),
      createdAt: serverTimestamp(),
    }
    await addDoc(collection(db, 'account_transfers'), transferPayload)

    await setDoc(
      ACCOUNTS_SUMMARY_DOC,
      {
        balances: {
          [fromAccountId]: increment(-numAmount),
          [toAccountId]: increment(numAmount),
        },
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    )

    return transferPayload
  },

  addExpense: async ({ amount, category, accountId, note, date }) => {
    const numAmount = Number(amount)
    if (!numAmount || numAmount <= 0) throw new Error('Valid expense amount is required')
    const targetAccountId = accountId || 'counter'
    let entryDate = new Date()
    if (date instanceof Date && !isNaN(date.getTime())) {
      entryDate = date
    } else if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
      const [y, m, d] = date.trim().split('-').map(Number)
      const now = new Date()
      if (y === now.getFullYear() && m === (now.getMonth() + 1) && d === now.getDate()) {
        entryDate = now
      } else {
        entryDate = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds())
      }
    } else if (date) {
      const parsed = new Date(date)
      if (!isNaN(parsed.getTime())) entryDate = parsed
    }
    const payload = {
      amount: numAmount,
      category: category || 'Miscellaneous',
      accountId: targetAccountId,
      date: Timestamp.fromDate(entryDate),
      note: note ? String(note).trim() : '',
      createdAt: serverTimestamp(),
    }
    const ref = await addDoc(collection(db, 'expenses'), payload)
    await get().recordExpenseAccountDebit(targetAccountId, numAmount)
    return { id: ref.id, ...payload }
  },

  recordExpenseAccountDebit: async (accountId, amount) => {
    const numAmount = Number(amount)
    if (!accountId || !numAmount || numAmount <= 0) return
    await setDoc(
      ACCOUNTS_SUMMARY_DOC,
      {
        balances: {
          [accountId]: increment(-numAmount),
        },
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    )
  },

  recordExpenseAccountCredit: async (accountId, amount) => {
    const numAmount = Number(amount)
    if (!accountId || !numAmount || numAmount <= 0) return
    await setDoc(
      ACCOUNTS_SUMMARY_DOC,
      {
        balances: {
          [accountId]: increment(numAmount),
        },
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    )
  },

  updateAccountBalanceDirect: async (accountId, newBalance) => {
    const num = Number(newBalance) || 0
    await setDoc(
      ACCOUNTS_SUMMARY_DOC,
      {
        balances: {
          [accountId]: num,
        },
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    )
  },

  deleteAccountTransfer: async (transferId) => {
    const ref = doc(db, 'account_transfers', transferId)
    const snap = await getDoc(ref)
    if (!snap.exists()) return

    const data = snap.data()
    const amount = Number(data.amount) || 0
    const fromAcc = data.fromAccountId
    const toAcc = data.toAccountId

    if (amount > 0 && fromAcc && toAcc) {
      await setDoc(
        ACCOUNTS_SUMMARY_DOC,
        {
          balances: {
            [fromAcc]: increment(amount),
            [toAcc]: increment(-amount),
          },
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      )
    }

    await deleteDoc(ref)
  },

  updateAccountTransfer: async (
    transferId,
    { fromAccountId, toAccountId, amount, notes, date },
  ) => {
    const ref = doc(db, 'account_transfers', transferId)
    const snap = await getDoc(ref)
    if (!snap.exists()) throw new Error('Transfer record not found')

    const oldData = snap.data()
    const oldAmount = Number(oldData.amount) || 0
    const oldFrom = oldData.fromAccountId
    const oldTo = oldData.toAccountId

    const newAmount = Number(amount)
    const newFrom = fromAccountId || oldFrom
    const newTo = toAccountId || oldTo

    if (!newAmount || newAmount <= 0) throw new Error('Invalid transfer amount')
    if (newFrom === newTo) throw new Error('Source and destination accounts must be different')

    const deltas = {}
    if (oldFrom) deltas[oldFrom] = (deltas[oldFrom] || 0) + oldAmount
    if (oldTo) deltas[oldTo] = (deltas[oldTo] || 0) - oldAmount
    deltas[newFrom] = (deltas[newFrom] || 0) - newAmount
    deltas[newTo] = (deltas[newTo] || 0) + newAmount

    const firestoreIncrements = {}
    for (const [acc, delta] of Object.entries(deltas)) {
      if (delta !== 0) {
        firestoreIncrements[acc] = increment(delta)
      }
    }

    if (Object.keys(firestoreIncrements).length > 0) {
      await setDoc(
        ACCOUNTS_SUMMARY_DOC,
        {
          balances: firestoreIncrements,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      )
    }

    const payload = {
      fromAccountId: newFrom,
      toAccountId: newTo,
      amount: newAmount,
      notes: notes ? notes.trim() : '',
      updatedAt: serverTimestamp(),
    }
    if (date) {
      payload.date = Timestamp.fromDate(new Date(date))
    }

    await updateDoc(ref, payload)
  },

  deleteAccountExpense: async (expenseId) => {
    const ref = doc(db, 'expenses', expenseId)
    const snap = await getDoc(ref)
    if (!snap.exists()) return

    const data = snap.data()
    const amount = Number(data.amount) || 0
    const accId = data.accountId || 'counter'

    if (amount > 0 && accId) {
      await get().recordExpenseAccountCredit(accId, amount)
    }

    await deleteDoc(ref)
  },

  updateAccountExpense: async (
    expenseId,
    { accountId, amount, category, note, date },
  ) => {
    const ref = doc(db, 'expenses', expenseId)
    const snap = await getDoc(ref)
    if (!snap.exists()) throw new Error('Expense record not found')

    const oldData = snap.data()
    const oldAmount = Number(oldData.amount) || 0
    const oldAcc = oldData.accountId || 'counter'

    const newAmount = Number(amount)
    const newAcc = accountId || oldAcc

    if (!newAmount || newAmount <= 0) throw new Error('Invalid expense amount')

    const deltas = {}
    deltas[oldAcc] = (deltas[oldAcc] || 0) + oldAmount
    deltas[newAcc] = (deltas[newAcc] || 0) - newAmount

    const firestoreIncrements = {}
    for (const [acc, delta] of Object.entries(deltas)) {
      if (delta !== 0) {
        firestoreIncrements[acc] = increment(delta)
      }
    }

    if (Object.keys(firestoreIncrements).length > 0) {
      await setDoc(
        ACCOUNTS_SUMMARY_DOC,
        {
          balances: firestoreIncrements,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      )
    }

    const payload = {
      accountId: newAcc,
      amount: newAmount,
      category: category || oldData.category || 'General',
      note: note ? note.trim() : '',
      updatedAt: serverTimestamp(),
    }
    if (date) {
      payload.date = Timestamp.fromDate(new Date(date))
    }

    await updateDoc(ref, payload)
  },

  updatePaymentAccountEntry: async (
    paymentId,
    { amount, note, date, accountId },
  ) => {
    const ref = doc(db, 'payments', paymentId)
    const snap = await getDoc(ref)
    if (!snap.exists()) throw new Error('Payment record not found')

    const oldData = snap.data()
    const oldAmount = Number(oldData.amount) || 0
    const oldAcc =
      oldData.accountId ||
      (oldData.method === 'upi' || oldData.method === 'online' ? 'bank' : 'counter')

    const newAmount = Number(amount)
    const newAcc = accountId || oldAcc

    if (!newAmount || newAmount <= 0) throw new Error('Invalid payment amount')

    if (oldData.clientId && oldData.type === 'payment') {
      const diff = newAmount - oldAmount
      if (diff !== 0) {
        await updateDoc(doc(db, 'customers', oldData.clientId), {
          outstanding: increment(-diff),
        })
      }
    }

    const deltas = {}
    deltas[oldAcc] = (deltas[oldAcc] || 0) - oldAmount
    deltas[newAcc] = (deltas[newAcc] || 0) + newAmount

    const firestoreIncrements = {}
    for (const [acc, delta] of Object.entries(deltas)) {
      if (delta !== 0) firestoreIncrements[acc] = increment(delta)
    }

    if (Object.keys(firestoreIncrements).length > 0) {
      await setDoc(
        ACCOUNTS_SUMMARY_DOC,
        {
          balances: firestoreIncrements,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      )
    }

    const resolvedClientName =
      oldData.clientName ||
      (get().clients || []).find((c) => c.id === oldData.clientId)?.name ||
      ''
    const effectiveDate = date
      ? new Date(date)
      : oldData.date?.toDate
      ? oldData.date.toDate()
      : oldData.date
      ? new Date(oldData.date)
      : new Date()
    const autoNarration = formatPaymentNarration(resolvedClientName, effectiveDate, note)
    const nextNarration = autoNarration

    const payload = {
      amount: newAmount,
      accountId: newAcc,
      clientName: resolvedClientName,
      narration: nextNarration,
      note: note ? note.trim() : oldData.note || autoNarration,
      updatedAt: serverTimestamp(),
    }
    if (date) {
      payload.date = Timestamp.fromDate(new Date(date))
    }

    await updateDoc(ref, payload)
  },

  addStockManual: async (qty, narration, sku = 'Anjani 200ml') => {
    const parsedQty = Number(qty) || 0
    const meta = getSkuMeta(sku || 'Anjani 200ml')
    const skuLabel = meta?.label || 'Anjani 200ml'
    await addDoc(collection(db, 'stock'), {
      qty: parsedQty,
      sku: skuLabel,
      narration: narration || `Manual Addition (${skuLabel})`,
      type: 'addition',
      date: serverTimestamp(),
      createdAt: serverTimestamp(),
    })
    await setDoc(
      STOCK_SUMMARY_DOC,
      {
        totalQty: increment(parsedQty),
        [`bySku.${skuLabel}`]: increment(parsedQty),
      },
      { merge: true },
    )
    set((state) => ({
      stockTotal: (Number(state.stockTotal) || 0) + parsedQty,
      stockSummary: {
        ...state.stockSummary,
        [skuLabel]: (Number(state.stockSummary?.[skuLabel]) || 0) + parsedQty,
      },
    }))
  },

  addStockBatch: async (entries, defaultNarration = 'Stock Inward') => {
    let netTotal = 0
    const skuDeltas = {}
    for (const entry of entries) {
      const parsedQty = Number(entry.qty) || 0
      if (parsedQty === 0) continue
      const meta = getSkuMeta(entry.sku || DEFAULT_SKU)
      const skuLabel = meta?.label || DEFAULT_SKU
      await addDoc(collection(db, 'stock'), {
        qty: parsedQty,
        sku: skuLabel,
        narration: entry.narration || defaultNarration || `Stock Inward (${skuLabel})`,
        type: parsedQty > 0 ? 'addition' : 'dispatch',
        date: serverTimestamp(),
        createdAt: serverTimestamp(),
      })
      netTotal += parsedQty
      skuDeltas[skuLabel] = (skuDeltas[skuLabel] || 0) + parsedQty
    }
    if (netTotal !== 0) {
      const updatePayload = { totalQty: increment(netTotal) }
      Object.entries(skuDeltas).forEach(([label, delta]) => {
        updatePayload[`bySku.${label}`] = increment(delta)
      })
      await setDoc(STOCK_SUMMARY_DOC, updatePayload, { merge: true })
      set((state) => {
        const nextSummary = { ...state.stockSummary }
        Object.entries(skuDeltas).forEach(([label, delta]) => {
          nextSummary[label] = (Number(nextSummary[label]) || 0) + delta
        })
        return {
          stockTotal: (Number(state.stockTotal) || 0) + netTotal,
          stockSummary: nextSummary,
        }
      })
    }
  },

  deleteStockEntry: async (id) => {
    const stockRef = doc(db, 'stock', id)
    const stockSnap = await getDoc(stockRef)
    if (!stockSnap.exists()) return

    const raw = stockSnap.data()
    const hasLegacyProducedDelivered = raw.produced !== undefined || raw.delivered !== undefined
    const qtyDelta =
      hasLegacyProducedDelivered && raw.qty === undefined
        ? (Number(raw.produced) || 0) - (Number(raw.delivered) || 0)
        : Number(raw.qty || raw.boxes || raw.quantity) || 0
    const meta = getSkuMeta(raw.sku || raw.product || 'Anjani 200ml')
    const skuLabel = meta?.label || 'Anjani 200ml'

    await deleteDoc(stockRef)
    olderStockEntriesCache = olderStockEntriesCache.filter((e) => e.id !== id)
    await setDoc(
      STOCK_SUMMARY_DOC,
      {
        totalQty: increment(-qtyDelta),
        [`bySku.${skuLabel}`]: increment(-qtyDelta),
      },
      { merge: true },
    )
    set((state) => ({
      stockTotal: (Number(state.stockTotal) || 0) - qtyDelta,
      stockSummary: {
        ...state.stockSummary,
        [skuLabel]: (Number(state.stockSummary?.[skuLabel]) || 0) - qtyDelta,
      },
    }))
  },

  fetchPaymentSettings: async () => {
    try {
      const snap = await getDoc(doc(db, 'config', 'paymentSettings'))
      if (snap.exists()) {
        const data = snap.data()
        set({
          paymentSettings: {
            qrImageDataUrl: data.qrImageDataUrl || null,
            upiId: data.upiId || '',
            payeeName: data.payeeName || 'Annapurna Foods',
          },
        })
      }
    } catch (err) {
      console.error('Failed to fetch payment settings:', err)
    }
  },

  savePaymentSettings: async (settings) => {
    try {
      await setDoc(
        doc(db, 'config', 'paymentSettings'),
        {
          ...settings,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      )
      set((state) => ({
        paymentSettings: {
          ...state.paymentSettings,
          ...settings,
        },
      }))
    } catch (err) {
      console.error('Failed to save payment settings:', err)
      throw err
    }
  },

  setAiDrawerOpen: (open, initialPrompt = '', initialFile = null) => {
    set({ aiDrawerOpen: open, aiPrefillPrompt: initialPrompt, aiPrefillFile: initialFile })
  },

  setAiPrefill: (initialPrompt = '', initialFile = null) => {
    set({ aiPrefillPrompt: initialPrompt, aiPrefillFile: initialFile })
  },

  clearAiPrefill: () => {
    set({ aiPrefillPrompt: '', aiPrefillFile: null })
  },

  fetchAiSettings: async () => {
    try {
      const snap = await getDoc(doc(db, 'config', 'aiSettings'))
      if (snap.exists()) {
        const data = snap.data()
        set({
          aiSettings: {
            activeModel: data.activeModel || 'gemini-4-hydrogen',
            fallbackModel: data.fallbackModel || 'gemini-3.6-flash',
            maxOutputTokens: data.maxOutputTokens || 1200,
          },
        })
      }
    } catch (err) {
      console.error('Failed to fetch AI settings:', err)
    }
  },

  saveAiSettings: async (settings) => {
    try {
      await setDoc(
        doc(db, 'config', 'aiSettings'),
        {
          ...settings,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      )
      set((state) => ({
        aiSettings: {
          ...state.aiSettings,
          ...settings,
        },
      }))
    } catch (err) {
      console.error('Failed to save AI settings:', err)
      throw err
    }
  },

  fetchAiMemories: () => {
    aiMemoriesSubscriberCount++
    if (aiMemoriesSubscriberCount === 1) {
      if ((get().aiMemories || []).length === 0) {
        readIdbCache('ai_memories_v1')
          .then((cached) => {
            if (Array.isArray(cached) && cached.length > 0 && (get().aiMemories || []).length === 0) {
              set({ aiMemories: cached, aiMemoriesLoading: false })
            }
          })
          .catch(() => {})
      }
      set({ aiMemoriesLoading: true })
      const q = query(collection(db, 'aiMemories'), orderBy('createdAt', 'desc'))
      aiMemoriesUnsubscribe = onSnapshot(
        q,
        (snapshot) => {
          const memories = snapshot.docs.map((d) => ({
            id: d.id,
            ...d.data(),
          }))
          writeIdbCache('ai_memories_v1', memories).catch(() => {})
          set({ aiMemories: memories, aiMemoriesLoading: false })
        },
        (err) => {
          console.error('Failed to subscribe to aiMemories:', err)
          set({ aiMemoriesLoading: false })
        }
      )
    }

    return () => {
      aiMemoriesSubscriberCount--
      if (aiMemoriesSubscriberCount <= 0) {
        aiMemoriesSubscriberCount = 0
        if (aiMemoriesUnsubscribe) {
          aiMemoriesUnsubscribe()
          aiMemoriesUnsubscribe = null
        }
      }
    }
  },

  addAiMemory: async ({ rule, category = 'general_rule', source = 'chat_instruction', metadata = {}, structured = null }) => {
    try {
      const existing = get().aiMemories || []
      const conflict = detectRuleConflict({ rule, category, structured }, existing, get().clients || [])
      let supersededOldId = null

      if (conflict?.hasConflict && conflict.conflictingMemory?.id) {
        supersededOldId = conflict.conflictingMemory.id
        try {
          await updateDoc(doc(db, 'aiMemories', supersededOldId), {
            active: false,
            supersededAt: serverTimestamp(),
            supersededReason: conflict.reason || 'Superseded by newer rule',
          })
          set((state) => ({
            aiMemories: state.aiMemories.map((m) =>
              m.id === supersededOldId ? { ...m, active: false } : m
            ),
          }))
        } catch (supErr) {
          console.warn('Failed to archive superseded rule:', supErr)
        }
      }

      const docPayload = {
        rule: String(rule).trim(),
        category,
        active: true,
        source,
        metadata,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }
      if (structured) {
        docPayload.structured = structured
      }
      if (supersededOldId) {
        docPayload.supersededMemoryId = supersededOldId
      }

      const docRef = await addDoc(collection(db, 'aiMemories'), docPayload)
      const newMemory = {
        id: docRef.id,
        rule: String(rule).trim(),
        category,
        active: true,
        source,
        metadata,
        structured: structured || undefined,
        supersededMemoryId: supersededOldId || undefined,
      }
      set((state) => ({
        aiMemories: [newMemory, ...state.aiMemories.filter((m) => m.id !== docRef.id)],
      }))
      return { ...newMemory, conflict }
    } catch (err) {
      console.error('Failed to save AI memory:', err)
      throw err
    }
  },

  toggleAiMemory: async (id, active) => {
    try {
      await updateDoc(doc(db, 'aiMemories', id), {
        active: Boolean(active),
        updatedAt: serverTimestamp(),
      })
      set((state) => ({
        aiMemories: state.aiMemories.map((m) => (m.id === id ? { ...m, active: Boolean(active) } : m)),
      }))
    } catch (err) {
      console.error('Failed to toggle AI memory:', err)
      throw err
    }
  },

  deleteAiMemory: async (id) => {
    try {
      await deleteDoc(doc(db, 'aiMemories', id))
      set((state) => ({
        aiMemories: state.aiMemories.filter((m) => m.id !== id),
      }))
    } catch (err) {
      console.error('Failed to delete AI memory:', err)
      throw err
    }
  },

  subscribeAiFeedbacks: () => {
    aiFeedbacksSubscriberCount++
    if (aiFeedbacksSubscriberCount === 1) {
      set({ aiFeedbacksLoading: true })
      const q = query(collection(db, 'ai_feedbacks'), orderBy('createdAt', 'desc'))
      aiFeedbacksUnsubscribe = onSnapshot(
        q,
        (snap) => {
          const feedbacks = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
          set({ aiFeedbacks: feedbacks, aiFeedbacksLoading: false })
        },
        (err) => {
          console.error('Failed to subscribe to ai_feedbacks:', err)
          set({ aiFeedbacksLoading: false })
        }
      )
    }

    return () => {
      aiFeedbacksSubscriberCount--
      if (aiFeedbacksSubscriberCount <= 0) {
        aiFeedbacksSubscriberCount = 0
        if (aiFeedbacksUnsubscribe) {
          aiFeedbacksUnsubscribe()
          aiFeedbacksUnsubscribe = null
        }
      }
    }
  },

  fetchAiFeedbacks: async () => {
    set({ aiFeedbacksLoading: true })
    try {
      const q = query(collection(db, 'ai_feedbacks'), orderBy('createdAt', 'desc'))
      const snap = await getDocs(q)
      const feedbacks = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      set({ aiFeedbacks: feedbacks, aiFeedbacksLoading: false })
      return feedbacks
    } catch (err) {
      console.error('Failed to fetch ai_feedbacks:', err)
      set({ aiFeedbacksLoading: false })
      return []
    }
  },

  addAiFeedback: async (feedbackData) => {
    try {
      const payload = {
        ...feedbackData,
        status: feedbackData.status || 'pending_weekly_review',
        createdAt: serverTimestamp(),
      }
      const docRef = await addDoc(collection(db, 'ai_feedbacks'), payload)
      const newFeedback = { id: docRef.id, ...payload }
      set((state) => ({
        aiFeedbacks: [newFeedback, ...(state.aiFeedbacks || []).filter((f) => f.id !== docRef.id)],
      }))
      return newFeedback
    } catch (err) {
      console.error('Failed to add AI feedback:', err)
      throw err
    }
  },

  markAiFeedbackReviewed: async (feedbackId, resolutionNotes = '') => {
    try {
      await updateDoc(doc(db, 'ai_feedbacks', feedbackId), {
        status: 'reviewed',
        reviewedAt: serverTimestamp(),
        resolutionNotes,
      })
      set((state) => ({
        aiFeedbacks: (state.aiFeedbacks || []).map((f) =>
          f.id === feedbackId
            ? { ...f, status: 'reviewed', resolutionNotes, reviewedAt: new Date().toISOString() }
            : f
        ),
      }))
    } catch (err) {
      console.error('Failed to mark AI feedback reviewed:', err)
      throw err
    }
  },

  deleteAiFeedback: async (feedbackId) => {
    try {
      await deleteDoc(doc(db, 'ai_feedbacks', feedbackId))
      set((state) => ({
        aiFeedbacks: (state.aiFeedbacks || []).filter((f) => f.id !== feedbackId),
      }))
    } catch (err) {
      console.error('Failed to delete AI feedback:', err)
      throw err
    }
  },

  clearAllAiFeedbacks: async () => {
    try {
      const snap = await getDocs(collection(db, 'ai_feedbacks'))
      const deletePromises = snap.docs.map((d) => deleteDoc(d.ref))
      await Promise.all(deletePromises)
      set({ aiFeedbacks: [] })
    } catch (err) {
      console.error('Failed to clear all AI feedbacks:', err)
      throw err
    }
  },

  fetchLeads: () => {
    leadsSubscriberCount++
    if (leadsUnsubscribe) return leadsUnsubscribe

    if ((get().leads || []).length === 0) {
      readIdbCache('leads_cache_v1')
        .then((cached) => {
          if (Array.isArray(cached) && cached.length > 0 && (get().leads || []).length === 0) {
            set({ leads: cached })
          }
        })
        .catch(() => {})
    }

    const q = query(collection(db, 'leads'), orderBy('createdAt', 'desc'), limit(100))

    leadsUnsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const fetchedLeads = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
        writeIdbCache('leads_cache_v1', fetchedLeads.slice(0, 100)).catch(() => {})
        set({ leads: fetchedLeads })
      },
      (error) => {
        console.error('Failed to fetch leads:', error)
      },
    )

    return () => {
      leadsSubscriberCount--
      if (leadsSubscriberCount <= 0) {
        if (leadsUnsubscribe) {
          leadsUnsubscribe()
          leadsUnsubscribe = null
        }
        leadsSubscriberCount = 0
      }
    }
  },

  addLead: async (leadData) => {
    await addDoc(collection(db, 'leads'), {
      ...leadData,
      createdAt: new Date().toISOString(),
    })
  },

  deleteLead: async (id) => {
    await deleteDoc(doc(db, 'leads', id))
  },

  purgeOldLeads: async (keepCount = 50) => {
    const keep = Math.max(0, Number(keepCount) || 50)
    const snap = await getDocs(query(collection(db, 'leads'), orderBy('createdAt', 'desc')))
    if (!snap || snap.empty || snap.docs.length <= keep) {
      return 0
    }
    const toDelete = snap.docs.slice(keep)
    for (let i = 0; i < toDelete.length; i += 100) {
      const chunk = toDelete.slice(i, i + 100)
      await Promise.all(chunk.map((d) => deleteDoc(doc(db, 'leads', d.id))))
    }
    const keptLeads = snap.docs.slice(0, keep).map((d) => ({ id: d.id, ...d.data() }))
    set({ leads: keptLeads })
    return toDelete.length
  },

  updateLead: async (id, data) => {
    await updateDoc(doc(db, 'leads', id), data)
  },

  fetchStaff: () => {
    staffSubscriberCount += 1
    if (!staffUnsubscribe) {
      if ((get().staffList || []).length === 0) {
        readIdbCache('staff_cache_v1')
          .then((cached) => {
            if (Array.isArray(cached) && cached.length > 0 && (get().staffList || []).length === 0) {
              set({ staffList: cached, staffLoading: false })
            }
          })
          .catch(() => {})
      }
      set({ staffLoading: true })
      getStaffList().catch((err) => console.warn('[StaffSalary] seed error:', err))

      const q = query(collection(db, 'staff'), orderBy('name', 'asc'))
      staffUnsubscribe = onSnapshot(
        q,
        (snap) => {
          let list = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
          if (list.length === 0) list = DEFAULT_STAFF
          writeIdbCache('staff_cache_v1', list).catch(() => {})
          set({ staffList: list, staffLoading: false })
        },
        (err) => {
          console.error('[StaffSalary] subscription error:', err)
          set({ staffList: DEFAULT_STAFF, staffLoading: false })
        },
      )
    }

    return () => {
      staffSubscriberCount = Math.max(0, staffSubscriberCount - 1)
      if (staffSubscriberCount === 0 && staffUnsubscribe) {
        staffUnsubscribe()
        staffUnsubscribe = null
      }
    }
  },

  fetchStaffTransactions: (employeeId) => {
    staffTransactionsSubscriberCount += 1
    if (!staffTransactionsUnsubscribe) {
      set({ staffTransactionsLoading: true })
      const q = employeeId
        ? query(collection(db, 'staff_transactions'), where('employeeId', '==', employeeId), limit(100))
        : query(collection(db, 'staff_transactions'), limit(100))

      staffTransactionsUnsubscribe = onSnapshot(
        q,
        (snap) => {
          const txs = snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => {
              const ta = a.date?.toMillis ? a.date.toMillis() : new Date(a.date || a.createdAt || 0).getTime()
              const tb = b.date?.toMillis ? b.date.toMillis() : new Date(b.date || b.createdAt || 0).getTime()
              return tb - ta
            })
          set({ staffTransactions: txs, staffTransactionsLoading: false })
        },
        (err) => {
          console.error('[StaffSalary] transactions subscription error:', err)
          set({ staffTransactionsLoading: false })
        },
      )
    }

    return () => {
      staffTransactionsSubscriberCount = Math.max(0, staffTransactionsSubscriberCount - 1)
      if (staffTransactionsSubscriberCount === 0 && staffTransactionsUnsubscribe) {
        staffTransactionsUnsubscribe()
        staffTransactionsUnsubscribe = null
      }
    }
  },

  fetchSalarySettlements: (employeeId) => {
    salarySettlementsSubscriberCount += 1
    if (!salarySettlementsUnsubscribe) {
      set({ salarySettlementsLoading: true })
      const q = employeeId
        ? query(collection(db, 'salary_settlements'), where('employeeId', '==', employeeId), limit(100))
        : query(collection(db, 'salary_settlements'), limit(100))

      salarySettlementsUnsubscribe = onSnapshot(
        q,
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => String(b.month || '').localeCompare(String(a.month || '')))
          set({ salarySettlements: list, salarySettlementsLoading: false })
        },
        (err) => {
          console.error('[StaffSalary] settlements subscription error:', err)
          set({ salarySettlementsLoading: false })
        },
      )
    }

    return () => {
      salarySettlementsSubscriberCount = Math.max(0, salarySettlementsSubscriberCount - 1)
      if (salarySettlementsSubscriberCount === 0 && salarySettlementsUnsubscribe) {
        salarySettlementsUnsubscribe()
        salarySettlementsUnsubscribe = null
      }
    }
  },

  recordStaffAdvance: async (payload) => {
    return await recordStaffAdvanceApi(payload)
  },

  updateStaffTransaction: async (id, updates) => {
    return await updateStaffTransactionApi(id, updates)
  },

  deleteStaffTransaction: async (id) => {
    return await deleteStaffTransactionApi(id)
  },

  settleStaffSalary: async (payload) => {
    return await settleStaffSalaryApi(payload)
  },

  updateSalarySettlement: async (settlementId, updates) => {
    return await updateSalarySettlementApi(settlementId, updates)
  },

  deleteSalarySettlement: async (settlementId, employeeId) => {
    return await deleteSalarySettlementApi(settlementId, employeeId)
  },

  restoreExcessAdvance: async (payload) => {
    return await restoreExcessAdvanceApi(payload)
  },

  fetchJobs: () => {
    jobsSubscriberCount += 1
    if (!jobsUnsubscribe) {
      set({ jobsLoading: true })
      const q = query(collection(db, 'Jobs'), orderBy('dueDate', 'asc'))
      jobsUnsubscribe = onSnapshot(
        q,
        (snapshot) => {
          const list = snapshot.docs
            .map((doc) => ({
              id: doc.id,
              ...doc.data(),
            }))
            .filter((j) => j.stage !== 'archived')
          set({ jobs: list, jobsLoading: false })
        },
        (err) => {
          console.error('[Jobs] subscription error:', err)
          set({ jobsLoading: false })
        },
      )
    }

    return () => {
      jobsSubscriberCount = Math.max(0, jobsSubscriberCount - 1)
      if (jobsSubscriberCount === 0 && jobsUnsubscribe) {
        jobsUnsubscribe()
        jobsUnsubscribe = null
      }
    }
  },

  /** Ref-counted, cache-retaining real-time subscriptions for Expenses & P&L so tab switching renders in 0ms. */
  fetchExpensesData: () => {
    expensesDataSubscriberCount += 1
    if (!expensesDataUnsubscribe) {
      const state = get()
      if (!state.expensesLoaded) set({ expensesLoading: true })
      if (!state.recurringExpensesLoaded) set({ recurringExpensesLoading: true })
      if (!state.expenseCategoriesLoaded) set({ expenseCategoriesLoading: true })
      if (!state.expenseFinanceLoaded) set({ expenseFinanceLoading: true })

      const unsubExpenses = onSnapshot(
        query(collection(db, 'expenses'), orderBy('date', 'desc'), limit(500)),
        (snapshot) => {
          const list = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }))
          set({ expenses: list, expensesLoading: false, expensesLoaded: true })
        },
        (err) => {
          console.error('Error loading expenses:', err)
          set({ expensesLoading: false })
        },
      )

      const unsubRecurring = onSnapshot(
        query(collection(db, 'recurringExpenses'), orderBy('createdAt', 'desc')),
        (snapshot) => {
          const list = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }))
          set({
            recurringExpenses: list,
            recurringExpensesLoading: false,
            recurringExpensesLoaded: true,
          })
        },
        (err) => {
          console.error('Error loading recurring templates:', err)
          set({ recurringExpensesLoading: false })
        },
      )

      const unsubFinanceOrders = onSnapshot(
        collection(db, 'orders'),
        (snapshot) => {
          const list = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }))
          set({ expenseFinanceOrders: list })
        },
        (err) => console.error('Error fetching orders:', err),
      )

      const unsubFinancePayments = onSnapshot(
        collection(db, 'payments'),
        (snapshot) => {
          const list = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }))
          set({
            expenseFinancePayments: list,
            expenseFinanceLoading: false,
            expenseFinanceLoaded: true,
          })
        },
        (err) => {
          console.error('Error fetching payments:', err)
          set({ expenseFinanceLoading: false })
        },
      )

      const catDocRef = doc(db, 'config', 'expenseCategories')
      const unsubCategories = onSnapshot(
        catDocRef,
        async (snapshot) => {
          if (snapshot.exists()) {
            set({
              expenseCategories: snapshot.data().categories || [],
              expenseCategoriesLoading: false,
              expenseCategoriesLoaded: true,
            })
          } else {
            try {
              await setDoc(catDocRef, { categories: DEFAULT_EXPENSE_CATEGORIES })
              set({
                expenseCategories: DEFAULT_EXPENSE_CATEGORIES,
                expenseCategoriesLoading: false,
                expenseCategoriesLoaded: true,
              })
            } catch (err) {
              console.error('Error initializing categories:', err)
              set({ expenseCategoriesLoading: false })
            }
          }
        },
        (err) => {
          console.error('Error loading expense categories:', err)
          set({ expenseCategoriesLoading: false })
        },
      )

      expensesDataUnsubscribe = () => {
        unsubExpenses()
        unsubRecurring()
        unsubFinanceOrders()
        unsubFinancePayments()
        unsubCategories()
      }
    }

    return () => {
      expensesDataSubscriberCount = Math.max(0, expensesDataSubscriberCount - 1)
      if (expensesDataSubscriberCount === 0 && expensesDataUnsubscribe) {
        expensesDataUnsubscribe()
        expensesDataUnsubscribe = null
      }
    }
  },

  addStaffJob: async (taskData) => {
    return await createStaffTaskInDb(taskData)
  },

  updateStaffJobStage: async (id, newStage) => {
    const jobRef = doc(db, 'Jobs', id)
    await updateDoc(jobRef, { stage: newStage, updatedAt: serverTimestamp() })
  },

  sendStaffJobFollowUp: async (params) => {
    return await sendTaskFollowUpSms(params)
  },

  updateStaffProfile: async (employeeId, data) => {
    return await updateStaffProfileApi(employeeId, data)
  },

  addStaffMember: async (data) => {
    return await addStaffMemberApi(data)
  },

  deleteStaffMember: async (employeeId) => {
    return await deleteStaffMemberApi(employeeId)
  },

  addClient: async (data) => {
    const rawName = ensureEnglishText(data.name || '').trim()
    const cleanPayload = {
      name: rawName,
      displayName: ensureEnglishText(data.displayName || rawName).trim(),
      contactPerson: ensureEnglishText(data.contactPerson || '').trim(),
      mobile: normalizeDigits(data.mobile || data.phone || '').replace(/\D/g, '').trim(),
      alternateMobile: digitsOnly(data.alternateMobile),
      address: ensureEnglishText(data.address || '').trim(),
      rate: Number(data.rate) || 0,
      skuRates: data.skuRates || {},
      location: ensureEnglishText(data.location || data.mapLink || '').trim(),
      mapLink: String(data.mapLink || '').trim(),
      locationLat: normalizeCoordinate(data.locationLat),
      locationLng: normalizeCoordinate(data.locationLng),
      notes: ensureEnglishText(data.notes || '').trim(),
      active: true,
      outstanding: Number(data.outstanding) || 0,
      isRegular: Boolean(data.isRegular),
      isDefaulter: Boolean(data.isDefaulter),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }
    const indexFields = buildClientSearchIndexFields(cleanPayload)
    cleanPayload.mobiles = indexFields.mobiles
    cleanPayload.searchTokens = indexFields.searchTokens
    // Remove any undefined or invalid keys
    const sanitized = JSON.parse(JSON.stringify(cleanPayload))
    sanitized.createdAt = serverTimestamp()
    sanitized.updatedAt = serverTimestamp()

    const docRef = await addDoc(collection(db, 'customers'), sanitized)
    await updateDoc(docRef, {
      shortId: buildClientShortId(docRef.id),
    })
    return docRef.id
  },

  updateClient: async (id, data) => {
    // Sanitize data to strip undefined values and keys named 'undefined'
    const sanitized = {}
    Object.entries(data || {}).forEach(([k, v]) => {
      if (v !== undefined && k !== 'undefined') {
        if (k === 'name' || k === 'displayName' || k === 'contactPerson' || k === 'address' || k === 'location' || k === 'notes') {
          sanitized[k] = ensureEnglishText(v)
        } else if (k === 'mobile' || k === 'phone') {
          sanitized[k] = normalizeDigits(v).replace(/\D/g, '')
        } else if (k === 'alternateMobile') {
          sanitized[k] = digitsOnly(v)
        } else if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && typeof v.toMillis !== 'function') {
          const sub = {}
          Object.entries(v).forEach(([subK, subV]) => {
            if (subV !== undefined && subK !== 'undefined') {
              sub[subK] = subV
            }
          })
          sanitized[k] = sub
        } else {
          sanitized[k] = v
        }
      }
    })
    const touchesSearchMeta =
      sanitized.name !== undefined ||
      sanitized.displayName !== undefined ||
      sanitized.contactPerson !== undefined ||
      sanitized.mobile !== undefined ||
      sanitized.phone !== undefined ||
      sanitized.alternateMobile !== undefined
    if (touchesSearchMeta) {
      const existingClient = (get().clients || []).find((c) => c && c.id === id) || {}
      const idxFields = buildClientSearchIndexFields({ ...existingClient, ...sanitized })
      sanitized.mobiles = idxFields.mobiles
      sanitized.searchTokens = idxFields.searchTokens
    }
    sanitized.updatedAt = serverTimestamp()
    await updateDoc(doc(db, 'customers', id), sanitized)
  },

  addOrder: async (data) => {
    const normalizedData = normalizeOrderWriteData(data)
    const orderId = `ORD-${Date.now()}`
    const isRetail =
      (data.clientName && data.clientName.toLowerCase().trim() === 'retail') ||
      (normalizedData.clientName && normalizedData.clientName.toLowerCase().trim() === 'retail')

    let selectedClient = null
    if (isRetail) {
      selectedClient = get().clients.find((c) => c?.name && c.name.toLowerCase().trim() === 'retail') || null
    } else if (normalizedData.clientId) {
      selectedClient = get().clients.find((client) => client.id === normalizedData.clientId) || null
    }

    let items = normalizedData.items
    if (!Array.isArray(items) || items.length === 0) {
      const itQty = Number(data.qty) || 0
      const itRate = Number(data.rate) || 0
      const itSku = data.sku || DEFAULT_SKU
      const itMeta = findMatchingSku(itSku).sku || getSkuMeta(itSku)
      items = [
        {
          sku: itMeta.label,
          qty: itQty,
          rate: itRate,
          amount: itQty * itRate,
          unit: itMeta.unit,
        },
      ]
    }
    const totalQty = items.reduce((sum, it) => sum + it.qty, 0)
    const totalAmount = items.reduce((sum, it) => sum + it.amount, 0)
    const primarySku =
      items.length === 1 ? items[0].sku : items.map((it) => it.sku).join(', ')

    const orderPayload = {
      ...normalizedData,
      orderId,
      clientId: isRetail ? (selectedClient?.id || '') : (normalizedData.clientId || selectedClient?.id || ''),
      clientName: isRetail ? 'Retail' : (selectedClient?.name || data.clientName || ''),
      mobile: isRetail ? (selectedClient?.mobile || '') : (selectedClient?.mobile || data.mobile || ''),
      address: normalizedData.address || selectedClient?.address || '',
      location: normalizedData.location || selectedClient?.location || selectedClient?.mapLink || '',
      mapLink: normalizedData.mapLink || selectedClient?.mapLink || '',
      locationLat: normalizeCoordinate(normalizedData.locationLat ?? selectedClient?.locationLat),
      locationLng: normalizeCoordinate(normalizedData.locationLng ?? selectedClient?.locationLng),
      items,
      totalQty,
      totalAmount,
      qty: totalQty,
      rate:
        Number(data.rate) ||
        (totalQty > 0 ? Math.round((totalAmount / totalQty) * 100) / 100 : 0),
      sku: primarySku,
      status: 'Pending',
      createdAt: serverTimestamp(),
    }
    const docRef = await awaitOfflineAwareWrite(addDoc(collection(db, 'orders'), orderPayload), {
      id: orderId,
      offlineQueued: true,
    })
    return {
      id: docRef?.id || orderId,
      ...orderPayload,
      ...(docRef?.offlineQueued ? { offlineQueued: true } : {}),
    }
  },

  createBatchSales: async (salesList) => {
    if (!Array.isArray(salesList) || salesList.length === 0) {
      throw new Error('No sales provided')
    }

    const currentClients = [...(get().clients || [])]
    const normalizedSalesList = consolidateRetailSales(
      salesList,
      currentClients,
      get().orders || [],
      get().aiMemories || []
    )
    const now = new Date()
    const yyyy = now.getFullYear()
    const mm = String(now.getMonth() + 1).padStart(2, '0')
    const dd = String(now.getDate()).padStart(2, '0')
    const dateStr = `${yyyy}-${mm}-${dd}`
    const timeStr = now.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })

    const createdOrders = []

    for (let i = 0; i < normalizedSalesList.length; i++) {
      const sale = normalizedSalesList[i]
      let rawName = String(sale.clientName || '').trim()

      // Normalize unknown / walk-in clients to "Retail" (never Customer 1, 2, 3...)
      const isRetail =
        !rawName ||
        /^customer\s*\d*$/i.test(rawName) ||
        /^walk[\s-]*in/i.test(rawName) ||
        /^unknown/i.test(rawName) ||
        rawName.toLowerCase() === 'retail' ||
        rawName.toLowerCase() === 'counter'

      if (isRetail) {
        rawName = 'Retail'
      }

      // 1. Find or create client (with phonetic & fuzzy matching)
      let client = null
      let clientDocId = null
      let clientName = rawName

      if (isRetail) {
        client = currentClients.find((c) => c?.name && c.name.toLowerCase().trim() === 'retail') || null
        clientDocId = client?.id || null
        clientName = 'Retail'
      } else {
        const matchResult = findMatchingClient(rawName, currentClients, { mobile: sale.mobile })
        client = matchResult?.client || null
        clientDocId = client?.id || null
        clientName = client?.name || rawName
      }

      // For "Retail", if not found, create a single master "Retail" client; avoid unlimited customer docs
      if (!clientDocId) {
        if (isRetail || sale.createClient !== false) {
          const englishClientName = isRetail ? 'Retail' : ensureEnglishText(rawName)
          const englishAddress = isRetail ? '' : ensureEnglishText(sale.address || '')
          const cleanMobile = isRetail ? '' : normalizeDigits(sale.mobile || '').replace(/\D/g, '')
          const idxFields = buildClientSearchIndexFields({
            name: englishClientName,
            mobile: cleanMobile,
          })

          const newDoc = await addDoc(collection(db, 'customers'), {
            name: englishClientName,
            mobile: cleanMobile,
            mobiles: idxFields.mobiles,
            searchTokens: idxFields.searchTokens,
            address: englishAddress,
            ...(sale.mapLink ? { mapLink: sale.mapLink } : {}),
            ...(typeof sale.locationLat === 'number' && !Number.isNaN(sale.locationLat) ? { locationLat: sale.locationLat } : {}),
            ...(typeof sale.locationLng === 'number' && !Number.isNaN(sale.locationLng) ? { locationLng: sale.locationLng } : {}),
            outstanding: 0,
            active: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
          clientDocId = newDoc.id
          clientName = englishClientName
          const newClientObj = {
            id: clientDocId,
            name: englishClientName,
            mobile: cleanMobile,
            address: englishAddress,
            outstanding: 0,
            active: true,
          }
          currentClients.push(newClientObj)
          client = newClientObj
        }
      }

      // 2. Normalize items
      const rawItems =
        Array.isArray(sale.items) && sale.items.length > 0
          ? sale.items
          : [{ sku: DEFAULT_SKU, qty: Number(sale.qty) || 1, rate: Number(sale.rate) || 0 }]

      const items = rawItems.map((it) => {
        const meta = getSkuMeta(it.sku || DEFAULT_SKU)
        const qty = Number(it.qty) || 0
        let rate = Number(it.rate) || 0
        if (rate <= 0 && client) {
          rate = Number(client.skuRates?.[meta.label] ?? client.rate ?? 0)
        }
        return {
          sku: meta.label,
          qty,
          rate,
          amount: qty * rate,
          unit: meta.unit,
        }
      })

      const saleTotalQty = items.reduce((s, it) => s + it.qty, 0)
      const saleTotalAmount =
        Number(sale.totalAmount) > 0
          ? Number(sale.totalAmount)
          : items.reduce((s, it) => s + it.amount, 0)

      const orderId = `ORD-${Date.now()}-${i + 1}`

      const effectiveAddress = ensureEnglishText(sale.address || client?.address || sale.location || client?.location || '')
      const effectiveLocation = ensureEnglishText(sale.location || client?.location || sale.address || client?.address || '')

      if (clientDocId && !isRetail && (!client?.address || !client.address.trim()) && effectiveAddress) {
        try {
          await updateDoc(doc(db, 'customers', clientDocId), { address: effectiveAddress })
          if (client) client.address = effectiveAddress
        } catch (_err) {
          // ignore
        }
      }

      // 3. Create order document in Confirmed state so edits can be made
      const effectiveDate = sale.date || sale.deliveryDate || dateStr
      const effectiveDeliveryTime = normalizeDeliveryTime(sale.deliveryTime || sale.time || timeStr)
      const effectiveTime = effectiveDeliveryTime
      const effectiveMapLink = sale.mapLink || client?.mapLink || ''
      const effectiveLat =
        typeof sale.locationLat === 'number' && !Number.isNaN(sale.locationLat)
          ? sale.locationLat
          : (typeof client?.locationLat === 'number' ? client.locationLat : null)
      const effectiveLng =
        typeof sale.locationLng === 'number' && !Number.isNaN(sale.locationLng)
          ? sale.locationLng
          : (typeof client?.locationLng === 'number' ? client.locationLng : null)
      const effectiveDeliveryContact = sale.deliveryContactPerson || client?.contactPerson || ''

      if (clientDocId && effectiveMapLink && !client?.mapLink) {
        try {
          await updateDoc(doc(db, 'customers', clientDocId), {
            mapLink: effectiveMapLink,
            ...(effectiveLat !== null ? { locationLat: effectiveLat } : {}),
            ...(effectiveLng !== null ? { locationLng: effectiveLng } : {}),
          })
          if (client) {
            client.mapLink = effectiveMapLink
            if (effectiveLat !== null) client.locationLat = effectiveLat
            if (effectiveLng !== null) client.locationLng = effectiveLng
          }
        } catch (_err) {
          // ignore
        }
      }

      const combinedNotes = [
        sale.notes,
        effectiveDeliveryTime && !sale.notes?.includes(effectiveDeliveryTime) ? `Time: ${effectiveDeliveryTime}` : '',
      ]
        .filter(Boolean)
        .join(' • ')

      await addDoc(collection(db, 'orders'), {
        orderId,
        clientId: clientDocId || '',
        clientName,
        mobile: client?.mobile || sale.mobile || '',
        address: effectiveAddress,
        location: effectiveLocation,
        mapLink: effectiveMapLink,
        locationLat: effectiveLat,
        locationLng: effectiveLng,
        deliveryContactPerson: effectiveDeliveryContact,
        items,
        totalQty: saleTotalQty,
        totalAmount: saleTotalAmount,
        qty: saleTotalQty,
        rate: saleTotalQty > 0 ? Math.round((saleTotalAmount / saleTotalQty) * 100) / 100 : 0,
        sku: items.length === 1 ? items[0].sku : items.map((it) => it.sku).join(', '),
        status: 'Confirmed',
        paymentMode: sale.paymentMode || 'credit',
        source: 'whatsapp_sales',
        date: effectiveDate,
        deliveryDate: sale.deliveryDate || effectiveDate,
        time: effectiveTime,
        deliveryTime: effectiveDeliveryTime,
        notes: combinedNotes,
        createdAt: serverTimestamp(),
      })
      createdOrders.push({
        orderId,
        clientName,
        date: effectiveDate,
        totalAmount: saleTotalAmount,
        totalQty: saleTotalQty,
      })
    }

    set({ clients: currentClients })

    return {
      createdOrdersCount: createdOrders.length,
      orderCount: createdOrders.length,
      totalStockDeducted: 0,
      orders: createdOrders,
    }
  },

  createBatchAccountEntries: async (entries = []) => {
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new Error('No entries provided')
    }

    const currentClients = [...(get().clients || [])]
    let successCount = 0

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      const amount = Number(entry.amount) || 0
      if (amount <= 0) continue

      const entryDate = entry.date ? new Date(entry.date) : new Date()

      if (entry.type === 'transfer') {
        const fromAccountId = entry.fromAccount || 'nilesh'
        const toAccountId = entry.toAccount || 'counter'
        if (fromAccountId !== toAccountId) {
          await get().recordAccountTransfer({
            fromAccountId,
            toAccountId,
            amount,
            notes: entry.notes || '',
            date: entryDate,
          })
          successCount++
        }
      } else if (entry.type === 'collection') {
        let client = null
        if (entry.clientName) {
          const raw = String(entry.clientName).toLowerCase().trim()
          client =
            currentClients.find((c) => c.name && c.name.toLowerCase().trim() === raw) ||
            currentClients.find((c) => c.name && c.name.toLowerCase().includes(raw))
        }

        const clientName = client?.name || entry.clientName || 'Cash Collection'
        const narration = formatPaymentNarration(clientName, entryDate)

        await get().addPayment({
          clientId: client?.id || null,
          clientName,
          amount,
          type: 'payment',
          method: entry.accountId === 'bank' ? 'upi' : 'cash',
          accountId: entry.accountId || 'counter',
          narration,
          note: entry.notes || narration,
          date: entryDate,
        })
        successCount++
      } else if (entry.type === 'expense') {
        const targetAccountId = entry.accountId || 'counter'
        const payload = {
          amount,
          category: entry.category || 'General',
          accountId: targetAccountId,
          date: Timestamp.fromDate(entryDate),
          note: entry.notes || entry.note || '',
          ...(entry.startKm !== undefined && entry.startKm !== '' && Number.isFinite(Number(entry.startKm))
            ? { startKm: Number(entry.startKm) }
            : {}),
          createdAt: serverTimestamp(),
        }
        await addDoc(collection(db, 'expenses'), payload)
        await get().recordExpenseAccountDebit(targetAccountId, amount)
        successCount++
      }
    }

    return { successCount }
  },

  addPayment: async (data) => {
    let clientName = data.clientName
    if (!clientName && data.clientId) {
      const client = (get().clients || []).find((c) => c.id === data.clientId)
      if (client?.name) clientName = client.name
    }
    const paymentDate = data.date || new Date()
    const autoNarration = formatPaymentNarration(clientName, paymentDate, data.note || data.narration)
    const narration = autoNarration
    const note =
      data.note && String(data.note).trim() ? String(data.note).trim() : autoNarration

    const accountId =
      data.accountId ||
      (data.method === 'upi' || data.method === 'online' ? 'bank' : 'counter')

    const paymentDocPayload = {
      ...data,
      clientName: clientName || '',
      narration,
      note,
      accountId,
      createdAt: serverTimestamp(),
    }

    const docRef = await addDoc(collection(db, 'payments'), paymentDocPayload)

    const amount = Number(data.amount) || 0
    if (data.clientId && amount > 0) {
      const paymentYmd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
        paymentDate instanceof Date && !Number.isNaN(paymentDate.getTime()) ? paymentDate : new Date(),
      )
      await updateDoc(doc(db, 'customers', data.clientId), {
        outstanding: increment(-amount),
        active: true,
        lastPaymentDate: paymentYmd,
      })
    }

    if (amount > 0 && accountId && data.type !== 'reversal') {
      try {
        await setDoc(
          ACCOUNTS_SUMMARY_DOC,
          {
            balances: {
              [accountId]: increment(amount),
            },
            updatedAt: serverTimestamp(),
          },
          { merge: true },
        )
      } catch (err) {
        console.error('Failed to update accounts summary on payment:', err)
      }
    }

    return { id: docRef.id, ...paymentDocPayload }
  },

  deletePayment: async (paymentId) => {
    const paymentRef = doc(db, 'payments', paymentId)
    const paymentSnap = await getDoc(paymentRef)
    if (!paymentSnap.exists()) return

    const payment = paymentSnap.data()
    const amount = Number(payment.amount) || 0

    let outstandingDelta = -amount
    if (payment.type === 'invoice') {
      outstandingDelta = amount
    } else if (payment.type === 'reversal') {
      outstandingDelta = amount
    }

    if (payment.clientId && outstandingDelta !== 0) {
      await updateDoc(doc(db, 'customers', payment.clientId), {
        outstanding: increment(-outstandingDelta),
      })
    }

    const accountId =
      payment.accountId ||
      (payment.method === 'upi' || payment.method === 'online' ? 'bank' : 'counter')
    if (amount > 0 && accountId && payment.type === 'payment') {
      try {
        await setDoc(
          ACCOUNTS_SUMMARY_DOC,
          {
            balances: {
              [accountId]: increment(-amount),
            },
            updatedAt: serverTimestamp(),
          },
          { merge: true },
        )
      } catch (err) {
        console.error('Failed to reverse account balance on delete payment:', err)
      }
    }

    await deleteDoc(paymentRef)
  },

  fetchClients: (initialLimit = 200) => {
    if ((get().clients || []).length === 0) {
      readIdbCache('clients_cache_v1')
        .then((cached) => {
          if (Array.isArray(cached) && cached.length > 0 && (get().clients || []).length === 0) {
            set({ clients: cached })
          }
        })
        .catch(() => {})
    }
    const q = query(collection(db, 'customers'), orderBy('name'), limit(initialLimit))
    return onSnapshot(q, (snapshot) => {
      const liveDocs = snapshot.docs.map((doc) => normalizeClientDoc(doc.id, doc.data()))
      const lastDoc = snapshot.docs[snapshot.docs.length - 1] || null
      if (liveDocs.length > 0) {
        writeIdbCache('clients_cache_v1', liveDocs.slice(0, 300)).catch(() => {})
      }

      set((state) => {
        const liveIds = new Set(liveDocs.map((d) => d.id))
        const retainedExtras = (state.clients || []).filter((c) => c && !liveIds.has(c.id))
        return {
          clients: [...liveDocs, ...retainedExtras],
          hasMoreClients: snapshot.docs.length === initialLimit,
          _lastClientDoc: lastDoc,
        }
      })
    })
  },

  loadMoreClients: async (batchSize = 200) => {
    const { _lastClientDoc, loadingMoreClients, hasMoreClients } = get()
    if (loadingMoreClients || !hasMoreClients || !_lastClientDoc) return []

    set({ loadingMoreClients: true })
    try {
      const q = query(
        collection(db, 'customers'),
        orderBy('name'),
        startAfter(_lastClientDoc),
        limit(batchSize),
      )
      const snapshot = await getDocs(q)
      if (!snapshot || snapshot.empty) {
        set({ hasMoreClients: false, loadingMoreClients: false })
        return []
      }
      const nextDocs = snapshot.docs.map((d) => normalizeClientDoc(d.id, d.data()))
      const lastDoc = snapshot.docs[snapshot.docs.length - 1]
      set((state) => {
        const existingMap = new Map((state.clients || []).map((c) => [c.id, c]))
        nextDocs.forEach((doc) => existingMap.set(doc.id, doc))
        return {
          clients: Array.from(existingMap.values()),
          hasMoreClients: snapshot.docs.length === batchSize,
          _lastClientDoc: lastDoc,
          loadingMoreClients: false,
        }
      })
      return nextDocs
    } catch (err) {
      console.warn('loadMoreClients failed:', err)
      set({ loadingMoreClients: false })
      return []
    }
  },

  searchClientsRemote: async (rawTerm = '') => {
    const { mobiles, tokens, namePrefix } = extractSearchTermsForRemoteQuery(rawTerm)
    if (mobiles.length === 0 && tokens.length === 0 && !namePrefix) return []

    set({ searchingClientsRemote: true })
    try {
      const queries = []
      if (mobiles.length > 0) {
        queries.push(
          query(collection(db, 'customers'), where('mobiles', 'array-contains', mobiles[0]), limit(10)),
        )
      }
      if (tokens.length > 0) {
        queries.push(
          query(
            collection(db, 'customers'),
            where('searchTokens', 'array-contains-any', tokens.slice(0, 10)),
            limit(25),
          ),
        )
      }
      if (namePrefix) {
        queries.push(
          query(
            collection(db, 'customers'),
            orderBy('name'),
            where('name', '>=', namePrefix),
            where('name', '<=', `${namePrefix}\uf8ff`),
            limit(25),
          ),
        )
      }

      const settled = await Promise.allSettled(queries.map((q) => getDocs(q)))
      const fetched = []
      const seenIds = new Set()
      for (const res of settled) {
        if (res.status === 'fulfilled' && res.value && !res.value.empty) {
          res.value.docs.forEach((d) => {
            if (!seenIds.has(d.id)) {
              seenIds.add(d.id)
              fetched.push(normalizeClientDoc(d.id, d.data()))
            }
          })
        }
      }

      if (fetched.length > 0) {
        set((state) => {
          const mergedMap = new Map((state.clients || []).map((c) => [c.id, c]))
          fetched.forEach((doc) => mergedMap.set(doc.id, doc))
          return {
            clients: Array.from(mergedMap.values()),
            searchingClientsRemote: false,
          }
        })
      } else {
        set({ searchingClientsRemote: false })
      }
      return fetched
    } catch (err) {
      console.warn('searchClientsRemote failed:', err)
      set({ searchingClientsRemote: false })
      return []
    }
  },

  generateLegacyClientIds: async () => {
    const customersSnapshot = await getDocs(query(collection(db, 'customers')))
    const updates = customersSnapshot.docs
      .filter((customerDoc) => {
        const shortId = customerDoc.data()?.shortId
        return !shortId || String(shortId).trim() === ''
      })
      .map((customerDoc) =>
        updateDoc(doc(db, 'customers', customerDoc.id), {
          shortId: buildClientShortId(customerDoc.id),
        }),
      )

    await Promise.all(updates)
    return updates.length
  },

  fetchOrders: (initialLimit = 100) => {
    if ((get().orders || []).length === 0) {
      readIdbCache('orders_cache_v1')
        .then((cached) => {
          if (Array.isArray(cached) && cached.length > 0 && (get().orders || []).length === 0) {
            set({ orders: cached })
          }
        })
        .catch(() => {})
    }
    const q = query(collection(db, 'orders'), orderBy('createdAt', 'desc'), limit(initialLimit))
    return onSnapshot(q, (snapshot) => {
      const docs = snapshot.docs
        .map((doc) => ({
          ...normalizeOrderDoc({ id: doc.id, ...doc.data() }),
          _hasPendingWrites: Boolean(doc.metadata?.hasPendingWrites),
        }))
        .sort((a, b) => getOrderSortTime(b) - getOrderSortTime(a))

      if (docs.length > 0) {
        writeIdbCache('orders_cache_v1', docs.slice(0, 150)).catch(() => {})
      }

      const lastDoc = snapshot.docs[snapshot.docs.length - 1] || null

      set((state) => {
        const liveIds = new Set(docs.map((d) => d.id))
        const retainedOlder = (state.orders || []).filter((o) => !liveIds.has(o.id))
        const merged = [...docs, ...retainedOlder].sort((a, b) => getOrderSortTime(b) - getOrderSortTime(a))

        return {
          orders: merged,
          hasMoreOrders: snapshot.docs.length === initialLimit,
          _lastOrderDoc: lastDoc,
        }
      })
    })
  },

  loadOlderOrders: async (batchSize = 50) => {
    const { _lastOrderDoc, orders, loadingOlderOrders, hasMoreOrders } = get()
    if (loadingOlderOrders || !hasMoreOrders) return

    set({ loadingOlderOrders: true })
    try {
      let q
      if (_lastOrderDoc) {
        q = query(
          collection(db, 'orders'),
          orderBy('createdAt', 'desc'),
          startAfter(_lastOrderDoc),
          limit(batchSize),
        )
      } else {
        const oldest = orders[orders.length - 1]
        if (!oldest?.createdAt) {
          set({ loadingOlderOrders: false, hasMoreOrders: false })
          return
        }
        q = query(
          collection(db, 'orders'),
          orderBy('createdAt', 'desc'),
          startAfter(oldest.createdAt),
          limit(batchSize),
        )
      }

      const snapshot = await getDocs(q)
      if (snapshot.empty) {
        set({ hasMoreOrders: false, loadingOlderOrders: false })
        return
      }

      const newDocs = snapshot.docs.map((d) => normalizeOrderDoc({ id: d.id, ...d.data() }))
      const lastDoc = snapshot.docs[snapshot.docs.length - 1]

      set((state) => {
        const existingIds = new Set(state.orders.map((o) => o.id))
        const freshOlder = newDocs.filter((o) => !existingIds.has(o.id))
        const combined = [...state.orders, ...freshOlder].sort(
          (a, b) => getOrderSortTime(b) - getOrderSortTime(a),
        )

        return {
          orders: combined,
          hasMoreOrders: snapshot.docs.length === batchSize,
          _lastOrderDoc: lastDoc,
          loadingOlderOrders: false,
        }
      })
    } catch (err) {
      console.error('Failed to load older orders:', err)
      set({ loadingOlderOrders: false })
      throw err
    }
  },

  loadAllPastOrders: async () => {
    const { loadingOlderOrders, hasMoreOrders } = get()
    if (loadingOlderOrders || !hasMoreOrders) return

    set({ loadingOlderOrders: true })
    try {
      let keepGoing = true
      let rounds = 0
      while (keepGoing && rounds < 25) {
        rounds++
        const { _lastOrderDoc } = get()
        if (!_lastOrderDoc) break

        const q = query(
          collection(db, 'orders'),
          orderBy('createdAt', 'desc'),
          startAfter(_lastOrderDoc),
          limit(100),
        )
        const snapshot = await getDocs(q)
        if (snapshot.empty) {
          set({ hasMoreOrders: false })
          break
        }

        const newDocs = snapshot.docs.map((d) => normalizeOrderDoc({ id: d.id, ...d.data() }))
        const lastDoc = snapshot.docs[snapshot.docs.length - 1]

        set((state) => {
          const existingIds = new Set(state.orders.map((o) => o.id))
          const freshOlder = newDocs.filter((o) => !existingIds.has(o.id))
          return {
            orders: [...state.orders, ...freshOlder].sort(
              (a, b) => getOrderSortTime(b) - getOrderSortTime(a),
            ),
            hasMoreOrders: snapshot.docs.length === 100,
            _lastOrderDoc: lastDoc,
          }
        })

        if (snapshot.docs.length < 100) {
          keepGoing = false
          set({ hasMoreOrders: false })
        }
      }
    } catch (err) {
      console.error('Failed to load all past orders:', err)
      throw err
    } finally {
      set({ loadingOlderOrders: false })
    }
  },

  updateOrder: async (id, data) => {
    const normalizedData = normalizeOrderWriteData(data, true)
    const orderRef = doc(db, 'orders', id)
    const localExisting = get().orders.find((o) => o.id === id)
    let orderSnap = null
    if (!(isOfflineMode() && localExisting)) {
      orderSnap = await getDoc(orderRef)
    }
    const remoteExisting = orderSnap?.exists?.() ? { id, ...orderSnap.data() } : null
    const existing = localExisting || remoteExisting
    if (
      existing &&
      !Array.isArray(data?.items) &&
      (normalizedData.sku !== undefined || normalizedData.qty !== undefined || normalizedData.rate !== undefined) &&
      (!Array.isArray(existing.items) || existing.items.length <= 1)
    ) {
      const prevItem = Array.isArray(existing.items) && existing.items.length === 1 ? existing.items[0] : null
      const rawSyncedSku = normalizedData.sku || prevItem?.sku || existing.sku || DEFAULT_SKU
      const syncedMeta = findMatchingSku(rawSyncedSku).sku || getSkuMeta(rawSyncedSku)
      const syncedQty = Number(normalizedData.qty ?? normalizedData.totalQty ?? prevItem?.qty ?? existing.qty ?? existing.totalQty) || 0
      const syncedRate = Number(normalizedData.rate ?? prevItem?.rate ?? existing.rate) || 0
      const syncedAmount = syncedQty * syncedRate
      const syncedUnit = normalizedData.sku !== undefined ? syncedMeta.unit : (prevItem?.unit || syncedMeta.unit)
      normalizedData.sku = syncedMeta.label
      normalizedData.qty = syncedQty
      normalizedData.totalQty = syncedQty
      normalizedData.rate = syncedRate
      normalizedData.totalAmount = syncedAmount
      normalizedData.items = [
        {
          sku: syncedMeta.label,
          qty: syncedQty,
          rate: syncedRate,
          amount: syncedAmount,
          unit: syncedUnit,
        },
      ]
    }
    const previousStatus = remoteExisting?.status || localExisting?.status || ''
    const shouldMarkDelivered = normalizedData.status === 'Delivered'
    const shouldUnmarkDelivered =
      previousStatus === 'Delivered' &&
      normalizedData.status !== undefined &&
      normalizedData.status !== 'Delivered'
    const alreadyPostedToStock = Boolean(
      remoteExisting?.stockPostedAt || remoteExisting?.stockEntryId,
    )
    let extraOrderPatch = {}

    if (
      existing &&
      shouldMarkDelivered &&
      (!alreadyPostedToStock || previousStatus !== 'Delivered')
    ) {
      const items = normalizedData.items || existing.items || [
        {
          sku: existing.sku || DEFAULT_SKU,
          qty:
            Number(
              normalizedData.qty ?? existing.qty ?? existing.boxes ?? existing.quantity,
            ) || 0,
          rate: Number(normalizedData.rate ?? existing.rate) || 0,
        },
      ]

      const clientName = await getOrderClientName(existing, get().clients)
      const totalDeliveredQty = items.reduce((s, it) => s + Math.max(0, Number(it.qty) || 0), 0)
      const deliveredNarration = formatOrderNarration(
        'Order Delivered',
        existing.orderId || id,
        clientName,
        totalDeliveredQty,
      )

      let totalStockDelta = 0
      let totalAmount = 0
      const stockEntryIds = []

      for (const item of items) {
        const itemQty = Number(item.qty) || 0
        const itemRate = Number(item.rate) || 0
        if (itemQty <= 0) continue

        const itemDelta = -Math.abs(itemQty)
        totalStockDelta += itemDelta
        totalAmount += itemQty * itemRate
        const itemSku = item.sku || DEFAULT_SKU

        const stockDocRef = await addDoc(collection(db, 'stock'), {
          qty: itemDelta,
          sku: itemSku,
          narration:
            items.length > 1
              ? `${deliveredNarration} (${itemSku})`
              : deliveredNarration,
          type: 'dispatch',
          date: serverTimestamp(),
          createdAt: serverTimestamp(),
        })
        stockEntryIds.push(stockDocRef.id)
      }

      extraOrderPatch = {
        stockEntryIds,
        stockEntryId: stockEntryIds[0] || null,
        stockPostedAt: serverTimestamp(),
      }

      if (totalStockDelta !== 0) {
        const updatePayload = { totalQty: increment(totalStockDelta) }
        items.forEach((it) => {
          const itQty = Number(it.qty) || 0
          if (itQty > 0) {
            const meta = getSkuMeta(it.sku || DEFAULT_SKU)
            const skuLabel = meta?.label || DEFAULT_SKU
            updatePayload[`bySku.${skuLabel}`] = increment(-itQty)
          }
        })
        await setDoc(STOCK_SUMMARY_DOC, updatePayload, { merge: true })
        set((state) => {
          const nextSummary = { ...state.stockSummary }
          items.forEach((it) => {
            const itQty = Number(it.qty) || 0
            if (itQty > 0) {
              const meta = getSkuMeta(it.sku || DEFAULT_SKU)
              const skuLabel = meta?.label || DEFAULT_SKU
              nextSummary[skuLabel] = (Number(nextSummary[skuLabel]) || 0) - itQty
            }
          })
          return {
            stockTotal: (Number(state.stockTotal) || 0) + totalStockDelta,
            stockSummary: nextSummary,
          }
        })
      }

      // 2. Create invoice transaction in payments
      if (existing.clientId && totalAmount > 0) {
        await addDoc(collection(db, 'payments'), {
          clientId: existing.clientId,
          clientName: existing.clientName || '',
          amount: totalAmount,
          type: 'invoice',
          method: 'SYSTEM',
          narration: deliveredNarration,
          date: serverTimestamp(),
          createdAt: serverTimestamp(),
          orderId: existing.orderId || id,
        })
        // 3. Increase customer outstanding atomically
        await updateDoc(doc(db, 'customers', existing.clientId), {
          outstanding: increment(totalAmount),
        })
      }
    } else if (
      existing &&
      shouldUnmarkDelivered &&
      (alreadyPostedToStock || previousStatus === 'Delivered')
    ) {
      const items = normalizedData.items || existing.items || [
        {
          sku: existing.sku || DEFAULT_SKU,
          qty:
            Number(
              normalizedData.qty ?? existing.qty ?? existing.boxes ?? existing.quantity,
            ) || 0,
          rate: Number(normalizedData.rate ?? existing.rate) || 0,
        },
      ]

      const clientName = await getOrderClientName(existing, get().clients)
      const reversalNarration = formatOrderNarration(
        'Order Status Changed (Reversal)',
        existing.orderId || id,
        clientName,
      )

      let totalReversalQty = 0
      let totalReversalAmount = 0

      for (const item of items) {
        const itemQty = Math.abs(Number(item.qty || 0))
        const itemRate = Number(item.rate || 0)
        if (itemQty <= 0) continue

        totalReversalQty += itemQty
        totalReversalAmount += itemQty * itemRate
        const itemSku = item.sku || DEFAULT_SKU

        await addDoc(collection(db, 'stock'), {
          qty: itemQty,
          sku: itemSku,
          narration:
            items.length > 1
              ? `${reversalNarration} (${itemSku})`
              : reversalNarration,
          type: 'reversal',
          date: serverTimestamp(),
          createdAt: serverTimestamp(),
        })
      }

      extraOrderPatch = {
        stockEntryIds: deleteField(),
        stockEntryId: deleteField(),
        stockPostedAt: deleteField(),
      }

      if (totalReversalQty > 0) {
        const updatePayload = { totalQty: increment(totalReversalQty) }
        items.forEach((it) => {
          const itQty = Math.abs(Number(it.qty || 0))
          if (itQty > 0) {
            const meta = getSkuMeta(it.sku || DEFAULT_SKU)
            const skuLabel = meta?.label || DEFAULT_SKU
            updatePayload[`bySku.${skuLabel}`] = increment(itQty)
          }
        })
        await setDoc(STOCK_SUMMARY_DOC, updatePayload, { merge: true })
        set((state) => {
          const nextSummary = { ...state.stockSummary }
          items.forEach((it) => {
            const itQty = Math.abs(Number(it.qty || 0))
            if (itQty > 0) {
              const meta = getSkuMeta(it.sku || DEFAULT_SKU)
              const skuLabel = meta?.label || DEFAULT_SKU
              nextSummary[skuLabel] = (Number(nextSummary[skuLabel]) || 0) + itQty
            }
          })
          return {
            stockTotal: (Number(state.stockTotal) || 0) + totalReversalQty,
            stockSummary: nextSummary,
          }
        })
      }

      // Reverse invoice and customer outstanding only if an active invoice exists
      const reversalClientId = existing.clientId || existing.customerId || ''
      const reversibleAmount = await resolveReversibleOrderInvoiceAmount({
        clientId: reversalClientId,
        orderId: existing.orderId,
        docId: id,
        expectedAmount: totalReversalAmount,
      })
      if (reversalClientId && reversibleAmount > 0) {
        await addDoc(collection(db, 'payments'), {
          clientId: reversalClientId,
          clientName: existing.clientName || '',
          amount: -reversibleAmount,
          type: 'reversal',
          method: 'SYSTEM',
          narration: reversalNarration,
          date: serverTimestamp(),
          createdAt: serverTimestamp(),
          orderId: existing.orderId || id,
        })
        await updateDoc(doc(db, 'customers', reversalClientId), {
          outstanding: increment(-reversibleAmount),
        })
      }
    }
    const writeRes = await awaitOfflineAwareWrite(
      updateDoc(orderRef, {
        ...normalizedData,
        ...getLegacyLocationCleanupPatch(),
        ...extraOrderPatch,
      }),
      { id, offlineQueued: true },
    )
    return { id, ...(writeRes?.offlineQueued ? { offlineQueued: true } : {}) }
  },

  deleteOrder: async (id) => {
    try {
      const orderDocRef = doc(db, 'orders', id)
      const orderSnap = await getDoc(orderDocRef)
      if (orderSnap.exists()) {
        const existing = orderSnap.data()
        if (existing.status === 'Delivered') {
          const items = existing.items || [
            {
              sku: existing.sku || DEFAULT_SKU,
              qty: Math.abs(Number(existing.qty || 0)),
              rate: Number(existing.rate || 0),
            },
          ]
          const clientName = await getOrderClientName(existing, get().clients)
          const reversalNarration = formatOrderNarration(
            'Order Deleted (Reversal)',
            existing.orderId || id,
            clientName,
          )

          let totalReversalQty = 0
          let totalReversalAmount = 0

          for (const it of items) {
            const itQty = Math.abs(Number(it.qty || 0))
            const itRate = Number(it.rate) || 0
            if (itQty <= 0) continue

            totalReversalQty += itQty
            totalReversalAmount += itQty * itRate
            const itSku = it.sku || DEFAULT_SKU

            await addDoc(collection(db, 'stock'), {
              qty: itQty,
              sku: itSku,
              narration:
                items.length > 1
                  ? `${reversalNarration} (${itSku})`
                  : reversalNarration,
              type: 'reversal',
              date: serverTimestamp(),
              createdAt: serverTimestamp(),
            })
          }

          if (totalReversalQty > 0) {
            const updatePayload = { totalQty: increment(totalReversalQty) }
            items.forEach((it) => {
              const itQty = Math.abs(Number(it.qty || 0))
              if (itQty > 0) {
                const meta = getSkuMeta(it.sku || DEFAULT_SKU)
                const skuLabel = meta?.label || DEFAULT_SKU
                updatePayload[`bySku.${skuLabel}`] = increment(itQty)
              }
            })
            await setDoc(STOCK_SUMMARY_DOC, updatePayload, { merge: true })
            set((state) => {
              const nextSummary = { ...state.stockSummary }
              items.forEach((it) => {
                const itQty = Math.abs(Number(it.qty || 0))
                if (itQty > 0) {
                  const meta = getSkuMeta(it.sku || DEFAULT_SKU)
                  const skuLabel = meta?.label || DEFAULT_SKU
                  nextSummary[skuLabel] = (Number(nextSummary[skuLabel]) || 0) + itQty
                }
              })
              return {
                stockTotal: (Number(state.stockTotal) || 0) + totalReversalQty,
                stockSummary: nextSummary,
              }
            })
          }

          const reversalClientId = existing.clientId || existing.customerId || ''
          const reversibleAmount = await resolveReversibleOrderInvoiceAmount({
            clientId: reversalClientId,
            orderId: existing.orderId,
            docId: id,
            expectedAmount: totalReversalAmount,
          })
          if (reversalClientId && reversibleAmount > 0) {
            await addDoc(collection(db, 'payments'), {
              clientId: reversalClientId,
              clientName: existing.clientName || '',
              amount: -reversibleAmount,
              type: 'reversal',
              method: 'SYSTEM',
              narration: reversalNarration,
              orderId: existing.orderId || id,
              date: new Date(),
              createdAt: serverTimestamp(),
            })
            await updateDoc(doc(db, 'customers', reversalClientId), {
              outstanding: increment(-reversibleAmount),
            })
          }
        }
      }
      await deleteDoc(orderDocRef)
    } catch (err) {
      console.error('Delete failed:', err)
      throw err
    }
  },
}))
