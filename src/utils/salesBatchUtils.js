import { DEFAULT_SKU, getSkuMeta } from '../constants/skus'
import { getRecentSkuPrice } from './orderUtils'
import { findMatchingClient } from './clientMatchingUtils'
import { findMatchingSku, normalizeUnit } from './skuAliasUtils'
import { normalizeDigits, transliterateIndicToEnglish, ensureEnglishText } from './textUtils'
import { parseGoogleMapsLocation } from './locationUtils'

/**
 * Normalizes various date string representations (DD/MM/YY, DD/MM/YYYY, DD-MM-YY, YYYY-MM-DD)
 * to standard ISO YYYY-MM-DD.
 */
export function normalizeDateString(dateStr) {
  if (!dateStr) return null
  const s = normalizeDigits(String(dateStr).trim())
  if (!s) return null

  const now = new Date()
  const currentYear = now.getFullYear()
  const todayStr = `${currentYear}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

  if (/\b(?:today|aaj|aaje|now|આજે|આજ)\b/i.test(s)) {
    return todayStr
  }

  if (/\b(?:tomorrow|kal|kale|કાલે|કાલ)\b/i.test(s)) {
    const tm = new Date(now)
    tm.setDate(tm.getDate() + 1)
    return `${tm.getFullYear()}-${String(tm.getMonth() + 1).padStart(2, '0')}-${String(tm.getDate()).padStart(2, '0')}`
  }

  // If already standard YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    let [y, m, d] = s.split('-')
    if (parseInt(y, 10) < currentYear) {
      y = String(currentYear)
    }
    return `${y}-${m}-${d}`
  }

  // DD/MM/YY or DD/MM/YYYY or DD-MM-YY or DD-MM-YYYY or DD.MM.YY or DD.MM.YYYY
  const m = s.match(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b/)
  if (m) {
    const day = m[1].padStart(2, '0')
    const month = m[2].padStart(2, '0')
    let year = m[3]
    if (year.length === 2) {
      year = `20${year}`
    }
    if (parseInt(year, 10) < currentYear) {
      year = String(currentYear)
    }
    return `${year}-${month}-${day}`
  }

  // YYYY/MM/DD or YYYY.MM.DD
  const mIso = s.match(/\b(\d{4})[./-](\d{1,2})[./-](\d{1,2})\b/)
  if (mIso) {
    let year = mIso[1]
    const month = mIso[2].padStart(2, '0')
    const day = mIso[3].padStart(2, '0')
    if (parseInt(year, 10) < currentYear) {
      year = String(currentYear)
    }
    return `${year}-${month}-${day}`
  }

  return null
}

export function formatCurrentIstTime(now = new Date()) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
    .format(now)
    .toUpperCase()
}

const IMMEDIATE_TIME_REGEX =
  /(?:\b(?:now|immediately|immediate|urgent|asap|right\s*now|abhi(?:\s*bhejna)?|turant|hamna)\b|અત્યારે|હમણાં)/i

/**
 * Normalizes order delivery time formats cleanly:
 * - "now" / "abhi" / "immediately" / "urgent" / "અત્યારે" -> current IST time
 * - "savare" / "morning" / "સવારે" -> "9 AM"
 * - "bapore" / "afternoon" / "બપોરે" -> "1 PM"
 * - "sanje" / "evening" / "સાંજે" -> "4 PM"
 * - "5 Pm" / "5pm" / "5:00 PM" -> "5 PM" / "5:00 PM"
 * - When no time is defined or empty -> "11 AM"
 */
export function normalizeDeliveryTime(rawTime, now = new Date()) {
  if (!rawTime || typeof rawTime !== 'string' || !rawTime.trim() || rawTime.trim() === 'N/A') {
    return '11 AM'
  }
  const t = rawTime.trim()
  if (IMMEDIATE_TIME_REGEX.test(t)) {
    return formatCurrentIstTime(now)
  }
  // Preserve explicit 12-hour clock time/range (e.g. "8 PM", "evening 8 PM") over generic shift words
  const amPmMatches = t.match(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/gi)
  if (amPmMatches && amPmMatches.length > 0) {
    const target = amPmMatches.length === 1 ? amPmMatches[0] : t
    return target.replace(/\s+/g, ' ').replace(/(\d+)\s*(am|pm)/gi, '$1 $2').replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase())
  }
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

/**
 * Extracts delivery time or shift from freeform text if present.
 */
export function extractDeliveryTimeFromText(text, now = new Date()) {
  if (!text || typeof text !== 'string') return ''
  const m12 = text.match(/\b(\d{1,2}(?::\d{2})?)\s*(am|pm)\b/i)
  if (m12) return `${m12[1].trim()} ${m12[2].toUpperCase()}`
  if (IMMEDIATE_TIME_REGEX.test(text)) return formatCurrentIstTime(now)
  if (/(?:\b(?:sanje|saanj|saanje|evening|shyam)\b|સાંજે|સાંજ)/i.test(text)) return '4 PM'
  if (/(?:\b(?:savare|sakal|morning)\b|સવારે|સવાર)/i.test(text)) return '9 AM'
  if (/(?:\b(?:bapore|dupahar|afternoon)\b|બપોરે|બપોર)/i.test(text)) return '1 PM'
  return ''
}

/**
 * Checks if a customer name represents an unknown, walk-in, or retail customer.
 */
export function isRetailCustomer(rawName) {
  const name = String(rawName || '').trim()
  if (!name) return true
  if (name.toLowerCase() === 'retail') return true
  if (name.toLowerCase() === 'counter') return true
  if (name.toLowerCase() === 'walkin' || /^walk[\s-]*in/i.test(name)) return true
  if (/^customer\s*\d*$/i.test(name)) return true
  if (/^unknown/i.test(name)) return true
  return false
}

/**
 * Consolidates a raw list of sales so that all unnamed, walk-in, and "Retail" entries
 * are merged into a SINGLE master "Retail" sale entry, while preserving named business clients.
 *
 * @param {Array} rawSales - Array of parsed sale objects
 * @param {Array} clients - Array of existing customer documents
 * @param {Array} orders - Array of past orders (for recent price fallback)
 * @param {Array} activeMemories - Array of active AI memories/rules
 * @returns {Array} Enriched and consolidated sales array
 */
export function consolidateRetailSales(rawSales = [], clients = [], orders = [], activeMemories = [], batchSummary = null) {
  if (!Array.isArray(rawSales) || rawSales.length === 0) return []

  const senderName = String(
    batchSummary?.senderName || batchSummary?.chatContactName || batchSummary?.customerName || ''
  ).trim()
  const rawSenderMobile = normalizeDigits(
    String(batchSummary?.senderMobile || batchSummary?.chatContactMobile || '').replace(/\D/g, '')
  ).slice(-10)
  const senderMobile = /^[6-9]\d{9}$/.test(rawSenderMobile) ? rawSenderMobile : ''
  const senderMatch =
    senderName || senderMobile
      ? findMatchingClient(senderName, clients, { mobile: senderMobile })
      : null

  const namedSales = []
  const retailSales = []

  for (let i = 0; i < rawSales.length; i++) {
    const sale = { ...rawSales[i] }
    let rawName = String(sale.clientName || '').trim()

    // 0. Extract mobile number from sale.mobile, or find 10-digit number in notes/rawName
    let cleanMobile = normalizeDigits(String(sale.mobile || '').replace(/\D/g, '')).slice(-10)
    if (!cleanMobile || !/^[6-9]\d{9}$/.test(cleanMobile)) {
      const fromNotes = normalizeDigits(String(sale.notes || '')).match(/\b([6-9]\d{9})\b/)
      if (fromNotes) cleanMobile = fromNotes[1]
      else {
        const fromName = normalizeDigits(rawName).match(/\b([6-9]\d{9})\b/)
        if (fromName) cleanMobile = fromName[1]
      }
    }

    // 0b. Chat/WhatsApp screenshot header reconciliation (Zero hardwiring):
    // When a line lists a delivery venue/locality that does not match an existing customer
    // and the batch carries a WhatsApp/chat header sender without a conflicting mobile,
    // preserve the venue strictly as delivery address and attribute the order to the sender.
    if (!cleanMobile && (senderMatch?.client || senderName || senderMobile)) {
      const directMatch = rawName && !isRetailCustomer(rawName)
        ? findMatchingClient(rawName, clients, {})
        : null
      if (!directMatch?.client && (rawName || sale.isVenueOnly)) {
        const existingAddress = String(sale.address || sale.location || '').trim()
        const venueParts = [rawName, existingAddress].filter(
          (v, idx, arr) =>
            v &&
            !isRetailCustomer(v) &&
            arr.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === idx
        )
        const combinedVenue = venueParts.join(', ')
        if (combinedVenue) {
          sale.address = combinedVenue
          sale.location = sale.location || combinedVenue
        }
        const resolvedSender = senderMatch?.client?.name || senderName
        if (resolvedSender) {
          rawName = resolvedSender
          sale.clientName = resolvedSender
        }
        if (senderMobile) {
          cleanMobile = senderMobile
        }
      }
    }

    // 1. If mobile number is present, check existing customer match or treat as discrete client
    if (cleanMobile && /^[6-9]\d{9}$/.test(cleanMobile)) {
      sale.mobile = cleanMobile
      const matchResult = findMatchingClient(rawName, clients, { mobile: cleanMobile })
      if (matchResult?.client) {
        sale.clientName = matchResult.client.name
        sale.clientId = matchResult.client.id
        sale.isMatched = true
        sale.matchType = matchResult.matchType
        namedSales.push(sale)
        continue
      }
      // Customer has a phone number but not in master -> discrete customer order (NEVER Retail)
      if (isRetailCustomer(rawName)) {
        sale.clientName = sale.address ? `${sale.address} (Client)` : `Customer (${cleanMobile})`
      }
      namedSales.push(sale)
      continue
    }

    // 2. If delivery venue/address & scheduled delivery date/time exist, it is a scheduled delivery (NEVER Retail)
    if (sale.address && (sale.deliveryDate || sale.deliveryTime) && isRetailCustomer(rawName)) {
      sale.clientName = `${sale.address} (Client)`
      namedSales.push(sale)
      continue
    }

    // 3. Otherwise, check standard retail walk-in
    if (isRetailCustomer(rawName)) {
      retailSales.push(sale)
    } else {
      namedSales.push(sale)
    }
  }

  const enrichedSales = []

  // 1. Process regular named customers (each gets their own distinct order)
  namedSales.forEach((sale, idx) => {
    const rawName = String(sale.clientName || '').trim()
    const matchResult = findMatchingClient(rawName, clients, { mobile: sale.mobile })
    const matched = matchResult?.client || null
    const canonicalClientName = matched?.name || rawName
    const matchType = matchResult?.matchType || null

    const rawItems =
      Array.isArray(sale.items) && sale.items.length > 0
        ? sale.items
        : [{ sku: DEFAULT_SKU, qty: Number(sale.qty) || 1, rate: Number(sale.rate) || 0 }]

    const items = rawItems.map((it) => {
      // Deterministically resolve SKU including slang (petli, aadho liter, chhota, etc.)
      const skuMatch = findMatchingSku(it.sku || DEFAULT_SKU)
      const meta = skuMatch?.sku || getSkuMeta(DEFAULT_SKU)
      // When AI flagged rate as inferred (isExplicitRate === false), ignore non-explicit fallback
      // rates so client master pricing always takes precedence.
      let rate = it.isExplicitRate === false ? 0 : (Number(it.rate) || 0)
      let ruleApplied = null

      // Check client profile rate
      if (rate <= 0 && matched) {
        const masterRate = Number(matched.skuRates?.[meta.label] ?? matched.rate ?? 0)
        if (masterRate > 0) rate = masterRate
      }

      // Check learned AI Memory Rules (Pre-Save Guardrail)
      if (rate <= 0 && Array.isArray(activeMemories) && activeMemories.length > 0) {
        const mem = activeMemories.find((m) => {
          if (!m || m.active === false) return false
          const st = m.structured
          if (!st || st.enforcedRate === null) return false
          const clientMatch =
            (matched && st.clientId && st.clientId === matched.id) ||
            (matched && st.clientName && st.clientName.toLowerCase() === matched.name?.toLowerCase()) ||
            (st.clientName && st.clientName.toLowerCase() === rawName.toLowerCase())
          if (!clientMatch) return false
          if (st.skuLabel && st.skuLabel !== meta.label) return false
          return true
        })
        if (mem) {
          rate = Number(mem.structured.enforcedRate)
          ruleApplied = `Learned Rate: ₹${rate}`
        }
      }

      // Fallback to recent order history
      if (rate <= 0 && Array.isArray(orders) && orders.length > 0) {
        rate = getRecentSkuPrice(meta.label, orders, matched?.id)
      }

      // Default rate fallback for standard SKUs
      if (rate <= 0) {
        if (meta.id === 'anjani_200ml' || meta.label.includes('200ml')) rate = 130
        else if (meta.id === 'bailey_250ml' || meta.label.includes('250ml')) rate = 130
        else if (meta.id === 'bailey_500ml' || meta.label.includes('500ml')) rate = 115
        else if (meta.id === 'bailey_1l' || meta.label.includes('1 Liter') || meta.label.includes('1L')) rate = 125
        else if (meta.id === 'bailey_2l' || meta.label.includes('2 Liter') || meta.label.includes('2L')) rate = 135
      }

      let itQty = Number(it.qty) || 1
      let itUnit = it.unit ? normalizeUnit(it.unit) : meta.unit
      let origPieces = it.originalPieces || null

      // Check piece conversion for Anjani 200ml (48 pieces = 1 Box)
      if (
        !origPieces &&
        (itUnit === 'Piece' || it.unit === 'Bottle') &&
        (meta.id === 'anjani_200ml' || meta.label.includes('200ml'))
      ) {
        origPieces = itQty
        itQty = Math.ceil(itQty / 48)
        itUnit = 'Box'
      }

      return {
        sku: meta.label,
        qty: Math.max(0.01, itQty),
        rate: rate > 0 ? rate : 0,
        unit: itUnit,
        ruleApplied,
        ...(origPieces ? { originalPieces: origPieces } : {}),
      }
    })

    const calcTotal = items.reduce((s, it) => s + it.qty * it.rate, 0)
    const hasOverriddenClientRate = items.some((it, i) => Number(rawItems[i]?.rate || 0) !== it.rate)
    const totalAmount =
      !hasOverriddenClientRate && Number(sale.totalAmount) > 0 ? Number(sale.totalAmount) : calcTotal

    const effectiveAddress = sale.address || matched?.address || sale.location || matched?.location || ''
    const effectiveLocation = sale.location || matched?.location || sale.address || matched?.address || ''
    const parsedMapInfo =
      parseGoogleMapsLocation(sale.mapLink || '') ||
      parseGoogleMapsLocation(sale.location || '') ||
      parseGoogleMapsLocation(sale.address || '') ||
      parseGoogleMapsLocation(sale.notes || '')
    const effectiveMapLink = parsedMapInfo?.mapLink || sale.mapLink || matched?.mapLink || ''
    const effectiveLat =
      typeof sale.locationLat === 'number' && !Number.isNaN(sale.locationLat)
        ? sale.locationLat
        : (parsedMapInfo?.lat ?? matched?.locationLat ?? null)
    const effectiveLng =
      typeof sale.locationLng === 'number' && !Number.isNaN(sale.locationLng)
        ? sale.locationLng
        : (parsedMapInfo?.lng ?? matched?.locationLng ?? null)

    enrichedSales.push({
      id: sale.id || `sale-named-${Date.now()}-${idx}`,
      clientName: canonicalClientName,
      rawClientName: rawName !== canonicalClientName ? rawName : undefined,
      clientId: matched?.id || null,
      isMatched: !!matched,
      matchType,
      mobile: sale.mobile || matched?.mobile || '',
      date: sale.date ? normalizeDateString(sale.date) || sale.date : undefined,
      deliveryDate: sale.deliveryDate
        ? normalizeDateString(sale.deliveryDate) || sale.deliveryDate
        : sale.date
        ? normalizeDateString(sale.date) || sale.date
        : undefined,
      deliveryTime: normalizeDeliveryTime(sale.deliveryTime || sale.time),
      time: sale.time || normalizeDeliveryTime(sale.deliveryTime || sale.time),
      address: effectiveAddress,
      location: effectiveLocation,
      mapLink: effectiveMapLink,
      locationLat: effectiveLat,
      locationLng: effectiveLng,
      deliveryContactPerson: sale.deliveryContactPerson || matched?.contactPerson || '',
      paymentMode: ['cash', 'online', 'credit'].includes(sale.paymentMode)
        ? sale.paymentMode
        : 'credit',
      ...(sale.amountCollected !== undefined ? { amountCollected: Number(sale.amountCollected) || 0 } : {}),
      items,
      totalAmount,
      notes: sale.notes || '',
    })
  })

  // 2. Consolidate ALL retail / walk-in sales into a SINGLE "Retail" sale entry
  if (retailSales.length > 0) {
    const matchedRetail = clients.find(
      (c) => c.name && c.name.toLowerCase().trim() === 'retail'
    )

    const mergedItemsMap = {}
    let retailTotalAmount = 0
    let retailAmountCollected = 0
    let hasRetailAmountCollected = false
    const paymentModes = []
    const notesList = []

    retailSales.forEach((rs) => {
      if (rs.notes && String(rs.notes).trim()) {
        notesList.push(String(rs.notes).trim())
      }
      if (rs.paymentMode) paymentModes.push(rs.paymentMode)
      if (Number(rs.totalAmount) > 0) retailTotalAmount += Number(rs.totalAmount)
      if (rs.amountCollected !== undefined) {
        hasRetailAmountCollected = true
        retailAmountCollected += Number(rs.amountCollected) || 0
      }

      const rawItems =
        Array.isArray(rs.items) && rs.items.length > 0
          ? rs.items
          : [{ sku: DEFAULT_SKU, qty: Number(rs.qty) || 1, rate: Number(rs.rate) || 0 }]

      rawItems.forEach((it) => {
        const skuMatch = findMatchingSku(it.sku || DEFAULT_SKU)
        const meta = skuMatch?.sku || getSkuMeta(DEFAULT_SKU)
        let qty = Math.max(0.01, Number(it.qty) || 1)
        let rate = it.isExplicitRate === false ? 0 : (Number(it.rate) || 0)
        if (rate <= 0 && matchedRetail) {
          const masterRate = Number(matchedRetail.skuRates?.[meta.label] ?? matchedRetail.rate ?? 0)
          if (masterRate > 0) rate = masterRate
        }
        if (rate <= 0 && Array.isArray(orders) && orders.length > 0) {
          rate = getRecentSkuPrice(meta.label, orders, matchedRetail?.id)
        }
        if (rate <= 0) {
          if (meta.id === 'anjani_200ml' || meta.label.includes('200ml')) rate = 130
          else if (meta.id === 'bailey_250ml' || meta.label.includes('250ml')) rate = 130
          else if (meta.id === 'bailey_500ml' || meta.label.includes('500ml')) rate = 115
          else if (meta.id === 'bailey_1l' || meta.label.includes('1 Liter') || meta.label.includes('1L')) rate = 125
          else if (meta.id === 'bailey_2l' || meta.label.includes('2 Liter') || meta.label.includes('2L')) rate = 135
        }

        const effectiveRate = rate > 0 ? rate : 0
        let unit = it.unit ? normalizeUnit(it.unit) : meta.unit
        let origPieces = it.originalPieces || null

        // Check piece conversion for Anjani 200ml (48 pieces = 1 Box)
        if (
          !origPieces &&
          (unit === 'Piece' || it.unit === 'Bottle') &&
          (meta.id === 'anjani_200ml' || meta.label.includes('200ml'))
        ) {
          origPieces = qty
          qty = Math.ceil(qty / 48)
          unit = 'Box'
        }

        // Key by both SKU and rate so distinct rates for the same SKU remain as separate lines
        const itemKey = `${meta.label}__rate__${effectiveRate}`

        if (!mergedItemsMap[itemKey]) {
          mergedItemsMap[itemKey] = {
            sku: meta.label,
            qty: 0,
            rate: effectiveRate,
            unit,
            ...(origPieces ? { originalPieces: origPieces } : {}),
          }
        }
        mergedItemsMap[itemKey].qty += qty
      })
    })

    const consolidatedItems = Object.values(mergedItemsMap)
    const calcTotal = consolidatedItems.reduce((s, it) => s + it.qty * it.rate, 0)
    const finalTotal = retailTotalAmount > 0 ? retailTotalAmount : calcTotal

    let finalPaymentMode = 'cash'
    if (paymentModes.length > 0) {
      if (paymentModes.every((m) => m === 'online')) {
        finalPaymentMode = 'online'
      } else if (paymentModes.every((m) => m === 'credit')) {
        finalPaymentMode = 'credit'
      } else if (
        paymentModes.includes('credit') &&
        !paymentModes.includes('cash') &&
        !paymentModes.includes('online')
      ) {
        finalPaymentMode = 'credit'
      }
    }

    const uniqueNotes = Array.from(new Set(notesList)).join('; ')

    enrichedSales.unshift({
      id: `sale-retail-consolidated-${Date.now()}`,
      clientName: 'Retail',
      clientId: matchedRetail?.id || null,
      isMatched: !!matchedRetail,
      mobile: matchedRetail?.mobile || '',
      paymentMode: finalPaymentMode,
      ...(hasRetailAmountCollected ? { amountCollected: retailAmountCollected } : {}),
      items: consolidatedItems,
      totalAmount: finalTotal,
      notes: uniqueNotes || 'Consolidated Retail / Counter Sales',
      isConsolidatedRetail: true,
    })
  }

  return enrichedSales
}

/**
 * Local offline parser for multi-date catering orders and sales text.
 * Can parse structured sales notes from WhatsApp messages like:
 * "Maruti caterers
 *  Date 18/11/26
 *  1000 nung બોટલ
 *
 *  Maruti caterers
 *  20/11/26
 *  બાલાજી પાર્ટી પ્લોટ હરણી રોડ વડોદરા
 *  4000 નંગ bottle 200ml
 *
 *  Maruti caterers
 *  Date 21/11/26
 *  Sanje
 *  4000 hajar nung bottel
 *  PG party plot harni baroda"
 */
/**
 * Parses structured key-value order requests (e.g. from web form, lead submissions, or WhatsApp catalog).
 */
export function parseStructuredFormOrder(rawText = '', _clients = []) {
  if (!rawText || typeof rawText !== 'string') return null
  const clean = rawText.trim()

  const hasFormFields =
    /(?:Name|Customer|Client)\s*:/i.test(clean) &&
    (/(?:Quantity|Qty|Boxes|Cases)\s*:/i.test(clean) ||
      /(?:Phone|Mobile|Contact)\s*:/i.test(clean) ||
      /(?:Required\s*date|Delivery\s*date|Date)\s*:/i.test(clean) ||
      /(?:Address|Area|Venue)\s*:/i.test(clean))

  if (!hasFormFields) return null

  // 1. Client Name
  let clientName = ''
  const nameMatch = clean.match(/(?:^|\n)\s*(?:Name|Customer|Client)\s*:\s*([^\n\r]+)/i)
  if (nameMatch) {
    clientName = nameMatch[1].trim()
  }
  if (!clientName || /^(?:Water Order|Order|Retail)$/i.test(clientName)) {
    clientName = 'Retail'
  }

  // 2. Phone / Mobile
  let mobile = ''
  const phoneMatch = clean.match(/(?:^|\n)\s*(?:Phone|Mobile|Contact|Tel|WhatsApp)\s*:\s*([^\n\r]+)/i)
  if (phoneMatch) {
    mobile = normalizeDigits(phoneMatch[1].replace(/[^\d]/g, '')).slice(-10)
  }

  // 3. Quantity
  let qty = 1
  let isPieces = false
  const qtyMatch = clean.match(/(?:^|\n)\s*(?:Quantity|Qty|Boxes|Cases|Number of Boxes|Count)\s*:\s*([^\n\r]+)/i)
  if (qtyMatch) {
    const qtyLine = qtyMatch[1].trim()
    const numMatch = qtyLine.match(/(\d+)/)
    if (numMatch) {
      qty = parseInt(numMatch[1], 10)
    }
    if (/(?:pieces?|pcs?|nung|nang|bottles?)/i.test(qtyLine) && !/(?:boxes?|cases?|petli)/i.test(qtyLine)) {
      isPieces = true
    }
  }

  // 4. SKU
  let sku = DEFAULT_SKU
  const skuMatch = clean.match(/(?:^|\n)\s*(?:SKU\s*\/?\s*Product|Product|SKU|Item|SKU Code)\s*:\s*([^\n\r]+)/i)
  const skuText = skuMatch ? skuMatch[1].trim() : clean
  if (/200\s*ml|200ml|ANJ-200/i.test(skuText)) {
    sku = 'Anjani 200ml'
  } else if (/250\s*ml|250ml|BAI-250/i.test(skuText)) {
    sku = 'Bailey 250ml'
  } else if (/500\s*ml|500ml|BAI-500/i.test(skuText)) {
    sku = 'Bailey 500ml'
  } else if (/1\s*l(?:iter|tr)?|BAI-1000/i.test(skuText)) {
    sku = 'Bailey 1 Liter'
  } else if (/2\s*l(?:iter|tr)?|BAI-2000/i.test(skuText)) {
    sku = 'Bailey 2 Liter'
  }

  // If pieces, round up to whole boxes for 200ml
  let originalPieces = null
  if (isPieces && (sku === 'Anjani 200ml' || sku.includes('200ml'))) {
    originalPieces = qty
    qty = Math.ceil(qty / 48)
  }

  // 5. Date
  let deliveryDate = undefined
  const dateMatch = clean.match(/(?:^|\n)\s*(?:Required\s*date|Delivery\s*date|Target\s*date|Date)\s*:\s*([^\n\r]+)/i)
  if (dateMatch) {
    deliveryDate = normalizeDateString(dateMatch[1])
  }
  if (!deliveryDate) {
    const isoMatch = clean.match(/\b(\d{4}-\d{2}-\d{2})\b/)
    if (isoMatch) {
      deliveryDate = normalizeDateString(isoMatch[1])
    }
  }

  // 6. Time
  let deliveryTime = '11 AM'
  const timeMatch = clean.match(/(?:^|\n)\s*(?:Preferred\s*time|Delivery\s*time|Time|Shift)\s*:\s*([^\n\r]+)/i)
  if (timeMatch) {
    const rawTime = timeMatch[1].trim()
    if (/any\s*time/i.test(rawTime)) {
      deliveryTime = '11 AM'
    } else {
      deliveryTime = normalizeDeliveryTime(rawTime)
    }
  }

  // 7. Area & Address
  let area = ''
  const areaMatch = clean.match(/(?:^|\n)\s*Area\s*:\s*([^\n\r]+)/i)
  if (areaMatch) {
    area = areaMatch[1].trim()
  }

  let address = ''
  const addrMatch = clean.match(/(?:^|\n)\s*(?:Address|Venue|Delivery\s*Address)\s*:\s*([^\n\r]+)/i)
  if (addrMatch) {
    address = addrMatch[1].trim()
  }
  const fullAddress = [area, address].filter(Boolean).join(', ')

  // 8. Google Maps URL
  let mapLink = ''
  const mapMatch = clean.match(/(https?:\/\/(?:www\.)?(?:google\.com\/maps|maps\.app\.goo\.gl|goo\.gl\/maps)[^\s\n\r]+)/i)
  if (mapMatch) {
    mapLink = mapMatch[1].trim()
  }

  const orderItem = {
    sku,
    qty,
    rate: 0,
    unit: 'Box',
    ...(originalPieces ? { originalPieces } : {}),
  }

  const notesList = [
    mobile ? `Phone: ${mobile}` : '',
    deliveryTime ? `Time: ${deliveryTime}` : '',
    originalPieces ? `${originalPieces} pcs (${qty} boxes)` : '',
  ].filter(Boolean)

  return [
    {
      clientName,
      mobile,
      date: deliveryDate,
      deliveryDate,
      deliveryTime,
      address: fullAddress,
      location: mapLink || fullAddress,
      mapLink,
      items: [orderItem],
      totalAmount: 0,
      paymentMode: 'credit',
      notes: notesList.join(' • '),
    },
  ]
}

export function parseLocalSalesText(rawText = '', clients = []) {
  if (!rawText || typeof rawText !== 'string') return null
  const cleanInput = normalizeDigits(rawText.trim())
  if (!cleanInput) return null

  // Check structured key-value form/lead format first
  const structuredOrders = parseStructuredFormOrder(cleanInput, clients)
  if (structuredOrders && structuredOrders.length > 0) {
    return {
      type: 'retail_sales',
      data: {
        summary: {
          totalOrders: structuredOrders.length,
          totalQty: structuredOrders.reduce(
            (sum, o) => sum + (o.items || []).reduce((isum, it) => isum + it.qty, 0),
            0
          ),
        },
        sales: structuredOrders,
      },
    }
  }

  const lines = cleanInput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  if (lines.length === 0) return null

  // Check if text indicates catering/sales orders
  const isCateringOrSales =
    /(?:caterer|caterers|mandap|decorator|party\s*plot|પાર્ટી\s*પ્લોટ|nung|nang|નંગ|botal|bottel|bottle|બોટલ|sales|box|petli)/i.test(
      cleanInput
    ) || lines.some((l) => /\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/.test(l))

  if (!isCateringOrSales) return null

  const orders = []
  let currentOrder = null
  let defaultClientName = 'Retail'

  // Helper to commit currentOrder
  const commitCurrentOrder = () => {
    if (!currentOrder) return
    if (!currentOrder.items || currentOrder.items.length === 0) {
      if (currentOrder.pendingQty) {
        currentOrder.items = [
          {
            sku: currentOrder.pendingSku || DEFAULT_SKU,
            qty: currentOrder.pendingQty,
            rate: 0,
            unit: 'Box',
          },
        ]
      }
    }
    if (currentOrder.items && currentOrder.items.length > 0) {
      const finalDeliveryTime = normalizeDeliveryTime(currentOrder.deliveryTime)
      let finalClientName = currentOrder.clientName || defaultClientName
      if ((!finalClientName || isRetailCustomer(finalClientName)) && currentOrder.mobile) {
        finalClientName = `Customer (${currentOrder.mobile})`
      }
      orders.push({
        clientName: finalClientName,
        mobile: currentOrder.mobile || undefined,
        date: currentOrder.date || undefined,
        deliveryDate: currentOrder.deliveryDate || currentOrder.date || undefined,
        deliveryTime: finalDeliveryTime,
        address: currentOrder.address || '',
        items: currentOrder.items,
        totalAmount: 0,
        paymentMode: 'credit',
        notes: [
          currentOrder.notes,
          finalDeliveryTime ? `Time: ${finalDeliveryTime}` : '',
          currentOrder.address ? `Venue: ${currentOrder.address}` : '',
        ]
          .filter(Boolean)
          .join(' • '),
      })
    }
    currentOrder = null
  }

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]
    const lineEn = ensureEnglishText(transliterateIndicToEnglish(rawLine))

    // 0. Check standalone mobile phone number (e.g. "97144 17771")
    const cleanDigits = normalizeDigits(rawLine.replace(/\D/g, ''))
    if (cleanDigits.length === 10 && /^[6-9]\d{9}$/.test(cleanDigits)) {
      if (!currentOrder) currentOrder = { clientName: defaultClientName, items: [] }
      currentOrder.mobile = cleanDigits
      const clientWithMobile = clients.find((c) => {
        const cm = (c.mobile || c.phone || '').replace(/\D/g, '')
        return cm.endsWith(cleanDigits)
      })
      if (clientWithMobile && (!currentOrder.clientName || isRetailCustomer(currentOrder.clientName))) {
        currentOrder.clientName = clientWithMobile.name
        defaultClientName = clientWithMobile.name
      } else if (!clientWithMobile && (!currentOrder.clientName || isRetailCustomer(currentOrder.clientName))) {
        currentOrder.clientName = `Customer (${cleanDigits})`
        defaultClientName = currentOrder.clientName
      }
      continue
    }

    // Check Name: or Phone: lines
    const namePrefix = rawLine.match(/^(?:Name|Customer|Client)\s*:\s*(.+)$/i)
    if (namePrefix) {
      const detectedName = namePrefix[1].trim()
      defaultClientName = detectedName
      if (!currentOrder) currentOrder = { clientName: detectedName, items: [] }
      else currentOrder.clientName = detectedName
      continue
    }

    const phonePrefix = rawLine.match(/^(?:Phone|Mobile|Contact)\s*:\s*(.+)$/i)
    if (phonePrefix) {
      const pDigits = normalizeDigits(phonePrefix[1].replace(/[^\d]/g, '')).slice(-10)
      if (!currentOrder) currentOrder = { clientName: defaultClientName, items: [] }
      currentOrder.mobile = pDigits
      const clientWithMobile = clients.find((c) => {
        const cm = (c.mobile || c.phone || '').replace(/\D/g, '')
        return cm.endsWith(pDigits)
      })
      if (clientWithMobile && (!currentOrder.clientName || isRetailCustomer(currentOrder.clientName))) {
        currentOrder.clientName = clientWithMobile.name
        defaultClientName = clientWithMobile.name
      } else if (!clientWithMobile && (!currentOrder.clientName || isRetailCustomer(currentOrder.clientName))) {
        currentOrder.clientName = `Customer (${pDigits})`
        defaultClientName = currentOrder.clientName
      }
      continue
    }

    // Check Add:- or Address: prefix
    const addrPrefix = rawLine.match(/^(?:Add|Address|Venue|Location)\s*[:-]+\s*(.+)$/i)
    if (addrPrefix) {
      if (!currentOrder) currentOrder = { clientName: defaultClientName, items: [] }
      currentOrder.address = ensureEnglishText(transliterateIndicToEnglish(addrPrefix[1].trim()))
      continue
    }

    // 1. Check Date (including multi-token line like "30.11.26 -  60 Box -5 Pm")
    const dateMatch =
      rawLine.match(/\b(?:Date[:\s-]*)?(\d{4}[./-](\d{1,2})[./-](\d{1,2}))\b/i) ||
      rawLine.match(/\b(?:Date[:\s-]*)?(\d{1,2}[./-](\d{1,2})[./-](\d{2,4}))\b/i)
    if (dateMatch) {
      const parsedDate = normalizeDateString(dateMatch[1])
      if (
        currentOrder &&
        (currentOrder.date ||
          (currentOrder.items && currentOrder.items.length > 0) ||
          currentOrder.pendingQty)
      ) {
        commitCurrentOrder()
      }
      if (!currentOrder) {
        currentOrder = {
          clientName: defaultClientName,
          date: parsedDate,
          deliveryDate: parsedDate,
          items: [],
          notes: '',
        }
      } else {
        currentOrder.date = parsedDate
        currentOrder.deliveryDate = parsedDate
      }

      // Check if time is also present on same line (e.g. "-5 Pm")
      const timeInSameLine = extractDeliveryTimeFromText(rawLine)
      if (timeInSameLine) {
        currentOrder.deliveryTime = timeInSameLine
      }

      // Check if quantity is also present on same line (e.g. "60 Box")
      const qtyMatch = rawLine.match(/(\d+)\s*(?:box|boxes|peti|case|cases|nung|nang|નંગ|bottle|bottel|બોટલ|pieces?|pcs?)/i)
      if (qtyMatch) {
        let num = parseInt(qtyMatch[1], 10)
        let sku = DEFAULT_SKU
        if (/200\s*ml|200ml/i.test(rawLine)) sku = 'Anjani 200ml'
        else if (/250\s*ml|250ml/i.test(rawLine)) sku = 'Bailey 250ml'
        else if (/500\s*ml|500ml/i.test(rawLine)) sku = 'Bailey 500ml'
        else if (/1\s*l(?:iter|tr)?/i.test(rawLine)) sku = 'Bailey 1 Liter'
        else if (/2\s*l(?:iter|tr)?/i.test(rawLine)) sku = 'Bailey 2 Liter'

        const isPieces =
          /(?:nung|nang|નંગ|bottle|bottel|બોટલ|pieces?|pcs?)\b/i.test(rawLine) &&
          !/(?:box|boxes|peti|case|cases)\b/i.test(rawLine)
        let finalQty = num
        let originalPieces = null
        if (isPieces && (sku === 'Anjani 200ml' || !sku || sku.includes('200ml'))) {
          originalPieces = num
          finalQty = Math.ceil(num / 48)
        }
        currentOrder.items = currentOrder.items || []
        currentOrder.items.push({
          sku,
          qty: finalQty,
          rate: 0,
          unit: 'Box',
          ...(originalPieces ? { originalPieces } : {}),
        })
      }

      continue
    }

    // 2. Check Shift / Delivery Time
    const explicitTime = extractDeliveryTimeFromText(rawLine)
    if (explicitTime) {
      if (!currentOrder) currentOrder = { clientName: defaultClientName, items: [] }
      currentOrder.deliveryTime = explicitTime
      continue
    }

    // 3. Check Quantity & SKU
    // Handles: "1000 nung બોટલ", "4000 નંગ bottle 200ml", "4000 hajar nung bottel", "48 nung", "4800 nung", "Quantity: 21 Boxes"
    const hasExplicitQty = /\b(?:quantity|qty|boxes|cases)\s*:\s*\d+/i.test(rawLine)
    const hasQtyUnit =
      /\d+/.test(rawLine) &&
      /(?:nung|nang|નંગ|bottle|bottel|બોટલ|box|boxes|cases?|petli|hajar|હજાર|pieces?|pcs?)/i.test(rawLine)
    const hasQty = hasExplicitQty || hasQtyUnit

    if (hasQty) {
      const explicitMatch = rawLine.match(/(?:quantity|qty|boxes|cases)\s*:\s*(\d+)/i)
      const unitMatch = rawLine.match(/(\d+)\s*(?:nung|nang|નંગ|bottle|bottel|બોટલ|box|boxes|cases?|petli|hajar|હજાર|pieces?|pcs?)/i)
      const m = explicitMatch || unitMatch || rawLine.match(/(\d+)/)
      if (m) {
        let num = parseInt(m[1], 10)
        // Redundant colloquial "4000 hajar" vs multiplier "4 hajar"
        if (/hajar|હજાર/i.test(rawLine)) {
          if (num < 100) {
            num = num * 1000
          }
        }

        // Determine SKU
        let sku = DEFAULT_SKU
        if (/200\s*ml|200ml/i.test(rawLine)) {
          sku = 'Anjani 200ml'
        } else if (/250\s*ml|250ml/i.test(rawLine)) {
          sku = 'Bailey 250ml'
        } else if (/500\s*ml|500ml/i.test(rawLine)) {
          sku = 'Bailey 500ml'
        } else if (/1\s*l(?:iter|tr)?/i.test(rawLine)) {
          sku = 'Bailey 1 Liter'
        } else if (/2\s*l(?:iter|tr)?/i.test(rawLine)) {
          sku = 'Bailey 2 Liter'
        }

        // Detect if quantity is specified in pieces (nung, bottles)
        const isPieces =
          /(?:nung|nang|નંગ|bottle|bottel|બોટલ|pieces?|pcs?)\b/i.test(rawLine) &&
          !/(?:box|boxes|petli|case|cases|kedi)\b/i.test(rawLine)

        let finalQty = num
        let originalPieces = null
        if (isPieces && (sku === 'Anjani 200ml' || !sku || sku.includes('200ml'))) {
          originalPieces = num
          finalQty = Math.ceil(num / 48)
        }

        if (!currentOrder) currentOrder = { clientName: defaultClientName, items: [] }
        currentOrder.items = currentOrder.items || []
        currentOrder.items.push({
          sku,
          qty: finalQty,
          rate: 0,
          unit: 'Box',
          ...(originalPieces ? { originalPieces } : {}),
        })
        if (originalPieces) {
          const pieceNote = `${originalPieces} pcs (${finalQty} boxes)`
          currentOrder.notes = currentOrder.notes ? `${currentOrder.notes} • ${pieceNote}` : pieceNote
        }
        continue
      }
    }

    // 4. Check Venue / Party Plot / Address
    const isVenue =
      /(?:party\s*plot|પાર્ટી\s*પ્લોટ|road|રોડ|nagar|નગર|harni|હરણી|wadi|વાળી|વાડી|hall|હોલ|circle|circle|plot|કોમ્પ્લેક્સ)/i.test(
        rawLine
      )
    if (isVenue) {
      if (!currentOrder) currentOrder = { clientName: defaultClientName, items: [] }
      currentOrder.address = lineEn
      continue
    }

    // 5. Check Client Name (e.g. "Maruti caterers")
    const isClientLine =
      /(?:caterer|caterers|catering|decorators|mandap|traders|agency|enterprise|dairy|store)/i.test(
        rawLine
      ) ||
      clients.some((c) => {
        const cName = c?.name?.toLowerCase().trim()
        const cDisplay = c?.displayName?.toLowerCase().trim()
        const cBase = c?.displayName ? c.displayName.replace(/\s*\([^)]*\)/g, '').toLowerCase().trim() : ''
        const norm = rawLine.toLowerCase()
        return (
          (cName && cName.length > 2 && norm.includes(cName)) ||
          (cDisplay && cDisplay.length > 2 && norm.includes(cDisplay)) ||
          (cBase && cBase.length > 2 && norm.includes(cBase))
        )
      })

    if (isClientLine) {
      const detectedName = lineEn
      defaultClientName = detectedName
      if (
        currentOrder &&
        ((currentOrder.items && currentOrder.items.length > 0) || currentOrder.pendingQty)
      ) {
        commitCurrentOrder()
      }
      if (!currentOrder) {
        currentOrder = { clientName: detectedName, items: [] }
      } else {
        currentOrder.clientName = detectedName
      }
      continue
    }

    // 6. Generic single or short word line without numbers
    if (!/\d/.test(rawLine) && rawLine.length < 35 && !currentOrder?.clientName) {
      defaultClientName = lineEn
      if (!currentOrder) {
        currentOrder = { clientName: defaultClientName, items: [] }
      } else {
        currentOrder.clientName = defaultClientName
      }
    }
  }

  commitCurrentOrder()

  if (orders.length === 0) return null

  return {
    type: 'retail_sales',
    data: {
      summary: {
        totalOrders: orders.length,
        totalQty: orders.reduce(
          (sum, o) => sum + (o.items || []).reduce((isum, it) => isum + it.qty, 0),
          0
        ),
      },
      sales: orders,
    },
  }
}
