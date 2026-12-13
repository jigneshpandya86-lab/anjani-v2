/**
 * Client Activity Lifecycle & Auto-Deactivation Helpers
 *
 * Rules:
 * - Track `lastOrderDate` / `lastPaymentDate` (IST YYYY-MM-DD) & auto-reactivate (`active: true`) when an order/payment arrives.
 * - Weekly scheduler & 1-tap client rule deactivate clients with NO activity in the last 30 days, EXCEPT:
 *   1) Regular clients (`isRegular: true` or `regular: true`),
 *   2) Clients with `outstanding > 0` (kept Active for collections/reminders),
 *   3) Master walk-in `"Retail"` / `"counter"` accounts,
 *   4) Newly created/active clients within the last 30 days.
 */

const DEFAULT_INACTIVITY_DAYS = 30

function toIstYmd(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d)
}

function computeIstCutoffYmd(daysAgo = DEFAULT_INACTIVITY_DAYS, baseDate = new Date()) {
  const baseMs = (baseDate instanceof Date ? baseDate : new Date(baseDate)).getTime()
  const days = Math.max(1, Number(daysAgo) || DEFAULT_INACTIVITY_DAYS)
  const cutoffMs = baseMs - days * 24 * 60 * 60 * 1000
  return toIstYmd(new Date(cutoffMs))
}

function extractYmdFromField(val) {
  if (!val) return ''
  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10)
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) ? toIstYmd(new Date(parsed)) : ''
  }
  if (typeof val?.toDate === 'function') {
    return toIstYmd(val.toDate())
  }
  if (typeof val?.seconds === 'number') {
    return toIstYmd(new Date(val.seconds * 1000))
  }
  if (val instanceof Date) {
    return toIstYmd(val)
  }
  if (typeof val === 'number') {
    return toIstYmd(new Date(val))
  }
  return ''
}

function resolveClientActivityDateYmd(client = {}, externalActivityYmd = '') {
  const candidates = [
    extractYmdFromField(externalActivityYmd),
    extractYmdFromField(client.lastOrderDate),
    extractYmdFromField(client.lastOrderAt),
    extractYmdFromField(client.lastPaymentDate),
    extractYmdFromField(client.updatedAt),
    extractYmdFromField(client.createdAt),
  ].filter(Boolean)

  if (candidates.length === 0) return ''
  candidates.sort()
  return candidates[candidates.length - 1]
}

function isProtectedMasterClient(client = {}) {
  const nameLower = String(client.name || client.displayName || '').trim().toLowerCase()
  return (
    !nameLower ||
    nameLower === 'retail' ||
    nameLower === 'counter' ||
    nameLower === 'walk-in' ||
    nameLower === 'walkin'
  )
}

function shouldAutoDeactivateClient(client = {}, cutoffYmd = '', externalActivityYmd = '') {
  if (!client || typeof client !== 'object') {
    return { deactivate: false, reason: 'invalid' }
  }
  if (client.active === false) {
    return { deactivate: false, reason: 'already_inactive' }
  }
  if (isProtectedMasterClient(client)) {
    return { deactivate: false, reason: 'protected_master' }
  }
  if (client.isRegular === true || client.regular === true) {
    return { deactivate: false, reason: 'regular_client' }
  }

  const outstanding = Number(client.outstanding ?? client.balance ?? 0)
  if (Number.isFinite(outstanding) && outstanding > 0) {
    return { deactivate: false, reason: 'outstanding_balance' }
  }

  const activityYmd = resolveClientActivityDateYmd(client, externalActivityYmd)
  if (!activityYmd) {
    return { deactivate: false, reason: 'no_baseline_date' }
  }

  if (cutoffYmd && activityYmd < cutoffYmd) {
    return { deactivate: true, reason: `inactive_since_${activityYmd}` }
  }

  return { deactivate: false, reason: 'recently_active' }
}

async function buildExternalActivityMap(db) {
  const activityByClientId = new Map()
  const recordTouch = (clientId, ymd) => {
    if (!clientId || !ymd) return
    const prev = activityByClientId.get(clientId) || ''
    if (!prev || ymd > prev) {
      activityByClientId.set(clientId, ymd)
    }
  }

  for (const [colName, dateKeys] of [
    ['orders', ['deliveryDate', 'date', 'createdAt']],
    ['payments', ['date', 'createdAt']],
  ]) {
    try {
      const snap = await db.collection(colName).get()
      if (!snap || snap.empty) continue
      snap.docs.forEach((d) => {
        const data = d.data() || {}
        const cid = data.clientId
        if (!cid) return
        for (const k of dateKeys) {
          const ymd = extractYmdFromField(data[k])
          if (ymd) recordTouch(cid, ymd)
        }
      })
    } catch {
      // Ignore missing collections/indexes in tests or partial mocks
    }
  }
  return activityByClientId
}

async function runInactiveClientDeactivation({
  db,
  adminModule = null,
  now = new Date(),
  inactivityDays = DEFAULT_INACTIVITY_DAYS,
  notifyFn = null,
} = {}) {
  if (!db || typeof db.collection !== 'function') {
    return { scanned: 0, deactivatedCount: 0, cutoffYmd: '' }
  }

  const cutoffYmd = computeIstCutoffYmd(inactivityDays, now)
  const docIdField = adminModule?.firestore?.FieldPath?.documentId
    ? adminModule.firestore.FieldPath.documentId()
    : '__name__'
  const serverTs = adminModule?.firestore?.FieldValue?.serverTimestamp
    ? adminModule.firestore.FieldValue.serverTimestamp()
    : new Date().toISOString()

  const activityByClientId = await buildExternalActivityMap(db)

  const candidates = []
  let scanned = 0
  let lastDoc = null
  const pageSize = 1000

  while (scanned < 15000) {
    let q = db.collection('customers').orderBy(docIdField).limit(pageSize)
    if (lastDoc) q = q.startAfter(lastDoc)
    const snap = await q.get()
    if (!snap || snap.empty) break

    snap.docs.forEach((doc) => {
      scanned += 1
      const data = doc.data() || {}
      const decision = shouldAutoDeactivateClient(data, cutoffYmd, activityByClientId.get(doc.id) || '')
      if (decision.deactivate) {
        candidates.push({ id: doc.id, ref: doc.ref, name: data.displayName || data.name || doc.id })
      }
    })

    lastDoc = snap.docs[snap.docs.length - 1]
    if (snap.docs.length < pageSize) break
  }

  let deactivatedCount = 0
  const batchSize = 400
  for (let i = 0; i < candidates.length; i += batchSize) {
    const chunk = candidates.slice(i, i + batchSize)
    if (typeof db.batch === 'function') {
      const batch = db.batch()
      for (const item of chunk) {
        const ref = item.ref || db.collection('customers').doc(item.id)
        batch.update(ref, {
          active: false,
          autoDeactivatedAt: serverTs,
          deactivatedReason: `No orders/payments in last ${inactivityDays} days`,
          updatedAt: serverTs,
        })
      }
      await batch.commit()
    } else {
      for (const item of chunk) {
        const ref = item.ref || db.collection('customers').doc(item.id)
        await ref.update({
          active: false,
          autoDeactivatedAt: serverTs,
          deactivatedReason: `No orders/payments in last ${inactivityDays} days`,
          updatedAt: serverTs,
        })
      }
    }
    deactivatedCount += chunk.length
  }

  if (deactivatedCount > 0 && typeof notifyFn === 'function') {
    await notifyFn(
      `Auto-deactivated ${deactivatedCount} dormant client${deactivatedCount === 1 ? '' : 's'} with no orders/payments in the last ${inactivityDays} days (regular clients and pending dues kept active).`,
      'Inactive Clients Archived',
    ).catch(() => {})
  }

  return { scanned, deactivatedCount, cutoffYmd }
}

module.exports = {
  DEFAULT_INACTIVITY_DAYS,
  toIstYmd,
  computeIstCutoffYmd,
  extractYmdFromField,
  resolveClientActivityDateYmd,
  shouldAutoDeactivateClient,
  runInactiveClientDeactivation,
}
