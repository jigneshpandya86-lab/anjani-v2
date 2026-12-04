import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import StockDashboard from '../components/StockDashboard'

const mockFetchStock = vi.fn(() => () => {})
const mockFetchStockRange = vi.fn()
const mockFetchStockTotal = vi.fn(() => () => {})
const mockDeleteStockEntry = vi.fn()
const mockRecalculateStockTotal = vi.fn()

// Build > 55 entries spanning September through November to verify historical rendering
const mockEntries = [
  { id: 'in-nov', sku: 'Anjani 200ml', qty: 200, type: 'addition', narration: 'Nov Plant Inward', date: '2026-11-25' },
  { id: 'out-nov', sku: 'Anjani 200ml', qty: -20, type: 'dispatch', narration: 'Nov Dispatch Order', date: '2026-11-24' },
  ...Array.from({ length: 55 }, (_, i) => ({
    id: `mid-${i}`,
    sku: 'Anjani 200ml',
    qty: -5,
    type: 'dispatch',
    narration: `Intermediate Order ${i + 1}`,
    date: '2026-11-05',
  })),
  { id: 'in-sep', sku: 'Anjani 200ml', qty: 400, type: 'addition', narration: 'September Factory Inward', date: '2026-09-15' },
]

vi.mock('../store/clientStore', () => ({
  useClientStore: () => ({
    stockEntries: mockEntries,
    stockTotal: 1000,
    stockSummary: { 'Anjani 200ml': 1000 },
    deleteStockEntry: mockDeleteStockEntry,
    fetchStock: mockFetchStock,
    fetchStockRange: mockFetchStockRange,
    fetchStockTotal: mockFetchStockTotal,
    recalculateStockTotal: mockRecalculateStockTotal,
    loading: false,
    loadingMoreStock: false,
  }),
}))

describe('StockDashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('displays entries beyond 50 items back to September and triggers fetchStockRange', () => {
    const { container } = render(<StockDashboard onOpenReport={() => {}} />)

    const dateInputs = container.querySelectorAll('input[type="date"]')
    fireEvent.change(dateInputs[0], { target: { value: '2026-09-01' } })
    fireEvent.change(dateInputs[1], { target: { value: '2026-11-30' } })

    expect(mockFetchStockRange).toHaveBeenCalledWith('2026-09-01')
    expect(screen.getByText('58 Entries')).toBeInTheDocument()
    expect(screen.getByText('September Factory Inward')).toBeInTheDocument()
  })

  it('filters movement log cleanly with tiny +Credit and -Debit buttons', () => {
    const { container } = render(<StockDashboard onOpenReport={() => {}} />)

    const dateInputs = container.querySelectorAll('input[type="date"]')
    fireEvent.change(dateInputs[0], { target: { value: '2026-09-01' } })
    fireEvent.change(dateInputs[1], { target: { value: '2026-11-30' } })

    const creditBtn = screen.getByRole('button', { name: '+Credit' })
    fireEvent.click(creditBtn)

    expect(screen.getByText('2 Entries')).toBeInTheDocument()
    expect(screen.getByText('Nov Plant Inward')).toBeInTheDocument()
    expect(screen.getByText('September Factory Inward')).toBeInTheDocument()
    expect(screen.queryByText('Nov Dispatch Order')).not.toBeInTheDocument()

    const debitBtn = screen.getByRole('button', { name: '-Debit' })
    fireEvent.click(debitBtn)

    expect(screen.getByText('56 Entries')).toBeInTheDocument()
    expect(screen.getByText('Nov Dispatch Order')).toBeInTheDocument()
    expect(screen.queryByText('Nov Plant Inward')).not.toBeInTheDocument()

    const allBtn = screen.getByRole('button', { name: 'All' })
    fireEvent.click(allBtn)
    expect(screen.getByText('58 Entries')).toBeInTheDocument()
  })
})
