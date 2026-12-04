import { ensureEnglishText, normalizeDigits } from './textUtils'

/**
 * Normalizes any mobile/phone strings on a customer record into unique 10-digit Indian strings.
 */
export function buildCustomerMobilesArray({ mobile = '', phone = '', alternateMobile = '' } = {}) {
  const raw = [mobile, phone, alternateMobile]
  const out = []
  for (const val of raw) {
    const clean = normalizeDigits(String(val || '')).replace(/\D/g, '').slice(-10)
    if (clean.length === 10 && !out.includes(clean)) {
      out.push(clean)
    }
  }
  return out
}

/**
 * Builds Firestore-indexable search tokens (lowercase words, short 2-5 char prefixes,
 * and trailing 4/5 phone digits) capped cleanly at 45 tokens per customer document
 * so single-field `array-contains-any` queries scale to 10,000+ clients with 0 extra reads.
 */
export function buildClientSearchIndexFields({
  name = '',
  displayName = '',
  contactPerson = '',
  mobile = '',
  phone = '',
  alternateMobile = '',
} = {}) {
  const mobiles = buildCustomerMobilesArray({ mobile, phone, alternateMobile })
  const textPool = [name, displayName, contactPerson]
    .map((v) => ensureEnglishText(String(v || '')).toLowerCase())
    .join(' ')

  const words = textPool
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2)

  const tokenSet = new Set()
  for (const w of words) {
    tokenSet.add(w)
    const maxPref = Math.min(w.length, 5)
    for (let len = 2; len <= maxPref; len++) {
      tokenSet.add(w.slice(0, len))
    }
    if (tokenSet.size >= 38) break
  }

  for (const mob of mobiles) {
    tokenSet.add(mob)
    tokenSet.add(mob.slice(-5))
    tokenSet.add(mob.slice(-4))
  }

  return {
    mobiles,
    searchTokens: Array.from(tokenSet).slice(0, 45),
  }
}

/**
 * Extracts normalized search criteria from user input for remote Firestore customer queries.
 */
export function extractSearchTermsForRemoteQuery(rawQuery = '') {
  const clean = normalizeDigits(String(rawQuery || '').trim())
  if (!clean) return { mobiles: [], tokens: [], namePrefix: '' }

  const mobiles = []
  const mobRx = /(?:\+?91[\s.-]*)?([6-9](?:[\s.-]*\d){9})(?!\d)/g
  let m
  while ((m = mobRx.exec(clean)) !== null) {
    const d = m[1].replace(/\D/g, '')
    if (d.length === 10 && !mobiles.includes(d)) mobiles.push(d)
  }

  const digitsOnly = clean.replace(/\D/g, '')
  const words = ensureEnglishText(clean)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2)

  const tokens = Array.from(
    new Set([
      ...mobiles,
      ...(digitsOnly.length >= 4 && digitsOnly.length <= 10 ? [digitsOnly] : []),
      ...words,
    ]),
  ).slice(0, 10)

  const trimmedRaw = ensureEnglishText(String(rawQuery || '').trim())
  const namePrefix =
    trimmedRaw.length >= 2 && /[a-z]/i.test(trimmedRaw)
      ? trimmedRaw.charAt(0).toUpperCase() + trimmedRaw.slice(1)
      : ''

  return { mobiles, tokens, namePrefix }
}

/**
 * Filters a loaded client list by name, displayName, contactPerson, or mobile digits
 * while keeping any currently selected clientId visible for controlled select inputs.
 */
export function filterClientsBySearchQuery(clients = [], rawQuery = '', selectedClientId = '') {
  const list = Array.isArray(clients) ? clients : []
  const q = String(rawQuery || '').trim().toLowerCase()
  if (!q) return list

  const qDigits = normalizeDigits(q).replace(/\D/g, '')
  return list.filter((c) => {
    if (!c) return false
    if (selectedClientId && c.id === selectedClientId) return true
    const hay = `${c.name || ''} ${c.displayName || ''} ${c.contactPerson || ''} ${c.mobile || ''} ${c.phone || ''} ${c.alternateMobile || ''}`.toLowerCase()
    if (hay.includes(q)) return true
    if (qDigits.length >= 4) {
      const mobs = buildCustomerMobilesArray(c)
      if (mobs.some((m) => m.includes(qDigits))) return true
    }
    return false
  })
}
