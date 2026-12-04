import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import PaymentDashboard from '../components/PaymentDashboard'

const { mockGetDocs, mockWhere, mockQuery, mockCollection } = vi.hoisted(() => ({
  mockGetDocs: vi.fn(),
  mockWhere: vi.fn((field, op, val) => ({ kind: 'where', field, op, val })),
  mockQuery: vi.fn((col, ...constraints) => ({ col, constraints })),
  mockCollection: vi.fn((_db, name) => ({ name })),
}))

vi.mock('firebase/firestore', () => ({
  collection: mockCollection,
  query: mockQuery,
  where: mockWhere,
  limit: vi.fn((n) => ({ kind: 'limit', n })),
  startAfter: vi.fn((doc) => ({ kind: 'startAfter', doc })),
  getDocs: mockGetDocs,
}))

vi.mock('../firebase-config', () => ({
  db: { __mockDb: true },
}))

const mockStoreState = {
  clients: [
    { id: 'c1', name: 'Vedant Shah', displayName: 'Vedant Shah - Tirth Anand', mobile: '7878887838' },
    { id: 'c2', name: 'Maruti Caterers', mobile: '9876543210' },
  ],
  hasMoreClients: false,
  searchClientsRemote: vi.fn(() => Promise.resolve([])),
  deletePayment: vi.fn(),
}

vi.mock('../store/clientStore', () => ({
  useClientStore: (selector) => (typeof selector === 'function' ? selector(mockStoreState) : mockStoreState),
}))

vi.mock('../store/analyticsStore', () => ({
  useAnalyticsStore: () => ({
    recentPayments: [
      {
        id: 'p-rec-1',
        clientId: 'c2',
        type: 'payment',
        amount: 25000,
        method: 'cash',
        accountId: 'nilesh',
        date: '2026-12-02',
        narration: 'Payment received',
      },
      {
        id: 'p-rev-1',
        clientId: 'c1',
        type: 'reversal',
        amount: -1300,
        method: 'SYSTEM',
        date: '2026-11-25',
        narration: 'Order Deleted (Reversal): ORD-102',
      },
    ],
    recentLoading: false,
    subscribeToRecentPayments: vi.fn(),
    unsubscribeFromRecentPayments: vi.fn(),
  }),
}))

describe('PaymentDashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders compact transaction cards and formats negative reversals cleanly', () => {
    render(<PaymentDashboard />)
    expect(screen.getByText('Maruti Caterers')).toBeInTheDocument()
    expect(screen.getByText('+₹25,000')).toBeInTheDocument()
    expect(screen.getByText('-₹1,300')).toBeInTheDocument()
    expect(screen.queryByText('+-₹1300')).not.toBeInTheDocument()
  })

  it('filters transactions by selected customer and custom date range via single-field Firestore query', async () => {
    mockGetDocs.mockResolvedValue({
      empty: false,
      docs: [
        {
          id: 'p-ved-1',
          data: () => ({
            clientId: 'c1',
            type: 'invoice',
            amount: 1400,
            method: 'SYSTEM',
            date: '2026-11-26',
            narration: 'Order Delivered: ORD-999',
          }),
        },
        {
          id: 'p-ved-old',
          data: () => ({
            clientId: 'c1',
            type: 'payment',
            amount: 1300,
            method: 'upi',
            date: '2026-09-30',
            narration: 'Old payment',
          }),
        },
      ],
    })

    render(<PaymentDashboard />)

    const searchInput = screen.getByLabelText(/Search transactions by customer/i)
    fireEvent.change(searchInput, { target: { value: 'Vedant' } })

    const suggestionBtn = await screen.findByRole('button', { name: /Vedant Shah - Tirth Anand/i })
    fireEvent.click(suggestionBtn)

    await waitFor(() => {
      expect(mockWhere).toHaveBeenCalledWith('clientId', '==', 'c1')
    })

    fireEvent.click(screen.getByRole('button', { name: /^Custom$/i }))
    fireEvent.change(screen.getByLabelText(/From date/i), { target: { value: '2026-11-01' } })
    fireEvent.change(screen.getByLabelText(/To date/i), { target: { value: '2026-11-30' } })

    await waitFor(() => {
      expect(screen.getByText('+₹1,400')).toBeInTheDocument()
      expect(screen.queryByText('+₹1,300')).not.toBeInTheDocument()
    })
  })

  it('triggers searchClientsRemote when hasMoreClients is true and user searches by customer', async () => {
    mockGetDocs.mockResolvedValue({ empty: true, docs: [] })
    mockStoreState.hasMoreClients = true
    mockStoreState.searchClientsRemote.mockClear()

    render(<PaymentDashboard />)
    const searchInput = screen.getByLabelText(/Search transactions by customer/i)
    fireEvent.change(searchInput, { target: { value: 'Zebra' } })

    await waitFor(() => {
      expect(mockStoreState.searchClientsRemote).toHaveBeenCalledWith('Zebra')
    })

    mockStoreState.hasMoreClients = false
  })
})
