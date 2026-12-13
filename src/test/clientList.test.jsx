import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ClientList from '../components/ClientList'

const mockUpdateClient = vi.fn().mockResolvedValue(undefined)
let mockState = {}

vi.mock('../store/clientStore', () => ({
  useClientStore: (selector) => (selector ? selector(mockState) : mockState),
}))

describe('ClientList', () => {
  beforeEach(() => {
    mockUpdateClient.mockClear()
    mockState = {
      clients: [
        {
          id: 'c1',
          shortId: 'CLT-KL3MYM',
          name: 'Aashish Dashich',
          mobile: '9998887771',
          rate: 125,
          outstanding: 0,
          active: true,
          createdAt: new Date().toISOString(),
        },
        {
          id: 'c2',
          shortId: 'CLT-R63RK7',
          name: 'Afzal Mansuri',
          displayName: 'Jieva Beverages (Afzal Mansuri)',
          mobile: '9998887772',
          rate: 125,
          outstanding: 3750,
          active: true,
          createdAt: new Date().toISOString(),
        },
        {
          id: 'c3',
          shortId: 'CLT-DISTINCT',
          name: 'Rameshbhai',
          displayName: 'Maruti Caterers',
          mobile: '9998887773',
          rate: 130,
          outstanding: 0,
          active: true,
          createdAt: new Date(Date.now() - 45 * 86400000).toISOString(),
        },
        {
          id: 'c4',
          name: 'Archived Party',
          mobile: '9998887774',
          rate: 130,
          outstanding: 0,
          active: false,
        },
      ],
      orders: [],
      payments: [],
      updateClient: mockUpdateClient,
    }
  })

  it('hides ID lines, omits redundant parenthetical name, and defaults to Active filter', () => {
    render(
      <ClientList
        onSelect={vi.fn()}
        onEdit={vi.fn()}
        onOrder={vi.fn()}
        onPay={vi.fn()}
        onLedger={vi.fn()}
      />,
    )

    expect(screen.queryByText(/ID:/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/CLT-KL3MYM/i)).not.toBeInTheDocument()
    expect(screen.getByText('Jieva Beverages (Afzal Mansuri)')).toBeInTheDocument()
    expect(screen.queryByText('(Afzal Mansuri)')).not.toBeInTheDocument()
    expect(screen.getByText('Maruti Caterers')).toBeInTheDocument()
    expect(screen.getByText('(Rameshbhai)')).toBeInTheDocument()
    expect(screen.queryByText('Archived Party')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Inactive \(1\)/i }))
    expect(screen.getByText('Archived Party')).toBeInTheDocument()
  })

  it('supports 1-tap deactivate toggle and 30d dormant batch rule confirmation', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(
      <ClientList
        onSelect={vi.fn()}
        onEdit={vi.fn()}
        onOrder={vi.fn()}
        onPay={vi.fn()}
        onLedger={vi.fn()}
      />,
    )

    const cleanBtn = screen.getByRole('button', { name: /30d Clean \(1\)/i })
    fireEvent.click(cleanBtn)

    await waitFor(() => {
      expect(mockUpdateClient).toHaveBeenCalledWith(
        'c3',
        expect.objectContaining({
          active: false,
          deactivatedReason: 'No orders/payments in last 30 days',
        }),
      )
    })

    // Tapping small deactivate icon on zero-due active client toggles directly
    const deactivateBtns = screen.getAllByRole('button', { name: 'Deactivate client' })
    fireEvent.click(deactivateBtns[0])
    await waitFor(() => {
      expect(mockUpdateClient).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ active: false }),
      )
    })
    confirmSpy.mockRestore()
  })
})
