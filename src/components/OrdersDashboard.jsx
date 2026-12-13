import React, { memo, useRef, useState, useMemo, useCallback } from 'react'
import toast from 'react-hot-toast'
import { useClientStore } from '../store/clientStore'
import { showConfirmDialog } from '../utils/confirmDialog'
import {
  Clock,
  Copy,
  Edit2,
  Trash2,
  Smartphone,
  Search,
  HandCoins,
  FileText,
  Paperclip,
  Loader2,
  CalendarRange,
  Sun,
  Phone,
  PhoneCall,
  MapPin,
  Navigation,
  Droplets,
  History,
  ArrowDownCircle,
  Check,
  CheckCircle2,
} from 'lucide-react'
import { getDownloadURL, getStorage, ref, uploadBytes } from 'firebase/storage'
import { app } from '../firebase-config'
import { DEFAULT_SKU, getSkuMeta } from '../constants/skus'
import { getNormalizedOrderStatus, normalizeTimeToHHmm } from '../utils/orderUtils'
import { buildDispatchRosterPlan } from '../utils/rosterUtils'
import { extractGoogleMapsUrl, isShareGoogleUrl, isValidCoordinate, isValidMapLink } from '../utils/locationUtils'
import { usePersistedState } from '../utils/persistedState'

const VALID_ORDER_FILTERS = new Set(['OpenConfirm', 'Delivered', 'All'])
const VALID_DATE_FILTERS = new Set(['All', 'Today', 'Tomorrow'])

function OrdersDashboard({ onEdit, onCopy, onRecordPayment, onShareInvoice }) {
  const orders = useClientStore((state) => state.orders)
  const hasMoreOrders = useClientStore((state) => state.hasMoreOrders)
  const loadingOlderOrders = useClientStore((state) => state.loadingOlderOrders)
  const loadOlderOrders = useClientStore((state) => state.loadOlderOrders)
  const loadAllPastOrders = useClientStore((state) => state.loadAllPastOrders)
  const clients = useClientStore((state) => state.clients)
  const updateOrder = useClientStore((state) => state.updateOrder)
  const deleteOrder = useClientStore((state) => state.deleteOrder)
  const userRole = useClientStore((state) => state.userRole)
  const [filter, setFilter] = usePersistedState('anjani_orders_filter_v1', 'OpenConfirm', (v) => VALID_ORDER_FILTERS.has(v))
  const [dateFilter, setDateFilter] = usePersistedState('anjani_orders_date_filter_v1', 'All', (v) => VALID_DATE_FILTERS.has(v))
  const [searchQuery, setSearchQuery] = usePersistedState('anjani_orders_search_v1', '', (v) => typeof v === 'string')
  const [uploadingProofOrderId, setUploadingProofOrderId] = useState('')
  const [statusUpdatingOrderId, setStatusUpdatingOrderId] = useState('')
  const proofInputRefs = useRef({})
  const storage = getStorage(app)

  const handleLoadOlder = useCallback(async () => {
    try {
      await loadOlderOrders(50)
      toast.success('Loaded 50 older orders')
    } catch {
      toast.error('Failed to load older orders')
    }
  }, [loadOlderOrders])

  const handleLoadAllHistory = useCallback(async () => {
    try {
      await loadAllPastOrders()
      toast.success('All historical orders loaded')
    } catch {
      toast.error('Failed to load history')
    }
  }, [loadAllPastOrders])

  const getOrderDate = useCallback((order) => {
    const rawDate = order?.date || order?.orderDate || order?.deliveryDate
    if (rawDate) {
      const parsedDate = new Date(rawDate)
      if (!Number.isNaN(parsedDate.getTime())) {
        return new Date(parsedDate.getFullYear(), parsedDate.getMonth(), parsedDate.getDate())
      }
    }
    if (order?.createdAt) {
      const ts = order.createdAt
      if (ts?.toDate) {
        const d = ts.toDate()
        return new Date(d.getFullYear(), d.getMonth(), d.getDate())
      }
      if (ts?.seconds) {
        const d = new Date(ts.seconds * 1000)
        return new Date(d.getFullYear(), d.getMonth(), d.getDate())
      }
      if (typeof ts === 'string') {
        const d = new Date(ts)
        if (!Number.isNaN(d.getTime())) {
          return new Date(d.getFullYear(), d.getMonth(), d.getDate())
        }
      }
    }
    return null
  }, [])

  const getRelativeDateLabel = useCallback(
    (order) => {
      const orderDate = getOrderDate(order)
      if (!orderDate) return null
      const now = new Date()
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
      const diffMs = orderDate.getTime() - today.getTime()
      const diffDays = Math.round(diffMs / (24 * 60 * 60 * 1000))

      if (diffDays === 0) {
        return { label: 'Today', badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200' }
      }
      if (diffDays === -1) {
        return { label: 'Yesterday', badgeClass: 'bg-rose-50 text-rose-800 border-rose-200' }
      }
      if (diffDays < -1) {
        return { label: `${Math.abs(diffDays)}d Overdue`, badgeClass: 'bg-rose-50 text-rose-800 border-rose-200' }
      }
      if (diffDays === 1) {
        return { label: 'Tomorrow', badgeClass: 'bg-blue-50 text-blue-800 border-blue-200' }
      }
      if (diffDays > 1 && diffDays <= 7) {
        return { label: `In ${diffDays}d`, badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200' }
      }
      return null
    },
    [getOrderDate],
  )

  const openConfirmCount = useMemo(() => {
    return (orders || []).filter((o) => {
      const s = getNormalizedOrderStatus(o.status)
      return s === 'Pending' || s === 'Confirmed'
    }).length
  }, [orders])

  const getDisplayName = useCallback(
    (order) => {
      if (order.clientId) {
        const c = clients.find((c) => c.id === order.clientId)
        if (c) return c.name
      }
      return (
        order.clientName || order.customerName || order.customer || order.name || 'Legacy Client'
      )
    },
    [clients],
  )

  const getDisplayMobile = useCallback(
    (order) => {
      // 1. Strictly prioritize order-level mobile first
      const orderMobile = String(order.mobile || order.phone || '').trim()
      if (orderMobile) return orderMobile

      // 2. Fall back to client master
      if (order.clientId) {
        const c = clients.find((c) => c.id === order.clientId)
        if (c?.mobile) return c.mobile
      }
      return ''
    },
    [clients],
  )

  const cleanTextField = (val) => {
    const str = String(val ?? '').trim()
    const lower = str.toLowerCase()
    if (!str || lower === 'null' || lower === 'undefined') return ''
    return str
  }

  const getDisplayAddress = useCallback(
    (order) => {
      // 1. Strictly prioritize order-specific address and location fields first
      const orderAddr =
        cleanTextField(order.address) ||
        cleanTextField(order.deliveryAddress) ||
        cleanTextField(order.location) ||
        cleanTextField(order.locationName) ||
        cleanTextField(order.googleLocation) ||
        cleanTextField(order.area)
      if (orderAddr) return orderAddr

      // 2. Fall back to client master ONLY if the order itself has no address or location
      if (order.clientId) {
        const c = clients.find((client) => client.id === order.clientId)
        const clientAddr =
          cleanTextField(c?.address) ||
          cleanTextField(c?.deliveryAddress) ||
          cleanTextField(c?.location) ||
          cleanTextField(c?.locationName) ||
          cleanTextField(c?.googleLocation)
        if (clientAddr) return clientAddr
      }

      return ''
    },
    [clients],
  )

  const getMapsUrl = useCallback(
    (order) => {
      // 1. Direct order map link (defer share.google wrappers until after checking coords/venue text)
      const directMapLink = cleanTextField(order.mapLink || order.googleMap)
      const hasShareWrapper = isValidMapLink(directMapLink) && isShareGoogleUrl(directMapLink)
      if (isValidMapLink(directMapLink) && !hasShareWrapper) {
        return directMapLink
      }
      // 2. Direct order coordinates (must not be 0,0)
      if (isValidCoordinate(order.locationLat, order.locationLng)) {
        return `https://www.google.com/maps?q=${order.locationLat},${order.locationLng}`
      }
      // 3. Direct order address/location string (skip bare share.google URL so venue search wins)
      const directAddr =
        cleanTextField(order.address) ||
        cleanTextField(order.deliveryAddress) ||
        cleanTextField(order.location) ||
        cleanTextField(order.locationName)
      if (directAddr && !isShareGoogleUrl(directAddr)) {
        const embeddedUrl = extractGoogleMapsUrl(directAddr)
        if (isValidMapLink(embeddedUrl) && !isShareGoogleUrl(embeddedUrl)) {
          return embeddedUrl
        }
        return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(directAddr)}`
      }
      // 4. Fall back to client master location
      if (order.clientId) {
        const c = clients.find((client) => client.id === order.clientId)
        const cLink = cleanTextField(c?.mapLink)
        if (isValidMapLink(cLink) && !isShareGoogleUrl(cLink)) return cLink
        if (isValidCoordinate(c?.locationLat, c?.locationLng)) {
          return `https://www.google.com/maps?q=${c.locationLat},${c.locationLng}`
        }
      }
      const addr = getDisplayAddress(order)
      if (addr && !isShareGoogleUrl(addr)) {
        const embeddedAddrUrl = extractGoogleMapsUrl(addr)
        if (isValidMapLink(embeddedAddrUrl) && !isShareGoogleUrl(embeddedAddrUrl)) {
          return embeddedAddrUrl
        }
        return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}`
      }
      // 5. Preserve share.google wrapper if no direct coordinates/venue exist (resolved cleanly on Go click)
      if (hasShareWrapper) return directMapLink
      if (isValidMapLink(directAddr)) return directAddr
      return null
    },
    [clients, getDisplayAddress],
  )

  const handleOpenMapsLink = useCallback(async (e, mapsUrl, order) => {
    if (!mapsUrl || !isValidMapLink(mapsUrl)) {
      e.preventDefault()
      toast.error('Location link unavailable for this order')
      return
    }
    if (!isShareGoogleUrl(mapsUrl)) {
      return
    }
    e.preventDefault()
    const fallbackSearchQuery = cleanTextField(order?.clientName || order?.name)
    const fallbackMapsUrl = fallbackSearchQuery
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${fallbackSearchQuery} Vadodara`)}`
      : mapsUrl
    try {
      const { getFunctions, httpsCallable } = await import('firebase/functions')
      const fn = httpsCallable(getFunctions(app, 'asia-south1'), 'resolveMapLink')
      const resp = await fn({ url: mapsUrl })
      const resolvedUrl = String(resp?.data?.resolvedUrl || '').trim()
      if (isValidMapLink(resolvedUrl) && !isShareGoogleUrl(resolvedUrl)) {
        window.open(resolvedUrl, '_blank', 'noopener,noreferrer')
        return
      }
    } catch {
      // Fall back to search URL if link resolution fails
    }
    window.open(fallbackMapsUrl, '_blank', 'noopener,noreferrer')
  }, [])

  const statusPriority = useMemo(() => ({ Pending: 0, Confirmed: 1, Delivered: 2 }), [])

  const getOrderSortKey = useCallback(
    (order) => {
      const statusPrio = statusPriority[getNormalizedOrderStatus(order.status)] ?? 999
      const dateObj = getOrderDate(order)
      const dateTime = dateObj?.getTime() ?? Number.MAX_VALUE
      const timeStr = normalizeTimeToHHmm(order.time || order.deliveryTime, '23:59')
      const [hours, minutes] = timeStr.split(':').map(Number)
      const timeInMinutes = (hours || 0) * 60 + (minutes || 0)
      return [statusPrio, dateTime, timeInMinutes]
    },
    [statusPriority, getOrderDate],
  )

  const doesMatchDateFilter = useCallback(
    (order) => {
      if (dateFilter === 'All') return true
      const orderDate = getOrderDate(order)
      if (!orderDate) return false
      const now = new Date()
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
      if (dateFilter === 'Today') {
        return orderDate.getTime() === today.getTime()
      }
      if (dateFilter === 'Tomorrow') {
        const tomorrow = new Date(today)
        tomorrow.setDate(tomorrow.getDate() + 1)
        return orderDate.getTime() === tomorrow.getTime()
      }
      return true
    },
    [dateFilter, getOrderDate],
  )

  const filteredOrders = useMemo(
    () =>
      orders
        .filter((o) => {
          const name = getDisplayName(o)
          const mobile = getDisplayMobile(o)
          const normStatus = getNormalizedOrderStatus(o.status)
          const matchesStatus =
            filter === 'All'
              ? true
              : filter === 'OpenConfirm'
              ? normStatus === 'Pending' || normStatus === 'Confirmed'
              : normStatus === filter
          const matchesDate = doesMatchDateFilter(o)
          const orderItems = o.items || []
          const searchLower = searchQuery.toLowerCase()
          const qtyText = String(o.totalQty ?? o.qty ?? o.boxes ?? o.quantity ?? '')
          const skuText = String(o.sku || '').toLowerCase()
          const itemsText = orderItems.map((it) => `${it.sku} ${it.qty}`).join(' ').toLowerCase()
          const matchesSearch =
            name.toLowerCase().includes(searchLower) ||
            (o.orderId || '').toLowerCase().includes(searchLower) ||
            mobile.includes(searchLower) ||
            qtyText.includes(searchLower) ||
            skuText.includes(searchLower) ||
            itemsText.includes(searchLower)
          return matchesStatus && matchesDate && matchesSearch
        })
        .sort((a, b) => {
          const [aPrio, aDate, aTime] = getOrderSortKey(a)
          const [bPrio, bDate, bTime] = getOrderSortKey(b)

          // When explicitly viewing Delivered history tab, show newest first (Recent to Past)
          if (filter === 'Delivered') {
            const valA = aDate === Number.MAX_VALUE ? 0 : aDate
            const valB = bDate === Number.MAX_VALUE ? 0 : bDate
            if (valA !== valB) return valB - valA
            if (aTime !== bTime) return bTime - aTime
            return 0
          }

          // For Open / Confirm orders (OpenConfirm):
          // Date order MUST be older first (ascending: yesterday -> today -> tomorrow)
          if (filter === 'OpenConfirm') {
            if (aDate !== bDate) return aDate - bDate
            if (aTime !== bTime) return aTime - bTime
            return aPrio - bPrio
          }

          // For 'All' tab:
          // Keep active orders (Pending & Confirmed) on top, sorted older first (yesterday -> today -> tomorrow).
          // Delivered orders follow below, sorted newest first.
          const aIsActive = aPrio < 2
          const bIsActive = bPrio < 2
          if (aIsActive && !bIsActive) return -1
          if (!aIsActive && bIsActive) return 1

          if (aIsActive && bIsActive) {
            // Both active: older date first (yesterday -> today -> tomorrow)
            if (aDate !== bDate) return aDate - bDate
            if (aTime !== bTime) return aTime - bTime
            return aPrio - bPrio
          }

          // Both delivered: newest date first (Recent to Past)
          const valA = aDate === Number.MAX_VALUE ? 0 : aDate
          const valB = bDate === Number.MAX_VALUE ? 0 : bDate
          if (valA !== valB) return valB - valA
          if (aTime !== bTime) return bTime - aTime
          return 0
        }),
    [
      orders,
      filter,
      searchQuery,
      getDisplayName,
      getDisplayMobile,
      doesMatchDateFilter,
      getOrderSortKey,
    ],
  )

  const shareOrder = useCallback(
    (order) => {
      const address = getDisplayAddress(order)
      const mapsUrl = getMapsUrl(order)
      const directOrderLocation = String(
        order.location || order.deliveryAddress || order.address || order.area || order.locationName || '',
      ).trim()
      const clientObj = order.clientId ? clients.find((c) => c.id === order.clientId) : null
      const location = directOrderLocation || String(clientObj?.location || '').trim()

      const items =
        order.items && order.items.length > 0
          ? order.items
          : [
              {
                sku: order.sku || DEFAULT_SKU,
                qty: order.qty || 0,
                rate: order.rate || 0,
              },
            ]

      let itemsListText = ''
      items.forEach((it) => {
        const itMeta = getSkuMeta(it.sku)
        itemsListText += `• ${it.qty} ${itMeta.unit} — *${it.sku}*\n`
      })

      const totalQty =
        order.totalQty || items.reduce((s, it) => s + (Number(it.qty) || 0), 0)
      const totalAmount =
        order.totalAmount !== undefined
          ? order.totalAmount
          : items.reduce(
              (s, it) => s + (Number(it.qty) || 0) * (Number(it.rate) || 0),
              0,
            )

      let addressSection = `*Address:*\n${address || 'Address not available'}`
      if (location && location !== address) {
        addressSection += `\n*Location / Area:* ${location}`
      }
      if (mapsUrl) {
        addressSection += `\n*Map Link:* ${mapsUrl}`
      }

      const contactPerson = String(order.deliveryContactPerson || '').trim()
      const contactLine = contactPerson ? `*Delivery Contact:* ${contactPerson}\n` : ''
      const msg = `🚚 *NEW DELIVERY ASSIGNMENT*\n\n*ID:* ${order.orderId || 'N/A'}\n*Client:* ${getDisplayName(order)}\n${contactLine}*Mobile:* ${getDisplayMobile(order)}\n*Date:* ${order.date || 'TBD'} at ${order.time || 'TBD'}\n\n*Items to Deliver:*\n${itemsListText}*Total Qty:* ${totalQty} Boxes/Cases\n*Total Value:* ₹${totalAmount.toLocaleString('en-IN')}\n\n${addressSection}`
      window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank')
    },
    [getDisplayName, getDisplayMobile, getDisplayAddress, getMapsUrl, clients],
  )

  const shareDispatchPlan = useCallback(() => {
    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const todaysOrders = (orders || [])
      .filter((o) => {
        const s = getNormalizedOrderStatus(o.status)
        if (s !== 'Pending' && s !== 'Confirmed') return false
        const orderDate = getOrderDate(o)
        return orderDate && orderDate.getTime() === today.getTime()
      })
      .sort((a, b) => {
        const [, aDate, aTime] = getOrderSortKey(a)
        const [, bDate, bTime] = getOrderSortKey(b)
        if (aDate !== bDate) return aDate - bDate
        if (aTime !== bTime) return aTime - bTime
        return 0
      })

    if (todaysOrders.length === 0) {
      toast.error('No pending delivery orders for today')
      return
    }

    const dateFormatted = now.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    })

    const { rosterText: msg } = buildDispatchRosterPlan(todaysOrders, {
      headerTitle: "TODAY'S DISPATCH PLAN",
      dateLabel: dateFormatted,
      getDisplayName,
      getDisplayMobile,
      getDisplayAddress,
      getMapsUrl,
    })

    window.open(`https://wa.me/?text=${encodeURIComponent(msg.trim())}`, '_blank')
  }, [
    orders,
    getDisplayName,
    getDisplayMobile,
    getDisplayAddress,
    getMapsUrl,
    getOrderDate,
    getOrderSortKey,
  ])

  const callClient = useCallback(
    (order) => {
      const mobile = getDisplayMobile(order)
      const cleanMobile = String(mobile || '').replace(/\D/g, '')
      if (!cleanMobile) {
        toast.error('Client mobile number not found')
        return
      }
      window.open(`tel:${cleanMobile}`, '_self')
    },
    [getDisplayMobile],
  )

  const getDeliveryContactPhone = useCallback((order) => {
    const direct = String(
      order?.deliveryContactPhone || order?.deliveryContactMobile || order?.contactMobile || ''
    ).trim()
    const directDigits = Array.from(direct).filter((ch) => ch >= '0' && ch <= '9').join('')
    if (directDigits.length >= 10) return directDigits.slice(-10)

    const contactText = String(order?.deliveryContactPerson || '').trim()
    if (!contactText) return ''
    const digits = Array.from(contactText).filter((ch) => ch >= '0' && ch <= '9').join('')
    if (digits.length >= 10) return digits.slice(-10)
    return ''
  }, [])

  const callDeliveryContact = useCallback(
    (order) => {
      const contactPhone = getDeliveryContactPhone(order)
      if (!contactPhone) {
        toast.error(
          order?.deliveryContactPerson
            ? `Mobile number not found for ${order.deliveryContactPerson}`
            : 'Delivery contact number not found'
        )
        return
      }
      window.open(`tel:${contactPhone}`, '_self')
    },
    [getDeliveryContactPhone],
  )

  const handleDelete = useCallback(
    async (order) => {
      if (userRole !== 'admin') return
      const label = order.orderId || order.id
      const isDelivered = order.status === 'Delivered'
      const msg = isDelivered
        ? `Delete delivered order ${label}? Stock and payment will be reversed.`
        : `Delete order ${label}? This cannot be undone.`
      const confirmed = await showConfirmDialog({
        title: isDelivered ? 'Delete Delivered Order?' : 'Delete Order?',
        message: msg,
        confirmText: 'Delete Order',
        variant: 'danger',
      })
      if (!confirmed) return
      try {
        await deleteOrder(order.id)
        toast.success('Order deleted')
      } catch {
        toast.error('Failed to delete order')
      }
    },
    [deleteOrder, userRole],
  )

  const getStatusColor = (status) => {
    const s = getNormalizedOrderStatus(status)
    if (s === 'Pending') return 'bg-amber-100 text-amber-800 border-amber-300'
    if (s === 'Confirmed') return 'bg-blue-100 text-blue-800 border-blue-300'
    if (s === 'Delivered') return 'bg-emerald-100 text-emerald-800 border-emerald-300'
    return 'bg-gray-100 text-gray-700 border-gray-200'
  }

  const attachDeliveryProof = (orderId) => {
    if (userRole !== 'admin') return
    proofInputRefs.current[orderId]?.click()
  }

  const uploadDeliveryProof = async (order, event) => {
    if (userRole !== 'admin') return
    const file = event.target.files?.[0]
    if (!file) return

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      toast.error('Internet connection required to upload photo proof')
      event.target.value = ''
      return
    }

    setUploadingProofOrderId(order.id)
    try {
      const sanitizedName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
      const proofPath = `delivery-proofs/${order.id}/${Date.now()}-${sanitizedName}`
      const proofRef = ref(storage, proofPath)

      await uploadBytes(proofRef, file)
      const proofUrl = await getDownloadURL(proofRef)
      await updateOrder(order.id, {
        proofUrl,
        proofFileName: file.name,
        proofUploadedAt: new Date().toISOString(),
      })
      toast.success('Delivery proof attached')
    } catch (error) {
      console.error('Proof upload failed', error)
      toast.error('Failed to upload delivery proof')
    } finally {
      setUploadingProofOrderId('')
      event.target.value = ''
    }
  }

  const handleStatusUpdate = async (order, status) => {
    if (userRole !== 'admin' || !order?.id || !status) return
    setStatusUpdatingOrderId(order.id)
    try {
      await updateOrder(order.id, { status })
      toast.success(`Order marked ${status}`)
    } catch (error) {
      console.error('Order status update failed', error)
      toast.error(`Failed to mark ${status.toLowerCase()}`)
    } finally {
      setStatusUpdatingOrderId('')
    }
  }

  return (
    <div className="space-y-3 pb-20 w-full max-w-full">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
        <input
          type="text"
          placeholder="Search Name, Mobile, or Order ID..."
          className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-gray-200 bg-white text-sm focus:ring-2 focus:ring-[#ff9900] outline-none font-bold text-gray-700 shadow-2xs"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
      </div>

      <div className="w-full max-w-full min-w-0 flex gap-1.5 overflow-x-auto pb-2 scrollbar-hide items-center">
        {[
          { key: 'OpenConfirm', label: 'Open / Confirm', count: openConfirmCount },
          { key: 'Delivered', label: 'Delivered' },
          { key: 'Roster', kind: 'action', label: 'Roster', onClick: shareDispatchPlan },
          { key: 'All', label: 'All' },
        ].map(({ key, kind, label, count, onClick }) =>
          kind === 'action' ? (
            <button
              key={key}
              type="button"
              onClick={onClick}
              className="bg-[#25D366] text-white px-2.5 py-1.5 rounded-xl text-[9px] font-black uppercase tracking-wider whitespace-nowrap flex items-center gap-1 shadow-sm active:scale-95 shrink-0"
            >
              <Smartphone size={12} /> {label}
            </button>
          ) : (
            <button
              key={key}
              type="button"
              onClick={() => {
                setFilter(key)
                if (key === 'OpenConfirm') {
                  setDateFilter('All')
                }
              }}
              className={`px-3 py-1.5 rounded-xl text-[9px] font-black uppercase tracking-[0.18em] whitespace-nowrap transition-all inline-flex items-center gap-1.5 shrink-0 ${
                filter === key
                  ? 'bg-[#131921] text-[#ff9900]'
                  : 'bg-white text-gray-400 border border-gray-200'
              }`}
            >
              <span>{label}</span>
              {count !== undefined && count > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[8px] font-black leading-none ${
                    filter === key
                      ? 'bg-[#ff9900] text-gray-900'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {count}
                </span>
              )}
            </button>
          ),
        )}

        <span className="h-5 w-px bg-gray-200 shrink-0" />

        {[
          { key: 'All', label: 'Dates', icon: CalendarRange },
          { key: 'Today', label: 'Today', icon: Sun },
          { key: 'Tomorrow', label: 'Tmrw', icon: Clock },
        ].map(
          (
            { key, label, icon: Icon }, // eslint-disable-line no-unused-vars
          ) => (
            <button
              key={key}
              onClick={() => setDateFilter(key)}
              className={`px-2 py-1.5 rounded-lg text-[9px] font-extrabold uppercase tracking-wide whitespace-nowrap border transition-all inline-flex items-center gap-1 ${
                dateFilter === key
                  ? 'bg-[#ff9900]/15 text-[#cc7a00] border-[#ff9900]/30'
                  : 'bg-white text-gray-400 border-gray-200'
              }`}
            >
              <Icon size={12} />
              <span>{label}</span>
            </button>
          ),
        )}
      </div>

      {filteredOrders.length === 0 ? (
        <div className="bg-white p-10 rounded-3xl text-center border-2 border-dashed border-gray-100 text-gray-400 font-bold italic space-y-3">
          <p>
            {filter === 'OpenConfirm'
              ? 'No open or confirmed orders pending.'
              : 'No orders found for current filter.'}
          </p>
          {hasMoreOrders && (
            <button
              type="button"
              onClick={handleLoadAllHistory}
              disabled={loadingOlderOrders}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#131921] hover:bg-[#1f2833] text-[#ff9900] text-xs font-black uppercase tracking-wider transition-all disabled:opacity-50 cursor-pointer shadow-xs not-italic"
            >
              {loadingOlderOrders ? <Loader2 size={13} className="animate-spin" /> : <History size={13} />}
              Search Full Past History in DB
            </button>
          )}
        </div>
      ) : (
        filteredOrders.map((order) => {
          const normStatus = getNormalizedOrderStatus(order.status)
          const isPending = normStatus === 'Pending'
          const isConfirmed = normStatus === 'Confirmed'
          const isDelivered = normStatus === 'Delivered'

          return (
            <div
              key={order.id}
              className={`bg-white rounded-2xl p-4 sm:p-5 shadow-sm border transition-all ${
                isConfirmed
                  ? 'border-blue-200 ring-1 ring-blue-100'
                  : isPending
                  ? 'border-amber-200 ring-1 ring-amber-100'
                  : 'border-gray-100'
              }`}
            >
              <div className="flex justify-between items-start mb-2.5 border-b border-gray-50 pb-2.5">
                <div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className={`px-2.5 py-1 rounded-md text-[10px] font-black uppercase tracking-wider border inline-flex items-center gap-1 ${getStatusColor(normStatus)}`}
                    >
                      {isPending ? (
                        <>
                          <Clock size={11} /> Open
                        </>
                      ) : isConfirmed ? (
                        <>
                          <CheckCircle2 size={11} /> Confirmed
                        </>
                      ) : (
                        <>
                          <CheckCircle2 size={11} /> Delivered
                        </>
                      )}
                    </span>
                    {order._hasPendingWrites && (
                      <span
                        className="px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider border border-amber-300 bg-amber-50 text-amber-700"
                        title="Saved locally — syncing when online"
                      >
                        ⏳ Syncing
                      </span>
                    )}
                  {order.items && order.items.length > 1 ? (
                    <span className="px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider border border-purple-200 bg-purple-50 text-purple-800">
                      {order.items.length} SKUs
                    </span>
                  ) : (
                    <span
                      className={`px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider border ${getSkuMeta(order.sku || DEFAULT_SKU).badgeClass}`}
                    >
                      {order.sku || DEFAULT_SKU}
                    </span>
                  )}
                </div>
                <h3 className="font-black text-gray-900 text-lg mt-2 leading-none">
                  {getDisplayName(order)}
                </h3>
                {order.deliveryContactPerson && (
                  <p className="text-[11px] font-semibold text-gray-500 mt-1">
                    👤 Contact: {order.deliveryContactPerson}
                  </p>
                )}
              </div>
              <div className="text-right">
                <p className="text-xl font-black text-[#ff9900]">
                  {order.totalQty || order.qty || 0}{' '}
                  <span className="text-[10px] text-gray-400 font-bold">
                    Units
                  </span>
                </p>
                <p className="text-[10px] text-gray-500 font-bold mt-1 tracking-tighter">
                  ₹{(order.totalAmount !== undefined ? order.totalAmount : (order.qty || 0) * (order.rate || 0)).toLocaleString('en-IN')}
                </p>
              </div>
            </div>

            {/* Line Items Breakdown Pills */}
            {order.items && order.items.length > 1 && (
              <div className="mb-3 flex flex-wrap gap-1.5">
                {order.items.map((it, i) => {
                  const meta = getSkuMeta(it.sku)
                  return (
                    <span
                      key={i}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border ${meta.badgeClass}`}
                    >
                      <span>{it.qty} {meta.unit.includes('Box') ? 'bxs' : 'cs'}</span>
                      <span className="font-medium opacity-80">• {it.sku}</span>
                      {Number(it.rate) > 0 && (
                        <span className="font-black text-gray-900 opacity-90">@ ₹{it.rate}</span>
                      )}
                    </span>
                  )
                })}
              </div>
            )}

            <div
              data-testid="order-schedule-row"
              className="mb-3 flex flex-nowrap items-center justify-between gap-1.5 bg-gray-50 px-2.5 py-2 rounded-xl min-w-0"
            >
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-gray-600 min-w-0 flex-1 overflow-hidden">
                <Clock size={13} className="text-blue-400 shrink-0" />
                <span className="truncate whitespace-nowrap">
                  {order.date || 'No Date'} @ {order.time || '--:--'}
                </span>
                {(() => {
                  const rel = getRelativeDateLabel(order)
                  if (!rel) return null
                  return (
                    <span
                      className={`shrink-0 whitespace-nowrap px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-tight border ${rel.badgeClass}`}
                    >
                      {rel.label}
                    </span>
                  )
                })()}
              </div>
              {userRole === 'admin' && isConfirmed && (
                <button
                  type="button"
                  onClick={() => handleStatusUpdate(order, 'Delivered')}
                  disabled={statusUpdatingOrderId === order.id}
                  className="bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white px-2 py-1 rounded-lg text-[9px] font-black uppercase tracking-tight shadow-sm transition-all disabled:opacity-60 cursor-pointer flex items-center gap-1 shrink-0 whitespace-nowrap"
                  title="Mark order as delivered"
                >
                  <CheckCircle2 size={11} />
                  {statusUpdatingOrderId === order.id ? 'Updating...' : 'Mark Delivered'}
                </button>
              )}
            </div>

            {/* Delivery Address & Maps block */}
            {(() => {
              const address = getDisplayAddress(order)
              const mapsUrl = getMapsUrl(order)
              if (!address && !mapsUrl) return null
              return (
                <div className="mb-3 bg-orange-50/40 border border-orange-100/50 px-3 py-2 rounded-xl flex items-center justify-between gap-3 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <MapPin size={14} className="text-[#ff9900] shrink-0" />
                    <span className="text-xs font-bold text-gray-700 truncate" title={address}>
                      {address || 'Location Coordinates'}
                    </span>
                  </div>
                  
                  <div className="flex items-center gap-1.5 shrink-0">
                    {mapsUrl && (
                      <a
                        href={mapsUrl}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => handleOpenMapsLink(e, mapsUrl, order)}
                        className="inline-flex items-center gap-1 px-2 py-1 bg-white hover:bg-orange-50 border border-orange-200 text-[#ff9900] text-[9px] font-black uppercase rounded-lg shadow-2xs active:scale-95 transition-all"
                        title="Get Directions"
                      >
                        <Navigation size={10} />
                        Go
                      </a>
                    )}
                    {address && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(address)
                          toast.success('Address copied!')
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 bg-white hover:bg-gray-50 border border-gray-200 text-gray-600 text-[9px] font-black uppercase rounded-lg shadow-2xs active:scale-95 transition-all"
                        title="Copy Address"
                      >
                        <Copy size={10} />
                        Copy
                      </button>
                    )}
                  </div>
                </div>
              )
            })()}

            {/* Action Bar */}
            <div
              role="presentation"
              className="flex flex-wrap justify-between items-center gap-2 pt-1 border-t border-gray-50"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <div className="w-full min-w-0 flex items-center gap-1 flex-nowrap overflow-x-auto scrollbar-hide">
                <button
                  onClick={() => shareOrder(order)}
                  className="bg-[#25D366]/10 text-[#25D366] p-2 rounded-xl shrink-0"
                  title="Share details"
                >
                  <Smartphone size={16} />
                </button>
                {order.status !== 'Delivered' && (
                  <button
                    onClick={() => callClient(order)}
                    className="bg-green-50 text-green-600 p-2 rounded-xl shrink-0"
                    title="Call client"
                    aria-label="Call client"
                  >
                    <Phone size={16} />
                  </button>
                )}
                {order.status !== 'Delivered' &&
                  Boolean(String(order.deliveryContactPerson || '').trim() || getDeliveryContactPhone(order)) && (
                  <button
                    type="button"
                    onClick={() => callDeliveryContact(order)}
                    className="bg-sky-50 hover:bg-sky-100 text-sky-700 p-2 rounded-xl active:scale-95 transition-all cursor-pointer shadow-2xs inline-flex items-center justify-center shrink-0"
                    title={`Call delivery contact${order.deliveryContactPerson ? `: ${order.deliveryContactPerson}` : ''}`}
                    aria-label="Call delivery contact"
                  >
                    <PhoneCall size={16} />
                  </button>
                )}
                {userRole === 'admin' && (
                  <>
                    <button
                      onClick={() => attachDeliveryProof(order.id)}
                      disabled={uploadingProofOrderId === order.id}
                      className={`${order.proofUrl ? 'bg-blue-100 text-blue-600' : 'bg-amber-50 text-amber-600'} p-2 rounded-xl shrink-0`}
                      title={
                        order.proofUrl
                          ? 'Replace delivery proof photo'
                          : 'Attach delivery proof photo'
                      }
                    >
                      {uploadingProofOrderId === order.id ? (
                        <Loader2 size={16} className="animate-spin" />
                      ) : (
                        <Paperclip size={16} />
                      )}
                    </button>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      ref={(el) => {
                        proofInputRefs.current[order.id] = el
                      }}
                      onChange={(event) => uploadDeliveryProof(order, event)}
                    />
                    <button
                      onClick={() => onEdit(order)}
                      className="bg-blue-50 text-blue-500 p-2 rounded-xl shrink-0"
                    >
                      <Edit2 size={16} />
                    </button>
                    <button
                      onClick={() => onCopy(order)}
                      className="bg-gray-100 text-gray-500 p-2 rounded-xl shrink-0"
                    >
                      <Copy size={16} />
                    </button>
                    <button
                      onClick={() => handleDelete(order)}
                      className="bg-red-50 text-red-500 p-2 rounded-xl shrink-0"
                      title="Delete order"
                      aria-label="Delete order"
                    >
                      <Trash2 size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onRecordPayment?.(order)
                      }}
                      className="inline-flex items-center justify-center p-2 rounded-xl bg-emerald-100 hover:bg-emerald-200 text-emerald-700 border border-emerald-200 active:scale-95 transition-all cursor-pointer shadow-2xs shrink-0"
                      title="Record payment"
                      aria-label="Record payment"
                    >
                      <HandCoins size={16} />
                    </button>
                  </>
                )}
                {/* Allow Nilesh and delivery staff as well as admin to take invoice PDF copies */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onShareInvoice?.(order)
                  }}
                  className="inline-flex items-center justify-center p-2 rounded-xl bg-indigo-100 hover:bg-indigo-200 text-indigo-700 border border-indigo-200 active:scale-95 transition-all cursor-pointer shadow-2xs shrink-0"
                  title="Invoice PDF / WhatsApp"
                  aria-label="Invoice PDF"
                >
                  <FileText size={16} />
                </button>
              </div>

              {/* Status Action / Indicator */}
              <div className="flex items-center gap-2">
                {userRole === 'admin' ? (
                  <>
                    {isPending && (
                      <button
                        type="button"
                        onClick={() => handleStatusUpdate(order, 'Confirmed')}
                        disabled={statusUpdatingOrderId === order.id}
                        className="bg-blue-600 hover:bg-blue-700 active:scale-95 text-white px-3.5 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider shadow-sm transition-all disabled:opacity-60 cursor-pointer flex items-center gap-1"
                        title="Confirm order"
                      >
                        <Check size={12} />
                        {statusUpdatingOrderId === order.id ? 'Updating...' : 'Confirm'}
                      </button>
                    )}
                    {isDelivered && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-black uppercase tracking-wider">
                        <CheckCircle2 size={12} className="text-emerald-600" />
                        Delivered
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    {/* Staff View (Nilesh & Delivery Staff): Prominent, explicit status indicators */}
                    {isPending && (
                      <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-black uppercase tracking-wider shadow-2xs">
                        <Clock size={12} className="text-amber-600" />
                        Open Order
                      </span>
                    )}
                    {isConfirmed && (
                      <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-50 text-blue-800 border border-blue-200 text-[10px] font-black uppercase tracking-wider shadow-2xs">
                        <CheckCircle2 size={12} className="text-blue-600" />
                        Confirmed Order
                      </span>
                    )}
                    {isDelivered && (
                      <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-black uppercase tracking-wider shadow-2xs">
                        <CheckCircle2 size={12} className="text-emerald-600" />
                        Delivered
                      </span>
                    )}
                  </>
                )}

                {order.proofUrl && (
                  <a
                    href={order.proofUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[10px] font-black text-blue-500 underline"
                  >
                    View Proof
                  </a>
                )}
              </div>
            </div>
          </div>
        )
      })
      )}

      {/* ─── Bottom History & Pagination Strip ─── */}
      <div className="mt-4 p-3 bg-white rounded-2xl border border-gray-200 shadow-xs flex flex-col sm:flex-row items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 text-xs font-bold text-gray-500">
          <History size={15} className="text-[#ff9900]" />
          <span>
            Loaded <strong className="text-gray-800">{orders.length}</strong> orders
            {filteredOrders.length !== orders.length && (
              <span className="text-gray-400 font-normal"> ({filteredOrders.length} shown)</span>
            )}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {hasMoreOrders ? (
            <>
              <button
                type="button"
                onClick={handleLoadOlder}
                disabled={loadingOlderOrders}
                className="px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-800 text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-all disabled:opacity-50 cursor-pointer"
                title="Load 50 older historical orders"
              >
                {loadingOlderOrders ? (
                  <Loader2 size={13} className="animate-spin text-[#ff9900]" />
                ) : (
                  <ArrowDownCircle size={13} className="text-[#ff9900]" />
                )}
                <span>+50 Older</span>
              </button>

              <button
                type="button"
                onClick={handleLoadAllHistory}
                disabled={loadingOlderOrders}
                className="px-3 py-1.5 rounded-xl bg-[#131921] hover:bg-[#1f2833] text-[#ff9900] text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-all disabled:opacity-50 cursor-pointer shadow-xs"
                title="Load all historical orders from database"
              >
                {loadingOlderOrders ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <History size={13} />
                )}
                <span>Load All History</span>
              </button>
            </>
          ) : (
            <span className="text-[11px] font-black uppercase tracking-wider text-emerald-600 bg-emerald-50 px-2.5 py-1 rounded-full flex items-center gap-1">
              <CheckCircle2 size={13} /> All DB Orders Loaded
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

export default memo(OrdersDashboard)
