import toast from 'react-hot-toast'

/**
 * Escapes characters with special meaning in PDF literal strings.
 */
export const escapePdfText = (text) =>
  String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')

/**
 * Sanitizes strings for PDF Type1 Helvetica (ASCII only, Rs. replacement).
 * Truncates visible characters BEFORE escaping backslashes/parentheses so a slice
 * never leaves a trailing backslash that corrupts the PDF string literal.
 */
export const san = (t, maxLen = 60) => {
  const cleaned = String(t ?? '')
    .replace(/₹/g, 'Rs.')
    .replace(/[^\x20-\x7E]/g, '')
    .slice(0, maxLen)
  return escapePdfText(cleaned)
}

/**
 * Formats numbers into Indian numbering string.
 */
export const fmt = (n) => Number(n || 0).toLocaleString('en-IN')

/**
 * Resolves a Firestore Timestamp, plain seconds object, Date, or date string into a valid JS Date, or null.
 */
export const resolveTimestamp = (ts) => {
  if (ts === null || ts === undefined || ts === '') return null
  if (typeof ts.toDate === 'function') {
    const d = ts.toDate()
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null
  }
  const secs = ts.seconds ?? ts._seconds
  if (typeof secs === 'number' && !Number.isNaN(secs)) {
    const d = new Date(secs * 1000)
    return !Number.isNaN(d.getTime()) ? d : null
  }
  if (ts instanceof Date) {
    return !Number.isNaN(ts.getTime()) ? ts : null
  }
  if (typeof ts === 'number') {
    const d = new Date(ts)
    return !Number.isNaN(d.getTime()) ? d : null
  }
  if (typeof ts === 'string') {
    const trimmed = ts.trim()
    if (!trimmed) return null
    // Pure YYYY-MM-DD -> local midnight so date-range bounds align cleanly
    const isoDate = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (isoDate) {
      const d = new Date(Number(isoDate[1]), Number(isoDate[2]) - 1, Number(isoDate[3]), 0, 0, 0, 0)
      return !Number.isNaN(d.getTime()) ? d : null
    }
    // Indian DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY (with optional time)
    const dmy = trimmed.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[\sT]+(.+))?$/)
    if (dmy) {
      const day = Number(dmy[1])
      const month = Number(dmy[2]) - 1
      const year = Number(dmy[3])
      if (dmy[4]) {
        const withTime = new Date(`${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')} ${dmy[4]}`)
        if (!Number.isNaN(withTime.getTime())) return withTime
      }
      const d = new Date(year, month, day, 0, 0, 0, 0)
      return !Number.isNaN(d.getTime()) ? d : null
    }
    const d = new Date(trimmed)
    return !Number.isNaN(d.getTime()) ? d : null
  }
  return null
}

/**
 * Detects mobile browser or native Capacitor environment.
 */
export const isMobileOrNative =
  Boolean(window?.Capacitor?.isNativePlatform?.()) ||
  /Android|iPhone|iPad/i.test(navigator.userAgent)

/**
 * Converts a raw PDF string into a File/Blob compatible with modern & legacy mobile WebViews.
 */
export const createPdfFile = (pdfText, filename) => {
  const bytes = new TextEncoder().encode(pdfText)
  const blob = new Blob([bytes], { type: 'application/pdf' })
  try {
    return new File([blob], filename, { type: 'application/pdf' })
  } catch {
    blob.name = filename
    return blob
  }
}

/**
 * Shares PDF via native mobile share sheet (WhatsApp, Drive, etc.) or falls back to direct download.
 */
export const shareOrDownloadPdf = async (file, shareTitle = '', shareText = '') => {
  try {
    const canShareWithFile = Boolean(
      navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] })),
    )
    if (canShareWithFile) {
      await navigator.share({ title: shareTitle, text: shareText, files: [file] })
      toast.success('PDF ready — select WhatsApp or any app to share.')
      return
    }
  } catch (err) {
    if (err?.name === 'AbortError') return
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file?.name || 'document.pdf'
  a.target = '_blank'
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => {
    if (!document.hidden) {
      window.open(url, '_blank', 'noopener')
    }
  }, 150)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  toast.success('PDF generated.')
}

/**
 * Formats a YYYY-MM string to readable month label (e.g. '2026-09' -> 'September 2026')
 */
export function formatSalaryMonth(monthStr) {
  if (!monthStr) return ''
  const parts = String(monthStr).split('-')
  if (parts.length < 2) return String(monthStr)
  const year = parseInt(parts[0], 10)
  const monthIdx = parseInt(parts[1], 10) - 1
  const date = new Date(year, monthIdx, 1)
  return date.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
}
