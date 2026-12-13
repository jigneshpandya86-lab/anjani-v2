const DB_NAME = 'anjani_local_cache_v1'
const STORE_NAME = 'kv'

function openDb(idbFactory) {
  return new Promise((resolve, reject) => {
    try {
      const req = idbFactory.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME)
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    } catch (err) {
      reject(err)
    }
  })
}

/**
 * Reads a cached entry from IndexedDB for instant local-first boot hydration.
 */
export async function readIdbCache(
  key,
  idbFactory = typeof indexedDB !== 'undefined' ? indexedDB : null,
) {
  if (!key || !idbFactory) return null
  try {
    const db = await openDb(idbFactory)
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const store = tx.objectStore(STORE_NAME)
      const req = store.get(key)
      req.onsuccess = () => resolve(req.result ?? null)
      req.onerror = () => resolve(null)
    })
  } catch (_err) {
    return null
  }
}

/**
 * Writes a compact snapshot to IndexedDB in the background (non-blocking).
 */
export async function writeIdbCache(
  key,
  value,
  idbFactory = typeof indexedDB !== 'undefined' ? indexedDB : null,
) {
  if (!key || !idbFactory) return false
  try {
    const db = await openDb(idbFactory)
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      store.put(value, key)
      tx.oncomplete = () => resolve(true)
      tx.onerror = () => resolve(false)
    })
  } catch (_err) {
    return false
  }
}
