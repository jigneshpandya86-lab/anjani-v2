import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import ConfirmDialogHost from '../components/ConfirmDialogHost'
import { showConfirmDialog, showPromptDialog } from '../utils/confirmDialog'

describe('ConfirmDialogHost, showConfirmDialog & showPromptDialog', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('falls back to window.confirm and window.prompt when ConfirmDialogHost is not mounted', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValueOnce('250').mockReturnValueOnce(null)

    const res1 = await showConfirmDialog({ title: 'Delete Order?', message: 'Cannot be undone.' })
    const res2 = await showConfirmDialog('Proceed?')
    const p1 = await showPromptDialog({ title: 'Edit Rate', message: 'New rate:', defaultValue: '130' })
    const p2 = await showPromptDialog('Search term?')

    expect(res1).toBe(false)
    expect(res2).toBe(true)
    expect(confirmSpy).toHaveBeenNthCalledWith(1, 'Delete Order?\n\nCannot be undone.')
    expect(confirmSpy).toHaveBeenNthCalledWith(2, 'Proceed?')
    expect(p1).toBe('250')
    expect(p2).toBeNull()
    expect(promptSpy).toHaveBeenNthCalledWith(1, 'Edit Rate\n\nNew rate:', '130')
    expect(promptSpy).toHaveBeenNthCalledWith(2, 'Search term?', '')
  })

  it('renders styled confirmation dialog and resolves true/false on button click', async () => {
    render(<ConfirmDialogHost />)

    let promise1
    await act(async () => {
      promise1 = showConfirmDialog({
        title: 'Delete Order?',
        message: 'Delete order ORD-123? This cannot be undone.',
        confirmText: 'Delete Order',
        cancelText: 'Keep',
        variant: 'danger',
      })
    })

    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByText('Delete Order?')).toBeInTheDocument()
    expect(screen.getByText('Delete order ORD-123? This cannot be undone.')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete Order' }))
    })
    await expect(promise1).resolves.toBe(true)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    let promise2
    await act(async () => {
      promise2 = showConfirmDialog({
        title: 'Warning',
        message: 'Check amount',
        confirmText: 'Continue',
        cancelText: 'Go Back',
        variant: 'warning',
      })
    })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Go Back' }))
    })
    await expect(promise2).resolves.toBe(false)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('dismisses on Escape key and handles queued sequential dialogs', async () => {
    render(<ConfirmDialogHost />)

    let firstPromise
    let secondPromise
    await act(async () => {
      firstPromise = showConfirmDialog({
        title: 'First Confirm',
        message: 'First question',
        confirmText: 'Yes 1',
      })
      secondPromise = showConfirmDialog({
        title: 'Second Confirm',
        message: 'Second question',
        confirmText: 'Yes 2',
      })
    })

    expect(screen.getByText('First Confirm')).toBeInTheDocument()
    expect(screen.queryByText('Second Confirm')).not.toBeInTheDocument()

    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' })
    })
    await expect(firstPromise).resolves.toBe(false)

    // Queued second dialog should now appear immediately
    expect(screen.getByText('Second Confirm')).toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Yes 2' }))
    })
    await expect(secondPromise).resolves.toBe(true)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('renders styled prompt modal and returns input value or null on cancel/Escape', async () => {
    render(<ConfirmDialogHost />)

    let promptPromise
    await act(async () => {
      promptPromise = showPromptDialog({
        title: 'Adjust Balance',
        message: 'Enter reconciled amount:',
        defaultValue: '500',
        inputType: 'number',
        confirmText: 'Update Balance',
      })
    })

    const input = screen.getByDisplayValue('500')
    expect(input).toBeInTheDocument()

    await act(async () => {
      fireEvent.change(input, { target: { value: '750' } })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update Balance' }))
    })
    await expect(promptPromise).resolves.toBe('750')

    let cancelledPrompt
    await act(async () => {
      cancelledPrompt = showPromptDialog({
        title: 'Find Order',
        message: 'Order ID:',
      })
    })
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' })
    })
    await expect(cancelledPrompt).resolves.toBeNull()
  })
})
