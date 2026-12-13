let activeConfirmHandler = null

export function registerConfirmDialogHandler(handler) {
  activeConfirmHandler = typeof handler === 'function' ? handler : null
  return () => {
    if (activeConfirmHandler === handler) {
      activeConfirmHandler = null
    }
  }
}

/**
 * Displays the styled in-app confirmation modal when mounted,
 * falling back to window.confirm() in isolated component unit tests.
 */
export async function showConfirmDialog(options) {
  const opts = typeof options === 'string' ? { message: options } : options || {}
  if (typeof activeConfirmHandler === 'function') {
    return Boolean(await activeConfirmHandler({ ...opts, mode: 'confirm' }))
  }
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    const text = opts.title && opts.message ? `${opts.title}\n\n${opts.message}` : opts.message || opts.title || ''
    return window.confirm(text)
  }
  return true
}

/**
 * Displays a styled in-app input modal when mounted, returning the entered string or null on cancel,
 * falling back to window.prompt() in isolated component unit tests.
 */
export async function showPromptDialog(options) {
  const opts = typeof options === 'string' ? { message: options } : options || {}
  if (typeof activeConfirmHandler === 'function') {
    const result = await activeConfirmHandler({ ...opts, mode: 'prompt' })
    return result === null || result === undefined ? null : String(result)
  }
  if (typeof window !== 'undefined' && typeof window.prompt === 'function') {
    const text = opts.title && opts.message ? `${opts.title}\n\n${opts.message}` : opts.message || opts.title || ''
    return window.prompt(text, opts.defaultValue !== undefined ? String(opts.defaultValue) : '')
  }
  return null
}
