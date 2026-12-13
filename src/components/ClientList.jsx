import React, { useState, useMemo, useCallback, useEffect } from 'react'
import toast from 'react-hot-toast'
import { useClientStore } from '../store/clientStore'
import { showConfirmDialog } from '../utils/confirmDialog'
import { usePersistedState } from '../utils/persistedState'
import {
  Search,
  Phone,
  MessageSquare,
  ShoppingCart,
  IndianRupee,
  Edit3,
  UserX,
  UserCheck,
  Flag,
  AlertTriangle,
  BookText,
  Clock,
} from 'lucide-react'

const DORMANCY_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

function toRecordMs(val) {
  if (!val) return 0
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0
  if (typeof val?.toMillis === 'function') return val.toMillis()
  if (typeof val?.seconds === 'number') return val.seconds * 1000
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? 0 : val.getTime()
  const parsed = Date.parse(String(val))
  return Number.isFinite(parsed) ? parsed : 0
}

function isProtectedClient(c = {}) {
  const nameLower = String(c.name || c.displayName || '').trim().toLowerCase()
  return (
    !nameLower ||
    nameLower === 'retail' ||
    nameLower === 'counter' ||
    nameLower === 'walk-in' ||
    nameLower === 'walkin'
  )
}

export default function ClientList({ onEdit, onPay, onOrder, onLedger }) {
  const clients = useClientStore((state) => state.clients)
  const orders = useClientStore((state) => state.orders)
  const payments = useClientStore((state) => state.payments)
  const hasMoreClients = useClientStore((state) => state.hasMoreClients)
  const loadingMoreClients = useClientStore((state) => state.loadingMoreClients)
  const loadMoreClients = useClientStore((state) => state.loadMoreClients)
  const searchClientsRemote = useClientStore((state) => state.searchClientsRemote)
  const updateClient = useClientStore((state) => state.updateClient)
  const [search, setSearch] = usePersistedState('anjani_clients_search_v1', '', (v) => typeof v === 'string')
  const [sortByDue, setSortByDue] = usePersistedState('anjani_clients_sort_due_v1', false, (v) => typeof v === 'boolean')
  const [showDefaultersOnly, setShowDefaultersOnly] = usePersistedState('anjani_clients_defaulters_only_v1', false, (v) => typeof v === 'boolean')
  const [statusFilter, setStatusFilter] = usePersistedState('anjani_clients_status_filter_v1', 'active', (v) => v === 'active' || v === 'inactive' || v === 'all')
  const [cleaningDormant, setCleaningDormant] = useState(false)

  useEffect(() => {
    const trimmed = search.trim()
    if (!hasMoreClients || trimmed.length < 2 || typeof searchClientsRemote !== 'function') {
      return undefined
    }
    const timer = setTimeout(() => {
      searchClientsRemote(trimmed)
    }, 250)
    return () => clearTimeout(timer)
  }, [search, hasMoreClients, searchClientsRemote])

  const counts = useMemo(() => {
    const list = Array.isArray(clients) ? clients : []
    let active = 0
    let inactive = 0
    for (const c of list) {
      if (!c) continue
      if (c.active === false) inactive += 1
      else active += 1
    }
    return { active, inactive, total: active + inactive }
  }, [clients])

  const dormantClients = useMemo(() => {
    const list = Array.isArray(clients) ? clients : []
    const orderList = Array.isArray(orders) ? orders : []
    const payList = Array.isArray(payments) ? payments : []
    const lastActivity = new Map()
    const touch = (cid, ms) => {
      if (!cid || !ms) return
      if (ms > (lastActivity.get(cid) || 0)) lastActivity.set(cid, ms)
    }
    for (const o of orderList) {
      if (!o?.clientId) continue
      touch(o.clientId, Math.max(toRecordMs(o.deliveryDate), toRecordMs(o.date), toRecordMs(o.createdAt)))
    }
    for (const p of payList) {
      if (!p?.clientId) continue
      touch(p.clientId, Math.max(toRecordMs(p.date), toRecordMs(p.createdAt)))
    }
    const cutoffMs = Date.now() - DORMANCY_DAYS * DAY_MS
    return list.filter((c) => {
      if (!c || c.active === false || c.isRegular === true || c.regular === true || isProtectedClient(c)) {
        return false
      }
      if (Number(c.outstanding ?? c.balance ?? 0) > 0) return false
      const baselineMs = Math.max(
        lastActivity.get(c.id) || 0,
        toRecordMs(c.lastOrderDate),
        toRecordMs(c.lastPaymentDate),
        toRecordMs(c.updatedAt),
        toRecordMs(c.createdAt),
      )
      return baselineMs > 0 && baselineMs < cutoffMs
    })
  }, [clients, orders, payments])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (clients || [])
      .filter((c) => {
        if (!c) return false
        if (!q) {
          if (statusFilter === 'active' && c.active === false) return false
          if (statusFilter === 'inactive' && c.active !== false) return false
        }
        if (!q) return true
        return (
          (c.displayName || '').toLowerCase().includes(q) ||
          (c.name || '').toLowerCase().includes(q) ||
          (c.contactPerson || '').toLowerCase().includes(q) ||
          (c.mobile || '').includes(search.trim())
        )
      })
      .filter((c) => !showDefaultersOnly || c.isDefaulter === true)
      .sort((a, b) => {
        if (!sortByDue) return 0
        return Number(b.outstanding || 0) - Number(a.outstanding || 0)
      })
  }, [clients, search, sortByDue, showDefaultersOnly, statusFilter])

  const defaulterCount = useMemo(
    () => (clients || []).filter((c) => c.isDefaulter === true).length,
    [clients],
  )

  const toggleStatus = useCallback(
    async (client) => {
      const isCurrentlyActive = client.active !== false
      const clientLabel = client.displayName || client.name || 'Client'
      if (isCurrentlyActive && Number(client.outstanding || 0) > 0) {
        const confirmed = await showConfirmDialog({
          title: 'Client Has Pending Balance',
          message: `${clientLabel} has ₹${Number(client.outstanding || 0).toLocaleString('en-IN')} due. Deactivating hides them from AI prompts.\n\nDeactivate anyway?`,
          confirmText: 'Deactivate',
          variant: 'warning',
        })
        if (!confirmed) return
      }
      await updateClient(client.id, {
        active: !isCurrentlyActive,
        deactivatedReason: isCurrentlyActive ? 'Manual archive' : '',
      })
      toast.success(
        isCurrentlyActive
          ? `${clientLabel} marked inactive (excluded from AI prompts)`
          : `${clientLabel} reactivated`,
      )
    },
    [updateClient],
  )

  const handleDeactivateDormant = useCallback(async () => {
    if (dormantClients.length === 0 || cleaningDormant) return
    const preview = dormantClients
      .slice(0, 5)
      .map((c) => `• ${c.displayName || c.name}`)
      .join('\n')
    const moreLine = dormantClients.length > 5 ? `\n...and ${dormantClients.length - 5} more` : ''
    const confirmed = await showConfirmDialog({
      title: `Deactivate ${dormantClients.length} Dormant Client${dormantClients.length === 1 ? '' : 's'}?`,
      message: `No orders or payments in the last ${DORMANCY_DAYS} days (non-regular, ₹0 due):\n\n${preview}${moreLine}`,
      confirmText: 'Deactivate All',
      variant: 'warning',
    })
    if (!confirmed) return
    setCleaningDormant(true)
    try {
      await Promise.all(
        dormantClients.map((c) =>
          updateClient(c.id, {
            active: false,
            deactivatedReason: `No orders/payments in last ${DORMANCY_DAYS} days`,
          }),
        ),
      )
      toast.success(`Marked ${dormantClients.length} dormant client${dormantClients.length === 1 ? '' : 's'} inactive`)
    } catch (err) {
      toast.error('Failed to deactivate clients: ' + err.message)
    } finally {
      setCleaningDormant(false)
    }
  }, [dormantClients, cleaningDormant, updateClient])

  const getOutstandingMessage = (client) => {
    const pendingAmount = Number(client.outstanding || 0).toLocaleString()
    const clientName = client.name || 'there'

    return encodeURIComponent(
      `Hi ${clientName}, this is a gentle reminder for your pending payment of ₹${pendingAmount}. Kindly share the payment at your convenience. Thank you.`,
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-3 w-4 h-4 text-gray-400" />
          <input
            className="w-full pl-10 pr-4 py-2.5 rounded-lg border border-gray-300 bg-white text-sm focus:ring-2 focus:ring-[#ff9900] outline-none"
            placeholder="Search Name or Mobile..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <button
          onClick={() => setShowDefaultersOnly((prev) => !prev)}
          className={`h-10 px-2.5 rounded-lg border flex-shrink-0 bg-white cursor-pointer transition-colors flex items-center gap-1 ${
            showDefaultersOnly
              ? 'border-red-400 text-red-500 bg-red-50'
              : 'border-gray-300 text-gray-500'
          }`}
          aria-label={showDefaultersOnly ? 'Show all clients' : 'Show defaulters only'}
          title="Filter defaulters"
        >
          <AlertTriangle className="w-4 h-4" />
          {defaulterCount > 0 && <span className="text-[10px] font-bold">{defaulterCount}</span>}
        </button>
        <button
          onClick={() => setSortByDue((prev) => !prev)}
          className={`h-10 w-10 rounded-lg border flex-shrink-0 bg-white cursor-pointer transition-colors flex items-center justify-center ${
            sortByDue ? 'border-[#ff9900] text-[#ff9900]' : 'border-gray-300 text-gray-500'
          }`}
          aria-label={sortByDue ? 'Disable due amount sorting' : 'Sort by highest due amount'}
          title="Sort by highest due"
        >
          <Flag className="w-4 h-4" />
        </button>
      </div>

      {/* Status filter & 30-day logical deactivation rule bar */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5">
          {[
            { key: 'active', label: `Active (${counts.active})` },
            { key: 'inactive', label: `Inactive (${counts.inactive})` },
            { key: 'all', label: `All (${counts.total})` },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors cursor-pointer ${
                statusFilter === tab.key
                  ? 'bg-[#131921] text-white border-[#131921]'
                  : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {dormantClients.length > 0 && (
          <button
            type="button"
            disabled={cleaningDormant}
            onClick={handleDeactivateDormant}
            title={`Auto-deactivate ${dormantClients.length} non-regular ₹0-due clients inactive for 30+ days`}
            className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-300 hover:bg-amber-100 transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            <Clock className="w-3 h-3" />
            <span>{cleaningDormant ? 'Archiving…' : `30d Clean (${dormantClients.length})`}</span>
          </button>
        )}
      </div>

      {filtered.length === 0 && search === '' && !showDefaultersOnly && (
        <div className="text-center p-10 text-gray-400 italic">
          {statusFilter === 'inactive' ? 'No inactive clients.' : 'No clients found in database...'}
        </div>
      )}

      {filtered.length === 0 && showDefaultersOnly && (
        <div className="text-center p-10 text-gray-400 italic">No defaulters tagged yet.</div>
      )}

      {filtered.map((client) => {
        const isClientActive = client.active !== false
        return (
          <div
            key={client.id}
            className={`bg-white p-4 rounded-lg border shadow-sm ${!isClientActive && 'opacity-60 bg-gray-50'} ${client.isDefaulter ? 'border-red-200' : ''}`}
          >
            <div className="flex justify-between items-start mb-2">
              <div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <h3 className="font-bold text-gray-900 leading-tight">
                    {client.displayName || client.name || 'Unnamed Client'}
                  </h3>
                  {client.displayName &&
                    client.name &&
                    !client.displayName.toLowerCase().includes(client.name.toLowerCase().trim()) && (
                    <span className="text-[11px] text-gray-500 font-medium">({client.name})</span>
                  )}
                  {client.isRegular && (
                    <span className="px-1.5 py-0.5 text-[9px] font-extrabold uppercase rounded bg-orange-100 text-orange-700 tracking-wider">Regular</span>
                  )}
                </div>
                <p className="text-[11px] text-gray-500 font-semibold">Rate: ₹{Number(client.rate || 0).toLocaleString()}</p>
              </div>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => toggleStatus(client)}
                  aria-label={isClientActive ? 'Deactivate client' : 'Reactivate client'}
                  title={isClientActive ? 'Deactivate client (exclude from AI prompts)' : 'Reactivate client'}
                  className="p-1 text-gray-400 hover:text-green-500 cursor-pointer"
                >
                  {isClientActive ? (
                    <UserCheck className="w-5 h-5 text-green-500" />
                  ) : (
                    <UserX className="w-5 h-5 text-red-400" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onEdit(client)}
                  aria-label="Edit client"
                  className="p-1 text-gray-400 hover:text-[#ff9900] cursor-pointer"
                >
                  <Edit3 className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex justify-between items-center gap-3">
              <div className="grid grid-cols-5 gap-2 flex-1">
                <a
                  href={`tel:${client.mobile}`}
                  className="flex justify-center p-2 bg-blue-50 text-blue-600 rounded-md"
                >
                  <Phone className="w-4 h-4" />
                </a>
                <a
                  href={`https://wa.me/91${client.mobile}?text=${getOutstandingMessage(client)}`}
                  className="flex justify-center p-2 bg-green-50 text-green-600 rounded-md"
                >
                  <MessageSquare className="w-4 h-4" />
                </a>
                <button
                  onClick={() => onOrder(client)}
                  className="flex justify-center p-2 bg-orange-50 text-orange-600 rounded-md"
                >
                  <ShoppingCart className="w-4 h-4" />
                </button>
                <button
                  onClick={() => onPay(client)}
                  className="flex justify-center p-2 bg-purple-50 text-purple-600 rounded-md"
                  title="Record Payment"
                >
                  <IndianRupee className="w-4 h-4" />
                </button>
                {onLedger && (
                  <button
                    type="button"
                    onClick={() => onLedger(client)}
                    className="flex justify-center p-2 bg-indigo-50 text-indigo-600 rounded-md hover:bg-indigo-100 transition-colors"
                    title="Customer Ledger Statement (PDF)"
                  >
                    <BookText className="w-4 h-4" />
                  </button>
                )}
              </div>
              <div className="text-right min-w-[80px]">
                <p className="text-[9px] uppercase font-bold text-gray-400 leading-none">Balance</p>
                <p
                  className={`font-black text-sm ${client.outstanding > 0 ? 'text-red-500' : 'text-green-600'}`}
                >
                  ₹{Number(client.outstanding || 0).toLocaleString()}
                </p>
              </div>
            </div>
          </div>
        )
      })}
      {hasMoreClients && typeof loadMoreClients === 'function' && (
        <div className="pt-2 flex justify-center">
          <button
            type="button"
            disabled={Boolean(loadingMoreClients)}
            onClick={() => loadMoreClients()}
            className="px-4 py-2 text-xs font-bold bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-lg border border-gray-300 transition-colors disabled:opacity-50 cursor-pointer"
          >
            {loadingMoreClients ? 'Loading more clients…' : 'Load More Clients'}
          </button>
        </div>
      )}
    </div>
  )
}
