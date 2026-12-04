/**
 * Backend 10,000+ Client Indexing & Compressed Shard Helper
 *
 * Maintains `mobiles[]` and `searchTokens[]` fields on Firestore `customers` documents
 * plus compressed sharded directory docs (`system_shards/customers_meta`, `customers_0..N`)
 * so Cloud Functions can search 10,000+ clients in < 2ms RAM with minimal Firestore reads.
 */

const SHARD_COLLECTION = 'system_shards'
const SHARD_META_DOC = 'customers_meta'
const SHARD_PREFIX = 'customers_'
const SHARD_CHUNK_SIZE = 2000
const MAX_DIRECTORY_CLIENTS = 15000

function normalizeAsciiDigits(str = '') {
  return String(str || '').replace(/[૦-૯०-९]/g, (ch) => {
    const gIdx = '૦૧૨૩૪૫૬૭૮૯'.indexOf(ch)
    if (gIdx !== -1) return String(gIdx)
    const dIdx = '०१२३४५६७८९'.indexOf(ch)
    return dIdx !== -1 ? String(dIdx) : ch
  })
}

function buildCustomerMobilesArray({ mobile = '', phone = '', alternateMobile = '' } = {}) {
  const out = []
  for (const val of [mobile, phone, alternateMobile]) {
    const clean = normalizeAsciiDigits(String(val || '')).replace(/\D/g, '').slice(-10)
    if (clean.length === 10 && !out.includes(clean)) {
      out.push(clean)
    }
  }
  return out
}

function buildClientSearchIndexFields({
  name = '',
  displayName = '',
  contactPerson = '',
  mobile = '',
  phone = '',
  alternateMobile = '',
} = {}) {
  const mobiles = buildCustomerMobilesArray({ mobile, phone, alternateMobile })
  const textPool = [name, displayName, contactPerson]
    .map((v) => String(v || '').toLowerCase())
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

function formatCompactDirectoryTuple(id, data = {}) {
  const name = String(data.name || '').trim()
  const displayName = String(data.displayName || name).trim()
  const contactPerson = String(data.contactPerson || '').trim()
  const mobiles = buildCustomerMobilesArray(data)

  const baseName = displayName || name
  const extras = []
  if (name && name.toLowerCase() !== baseName.toLowerCase() && !baseName.toLowerCase().includes(name.toLowerCase())) {
    extras.push(name)
  }
  if (contactPerson && !baseName.toLowerCase().includes(contactPerson.toLowerCase()) && !name.toLowerCase().includes(contactPerson.toLowerCase())) {
    extras.push(`contact: ${contactPerson}`)
  }
  for (const mob of mobiles) {
    extras.push(mob)
  }

  return {
    id,
    n: name,
    d: displayName,
    c: contactPerson,
    m: mobiles,
    r: Number(data.rate) || 0,
    o: Number(data.outstanding ?? data.balance ?? 0),
    reg: Boolean(data.isRegular),
    a: data.active !== false,
    formatted: baseName ? (extras.length > 0 ? `${baseName} [${extras.join(' | ')}]` : baseName) : '',
  }
}

function sameStringArray(a = [], b = []) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function tupleMatchesEntry(tuple, queryLower, queryTokens, queryDigits) {
  if (!tuple || tuple.a === false) return 0
  let score = 0
  const nameL = String(tuple.n || '').toLowerCase()
  const dispL = String(tuple.d || '').toLowerCase()
  const contactL = String(tuple.c || '').toLowerCase()
  const mobiles = Array.isArray(tuple.m) ? tuple.m : []

  if (queryDigits && queryDigits.length >= 4) {
    if (mobiles.some((m) => m === queryDigits || m.endsWith(queryDigits))) score += 100
  }
  if (queryLower) {
    if (nameL === queryLower || dispL === queryLower) score += 90
    else if (dispL.includes(queryLower) || nameL.includes(queryLower)) score += 60
    else if (contactL && contactL.includes(queryLower)) score += 45
  }
  const combined = `${nameL} ${dispL} ${contactL}`
  let tokenHits = 0
  for (const tok of queryTokens) {
    if (tok && combined.includes(tok)) tokenHits += 1
  }
  if (queryTokens.length > 0 && tokenHits === queryTokens.length) score += 50
  else if (tokenHits > 0) score += tokenHits * 12
  return score
}

/**
 * Searches an in-memory 10,000+ compact customer directory in < 2ms without Firestore reads.
 */
function searchCompactDirectory(directory = [], rawQuery = '', limit = 15) {
  if (!Array.isArray(directory) || directory.length === 0) return []
  const qStr = normalizeAsciiDigits(String(rawQuery || '').trim())
  const qLower = qStr.toLowerCase()
  const qTokens = qLower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2)
  const qDigits = qStr.replace(/\D/g, '').slice(-10)

  if (!qStr) {
    return directory.filter((t) => t && t.a !== false).slice(0, limit)
  }

  const scored = []
  for (const tuple of directory) {
    const score = tupleMatchesEntry(tuple, qLower, qTokens, qDigits)
    if (score > 0) {
      scored.push({ tuple, score })
    }
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.tuple)
}

/**
 * Writes compact directory shards into `system_shards/customers_0..N` in Firestore
 * so cold starts read only a handful of shard docs instead of 10,000 customer docs.
 */
async function writeCustomerDirectoryShards(db, directory = []) {
  if (!db || typeof db.collection !== 'function' || !Array.isArray(directory)) return
  const shardCount = Math.max(1, Math.ceil(directory.length / SHARD_CHUNK_SIZE))
  const batch = typeof db.batch === 'function' ? db.batch() : null
  const writes = []

  const metaRef = db.collection(SHARD_COLLECTION).doc(SHARD_META_DOC)
  const metaPayload = {
    totalCount: directory.length,
    shardCount,
    updatedAtMs: Date.now(),
  }

  if (batch) {
    batch.set(metaRef, metaPayload)
    for (let i = 0; i < shardCount; i++) {
      const slice = directory.slice(i * SHARD_CHUNK_SIZE, (i + 1) * SHARD_CHUNK_SIZE)
      const ref = db.collection(SHARD_COLLECTION).doc(`${SHARD_PREFIX}${i}`)
      batch.set(ref, { items: slice })
    }
    await batch.commit()
    return
  }

  writes.push(metaRef.set(metaPayload))
  for (let i = 0; i < shardCount; i++) {
    const slice = directory.slice(i * SHARD_CHUNK_SIZE, (i + 1) * SHARD_CHUNK_SIZE)
    writes.push(db.collection(SHARD_COLLECTION).doc(`${SHARD_PREFIX}${i}`).set({ items: slice }))
  }
  await Promise.all(writes)
}

/**
 * Loads active customer directory up to 15,000 entries:
 * 1) Fast path: reads compact `system_shards/customers_meta` + shards (1-6 reads total)
 * 2) Fallback: paginates `customers` collection in 1000-doc pages and writes shards for future cold starts.
 */
async function loadFullCustomerDirectory(db, adminModule = null) {
  if (!db || typeof db.collection !== 'function') return []

  try {
    const metaSnap = await db.collection(SHARD_COLLECTION).doc(SHARD_META_DOC).get()
    if (metaSnap?.exists) {
      const meta = metaSnap.data() || {}
      const shardCount = Math.max(0, Number(meta.shardCount) || 0)
      if (shardCount > 0) {
        const shardPromises = []
        for (let i = 0; i < shardCount; i++) {
          shardPromises.push(db.collection(SHARD_COLLECTION).doc(`${SHARD_PREFIX}${i}`).get())
        }
        const shardSnaps = await Promise.all(shardPromises)
        const combined = []
        for (const s of shardSnaps) {
          if (s?.exists && Array.isArray(s.data()?.items)) {
            combined.push(...s.data().items)
          }
        }
        if (combined.length > 0) {
          return combined.slice(0, MAX_DIRECTORY_CLIENTS)
        }
      }
    }
  } catch {
    // Fallback cleanly to paginated customers collection
  }

  const directory = []
  let lastDoc = null
  const pageSize = 1000
  const docIdField = adminModule?.firestore?.FieldPath?.documentId
    ? adminModule.firestore.FieldPath.documentId()
    : '__name__'

  while (directory.length < MAX_DIRECTORY_CLIENTS) {
    let q = db.collection('customers').orderBy(docIdField).limit(pageSize)
    if (lastDoc) q = q.startAfter(lastDoc)
    const snap = await q.get()
    if (!snap || snap.empty) break
    snap.docs.forEach((d) => {
      const data = d.data() || {}
      if (data.active === false) return
      const tuple = formatCompactDirectoryTuple(d.id, data)
      if (tuple.formatted) directory.push(tuple)
    })
    lastDoc = snap.docs[snap.docs.length - 1]
    if (snap.docs.length < pageSize) break
  }

  if (directory.length > 0) {
    // Persist compressed shards best-effort for next cold start
    writeCustomerDirectoryShards(db, directory).catch(() => {})
  }
  return directory
}

/**
 * Updates a single customer entry inside Shard 0/N cleanly on `customers` write.
 */
async function upsertCustomerInShard(db, customerId, afterData) {
  if (!db || !customerId) return
  try {
    const metaRef = db.collection(SHARD_COLLECTION).doc(SHARD_META_DOC)
    const metaSnap = await metaRef.get()
    if (!metaSnap?.exists) return
    const meta = metaSnap.data() || {}
    const shardCount = Math.max(1, Number(meta.shardCount) || 1)
    const tuple = afterData && afterData.active !== false
      ? formatCompactDirectoryTuple(customerId, afterData)
      : null

    let updated = false
    for (let i = 0; i < shardCount; i++) {
      const shardRef = db.collection(SHARD_COLLECTION).doc(`${SHARD_PREFIX}${i}`)
      const shardSnap = await shardRef.get()
      if (!shardSnap?.exists) continue
      const items = Array.isArray(shardSnap.data()?.items) ? shardSnap.data().items : []
      const idx = items.findIndex((it) => it && it.id === customerId)
      if (idx !== -1) {
        if (tuple && tuple.formatted) {
          items[idx] = tuple
        } else {
          items.splice(idx, 1)
        }
        await shardRef.set({ items })
        updated = true
        break
      }
    }

    if (!updated && tuple && tuple.formatted) {
      const targetIdx = Math.max(0, shardCount - 1)
      const targetRef = db.collection(SHARD_COLLECTION).doc(`${SHARD_PREFIX}${targetIdx}`)
      const targetSnap = await targetRef.get()
      const items = targetSnap?.exists && Array.isArray(targetSnap.data()?.items)
        ? targetSnap.data().items
        : []
      items.push(tuple)
      await targetRef.set({ items })
      await metaRef.set(
        {
          totalCount: Math.max(1, Number(meta.totalCount || 0) + 1),
          updatedAtMs: Date.now(),
        },
        { merge: true },
      )
    }
  } catch {
    // Non-blocking shard refresh
  }
}

module.exports = {
  SHARD_COLLECTION,
  SHARD_META_DOC,
  buildCustomerMobilesArray,
  buildClientSearchIndexFields,
  formatCompactDirectoryTuple,
  sameStringArray,
  searchCompactDirectory,
  writeCustomerDirectoryShards,
  loadFullCustomerDirectory,
  upsertCustomerInShard,
}
