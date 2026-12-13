import { useState, useEffect, useCallback } from 'react'

/**
 * Reads and validates a persisted JSON value from window.localStorage.
 * Falls back cleanly to defaultValue when unavailable or invalid.
 */
export function readPersistedState(storageKey, defaultValue, validate) {
  if (typeof window === 'undefined' || !storageKey) {
    return typeof defaultValue === 'function' ? defaultValue() : defaultValue
  }
  const fallback = typeof defaultValue === 'function' ? defaultValue() : defaultValue
  try {
    const raw = window.localStorage?.getItem(storageKey)
    if (raw === null || raw === undefined) return fallback
    const parsed = JSON.parse(raw)
    if (typeof validate === 'function' && !validate(parsed)) {
      return fallback
    }
    return parsed
  } catch {
    return fallback
  }
}

/**
 * Drop-in replacement for React.useState that persists the selection in
 * localStorage indefinitely across tab switches, reloads, and days.
 */
export function usePersistedState(storageKey, defaultValue, validate) {
  const [value, setValue] = useState(() => readPersistedState(storageKey, defaultValue, validate))

  useEffect(() => {
    if (typeof window === 'undefined' || !storageKey) return
    try {
      window.localStorage?.setItem(storageKey, JSON.stringify(value))
    } catch {
      // Ignore storage quota or private-browsing errors
    }
  }, [storageKey, value])

  const reset = useCallback(() => {
    const next = typeof defaultValue === 'function' ? defaultValue() : defaultValue
    setValue(next)
  }, [defaultValue])

  return [value, setValue, reset]
}
