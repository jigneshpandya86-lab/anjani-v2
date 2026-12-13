import React, { useState, useEffect } from 'react'
import { useClientStore } from '../store/clientStore'
import { Package, Clock, IndianRupee, Image as ImageIcon, MapPinned, Plus, Trash2, User, Check } from 'lucide-react'
import toast from 'react-hot-toast'
import GoogleMapPicker from './GoogleMapPicker'
import SkuSelect from './SkuSelect'
import ClientSelectField from './ClientSelectField'
import { WATER_SKUS, DEFAULT_SKU, getSkuMeta } from '../constants/skus'
import { resolveOrderInitialData } from '../utils/orderUtils'
import { parseGoogleMapsLocation, isValidCoordinate, normalizeCoordinate } from '../utils/locationUtils'

export default function OrderModal({ orderToEdit, onClose }) {
  const clients = useClientStore((state) => state.clients)
  const addOrder = useClientStore((state) => state.addOrder)
  const updateOrder = useClientStore((state) => state.updateOrder)
  const placedAiDrafts = useClientStore((state) => state.placedAiDrafts || {})
  const markAiDraftPlaced = useClientStore((state) => state.markAiDraftPlaced)
  const existingPlacedDraft =
    orderToEdit?._aiDraftMsgId && placedAiDrafts?.[orderToEdit._aiDraftMsgId]
      ? placedAiDrafts[orderToEdit._aiDraftMsgId]
      : null
  const existingOrderId = orderToEdit?.id || existingPlacedDraft?.id || ''

  const [formData, setFormData] = useState(() =>
    resolveOrderInitialData(orderToEdit, clients),
  )

  const [items, setItems] = useState(() => {
    if (orderToEdit?.items && Array.isArray(orderToEdit.items) && orderToEdit.items.length > 0) {
      return orderToEdit.items.map((it) => ({
        sku: it.sku || DEFAULT_SKU,
        qty: String(it.qty ?? ''),
        rate: String(it.rate ?? ''),
      }))
    }
    if (orderToEdit?.qty) {
      return [
        {
          sku: orderToEdit.sku || orderToEdit.product || DEFAULT_SKU,
          qty: String(orderToEdit.qty),
          rate: String(orderToEdit.rate ?? ''),
        },
      ]
    }
    return [{ sku: DEFAULT_SKU, qty: '', rate: '' }]
  })

  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!orderToEdit || Object.keys(orderToEdit).length === 0) return
    setFormData(resolveOrderInitialData(orderToEdit, clients))

    if (orderToEdit.items && Array.isArray(orderToEdit.items) && orderToEdit.items.length > 0) {
      setItems(
        orderToEdit.items.map((it) => ({
          sku: it.sku || DEFAULT_SKU,
          qty: String(it.qty ?? ''),
          rate: String(it.rate ?? ''),
        })),
      )
    } else if (orderToEdit.qty) {
      setItems([
        {
          sku: orderToEdit.sku || orderToEdit.product || DEFAULT_SKU,
          qty: String(orderToEdit.qty),
          rate: String(orderToEdit.rate ?? ''),
        },
      ])
    }
  }, [orderToEdit, clients])

  // If clients finish loading after modal mount, backfill empty rate and location fields from client master
  const getClientSkuRate = (clientObj, skuLabel) => {
    if (!clientObj) return 0
    const customSkuRate = clientObj.skuRates?.[skuLabel]
    return Number(customSkuRate !== undefined && customSkuRate !== null && customSkuRate !== '' ? customSkuRate : clientObj.rate) || 0
  }

  useEffect(() => {
    if (!formData.clientId || !clients.length) return
    const selectedClient = clients.find((client) => client.id === formData.clientId)
    if (!selectedClient) return

    setFormData((prev) => {
      const next = { ...prev }
      let changed = false

      if (!String(prev.address || '').trim() && (selectedClient.address || selectedClient.location)) {
        next.address = selectedClient.address || selectedClient.location
        changed = true
      }

      if (
        !String(prev.location || '').trim() &&
        (selectedClient.location || selectedClient.mapLink)
      ) {
        next.location = selectedClient.location || selectedClient.mapLink || ''
        changed = true
      }

      if (!String(prev.mapLink || '').trim() && selectedClient.mapLink) {
        next.mapLink = selectedClient.mapLink
        changed = true
      }

      if (isValidCoordinate(selectedClient.locationLat, selectedClient.locationLng)) {
        if (!isValidCoordinate(prev.locationLat, prev.locationLng)) {
          next.locationLat = Number(selectedClient.locationLat)
          next.locationLng = Number(selectedClient.locationLng)
          changed = true
        }
      }

      return changed ? next : prev
    })

    setItems((prevItems) => {
      let anyChanged = false
      const updated = prevItems.map((item) => {
        if (!item.rate || Number(item.rate) <= 0) {
          const masterRate = getClientSkuRate(selectedClient, item.sku)
          if (masterRate > 0) {
            anyChanged = true
            return { ...item, rate: String(masterRate) }
          }
        }
        return item
      })
      return anyChanged ? updated : prevItems
    })
  }, [clients, formData.clientId])

  const handleClientChange = (newClientId) => {
    const selectedClient = clients.find((c) => c.id === newClientId)
    const oldClient = clients.find((c) => c.id === formData.clientId)
    setFormData((prev) => {
      const prevAddr = String(prev.address || '').trim()
      const oldClientAddr = String(oldClient?.address || oldClient?.location || '').trim()
      const shouldUpdateAddress = !prevAddr || (oldClient && prevAddr === oldClientAddr)

      const prevLoc = String(prev.location || '').trim()
      const oldClientLoc = String(oldClient?.location || oldClient?.mapLink || '').trim()
      const shouldUpdateLocation = !prevLoc || (oldClient && prevLoc === oldClientLoc)

      const prevMap = String(prev.mapLink || '').trim()
      const oldClientMap = String(oldClient?.mapLink || '').trim()
      const shouldUpdateMapLink = !prevMap || (oldClient && prevMap === oldClientMap)

      const prevContact = String(prev.deliveryContactPerson || '').trim()
      const oldClientContact = String(oldClient?.contactPerson || '').trim()
      const shouldUpdateContact = !prevContact || (oldClient && prevContact === oldClientContact)

      return {
        ...prev,
        clientId: newClientId,
        deliveryContactPerson:
          shouldUpdateContact && selectedClient?.contactPerson
            ? selectedClient.contactPerson
            : prev.deliveryContactPerson,
        address: shouldUpdateAddress && (selectedClient?.address || selectedClient?.location)
          ? (selectedClient.address || selectedClient.location)
          : prev.address,
        location: shouldUpdateLocation && (selectedClient?.location || selectedClient?.mapLink)
          ? (selectedClient.location || selectedClient.mapLink)
          : prev.location,
        mapLink: shouldUpdateMapLink && selectedClient?.mapLink
          ? selectedClient.mapLink
          : prev.mapLink,
        locationLat: isValidCoordinate(selectedClient?.locationLat, selectedClient?.locationLng)
          ? Number(selectedClient.locationLat)
          : normalizeCoordinate(prev.locationLat),
        locationLng: isValidCoordinate(selectedClient?.locationLat, selectedClient?.locationLng)
          ? Number(selectedClient.locationLng)
          : normalizeCoordinate(prev.locationLng),
      }
    })

    if (selectedClient) {
      setItems((prevItems) =>
        prevItems.map((item) => {
          const oldMasterRate = oldClient ? getClientSkuRate(oldClient, item.sku) : 0
          const shouldSyncRate =
            !item.rate ||
            Number(item.rate) <= 0 ||
            (oldMasterRate > 0 && Number(item.rate) === oldMasterRate)
          if (shouldSyncRate) {
            const nextRate = getClientSkuRate(selectedClient, item.sku)
            return nextRate > 0 ? { ...item, rate: String(nextRate) } : item
          }
          return item
        }),
      )
    }
  }

  const handleApplyClientMasterLocation = () => {
    const selectedClient = clients.find((c) => c.id === formData.clientId)
    if (!selectedClient) {
      toast.error('Please select a client first')
      return
    }
    const hasCoords = isValidCoordinate(selectedClient.locationLat, selectedClient.locationLng)
    const masterLoc = selectedClient.location || selectedClient.mapLink || ''
    const masterMap = selectedClient.mapLink || ''
    if (!masterLoc && !masterMap && !hasCoords) {
      toast.error('No saved location in Client Master')
      return
    }
    setFormData((prev) => ({
      ...prev,
      ...(masterLoc ? { location: masterLoc } : {}),
      ...(masterMap ? { mapLink: masterMap } : {}),
      ...(hasCoords
        ? {
            locationLat: Number(selectedClient.locationLat),
            locationLng: Number(selectedClient.locationLng),
          }
        : {}),
      ...(!String(prev.address || '').trim() && (selectedClient.address || selectedClient.location)
        ? { address: selectedClient.address || selectedClient.location }
        : {}),
    }))
    toast.success('Loaded location from Client Master')
  }

  const handleItemSkuChange = (index, newSku) => {
    setItems((prev) => {
      const updated = [...prev]
      const selectedClient = clients.find((client) => client.id === formData.clientId)
      const customSkuRate = selectedClient?.skuRates?.[newSku]
      const nextRate =
        customSkuRate !== undefined && customSkuRate !== null && customSkuRate !== ''
          ? String(customSkuRate)
          : selectedClient?.rate
            ? String(selectedClient.rate)
            : updated[index].rate

      updated[index] = {
        ...updated[index],
        sku: newSku,
        rate: nextRate,
      }
      return updated
    })
  }

  const handleItemQtyChange = (index, newQty) => {
    setItems((prev) => {
      const updated = [...prev]
      updated[index] = { ...updated[index], qty: newQty }
      return updated
    })
  }

  const handleItemRateChange = (index, newRate) => {
    setItems((prev) => {
      const updated = [...prev]
      updated[index] = { ...updated[index], rate: newRate }
      return updated
    })
  }

  const addItemRow = () => {
    const existingSkus = new Set(items.map((i) => i.sku))
    const nextAvailable = WATER_SKUS.find((s) => !existingSkus.has(s.label))
    const newSku = nextAvailable ? nextAvailable.label : DEFAULT_SKU
    const selectedClient = clients.find((client) => client.id === formData.clientId)
    const customSkuRate = selectedClient?.skuRates?.[newSku]
    const initialRate =
      customSkuRate !== undefined && customSkuRate !== null && customSkuRate !== ''
        ? String(customSkuRate)
        : selectedClient?.rate
          ? String(selectedClient.rate)
          : ''

    setItems((prev) => [...prev, { sku: newSku, qty: '', rate: initialRate }])
  }

  const removeItemRow = (index) => {
    if (items.length <= 1) return
    setItems((prev) => prev.filter((_, idx) => idx !== index))
  }

  const handleLocationChange = ({ lat, lng, address, mapLink }) => {
    setFormData((prev) => ({
      ...prev,
      locationLat: Number.isFinite(Number(lat)) ? Number(lat) : prev.locationLat,
      locationLng: Number.isFinite(Number(lng)) ? Number(lng) : prev.locationLng,
      location: address || prev.location,
      mapLink: mapLink || prev.mapLink,
      address: String(prev.address || '').trim() ? prev.address : (address || prev.address),
    }))
  }

  const totalQty = items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0)
  const totalAmount = items.reduce(
    (sum, it) => sum + (Number(it.qty) || 0) * (Number(it.rate) || 0),
    0,
  )

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (totalQty <= 0) {
      toast.error('Please enter quantity for at least one item')
      return
    }

    setLoading(true)
    try {
      const validItems = items
        .filter((it) => Number(it.qty) > 0)
        .map((it) => ({
          sku: it.sku || DEFAULT_SKU,
          qty: Number(it.qty),
          rate: Number(it.rate) || 0,
          amount: Number(it.qty) * (Number(it.rate) || 0),
          unit: getSkuMeta(it.sku).unit,
        }))

      const primarySku =
        validItems.length === 1 ? validItems[0].sku : validItems.map((it) => it.sku).join(', ')

      const { _aiDraftMsgId: draftMsgId, ...cleanFormData } = formData
      const payload = {
        ...cleanFormData,
        items: validItems,
        totalQty,
        totalAmount,
        qty: totalQty,
        rate: totalQty > 0 ? Math.round((totalAmount / totalQty) * 100) / 100 : 0,
        sku: primarySku,
        address: String(formData.address || '').trim(),
        location: String(formData.location || '').trim(),
        mapLink: String(formData.mapLink || '').trim(),
        deliveryContactPerson: String(formData.deliveryContactPerson || '').trim(),
        locationLat: normalizeCoordinate(formData.locationLat),
        locationLng: normalizeCoordinate(formData.locationLng),
        proofUrl: String(formData.proofUrl || '').trim(),
      }

      const linkedDraftId = orderToEdit?._aiDraftMsgId || draftMsgId
      if (existingOrderId) {
        const updated = await updateOrder(existingOrderId, payload)
        toast.success(
          updated?.offlineQueued || (typeof navigator !== 'undefined' && navigator.onLine === false)
            ? 'Order updated locally (will sync when online)'
            : 'Order updated successfully',
        )
      } else {
        const created = await addOrder(payload)
        if (linkedDraftId && created && typeof markAiDraftPlaced === 'function') {
          markAiDraftPlaced(linkedDraftId, created)
        }
        toast.success(
          created?.offlineQueued || (typeof navigator !== 'undefined' && navigator.onLine === false)
            ? 'Order saved locally (will sync when online)'
            : 'Order created successfully',
        )
      }
      onClose()
    } catch (err) {
      console.error('Order save failed:', err)
      toast.error('Failed to save order: ' + err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="text-center mb-4">
        <h2 className="text-xl font-black uppercase text-gray-800 tracking-tight">
          {existingOrderId ? 'Edit Order' : 'New Order'}
        </h2>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Client Selector */}
        <ClientSelectField
          selectId="client-select"
          label="Select Client"
          value={formData.clientId}
          onChange={handleClientChange}
        />

        {/* Zoho-Style Line Items Grid */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">
              Items
            </span>
            <button
              type="button"
              onClick={addItemRow}
              className="inline-flex items-center gap-1 text-xs font-bold text-gray-800 hover:text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2.5 py-1 rounded-lg transition-colors cursor-pointer"
            >
              <Plus size={13} className="text-amber-600" />
              <span>Add Item</span>
            </button>
          </div>

          <div className="space-y-2">
            {items.map((item, idx) => {
              const lineTotal = (Number(item.qty) || 0) * (Number(item.rate) || 0)
              return (
                <div
                  key={idx}
                  className="p-3 bg-gray-50 border border-gray-200 rounded-xl space-y-2"
                >
                  {items.length > 1 && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-gray-600">
                        Item #{idx + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeItemRow(idx)}
                        className="text-rose-500 hover:text-rose-700 p-1 rounded-md hover:bg-rose-50 transition-colors cursor-pointer"
                        title="Remove Item"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    {/* SKU Selection */}
                    <div className="sm:col-span-6">
                      <label
                        htmlFor={`sku-select-${idx}`}
                        className="block text-[10px] font-bold text-gray-500 uppercase mb-1"
                      >
                        Product
                      </label>
                      <SkuSelect
                        id={`sku-select-${idx}`}
                        value={item.sku}
                        onChange={(newSku) => handleItemSkuChange(idx, newSku)}
                      />
                    </div>

                    {/* Quantity */}
                    <div className="sm:col-span-3">
                      <label
                        htmlFor={`qty-input-${idx}`}
                        className="block text-[10px] font-bold text-gray-500 uppercase mb-1"
                      >
                        Qty
                      </label>
                      <div className="relative">
                        <Package className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-gray-400" />
                        <input
                          id={`qty-input-${idx}`}
                          type="number"
                          min="1"
                          required
                          placeholder="Qty"
                          value={item.qty}
                          onChange={(e) => handleItemQtyChange(idx, e.target.value)}
                          className="w-full pl-7 pr-2 py-2 bg-white border border-gray-300 rounded-lg text-xs font-bold focus:ring-1 focus:ring-amz-orange outline-none"
                        />
                      </div>
                    </div>

                    {/* Rate */}
                    <div className="sm:col-span-3">
                      <label
                        htmlFor={`rate-input-${idx}`}
                        className="block text-[10px] font-bold text-gray-500 uppercase mb-1"
                      >
                        Rate (₹)
                      </label>
                      <div className="relative">
                        <IndianRupee className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-gray-400" />
                        <input
                          id={`rate-input-${idx}`}
                          type="number"
                          min="0"
                          step="0.01"
                          required
                          placeholder="Rate"
                          value={item.rate}
                          onChange={(e) => handleItemRateChange(idx, e.target.value)}
                          className="w-full pl-7 pr-2 py-2 bg-white border border-gray-300 rounded-lg text-xs font-bold focus:ring-1 focus:ring-amz-orange outline-none"
                        />
                      </div>
                    </div>
                  </div>

                  {lineTotal > 0 && (
                    <div className="flex justify-end items-center text-[11px] text-gray-500 pt-0.5 border-t border-gray-200/60">
                      <span>Subtotal: </span>
                      <span className="font-extrabold text-gray-900 ml-1">₹{lineTotal.toLocaleString('en-IN')}</span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {/* Line Items Summary Box */}
          <div className="p-2.5 bg-amber-50/80 border border-amber-200 rounded-xl flex items-center justify-between text-xs">
            <span className="font-bold text-gray-700">Total: <strong className="font-black text-gray-900">{totalQty} Units</strong></span>
            <span className="text-base font-black text-[#ff9900]">
              ₹{totalAmount.toLocaleString('en-IN')}
            </span>
          </div>
        </div>

        {/* Optional Delivery Contact Person */}
        <div>
          <label
            htmlFor="delivery-contact-input"
            className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1"
          >
            Delivery Contact Person <span className="text-gray-300 font-semibold">(Optional)</span>
          </label>
          <div className="relative">
            <User className="absolute left-3 top-3 w-4 h-4 text-gray-400" />
            <input
              id="delivery-contact-input"
              type="text"
              placeholder="Receiver or site contact name"
              maxLength={80}
              className="w-full pl-9 pr-3 py-3 bg-gray-50 rounded-xl border border-gray-200 outline-none text-sm font-medium focus:ring-2 focus:ring-amz-orange focus:border-amz-orange"
              value={formData.deliveryContactPerson || ''}
              onChange={(e) =>
                setFormData({ ...formData, deliveryContactPerson: e.target.value })
              }
            />
          </div>
        </div>

        {/* Date & Time */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="date-input"
              className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1"
            >
              Delivery Date
            </label>
            <input
              id="date-input"
              type="date"
              required
              className="w-full p-3 bg-gray-50 rounded-xl border border-gray-200 outline-none text-sm font-bold"
              value={formData.date}
              onChange={(e) =>
                setFormData({ ...formData, date: e.target.value, deliveryDate: e.target.value })
              }
            />
          </div>
          <div>
            <label
              htmlFor="time-input"
              className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1"
            >
              Time
            </label>
            <div className="relative">
              <Clock className="absolute left-3 top-3 w-4 h-4 text-gray-400" />
              <input
                id="time-input"
                type="time"
                required
                className="w-full pl-9 pr-3 py-3 bg-gray-50 rounded-xl border border-gray-200 outline-none text-sm font-bold"
                value={formData.time}
                onChange={(e) =>
                  setFormData({ ...formData, time: e.target.value, deliveryTime: e.target.value })
                }
              />
            </div>
          </div>
        </div>

        {/* Address */}
        <div>
          <label
            htmlFor="address-input"
            className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1"
          >
            Full Address
          </label>
          <textarea
            id="address-input"
            required
            rows="2"
            className="w-full p-3 bg-gray-50 rounded-xl border border-gray-200 outline-none text-sm font-medium"
            value={formData.address}
            onChange={(e) => setFormData({ ...formData, address: e.target.value })}
          />
        </div>

        {/* Location Picker (optional; tick button pulls from Client Master) */}
        <div>
          <div className="flex items-center justify-between gap-2 mb-1">
            <label
              htmlFor="location-input"
              className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1"
            >
              Location <span className="text-gray-300 font-semibold">(Optional)</span>
            </label>
            {formData.clientId && (
              <button
                type="button"
                onClick={handleApplyClientMasterLocation}
                title="Use Location from Client Master"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[10px] font-bold transition-colors cursor-pointer"
              >
                <Check className="w-3 h-3" />
                <span>Client Location</span>
              </button>
            )}
          </div>
          <div className="mt-1 mb-2">
            <GoogleMapPicker initialAddress={formData.location} onChange={handleLocationChange} />
          </div>
          <input
            id="location-input"
            type="text"
            placeholder="Delivery location / landmark"
            maxLength={150}
            className="w-full p-3 bg-gray-50 rounded-xl border border-gray-200 outline-none text-sm"
            value={formData.location}
            onChange={(e) => {
              const val = e.target.value
              const parsed = parseGoogleMapsLocation(val)
              setFormData((prev) => ({
                ...prev,
                location: val,
                mapLink: parsed?.mapLink || prev.mapLink,
                locationLat:
                  parsed?.lat !== null && parsed?.lat !== undefined ? parsed.lat : prev.locationLat,
                locationLng:
                  parsed?.lng !== null && parsed?.lng !== undefined ? parsed.lng : prev.locationLng,
              }))
            }}
          />
          {formData.mapLink && (
            <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <MapPinned className="h-4 w-4 text-amz-orange shrink-0" />
                <a
                  className="text-xs text-blue-600 font-semibold underline truncate"
                  href={formData.mapLink}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open Google Map
                </a>
              </div>
              {isValidCoordinate(formData.locationLat, formData.locationLng) && (
                <span className="text-[10px] font-mono text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200 shrink-0">
                  ✓ {Number(formData.locationLat).toFixed(4)},{' '}
                  {Number(formData.locationLng).toFixed(4)}
                </span>
              )}
            </div>
          )}
        </div>

        {orderToEdit?.status === 'Delivered' && (
          <div>
            <label
              htmlFor="proof-input"
              className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1"
            >
              Delivery Proof
            </label>
            <div className="relative">
              <ImageIcon className="absolute left-3 top-3 w-4 h-4 text-gray-400" />
              <input
                id="proof-input"
                type="url"
                placeholder="Image or drive link"
                className="w-full pl-9 pr-3 py-3 bg-blue-50 text-blue-800 rounded-xl border border-blue-200 outline-none text-sm"
                value={formData.proofUrl}
                onChange={(e) => setFormData({ ...formData, proofUrl: e.target.value })}
              />
            </div>
          </div>
        )}

        <div className="sticky bottom-0 bg-white pt-3 pb-1 border-t border-gray-100 grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="w-full border border-gray-300 text-gray-700 py-4 rounded-xl font-black uppercase tracking-widest active:scale-95 transition-transform disabled:opacity-60 cursor-pointer"
          >
            Cancel
          </button>
          <button
            disabled={loading}
            className="w-full bg-[#131921] text-[#ff9900] py-4 rounded-xl font-black uppercase tracking-widest active:scale-95 transition-transform disabled:opacity-60 cursor-pointer"
          >
            {loading ? 'Saving...' : 'Save Order'}
          </button>
        </div>
      </form>
    </div>
  )
}
