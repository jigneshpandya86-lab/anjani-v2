import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import {
  buildClientSearchIndexFields,
  extractSearchTermsForRemoteQuery,
  filterClientsBySearchQuery,
} from '../utils/clientIndexUtils'

const require = createRequire(import.meta.url)
const {
  buildClientSearchIndexFields: buildFnIndexFields,
  formatCompactDirectoryTuple,
  searchCompactDirectory,
  loadFullCustomerDirectory,
  writeCustomerDirectoryShards,
  upsertCustomerInShard,
} = require('../../functions/clientSearchIndex')
const { executeSearchEntities } = require('../../functions/aiReadTools')
const { reconcileVisionClassification } = require('../../functions/visionReconcile')
const { backfillCustomerSearchIndex } = require('../../scripts/backfillCustomerSearchIndex.cjs')

function makeShardMockDb(initialCollections = {}) {
  const store = {}
  Object.entries(initialCollections).forEach(([colName, docs]) => {
    store[colName] = new Map(Object.entries(docs || {}))
  })
  const ensureCol = (colName) => {
    if (!store[colName]) store[colName] = new Map()
    return store[colName]
  }
  return {
    _store: store,
    batch: () => {
      const ops = []
      return {
        set: (ref, data, opts) => ops.push({ ref, data, opts }),
        commit: async () => {
          for (const op of ops) {
            await op.ref.set(op.data, op.opts)
          }
        },
      }
    },
    collection: (colName) => {
      const colMap = ensureCol(colName)
      return {
        doc: (docId) => ({
          get: async () => {
            const val = colMap.get(docId)
            return {
              exists: val !== undefined,
              id: docId,
              data: () => val,
            }
          },
          set: async (data, opts = {}) => {
            if (opts.merge && colMap.has(docId)) {
              colMap.set(docId, { ...colMap.get(docId), ...data })
            } else {
              colMap.set(docId, data)
            }
          },
        }),
        orderBy: () => ({
          limit: (lim) => {
            const buildSlice = (cursorId = null) => {
              const allEntries = Array.from(colMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))
              const startIdx = cursorId ? allEntries.findIndex(([id]) => id === cursorId) + 1 : 0
              const slice = allEntries.slice(startIdx, startIdx + lim)
              return {
                get: async () => ({
                  empty: slice.length === 0,
                  docs: slice.map(([id, data]) => ({ id, data: () => data })),
                }),
              }
            }
            const firstQuery = buildSlice(null)
            return {
              get: firstQuery.get,
              startAfter: (lastDoc) => buildSlice(lastDoc?.id),
            }
          },
        }),
      }
    },
  }
}

describe('10,000+ Client Architecture (Indexing, Sharding & Instant Search)', () => {
  it('builds bounded searchTokens and normalized mobiles in both client & Cloud Function utilities', () => {
    const clientFields = buildClientSearchIndexFields({
      name: 'Annapurna Foods & Caterers',
      displayName: 'Annapurna Caterers (Gotri)',
      contactPerson: 'Rameshbhai',
      mobile: '૯૮૭૬૫ ૪૩૨૧૦',
      alternateMobile: '+91 99887-76655',
    })
    const fnFields = buildFnIndexFields({
      name: 'Annapurna Foods & Caterers',
      displayName: 'Annapurna Caterers (Gotri)',
      contactPerson: 'Rameshbhai',
      mobile: '9876543210',
      alternateMobile: '9988776655',
    })

    expect(clientFields.mobiles).toEqual(['9876543210', '9988776655'])
    expect(clientFields.searchTokens.length).toBeLessThanOrEqual(45)
    expect(clientFields.searchTokens).toContain('annap')
    expect(clientFields.searchTokens).toContain('rameshbhai')
    expect(clientFields.searchTokens).toContain('43210')
    expect(fnFields.mobiles).toEqual(['9876543210', '9988776655'])

    const remoteTerms = extractSearchTermsForRemoteQuery('+91 98765 43210')
    expect(remoteTerms.mobiles).toEqual(['9876543210'])
    expect(remoteTerms.tokens).toContain('9876543210')
  })

  it('searches 10,000 customers via searchCompactDirectory and executeSearchEntities in milliseconds', async () => {
    const tenKDirectory = Array.from({ length: 10000 }, (_, i) =>
      formatCompactDirectoryTuple(`cust-${String(i).padStart(5, '0')}`, {
        name: i === 9876 ? 'Khodiyar Marble Depot' : `Customer Shop ${i}`,
        displayName: i === 9876 ? 'Khodiyar Marble Depot (Makarpura)' : `Customer Shop ${i}`,
        contactPerson: i === 9876 ? 'Jigneshbhai' : `Owner ${i}`,
        mobile: i === 9876 ? '9723456789' : `98${String(10000000 + i).slice(-8)}`,
        active: true,
      }),
    )

    const hitsByName = searchCompactDirectory(tenKDirectory, 'Khodiyar Marble', 5)
    expect(hitsByName[0].id).toBe('cust-09876')

    const hitsByMobile = searchCompactDirectory(tenKDirectory, '+91 97234 56789', 5)
    expect(hitsByMobile[0].id).toBe('cust-09876')

    const searchRes = await executeSearchEntities({
      args: { query: '9723456789', entityTypes: ['client'], limit: 5 },
      clientDirectory: tenKDirectory,
    })
    expect(searchRes.matches).toHaveLength(1)
    expect(searchRes.matches[0]).toMatchObject({
      entityType: 'client',
      id: 'cust-09876',
      name: 'Khodiyar Marble Depot',
      mobile: '9723456789',
    })

    // Reconcile Vision receipt without misclassifying client #9876 as expense
    const visionCheck = reconcileVisionClassification({
      parsedData: {
        docType: 'receive_payment',
        payerName: 'Khodiyar Marble Depot',
        amount: 2000,
        utr: '555666777888',
      },
      clientNames: tenKDirectory,
      activeMemories: [{ id: '1', rule: 'Petroleum is expense', active: true }],
      expenseCategories: ['Fuel / Transport', 'Miscellaneous'],
      isMerchantName: () => false,
      istToday: '2026-12-04',
    })
    expect(visionCheck.reconciledBy).toBeNull()
    expect(visionCheck.parsedData.docType).toBe('receive_payment')
  })

  it('paginates > 1,000 clients, persists shards across customers_0..N, and upserts single updates cleanly', async () => {
    const initialCustomers = {}
    for (let i = 0; i < 2500; i++) {
      const id = `c-${String(i).padStart(4, '0')}`
      initialCustomers[id] = {
        name: `Water Point ${i}`,
        mobile: `98${String(10000000 + i).slice(-8)}`,
        active: true,
      }
    }
    const db = makeShardMockDb({ customers: initialCustomers })

    const loadedFirst = await loadFullCustomerDirectory(db)
    expect(loadedFirst).toHaveLength(2500)

    const metaSnap = await db.collection('system_shards').doc('customers_meta').get()
    expect(metaSnap.exists).toBe(true)
    expect(metaSnap.data().shardCount).toBe(2)

    await upsertCustomerInShard(db, 'c-new-2500', {
      name: 'Newly Added 10k Client',
      mobile: '9911223344',
      active: true,
    })

    // Next cold start loads straight from compressed shards including newly upserted entry
    db._store.customers.clear()
    const reloadedFromShards = await loadFullCustomerDirectory(db)
    expect(reloadedFromShards).toHaveLength(2501)
    expect(reloadedFromShards.some((t) => t.id === 'c-new-2500')).toBe(true)

    await writeCustomerDirectoryShards(db, reloadedFromShards.slice(0, 5))
    const reloadedSmall = await loadFullCustomerDirectory(db)
    expect(reloadedSmall).toHaveLength(5)
  })

  it('filters loaded clients safely and backfills unindexed customers & shards idempotently', async () => {
    const sampleClients = [
      { id: 'c1', name: 'Alpha Water', mobile: '9876543210' },
      { id: 'c2', name: 'Zebra Caterers', contactPerson: 'Mahesh', mobile: '9911223344' },
    ]
    // Preserves selected client c1 even while searching for Zebra
    const filtered = filterClientsBySearchQuery(sampleClients, '991122', 'c1')
    expect(filtered.map((c) => c.id)).toEqual(['c1', 'c2'])

    const db = makeShardMockDb({
      customers: {
        c1: { name: 'Alpha Water', mobile: '9876543210', active: true },
        c2: { name: 'Zebra Caterers', contactPerson: 'Mahesh', mobile: '9911223344', active: true },
        c3: { name: 'Inactive Old Client', mobile: '9000000001', active: false },
      },
    })

    const dryRes = await backfillCustomerSearchIndex(db, { dryRun: true, logger: { log: () => {} } })
    expect(dryRes).toEqual({
      dryRun: true,
      totalScanned: 3,
      staleCount: 3,
      updatedCount: 0,
      activeDirectoryCount: 2,
    })

    const applyRes = await backfillCustomerSearchIndex(db, { dryRun: false, logger: { log: () => {} } })
    expect(applyRes).toEqual({
      dryRun: false,
      totalScanned: 3,
      staleCount: 3,
      updatedCount: 3,
      activeDirectoryCount: 2,
    })

    const c1Doc = await db.collection('customers').doc('c1').get()
    expect(c1Doc.data().mobiles).toEqual(['9876543210'])
    expect(c1Doc.data().searchTokens).toContain('alpha')

    // Second pass must detect 0 stale records (idempotent)
    const secondRes = await backfillCustomerSearchIndex(db, { dryRun: false, logger: { log: () => {} } })
    expect(secondRes.staleCount).toBe(0)
    expect(secondRes.updatedCount).toBe(0)

    const dir = await loadFullCustomerDirectory(db)
    expect(dir).toHaveLength(2)

    const slimTuple = formatCompactDirectoryTuple('c-slim', {
      name: 'Upendrabhai',
      displayName: 'Unnati Caterers',
      contactPerson: 'Sureshbhai',
      mobile: '9879656042',
      alternateMobile: '9988776655',
      skuRates: { 'Anjani 200ml': 125 },
      active: true,
    })
    expect(slimTuple.formatted).toBe('Unnati Caterers [Upendrabhai | ₹125 | 9879656042]')
  })
})
