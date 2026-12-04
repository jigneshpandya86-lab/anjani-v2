import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act } from '@testing-library/react'
import toast from 'react-hot-toast'
import { AutoDismissToastGuard } from '../App'

let mockToasts = []

vi.mock('react-hot-toast', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    useToasterStore: () => ({ toasts: mockToasts }),
    default: {
      ...actual.default,
      dismiss: vi.fn(),
    },
  }
})

describe('AutoDismissToastGuard', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mockToasts = []
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('auto-dismisses visible success toasts even if paused on mobile/PWA', () => {
    mockToasts = [
      { id: 'toast-1', type: 'success', visible: true, duration: 2500 },
      { id: 'toast-loading', type: 'loading', visible: true, duration: Infinity },
    ]
    render(<AutoDismissToastGuard />)

    expect(toast.dismiss).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(2500)
    })

    expect(toast.dismiss).toHaveBeenCalledWith('toast-1')
    expect(toast.dismiss).not.toHaveBeenCalledWith('toast-loading')
  })
})
