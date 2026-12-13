import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Trash2, HelpCircle, Pencil } from 'lucide-react'
import { registerConfirmDialogHandler } from '../utils/confirmDialog'

export default function ConfirmDialogHost() {
  const [dialog, setDialog] = useState(null)
  const [inputValue, setInputValue] = useState('')
  const queueRef = useRef([])
  const activeResolverRef = useRef(null)
  const inputRef = useRef(null)

  const openEntry = useCallback((next) => {
    activeResolverRef.current = next.resolve
    setInputValue(next.opts?.defaultValue !== undefined ? String(next.opts.defaultValue) : '')
    setDialog(next.opts)
  }, [])

  useEffect(() => {
    const pumpNext = () => {
      if (activeResolverRef.current || queueRef.current.length === 0) return
      openEntry(queueRef.current.shift())
    }

    return registerConfirmDialogHandler((opts) => {
      return new Promise((resolve) => {
        queueRef.current.push({ opts, resolve })
        pumpNext()
      })
    })
  }, [openEntry])

  const finish = useCallback(
    (result) => {
      const resolve = activeResolverRef.current
      activeResolverRef.current = null
      setDialog(null)
      setInputValue('')
      if (resolve) resolve(result)
      if (queueRef.current.length > 0) {
        openEntry(queueRef.current.shift())
      }
    },
    [openEntry],
  )

  useEffect(() => {
    if (!dialog) return undefined
    const cancelResult = dialog.mode === 'prompt' ? null : false
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        finish(cancelResult)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    if (dialog.mode === 'prompt') {
      requestAnimationFrame(() => inputRef.current?.focus())
    }
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [dialog, finish])

  if (!dialog) return null

  const isPrompt = dialog.mode === 'prompt'
  const cancelResult = isPrompt ? null : false
  const variant = dialog.variant || (isPrompt ? 'info' : 'danger')
  const isDanger = variant === 'danger'
  const isWarning = variant === 'warning'
  const Icon = isPrompt ? Pencil : isDanger ? Trash2 : isWarning ? AlertTriangle : HelpCircle

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-[2000] flex items-end sm:items-center justify-center p-3 sm:p-4 animate-in fade-in duration-150"
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close dialog"
        onClick={() => finish(cancelResult)}
        className="fixed inset-0 bg-black/60 backdrop-blur-xs cursor-default"
      />
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        onSubmit={(e) => {
          e.preventDefault()
          finish(isPrompt ? inputValue : true)
        }}
        className="relative z-10 w-full max-w-sm bg-white rounded-2xl shadow-2xl border border-gray-100 overflow-hidden animate-in slide-in-from-bottom-4 sm:zoom-in-95 duration-150"
      >
        <div className="p-5 space-y-3">
          <div className="flex items-start gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                isDanger
                  ? 'bg-red-50 text-red-600'
                  : isWarning
                    ? 'bg-amber-50 text-amber-600'
                    : 'bg-blue-50 text-blue-600'
              }`}
            >
              <Icon size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <h3 id="confirm-dialog-title" className="text-sm font-black text-[#131921] leading-snug">
                {dialog.title || (isPrompt ? 'Enter Value' : 'Confirm Action')}
              </h3>
              {dialog.message && (
                <p className="mt-1.5 text-xs text-gray-600 leading-relaxed whitespace-pre-line">
                  {dialog.message}
                </p>
              )}
            </div>
          </div>

          {isPrompt && (
            <input
              ref={inputRef}
              type={dialog.inputType || 'text'}
              step={dialog.inputType === 'number' ? 'any' : undefined}
              value={inputValue}
              placeholder={dialog.placeholder || ''}
              onChange={(e) => setInputValue(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm font-bold text-[#131921] bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-400 focus:border-amber-400"
            />
          )}
        </div>

        <div className="px-5 py-3.5 bg-gray-50 border-t border-gray-100 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={() => finish(cancelResult)}
            className="px-4 py-2 rounded-xl text-xs font-bold text-gray-700 bg-white border border-gray-200 hover:bg-gray-100 transition-colors cursor-pointer"
          >
            {dialog.cancelText || 'Cancel'}
          </button>
          <button
            type="submit"
            className={`px-4 py-2 rounded-xl text-xs font-black text-white shadow-xs transition-colors cursor-pointer ${
              isDanger
                ? 'bg-red-600 hover:bg-red-700'
                : isWarning
                  ? 'bg-amber-600 hover:bg-amber-700'
                  : 'bg-[#131921] hover:bg-gray-800'
            }`}
          >
            {dialog.confirmText || (isPrompt ? 'Save' : 'Confirm')}
          </button>
        </div>
      </form>
    </div>
  )
}
