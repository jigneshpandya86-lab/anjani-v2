import { VADODARA_LANDMARKS, calculateDistanceKm } from './vadodaraLandmarks'

/**
 * Resolves the Vadodara delivery corridor/locality name for an order using
 * explicit area metadata, text matching against VADODARA_LANDMARKS, or nearest coordinates.
 * Strictly NO REGEX.
 */
export function resolveOrderCorridor(order = {}, fallbackAddress = '') {
  const explicitArea = String(order.area || order.corridor || '').trim()
  if (explicitArea) return explicitArea

  const haystack = `${order.location || ''} ${fallbackAddress || order.address || ''}`
    .trim()
    .toLowerCase()

  if (haystack) {
    let bestLandmark = null
    let bestLen = 0
    for (const lm of VADODARA_LANDMARKS) {
      const lmName = String(lm.name || '').trim()
      const lmLower = lmName.toLowerCase()
      if (lmLower && haystack.includes(lmLower) && lmLower.length > bestLen) {
        bestLandmark = lmName
        bestLen = lmLower.length
      }
    }
    if (bestLandmark) return bestLandmark
  }

  const lat = Number(order.locationLat)
  const lng = Number(order.locationLng)
  if (Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0) {
    let nearestName = ''
    let nearestDist = Infinity
    for (const lm of VADODARA_LANDMARKS) {
      const d = calculateDistanceKm(lat, lng, lm.lat, lm.lng)
      if (d < nearestDist) {
        nearestDist = d
        nearestName = lm.name
      }
    }
    if (nearestDist <= 4 && nearestName) return nearestName
  }

  return 'Other Locations'
}

function getTimeMinutes(order = {}) {
  const raw = String(order.time || order.deliveryTime || '').trim().toUpperCase()
  if (!raw) return 24 * 60
  const parts = raw.split(' ')
  const clock = parts[0] || ''
  const meridiem = parts[1] || ''
  const colonIdx = clock.indexOf(':')
  let h = colonIdx === -1 ? Number(clock) : Number(clock.slice(0, colonIdx))
  const m = colonIdx === -1 ? 0 : Number(clock.slice(colonIdx + 1)) || 0
  if (!Number.isFinite(h)) return 24 * 60
  if (meridiem === 'PM' && h < 12) h += 12
  if (meridiem === 'AM' && h === 12) h = 0
  return h * 60 + m
}

/**
 * Clusters active delivery orders by Vadodara corridor and sorts chronologically
 * inside each corridor so drivers follow clean area-grouped routes.
 */
export function buildDispatchRosterPlan(
  orders = [],
  {
    headerTitle = 'DELIVERY DISPATCH PLAN',
    dateLabel = '',
    getDisplayName = (o) => o.clientName || o.name || 'Customer',
    getDisplayMobile = (o) => o.mobile || o.phone || 'N/A',
    getDisplayAddress = (o) => o.address || o.location || 'Address not specified',
    getMapsUrl = (o) => o.mapLink || o.mapsUrl || '',
    includeDeliveryContact = false,
  } = {},
) {
  let totalBoxes = 0
  let grandTotalAmount = 0
  const groupsMap = new Map()

  for (const o of orders) {
    const items =
      Array.isArray(o.items) && o.items.length > 0
        ? o.items
        : [{ sku: o.sku || '200ml', qty: o.qty || 0, rate: o.rate || 0 }]
    const orderQty = items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0)
    const orderAmount =
      typeof o.totalAmount === 'number' && o.totalAmount > 0
        ? o.totalAmount
        : items.reduce((sum, it) => sum + (Number(it.qty) || 0) * (Number(it.rate) || 0), 0)
    totalBoxes += orderQty
    grandTotalAmount += orderAmount

    const address = getDisplayAddress(o)
    const corridor = resolveOrderCorridor(o, address)
    if (!groupsMap.has(corridor)) {
      groupsMap.set(corridor, [])
    }
    groupsMap.get(corridor).push({
      order: o,
      items,
      orderAmount,
      address,
      timeMinutes: getTimeMinutes(o),
    })
  }

  // Put named Vadodara corridors first (ordered by earliest stop), "Other Locations" last
  const clusters = Array.from(groupsMap.entries())
    .map(([corridor, entries]) => {
      entries.sort((a, b) => a.timeMinutes - b.timeMinutes)
      return {
        corridor,
        earliestMinutes: entries[0]?.timeMinutes ?? 24 * 60,
        entries,
      }
    })
    .sort((a, b) => {
      if (a.corridor === 'Other Locations' && b.corridor !== 'Other Locations') return 1
      if (b.corridor === 'Other Locations' && a.corridor !== 'Other Locations') return -1
      return a.earliestMinutes - b.earliestMinutes
    })

  const showCorridorHeaders = clusters.length > 1
  const separator = '━━━━━━━━━━━━━━━━━━━━'
  const titleSuffix = dateLabel ? ` (${dateLabel})` : ''
  let rosterText = `📋 *${headerTitle}${titleSuffix}*\n`
  rosterText += `📦 Deliveries: ${orders.length} | Boxes: ${totalBoxes} | Total: ₹${grandTotalAmount.toLocaleString('en-IN')}\n\n`
  rosterText += `${separator}\n`

  let stopNumber = 0
  for (const cluster of clusters) {
    if (showCorridorHeaders) {
      rosterText += `📍 *Area: ${cluster.corridor} (${cluster.entries.length} ${cluster.entries.length === 1 ? 'stop' : 'stops'})*\n`
    }
    for (const entry of cluster.entries) {
      stopNumber += 1
      const o = entry.order
      const clientName = getDisplayName(o)
      const mobile = getDisplayMobile(o)
      const mapsUrl = getMapsUrl(o)
      const itemsSummary = entry.items
        .map((it) => `${it.qty} × ${it.sku || 'Anjani 200ml'}`)
        .join(', ')
      const timeStr = o.time || o.deliveryTime || '11 AM'
      const contactPerson = includeDeliveryContact
        ? String(o.deliveryContactPerson || '').trim()
        : ''

      rosterText += `${stopNumber}. *${clientName}*\n`
      if (contactPerson) {
        rosterText += `👤 *Delivery Contact:* ${contactPerson}\n`
      }
      rosterText += `📱 *Mobile:* ${mobile || 'N/A'}\n`
      rosterText += `📦 *Items:* ${itemsSummary}\n`
      rosterText += `💰 *Amount:* ₹${entry.orderAmount.toLocaleString('en-IN')}\n`
      rosterText += `🕒 *Time:* ${timeStr}\n`
      rosterText += `📍 *Address:* ${entry.address || 'Address not specified'}\n`
      if (mapsUrl) {
        rosterText += `🗺️ *Map:* ${mapsUrl}\n`
      }
      rosterText += `${separator}\n`
    }
  }

  return {
    rosterText,
    totalBoxes,
    grandTotalAmount,
    clusters,
    orderedOrders: clusters.flatMap((c) => c.entries.map((e) => e.order)),
  }
}
