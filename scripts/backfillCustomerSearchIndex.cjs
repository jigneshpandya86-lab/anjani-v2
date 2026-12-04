/**
 * Backfills `mobiles[]` and `searchTokens[]` on all existing `customers` documents
 * and rebuilds `system_shards/customers_meta` + `customers_0..N` in Firestore.
 *
 * Usage:
 *   node scripts/backfillCustomerSearchIndex.cjs --dry-run
 *   node scripts/backfillCustomerSearchIndex.cjs
 */

const fs = require('fs')
const {
  buildClientSearchIndexFields,
  formatCompactDirectoryTuple,
  sameStringArray,
  writeCustomerDirectoryShards,
} = require('../functions/clientSearchIndex')

const BATCH_WRITE_LIMIT = 400
const DEFAULT_PAGE_SIZE = 500
const MAX_DIRECTORY_CLIENTS = 15000

async function commitUpdatesInBatches(db, updates = []) {
  if (!db || updates.length === 0) return 0
  for (let i = 0; i < updates.length; i += BATCH_WRITE_LIMIT) {
    const chunk = updates.slice(i, i + BATCH_WRITE_LIMIT)
    if (typeof db.batch === 'function') {
      const batch = db.batch()
      for (const item of chunk) {
        const ref = db.collection('customers').doc(item.id)
        batch.set(ref, item.fields, { merge: true })
      }
      await batch.commit()
    } else {
      await Promise.all(
        chunk.map((item) => db.collection('customers').doc(item.id).set(item.fields, { merge: true })),
      )
    }
  }
  return updates.length
}

/**
 * Paginates all `customers`, identifies missing/stale search index fields,
 * and updates Firestore + compressed `system_shards/customers_*`.
 */
async function backfillCustomerSearchIndex(
  db,
  { dryRun = false, pageSize = DEFAULT_PAGE_SIZE, logger = console } = {},
) {
  if (!db || typeof db.collection !== 'function') {
    throw new Error('Valid Firestore database instance is required')
  }

  let lastDoc = null
  let totalScanned = 0
  let staleCount = 0
  let updatedCount = 0
  const directory = []
  const pendingUpdates = []

  while (totalScanned < MAX_DIRECTORY_CLIENTS) {
    let q = db.collection('customers').orderBy('__name__').limit(pageSize)
    if (lastDoc) q = q.startAfter(lastDoc)
    const snap = await q.get()
    if (!snap || snap.empty) break

    for (const doc of snap.docs) {
      totalScanned += 1
      const data = doc.data() || {}
      const idxFields = buildClientSearchIndexFields(data)
      const needsUpdate =
        !sameStringArray(data.mobiles, idxFields.mobiles) ||
        !sameStringArray(data.searchTokens, idxFields.searchTokens)

      if (needsUpdate) {
        staleCount += 1
        pendingUpdates.push({
          id: doc.id,
          fields: {
            mobiles: idxFields.mobiles,
            searchTokens: idxFields.searchTokens,
          },
        })
      }

      if (data.active !== false) {
        const tuple = formatCompactDirectoryTuple(doc.id, {
          ...data,
          mobiles: idxFields.mobiles,
        })
        if (tuple.formatted) directory.push(tuple)
      }
    }

    lastDoc = snap.docs[snap.docs.length - 1]
    if (snap.docs.length < pageSize) break
  }

  if (!dryRun) {
    updatedCount = await commitUpdatesInBatches(db, pendingUpdates)
    await writeCustomerDirectoryShards(db, directory)
  }

  const summary = {
    dryRun: Boolean(dryRun),
    totalScanned,
    staleCount,
    updatedCount,
    activeDirectoryCount: directory.length,
  }

  if (logger && typeof logger.log === 'function') {
    logger.log(
      `[backfillCustomerSearchIndex] scanned=${summary.totalScanned} stale=${summary.staleCount} updated=${summary.updatedCount} activeDirectory=${summary.activeDirectoryCount} dryRun=${summary.dryRun}`,
    )
  }

  return summary
}

function createFirestoreClient() {
  const { Firestore } = require('../functions/node_modules/@google-cloud/firestore')
  const { OAuth2Client } = require('../functions/node_modules/google-auth-library')
  const cfgPath = '/home/jigneshpandya86/.config/configstore/firebase-tools.json'

  if (fs.existsSync(cfgPath)) {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    if (cfg && cfg.tokens) {
      const client = new OAuth2Client()
      client.setCredentials(cfg.tokens)
      return new Firestore({ projectId: 'anjaniappnew', authClient: client })
    }
  }
  return new Firestore({ projectId: 'anjaniappnew' })
}

if (require.main === module) {
  const dryRun = process.argv.includes('--dry-run')
  const db = createFirestoreClient()
  backfillCustomerSearchIndex(db, { dryRun })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Backfill failed:', err)
      process.exit(1)
    })
}

module.exports = {
  backfillCustomerSearchIndex,
}
