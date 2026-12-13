import { normalizeDigits } from './textUtils'
import { findMatchingClient } from './clientMatchingUtils'
import { findMatchingSku, parseQuantityAndSku } from './skuAliasUtils'
import { getSkuMeta } from '../constants/skus'
import { parseGoogleMapsLocation } from './locationUtils'

const NON_ORDER_INTENT_REGEX =
  /\b(?:pay|paid|payment|received?|jama|cancel|cancelled|edit|change|modify|update|delete|remove|advance|salary|settle|expense|spend|spent|stock|inventory|balance|dues?|outstanding|statement|ledger|remember|yad|yaad|correction|wrong|mistake|feedback|transfer|whatsapp|sms|check|show|list|how\s+many|kitna|baki|create\s+client|new\s+client|add\s+client|lead|celebration|birthday|task)\b/i

/**
 * Extracts unique 10-digit Indian mobile numbers ([6-9]XXXXXXXXX) from text,
 * supporting spaced/hyphenated WhatsApp pastes (e.g. "+91 98765 43210", "98765-43210")
 * as well as Gujarati/Devanagari numerals.
 */
export function extractIndianMobileNumbers(text = '') {
  if (!text || typeof text !== 'string') return []
  const ascii = normalizeDigits(text)
  const matches = []
  const regex = /(?:\+?91[\s.-]*)?([6-9](?:[\s.-]*\d){9})(?!\d)/g
  let m
  while ((m = regex.exec(ascii)) !== null) {
    const digits = m[1].replace(/\D/g, '')
    if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
      matches.push(digits)
    }
  }
  return Array.from(new Set(matches))
}

function getRecordTimestampMs(val) {
  if (!val) return 0
  if (typeof val === 'number') return val
  if (typeof val?.toMillis === 'function') return val.toMillis()
  if (typeof val?.seconds === 'number') return val.seconds * 1000
  const parsed = Date.parse(val)
  return Number.isFinite(parsed) ? parsed : 0
}

function formatClientEntry(c) {
  const baseName = String(c.displayName || c.name || '').trim()
  const primaryName = String(c.name || '').trim()
  const contact = String(c.contactPerson || '').trim()
  const primaryMob = normalizeDigits(String(c.mobile || c.phone || '').replace(/\D/g, '')).slice(-10)
  const altMob = normalizeDigits(String(c.alternateMobile || '').replace(/\D/g, '')).slice(-10)
  const mobiles = Array.from(new Set([primaryMob, altMob].filter((d) => d.length === 10)))
  const effectiveMobile = mobiles[0] || ''
  const anjaniRate = Number(c.skuRates?.['Anjani 200ml'] || c.agreedRate || c.rate || 0)

  const extras = []
  if (
    primaryName &&
    primaryName.toLowerCase() !== baseName.toLowerCase() &&
    !baseName.toLowerCase().includes(primaryName.toLowerCase())
  ) {
    extras.push(primaryName)
  }
  if (anjaniRate > 0) {
    extras.push(`₹${anjaniRate}`)
  }
  if (effectiveMobile) {
    extras.push(effectiveMobile)
  }

  return {
    raw: c,
    searchStr: `${baseName} ${primaryName} ${contact} ${mobiles.join(' ')}`.toLowerCase(),
    formatted: baseName ? (extras.length > 0 ? `${baseName} [${extras.join(' | ')}]` : baseName) : '',
  }
}

/**
 * Selects only the necessary `knownClients` subset to keep browser uploads minimal:
 * - `accounts_cash` mode: empty array (`none`)
 * - Text/voice queries: only clients matching query tokens or extracted 10-digit numbers (`filtered`, max 20)
 * - Image scans: if > 25 clients, sends only recently created/edited (< 10 min) delta clients (`delta`)
 *   so the backend merges them with its 5-min Firestore RAM cache at near-0 KB mobile upload.
 */
export function selectClientPayloadForAi({
  clients = [],
  filePayload = null,
  apiMode = 'auto',
  promptText = '',
  messages = [],
  nowMs = Date.now(),
}) {
  if (apiMode === 'accounts_cash') {
    return { knownClients: [], knownClientsMode: 'none' }
  }

  const formattedClients = (clients || [])
    .filter((c) => c && c.active !== false && (c.name || c.displayName))
    .map(formatClientEntry)
    .filter((item) => Boolean(item.formatted))

  if (filePayload) {
    if (formattedClients.length <= 25) {
      return {
        knownClients: Array.from(new Set(formattedClients.map((i) => i.formatted))),
        knownClientsMode: 'full',
      }
    }
    const recentWindowMs = 10 * 60 * 1000
    const deltaClients = formattedClients
      .filter((item) => {
        const ts = Math.max(
          getRecordTimestampMs(item.raw.updatedAt),
          getRecordTimestampMs(item.raw.createdAt),
        )
        return ts > 0 && nowMs - ts <= recentWindowMs
      })
      .map((i) => i.formatted)
    return {
      knownClients: Array.from(new Set(deltaClients)).slice(0, 20),
      knownClientsMode: 'delta',
    }
  }

  // Text/voice turns: match tokens + full extracted Indian mobile numbers (even if spaced)
  const recentChatCtx = (messages || [])
    .slice(-4)
    .map((m) => `${m?.text || ''} ${m?.data?.clientName || ''} ${m?.data?.mobile || ''}`)
    .join(' ')
  const queryNorm = normalizeDigits(`${promptText || ''} ${recentChatCtx}`).toLowerCase()
  const extractedMobiles = extractIndianMobileNumbers(queryNorm)
  const wordTokens = queryNorm
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3)
  const queryTokens = Array.from(new Set([...extractedMobiles, ...wordTokens]))

  if (queryTokens.length === 0) {
    return { knownClients: [], knownClientsMode: 'filtered' }
  }

  const matched = Array.from(
    new Set(
      formattedClients
        .filter((item) => queryTokens.some((tok) => item.searchStr.includes(tok)))
        .map((item) => item.formatted),
    ),
  ).slice(0, 20)

  return { knownClients: matched, knownClientsMode: 'filtered' }
}

function resolveFastDateAndTime(cleanText, { istToday, istTomorrow, istDayAfter }) {
  let working = cleanText
  let deliveryDate = istToday

  const explicitYmd = working.match(/\b(20\d{2}-\d{2}-\d{2})\b/)
  if (explicitYmd) {
    deliveryDate = explicitYmd[1]
    working = working.replace(explicitYmd[0], ' ')
  } else if (/\b(?:day\s+after\s+tomorrow|parso|param\s+divase)\b/i.test(working)) {
    deliveryDate = istDayAfter
    working = working.replace(/\b(?:day\s+after\s+tomorrow|parso|param\s+divase)\b/gi, ' ')
  } else if (/\b(?:tomorrow|tmrw|tommorrow|kal|aavti\s+kale|avti\s+kale)\b/i.test(working)) {
    deliveryDate = istTomorrow
    working = working.replace(/\b(?:tomorrow|tmrw|tommorrow|kal|aavti\s+kale|avti\s+kale)\b/gi, ' ')
  } else if (/\b(?:today|aaje|aaj)\b/i.test(working)) {
    deliveryDate = istToday
    working = working.replace(/\b(?:today|aaje|aaj)\b/gi, ' ')
  }

  let deliveryTime = '11 AM'
  const explicitTimeMatch = working.match(/\b(\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/i)
  if (explicitTimeMatch) {
    deliveryTime = explicitTimeMatch[1].replace(/\s+/g, ' ').toUpperCase()
    working = working.replace(explicitTimeMatch[0], ' ')
  } else if (/\b(?:now|immediately|immediate|urgent|asap|abhi|turant|hamna)\b/i.test(working)) {
    deliveryTime = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date())
    working = working.replace(/\b(?:now|immediately|immediate|urgent|asap|abhi|turant|hamna)\b/gi, ' ')
  } else if (/\b(?:morning|savare)\b/i.test(working)) {
    deliveryTime = '9 AM'
    working = working.replace(/\b(?:morning|savare)\b/gi, ' ')
  } else if (/\b(?:afternoon|bapore)\b/i.test(working)) {
    deliveryTime = '1 PM'
    working = working.replace(/\b(?:afternoon|bapore)\b/gi, ' ')
  } else if (/\b(?:evening|sanje)\b/i.test(working)) {
    deliveryTime = '4 PM'
    working = working.replace(/\b(?:evening|sanje)\b/gi, ' ')
  }

  return { deliveryDate, deliveryTime, remainingText: working }
}

/**
 * Instant 0-token local Order Draft builder when user pastes an unambiguous single order
 * containing an existing customer's mobile number + quantity (e.g. "9876543210 10 boxes").
 * Returns `null` for complex/ambiguous/non-order queries so Gemini AI handles them accurately.
 */
export function tryBuildFastMobileOrder({
  text = '',
  clients = [],
  istToday = '',
  istTomorrow = '',
  istDayAfter = '',
}) {
  if (!text || typeof text !== 'string' || !Array.isArray(clients) || clients.length === 0) {
    return null
  }
  const trimmed = normalizeDigits(text).trim()
  if (trimmed.length === 0 || trimmed.length > 220) return null
  if (NON_ORDER_INTENT_REGEX.test(trimmed)) return null

  const mobiles = extractIndianMobileNumbers(trimmed)
  if (mobiles.length !== 1) return null
  const cleanMobile = mobiles[0]

  // Must match an unambiguous existing client by primary, phone, or alternateMobile
  const clientMatchRes = findMatchingClient('', clients, { mobile: cleanMobile })
  const clientMatch = clientMatchRes?.client || null
  if (!clientMatch) return null

  // Remove the matched mobile number + any map URL before parsing qty/rate/SKU
  const mapInfo = parseGoogleMapsLocation(trimmed)
  let withoutPhone = trimmed
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/(?:\+?91[\s.-]*)?[6-9](?:[\s.-]*\d){9}(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const { deliveryDate, deliveryTime, remainingText } = resolveFastDateAndTime(withoutPhone, {
    istToday,
    istTomorrow,
    istDayAfter,
  })
  withoutPhone = remainingText

  // Extract explicit rate if provided (e.g. "@ 120", "rate 125", "125 rs")
  let explicitRate = 0
  const rateMatch =
    withoutPhone.match(/(?:@|rate\s*(?:is|of|:)?|at)\s*(?:rs\.?|₹)?\s*(\d+(?:\.\d+)?)\b/i) ||
    withoutPhone.match(/\b(\d+(?:\.\d+)?)\s*(?:rs\.?|rupees|\/-)\b/i)
  if (rateMatch && rateMatch[1]) {
    const parsedRate = Number(rateMatch[1])
    if (parsedRate > 0 && parsedRate < 5000) {
      explicitRate = parsedRate
      withoutPhone = withoutPhone.replace(rateMatch[0], ' ')
    }
  }

  // Detect SKU first so volume digits like "200ml" / "500ml" / "2L" don't confuse qty
  const skuMatch = findMatchingSku(withoutPhone)
  const skuMeta = skuMatch?.sku || getSkuMeta('Anjani 200ml')
  const skuLabel = skuMeta?.label || 'Anjani 200ml'

  const qtyParseInput = withoutPhone
    .replace(/\b(?:200|250|500)\s*ml\b/gi, ' ')
    .replace(/\b[12]\s*(?:l|ltr|liter|litre)s?\b/gi, ' ')
    .replace(/\b(?:order|book|send|deliver|for|of|please|plz|pls)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const explicitQtyUnitMatch = qtyParseInput.match(
    /(?:^|\s)(?:x\s*)?(\d+)\s*(?:boxes?|box|petli|petly|patli|kedi|cases?|crates?|khokhu|nung|nang|pieces?|pcs?|bottles?|btl|jars?|cans?)\b/i,
  )
  const standaloneNums = qtyParseInput.match(/\b\d+\b/g) || []

  if (!explicitQtyUnitMatch && standaloneNums.length !== 1) {
    // Ambiguous multi-number or zero-quantity paste -> defer cleanly to Gemini AI
    return null
  }

  const parsedSkuAndQty = parseQuantityAndSku(withoutPhone)
  let qty = Number(parsedSkuAndQty?.qty) || 0
  if (explicitQtyUnitMatch && explicitQtyUnitMatch[1] && !parsedSkuAndQty?.originalPieces) {
    qty = parseInt(explicitQtyUnitMatch[1], 10)
  } else if (!explicitQtyUnitMatch && standaloneNums.length === 1) {
    qty = parseInt(standaloneNums[0], 10)
  }

  if (!Number.isFinite(qty) || qty <= 0 || qty > 10000) {
    return null
  }

  let resolvedRate = explicitRate
  if (!resolvedRate) {
    if (clientMatch?.skuRates && Number(clientMatch.skuRates[skuLabel]) > 0) {
      resolvedRate = Number(clientMatch.skuRates[skuLabel])
    } else if (Number(clientMatch?.agreedRate || clientMatch?.rate) > 0) {
      resolvedRate = Number(clientMatch.agreedRate || clientMatch.rate)
    } else {
      resolvedRate = Number(skuMeta?.defaultRate) || 130
    }
  }

  const totalAmount = qty * resolvedRate
  const resolvedClientName = clientMatch.displayName || clientMatch.name || 'Customer'
  const resolvedAddress = clientMatch.address || mapInfo?.mapLink || 'Vadodara'
  const resolvedMobile =
    normalizeDigits(String(clientMatch.mobile || clientMatch.phone || cleanMobile).replace(/\D/g, '')).slice(-10) ||
    cleanMobile

  const draftOrder = {
    clientId: clientMatch.id || '',
    clientName: resolvedClientName,
    mobile: resolvedMobile,
    date: deliveryDate,
    deliveryDate,
    time: deliveryTime,
    deliveryTime,
    location: resolvedAddress,
    address: resolvedAddress,
    deliveryContactPerson: String(clientMatch.contactPerson || '').trim(),
    mapLink: mapInfo?.mapLink || clientMatch.mapLink || '',
    locationLat: mapInfo?.lat ?? null,
    locationLng: mapInfo?.lng ?? null,
    sku: skuLabel,
    qty,
    items: [
      {
        sku: skuLabel,
        qty,
        rate: resolvedRate,
        unit: skuMeta?.unit || 'Box',
        amount: totalAmount,
      },
    ],
    rate: resolvedRate,
    totalQty: qty,
    totalAmount,
  }

  const flowState = {
    flow: 'order',
    step: 'confirm',
    data: {
      clientId: draftOrder.clientId,
      clientName: draftOrder.clientName,
      sku: skuLabel,
      qty,
      rate: resolvedRate,
      date: deliveryDate,
      deliveryDate,
      address: resolvedAddress,
      location: resolvedAddress,
      deliveryContactPerson: draftOrder.deliveryContactPerson,
      mapLink: draftOrder.mapLink,
      locationLat: draftOrder.locationLat,
      locationLng: draftOrder.locationLng,
      mobile: resolvedMobile,
      items: draftOrder.items,
    },
    isConfirmation: true,
  }

  return {
    draftOrder,
    flowState,
    followUps: [
      `Mark Urgent`,
      `View ${resolvedClientName} Ledger`,
      `Order ${qty} Box Tomorrow`,
    ],
  }
}
