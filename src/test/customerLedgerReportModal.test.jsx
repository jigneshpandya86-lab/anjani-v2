import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import CustomerLedgerReportModal from '../components/CustomerLedgerReportModal'
import { fetchCustomerLedgerData } from '../utils/ledgerData'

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

vi.mock('../store/clientStore', () => ({
  useClientStore: () => ({
    clients: [
      {
        id: 'c1',
        name: 'Maruti Caterers',
        mobile: '9876543210',
        address: 'Alkapuri, Vadodara',
        shortId: 'C101',
        outstanding: 2600,
      },
    ],
    paymentSettings: {
      upiId: 'annapurnafoods@icici',
      payeeName: 'Annapurna Foods',
    },
  }),
}))

describe('CustomerLedgerReportModal & ledgerData', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('queries customer orders with single-field clientId filter (no composite index) and loads delivered invoices + payments', async () => {
    mockGetDocs.mockImplementation(async (q) => {
      if (q.col.name === 'payments') {
        return {
          empty: false,
          docs: [
            {
              id: 'p1',
              data: () => ({
                clientId: 'c1',
                type: 'payment',
                amount: 1000,
                method: 'upi',
                date: '2026-12-01',
                narration: 'GPay received',
              }),
            },
          ],
        }
      }
      if (q.col.name === 'orders') {
        // Ensure NO composite (clientId, status) query is sent for a single client
        const whereFields = q.constraints.filter((c) => c.kind === 'where').map((c) => c.field)
        expect(whereFields).toEqual(['clientId'])

        return {
          empty: false,
          docs: [
            {
              id: 'o1',
              data: () => ({
                clientId: 'c1',
                orderId: 'ORD-501',
                status: 'Delivered',
                deliveryDate: '01-12-2026',
                items: [{ sku: 'Anjani 200ml', qty: 20, rate: 130 }],
              }),
            },
            {
              id: 'o2',
              data: () => ({
                clientId: 'c1',
                orderId: 'ORD-502',
                status: 'Pending',
                deliveryDate: '01-12-2026',
                totalAmount: 1300,
              }),
            },
          ],
        }
      }
      return { empty: true, docs: [] }
    })

    const result = await fetchCustomerLedgerData({
      db: { __mockDb: true },
      client: { id: 'c1', name: 'Maruti Caterers', outstanding: 2600 },
      startDate: new Date(2026, 11, 1, 0, 0, 0, 0),
      endDate: new Date(2026, 11, 1, 23, 59, 59, 999),
    })

    expect(result.entriesCount).toBe(2)
    expect(result.totalBilled).toBe(2600)
    expect(result.totalPaid).toBe(1000)
    expect(result.openingBalance).toBe(1000)
    expect(result.closingBalance).toBe(2600)
  })

  it('shows populated ledger preview counts and offers All Time preset fallback when current range is empty', async () => {
    mockGetDocs.mockResolvedValue({ empty: true, docs: [] })

    render(
      <CustomerLedgerReportModal
        isOpen={true}
        onClose={() => {}}
        initialClientId="c1"
      />,
    )

    await waitFor(() => {
      expect(screen.getByText(/0 records/i)).toBeInTheDocument()
    })

    const allTimeBtns = screen.getAllByRole('button', { name: /^All Time$/i })
    expect(allTimeBtns.length).toBe(2)
    fireEvent.click(allTimeBtns[1])
    await waitFor(() => {
      expect(mockGetDocs).toHaveBeenCalled()
    })
  })

  it('enriches existing invoice payment narrations with box quantities from linked delivered orders', async () => {
    mockGetDocs.mockImplementation(async (q) => {
      if (q.col.name === 'payments') {
        return {
          empty: false,
          docs: [
            {
              id: 'p-inv',
              data: () => ({
                clientId: 'c1',
                type: 'invoice',
                amount: 6500,
                orderId: 'ORD-777',
                date: '2026-12-01',
                narration: 'Order Delivered: ORD-777 • Maruti Caterers',
              }),
            },
          ],
        }
      }
      if (q.col.name === 'orders') {
        return {
          empty: false,
          docs: [
            {
              id: 'o-777',
              data: () => ({
                clientId: 'c1',
                orderId: 'ORD-777',
                status: 'Delivered',
                deliveryDate: '2026-12-01',
                items: [{ sku: 'Anjani 200ml', qty: 50, rate: 130 }],
              }),
            },
          ],
        }
      }
      return { empty: true, docs: [] }
    })

    const result = await fetchCustomerLedgerData({
      db: { __mockDb: true },
      client: { id: 'c1', name: 'Maruti Caterers', outstanding: 6500 },
      startDate: new Date(2026, 11, 1, 0, 0, 0, 0),
      endDate: new Date(2026, 11, 1, 23, 59, 59, 999),
    })

    expect(result.entriesCount).toBe(1)
    expect(result.inRangeTxns[0].narration).toContain('50 Boxes')
  })

  it('reduces closing balance and keeps openingBalance at 0 on All Time when an order deletion reversal (-amount) exists', async () => {
    mockGetDocs.mockImplementation(async (q) => {
      if (q.col.name === 'payments') {
        return {
          empty: false,
          docs: [
            {
              id: 'inv-1',
              data: () => ({
                clientId: 'c1',
                type: 'invoice',
                amount: 1400,
                orderId: 'ORD-101',
                date: '2026-10-26',
                narration: 'Order Delivered: ORD-101',
              }),
            },
            {
              id: 'inv-del',
              data: () => ({
                clientId: 'c1',
                type: 'invoice',
                amount: 1300,
                orderId: 'ORD-102',
                date: '2026-11-23',
                narration: 'Order Delivered: ORD-102',
              }),
            },
            {
              id: 'rev-del',
              data: () => ({
                clientId: 'c1',
                type: 'reversal',
                amount: -1300,
                method: 'SYSTEM',
                date: '2026-11-25',
                narration: 'Order Deleted (Reversal): ORD-102',
              }),
            },
            {
              id: 'inv-2',
              data: () => ({
                clientId: 'c1',
                type: 'invoice',
                amount: 1400,
                orderId: 'ORD-103',
                date: '2026-11-26',
                narration: 'Order Delivered: ORD-103',
              }),
            },
          ],
        }
      }
      return { empty: true, docs: [] }
    })

    const result = await fetchCustomerLedgerData({
      db: { __mockDb: true },
      client: { id: 'c1', name: 'Vedant Shah', outstanding: 2800 },
      startDate: new Date(2020, 0, 1, 0, 0, 0, 0),
      endDate: new Date(2026, 11, 2, 23, 59, 59, 999),
    })

    expect(result.openingBalance).toBe(0)
    expect(result.totalBilled).toBe(4100)
    expect(result.totalPaid).toBe(1300)
    expect(result.closingBalance).toBe(2800)
  })
})
