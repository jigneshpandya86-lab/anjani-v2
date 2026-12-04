import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import ClientList from '../components/ClientList'

vi.mock('../store/clientStore', () => ({
  useClientStore: (selector) => {
    const state = {
      clients: [
        {
          id: 'c1',
          shortId: 'CLT-KL3MYM',
          name: 'Aashish Dashich',
          mobile: '9998887771',
          rate: 125,
          outstanding: 0,
          active: true,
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
        },
      ],
      updateClient: vi.fn(),
    }
    return selector ? selector(state) : state
  },
}))

describe('ClientList', () => {
  it('hides ID lines and omits redundant parenthetical name already present in displayName', () => {
    render(
      <ClientList
        onSelect={vi.fn()}
        onEdit={vi.fn()}
        onCreateOrder={vi.fn()}
        onReceivePayment={vi.fn()}
        onGenerateStatement={vi.fn()}
      />,
    )

    expect(screen.queryByText(/ID:/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/CLT-KL3MYM/i)).not.toBeInTheDocument()
    expect(screen.getByText('Jieva Beverages (Afzal Mansuri)')).toBeInTheDocument()
    expect(screen.queryByText('(Afzal Mansuri)')).not.toBeInTheDocument()
    expect(screen.getByText('Maruti Caterers')).toBeInTheDocument()
    expect(screen.getByText('(Rameshbhai)')).toBeInTheDocument()
  })
})
