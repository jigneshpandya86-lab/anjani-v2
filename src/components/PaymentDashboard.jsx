import React, { memo, useEffect, useMemo, useRef, useState } from 'react'
import { where } from 'firebase/firestore'
import { db } from '../firebase-config'
import { useClientStore } from '../store/clientStore'
import { useAnalyticsStore } from '../store/analyticsStore'
import { fetchPaginatedDocs, getTxDate, resolveLedgerDateRange } from '../utils/ledgerData'
import { filterClientsBySearchQuery } from '../utils/clientIndexUtils'
import { usePersistedState } from '../utils/persistedState'
import toast from 'react-hot-toast'
import { showConfirmDialog } from '../utils/confirmDialog'
import {
  IndianRupee,
  Calendar,
  Clock,
  ShoppingBag,
  RotateCcw,
  Trash2,
  Wallet,
  ChevronDown,
  Search,
  X,
  Loader2,
} from 'lucide-react'
import { getAccountMeta } from '../constants/accounts'

const TRANSACTION_FEED_LIMIT = 15

const DATE_PRESETS = [
  { id: 'recent', label: 'Recent 15' },
  { id: 'today', label: 'Today' },
  { id: 'current-month', label: 'This Month' },
  { id: 'last-month', label: 'Last Month' },
  { id: 'all-time', label: 'All Time' },
  { id: 'custom', label: 'Custom' },
]

function PaymentDashboard({ onNavigateAccounts }) {
  const clients = useClientStore((state) => state.clients)
  const hasMoreClients = useClientStore((state) => Boolean(state.hasMoreClients))
  const searchClientsRemote = useClientStore((state) => state.searchClientsRemote)
  const deletePayment = useClientStore((state) => state.deletePayment)
  const clientsRef = useRef(clients)
  clientsRef.current = clients
  const [showLedgerDetails, setShowLedgerDetails] = usePersistedState('anjani_payments_show_details_v1', false, (v) => typeof v === 'boolean')

  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), [])
  const firstOfMonthStr = useMemo(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
  }, [])

  const [customerSearch, setCustomerSearch] = usePersistedState('anjani_payments_search_v1', '', (v) => typeof v === 'string')
  const [selectedClientId, setSelectedClientId] = usePersistedState('anjani_payments_client_id_v1', '', (v) => typeof v === 'string')
  const [datePreset, setDatePreset] = usePersistedState('anjani_payments_date_preset_v1', 'recent', (v) => DATE_PRESETS.some((p) => p.id === v))
  const [customStartDate, setCustomStartDate] = usePersistedState('anjani_payments_start_date_v1', firstOfMonthStr, (v) => typeof v === 'string')
  const [customEndDate, setCustomEndDate] = usePersistedState('anjani_payments_end_date_v1', todayStr, (v) => typeof v === 'string')
  const [filteredDocs, setFilteredDocs] = useState([])
  const [filterLoading, setFilterLoading] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  const {
    recentPayments: recentHistory,
    recentLoading,
    subscribeToRecentPayments,
    unsubscribeFromRecentPayments,
  } = useAnalyticsStore()

  useEffect(() => {
    subscribeToRecentPayments()
    return unsubscribeFromRecentPayments
  }, [subscribeToRecentPayments, unsubscribeFromRecentPayments])

  const hasActiveFilter = Boolean(
    selectedClientId || customerSearch.trim() || datePreset !== 'recent',
  )

  useEffect(() => {
    const trimmed = customerSearch.trim()
    if (
      !hasMoreClients ||
      selectedClientId ||
      trimmed.length < 2 ||
      typeof searchClientsRemote !== 'function'
    ) {
      return undefined
    }
    const timer = setTimeout(() => {
      searchClientsRemote(trimmed)
    }, 250)
    return () => clearTimeout(timer)
  }, [customerSearch, hasMoreClients, selectedClientId, searchClientsRemote])

  const matchingClientOptions = useMemo(() => {
    if (!customerSearch.trim()) return []
    return filterClientsBySearchQuery(clients, customerSearch).slice(0, 6)
  }, [clients, customerSearch])

  useEffect(() => {
    if (!hasActiveFilter) {
      setFilteredDocs([])
      setFilterLoading(false)
      return
    }

    let cancelled = false
    const loadFiltered = async () => {
      setFilterLoading(true)
      try {
        const constraints = selectedClientId
          ? [where('clientId', '==', selectedClientId)]
          : []
        const rawDocs = await fetchPaginatedDocs(db, 'payments', constraints)
        if (cancelled) return

        const normalizedQuery = customerSearch.trim().toLowerCase()
        const clientMap = new Map((clientsRef.current || []).map((c) => [c.id, c]))

        const useDateFilter = datePreset !== 'recent' && datePreset !== 'all-time'
        const { startDate, endDate } = useDateFilter
          ? resolveLedgerDateRange(datePreset, customStartDate, customEndDate)
          : { startDate: null, endDate: null }

        const filtered = rawDocs.filter((tx) => {
          if (selectedClientId && tx.clientId !== selectedClientId) return false
          if (!selectedClientId && normalizedQuery) {
            const clientObj = clientMap.get(tx.clientId)
            const hay = `${clientObj?.name || ''} ${clientObj?.displayName || ''} ${clientObj?.contactPerson || ''} ${clientObj?.mobile || ''} ${tx.clientName || ''} ${tx.narration || ''} ${tx.note || ''}`.toLowerCase()
            if (!hay.includes(normalizedQuery)) return false
          }
          if (useDateFilter && startDate && endDate) {
            const d = getTxDate(tx)
            if (!d || d < startDate || d > endDate) return false
          }
          return true
        })

        filtered.sort((a, b) => {
          const ta = (getTxDate(a) || new Date(0)).getTime()
          const tb = (getTxDate(b) || new Date(0)).getTime()
          return tb - ta
        })

        if (!cancelled) setFilteredDocs(filtered)
      } catch (err) {
        console.error('Failed to search transactions:', err)
        if (!cancelled) toast.error('Failed to search transactions')
      } finally {
        if (!cancelled) setFilterLoading(false)
      }
    }

    loadFiltered()
    return () => {
      cancelled = true
    }
  }, [
    hasActiveFilter,
    selectedClientId,
    customerSearch,
    datePreset,
    customStartDate,
    customEndDate,
    refreshTick,
  ])

  const history = hasActiveFilter ? filteredDocs : recentHistory
  const isLoading = hasActiveFilter ? filterLoading : recentLoading

  const getClientName = (tx) => {
    const c = clients.find((item) => item.id === tx.clientId)
    return c?.displayName || c?.name || tx.clientName || 'Unknown Client'
  }

  const getOrderId = (tx) => {
    if (tx.orderId) return tx.orderId
    const narration = tx.narration || tx.note || ''
    const match = narration.match(/\bORD-\d+\b/i)
    return match ? match[0].toUpperCase() : ''
  }

  const handleDeletePayment = async (tx) => {
    const transactionRef = tx.orderId || tx.id
    const firstConfirm = await showConfirmDialog({
      title: 'Delete Transaction',
      message: `Delete transaction ${transactionRef}? This will update the client balance.`,
      confirmText: 'Continue',
      variant: 'danger',
    })
    if (!firstConfirm) return

    const secondConfirm = await showConfirmDialog({
      title: 'Final Confirmation',
      message: `Permanently delete ${transactionRef}? This action cannot be undone.`,
      confirmText: 'Delete',
      variant: 'danger',
    })
    if (!secondConfirm) return

    try {
      await deletePayment(tx.id)
      toast.success(`Transaction ${transactionRef} deleted`)
      if (hasActiveFilter) {
        setRefreshTick((t) => t + 1)
      }
    } catch (error) {
      console.error('Payment delete failed', error)
      toast.error('Failed to delete transaction')
    }
  }

  const formatDate = (tx) => {
    const parsed = getTxDate(tx)
    if (parsed) return parsed.toLocaleDateString('en-IN')
    const rawDate = tx.date || tx.paymentDate || tx.createdAt
    if (typeof rawDate === 'string' && rawDate) return rawDate
    return 'No Date'
  }

  const resetFilters = () => {
    setCustomerSearch('')
    setSelectedClientId('')
    setDatePreset('recent')
  }

  const totalBilled = history
    .filter((tx) => tx.type === 'invoice')
    .reduce((sum, tx) => sum + Math.abs(Number(tx.amount || 0)), 0)

  const totalReceived = history
    .filter((tx) => tx.type !== 'invoice' && tx.type !== 'reversal' && tx.type !== 'adjustment')
    .reduce((sum, tx) => sum + Math.abs(Number(tx.amount || 0)), 0)

  return (
    <div className="space-y-1.5 pb-20">
      {/* Compact Collapsible Ledger Summary */}
      <div className="bg-[#131921] border border-gray-800 rounded-2xl p-2.5 shadow-sm text-white transition-all">
        <button
          type="button"
          onClick={() => setShowLedgerDetails(!showLedgerDetails)}
          className="w-full text-left flex items-center justify-between cursor-pointer select-none"
        >
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-[#ff9900]/20 text-[#ff9900]">
              <IndianRupee size={15} />
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                {hasActiveFilter ? 'Filtered Billed / Recd' : 'Total Billed'}
              </div>
              <div className="text-sm font-black leading-tight text-white flex items-center gap-2">
                <span>₹{totalBilled.toLocaleString('en-IN')}</span>
                {hasActiveFilter && (
                  <span className="text-xs font-bold text-emerald-400">
                    • Recd ₹{totalReceived.toLocaleString('en-IN')}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[10px] bg-white/10 text-white/80 px-2 py-0.5 rounded-full font-bold">
              {history.length} txns
            </span>
            <ChevronDown
              size={15}
              className={`text-gray-400 transition-transform duration-200 ${showLedgerDetails ? 'rotate-180' : ''}`}
            />
          </div>
        </button>

        {/* Expandable full ledger card */}
        {showLedgerDetails && (
          <div className="mt-2.5 pt-2.5 border-t border-gray-800/80 relative overflow-hidden rounded-xl bg-gradient-to-br from-[#0f1f46] via-[#143366] to-[#1e4a88] p-2.5 text-white">
            <div className="relative flex items-center justify-between gap-2">
              <span className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-white/70">
                Payment Ledger
              </span>
              <span className="flex items-center gap-1 text-[10px] bg-white/20 text-white px-2 py-0.5 rounded-full font-black uppercase">
                <Clock size={10} /> {hasActiveFilter ? 'Filtered' : `${TRANSACTION_FEED_LIMIT} Recent`}
              </span>
            </div>

            <div className="relative mt-1.5 flex items-center justify-between gap-2">
              <p className="truncate text-xl font-black leading-none">
                ₹{totalBilled.toLocaleString('en-IN')}
              </p>
              <p className="truncate text-[11px] text-white/75 font-semibold tracking-wide text-right">
                {history.length} txns · Recd ₹{totalReceived.toLocaleString('en-IN')}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Quick link to Accounts (Compact) */}
      {onNavigateAccounts && (
        <button
          type="button"
          onClick={onNavigateAccounts}
          className="w-full bg-white hover:bg-gray-50 border border-gray-100 rounded-xl px-3 py-1.5 flex items-center justify-between shadow-xs transition-all text-left"
        >
          <div className="flex items-center gap-2">
            <Wallet size={13} className="text-[#ff9900]" />
            <span className="text-xs font-bold text-gray-700">Accounts & Staff Cash</span>
          </div>
          <span className="text-xs font-black text-[#ff9900]">Open ➔</span>
        </button>
      )}

      {/* Search by Customer & Date Range Filter Bar */}
      <div className="bg-white border border-gray-100 rounded-xl p-2 shadow-xs space-y-1.5">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
            <input
              type="text"
              aria-label="Search transactions by customer"
              placeholder="Search customer name or mobile..."
              value={customerSearch}
              onChange={(e) => {
                setCustomerSearch(e.target.value)
                if (selectedClientId) setSelectedClientId('')
              }}
              className="w-full pl-8 pr-7 py-1.5 text-xs rounded-lg border border-gray-200 bg-gray-50 focus:bg-white focus:ring-2 focus:ring-[#ff9900] outline-none font-medium text-gray-800"
            />
            {(customerSearch || selectedClientId) && (
              <button
                type="button"
                aria-label="Clear customer filter"
                onClick={() => {
                  setCustomerSearch('')
                  setSelectedClientId('')
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                <X size={13} />
              </button>
            )}
          </div>
          {hasActiveFilter && (
            <button
              type="button"
              onClick={resetFilters}
              className="shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-gray-100 hover:bg-gray-200 text-gray-700"
            >
              Reset
            </button>
          )}
        </div>

        {/* Autocomplete customer suggestions when typing */}
        {!selectedClientId && customerSearch.trim() && matchingClientOptions.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {matchingClientOptions.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  setSelectedClientId(c.id)
                  setCustomerSearch(c.displayName || c.name || '')
                }}
                className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-orange-50 text-orange-800 border border-orange-200 hover:bg-orange-100 truncate max-w-full"
              >
                {c.displayName || c.name}
                {c.mobile ? ` · ${c.mobile}` : ''}
              </button>
            ))}
          </div>
        )}

        {/* Date Range Presets */}
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pt-0.5">
          {DATE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => setDatePreset(preset.id)}
              className={`shrink-0 px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors ${
                datePreset === preset.id
                  ? 'bg-[#0f224a] text-white border-[#0f224a]'
                  : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>

        {/* Custom Date Pickers */}
        {datePreset === 'custom' && (
          <div className="grid grid-cols-2 gap-1.5 pt-0.5">
            <input
              type="date"
              aria-label="From date"
              value={customStartDate}
              onChange={(e) => setCustomStartDate(e.target.value)}
              className="w-full rounded-lg border border-gray-200 px-2 py-1 text-[11px] font-semibold text-gray-700 outline-none focus:ring-2 focus:ring-[#ff9900]"
            />
            <input
              type="date"
              aria-label="To date"
              value={customEndDate}
              onChange={(e) => setCustomEndDate(e.target.value)}
              className="w-full rounded-lg border border-gray-200 px-2 py-1 text-[11px] font-semibold text-gray-700 outline-none focus:ring-2 focus:ring-[#ff9900]"
            />
          </div>
        )}
      </div>

      {isLoading && (
        <div
          className="bg-white p-8 rounded-2xl text-center border border-dashed border-gray-200 text-gray-400 font-bold text-xs flex items-center justify-center gap-2"
          role="status"
          aria-live="polite"
        >
          <Loader2 size={14} className="animate-spin text-[#ff9900]" />
          Loading transactions…
        </div>
      )}

      {!isLoading && history.length === 0 && (
        <div className="bg-white p-8 rounded-2xl text-center border border-dashed border-gray-200 text-gray-400 font-bold text-xs italic">
          No transactions found.
        </div>
      )}

      {!isLoading &&
        history.map((tx, index) => {
          const isCharge = tx.type === 'invoice'
          const isReversal = tx.type === 'reversal' || tx.type === 'adjustment'
          const absAmount = Math.abs(Number(tx.amount || 0))

          let borderColor = 'border-l-green-500'
          let iconBg = 'bg-green-50 text-green-600'
          let amountColor = 'text-green-600'
          let sign = '+'
          let label = 'RECEIVED'
          let Icon = IndianRupee

          if (isCharge) {
            borderColor = 'border-l-red-500'
            iconBg = 'bg-red-50 text-red-500'
            amountColor = 'text-red-500'
            sign = '+'
            label = 'BILLED'
            Icon = ShoppingBag
          } else if (isReversal) {
            borderColor = 'border-l-blue-500'
            iconBg = 'bg-blue-50 text-blue-500'
            amountColor = 'text-blue-600'
            sign = '-'
            label = 'REVERSAL'
            Icon = RotateCcw
          }

          const orderId = getOrderId(tx)
          const isAlternateRow = index % 2 === 1
          const noteText = tx.narration || tx.note || ''

          return (
            <div
              key={tx.id}
              data-testid="payment-tx-card"
              className={`relative overflow-hidden ${isAlternateRow ? 'bg-slate-50/95' : 'bg-white'} px-2.5 py-1.5 rounded-xl shadow-[0_2px_8px_rgba(15,23,42,0.04)] border border-gray-100 border-l-[3px] ${borderColor} transition-colors`}
            >
              <div className="flex items-center gap-2">
                <div className={`p-1 rounded-md ${iconBg} shrink-0`}>
                  <Icon size={12} />
                </div>
                <div className="min-w-0 flex-1 flex items-center gap-1.5">
                  <p className="truncate font-bold text-[13px] text-gray-900 leading-tight">
                    {getClientName(tx)}
                  </p>
                  {orderId && (
                    <span className="shrink-0 text-[9px] font-semibold text-gray-500 bg-gray-100 px-1.5 py-0.2 rounded-full">
                      {orderId}
                    </span>
                  )}
                </div>
                <span className="shrink-0 text-[8px] text-gray-600 font-extrabold uppercase tracking-wide bg-gray-100 px-1.5 py-0.5 rounded-full">
                  {label}
                </span>
                <button
                  type="button"
                  onClick={() => handleDeletePayment(tx)}
                  className="shrink-0 flex items-center justify-center rounded-md bg-red-50 p-1 text-red-500 transition-colors hover:bg-red-100"
                  title="Delete transaction"
                  aria-label={`Delete transaction ${orderId || tx.id}`}
                >
                  <Trash2 size={11} />
                </button>
                <p className={`shrink-0 font-black text-sm leading-none tabular-nums ${amountColor}`}>
                  {sign}₹{absAmount.toLocaleString('en-IN')}
                </p>
              </div>
              <div className="flex items-center gap-1.5 pl-6 mt-0.5 min-w-0">
                <span className="shrink-0 text-[10px] text-gray-500 flex items-center gap-1 uppercase tracking-wide font-semibold">
                  <Calendar size={9} /> {formatDate(tx)} • {tx.method || 'SYSTEM'}
                </span>
                {tx.accountId && (
                  <span
                    className={`shrink-0 text-[9px] font-black px-1.5 py-0 rounded-full border ${
                      getAccountMeta(tx.accountId).bgLight
                    }`}
                  >
                    {getAccountMeta(tx.accountId).shortLabel}
                  </span>
                )}
                {noteText && (
                  <span
                    className="text-[10px] text-gray-400 font-medium truncate min-w-0"
                    title={noteText}
                  >
                    • {noteText}
                  </span>
                )}
              </div>
            </div>
          )
        })}
    </div>
  )
}

export default memo(PaymentDashboard)
