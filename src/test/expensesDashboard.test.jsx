import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import ExpensesDashboard from '../components/ExpensesDashboard'

vi.mock('../firebase-config', () => ({
  app: {},
  db: {},
}))

vi.mock('react-hot-toast', () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

const mockFetchExpensesData = vi.fn(() => vi.fn())
let mockStoreState = {}

vi.mock('../store/clientStore', () => ({
  useClientStore: (selector) => (selector ? selector(mockStoreState) : mockStoreState),
}))

describe('ExpensesDashboard Store-First Caching', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    const nowIso = new Date().toISOString()
    mockStoreState = {
      recordExpenseAccountDebit: vi.fn(),
      recordExpenseAccountCredit: vi.fn(),
      expenses: [
        {
          id: 'exp-1',
          category: 'Fuel / Transport',
          amount: 450,
          accountId: 'counter',
          date: nowIso,
          note: 'Diesel van',
        },
      ],
      expenseFinanceOrders: [],
      expenseFinancePayments: [],
      expenseCategories: ['Fuel / Transport', 'Salary'],
      recurringExpenses: [],
      expensesLoading: false,
      expensesLoaded: true,
      expenseFinanceLoading: false,
      expenseFinanceLoaded: true,
      expenseCategoriesLoading: false,
      expenseCategoriesLoaded: true,
      recurringExpensesLoading: false,
      recurringExpensesLoaded: true,
      fetchExpensesData: mockFetchExpensesData,
    }
  })

  it('renders cached expenses immediately without loading spinner across tab remounts', () => {
    render(<ExpensesDashboard showAddForm={false} onOpenAddForm={vi.fn()} onCloseAddForm={vi.fn()} />)

    expect(mockFetchExpensesData).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/Loading entries\.\.\./i)).not.toBeInTheDocument()
    expect(screen.getByText('Fuel / Transport')).toBeInTheDocument()
    expect(screen.getByText('Diesel van')).toBeInTheDocument()
  })

  it('shows initial loading state only before first store snapshot arrives', () => {
    mockStoreState = {
      ...mockStoreState,
      expenses: [],
      expensesLoading: true,
      expensesLoaded: false,
    }

    render(<ExpensesDashboard showAddForm={false} onOpenAddForm={vi.fn()} onCloseAddForm={vi.fn()} />)

    expect(screen.getByText(/Loading entries\.\.\./i)).toBeInTheDocument()
  })
})
