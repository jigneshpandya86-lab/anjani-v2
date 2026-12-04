import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockAddDoc = vi.fn()
const mockUpdateDoc = vi.fn()
const mockGetDoc = vi.fn()
const mockSetDoc = vi.fn()
const mockDeleteDoc = vi.fn()
const mockGetDocs = vi.fn()

vi.mock('../firebase-config', () => ({
  db: { __mockDb: true },
}))

vi.mock('firebase/firestore', () => ({
  collection: (_db, name) => ({ path: name }),
  doc: (_db, ...segments) => ({ path: segments.join('/') }),
  addDoc: (...args) => mockAddDoc(...args),
  updateDoc: (...args) => mockUpdateDoc(...args),
  getDoc: (...args) => mockGetDoc(...args),
  getDocFromCache: vi.fn(),
  setDoc: (...args) => mockSetDoc(...args),
  deleteDoc: (...args) => mockDeleteDoc(...args),
  getDocs: (...args) => mockGetDocs(...args),
  onSnapshot: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  startAfter: vi.fn(),
  serverTimestamp: () => 'SERVER_TS',
  increment: (n) => ({ __increment: n }),
  deleteField: () => '__DELETE_FIELD__',
  Timestamp: { fromDate: (d) => d },
}))

import { useClientStore } from '../store/clientStore'

describe('useClientStore client & order mutations', () => {
  beforeEach(() => {
    mockAddDoc.mockReset()
    mockUpdateDoc.mockReset()
    mockGetDoc.mockReset()
    mockSetDoc.mockReset()
    mockDeleteDoc.mockReset()
    mockGetDocs.mockReset()
    useClientStore.setState({ clients: [], orders: [] })
  })

  it('persists alternateMobile, mapLink, and notes in addClient and normalizes updateClient', async () => {
    mockAddDoc.mockResolvedValueOnce({ id: 'cust-123' })
    mockUpdateDoc.mockResolvedValue(undefined)

    const id = await useClientStore.getState().addClient({
      name: 'Sankalp Banquet',
      contactPerson: 'Maheshbhai',
      mobile: '૯૮૨૫૦ ૧૧૧૨૨',
      alternateMobile: '૯૮૨૫૦-૩૩૩૪૪',
      address: 'Harni Road, Vadodara',
      location: 'Harni Road',
      mapLink: 'https://maps.app.goo.gl/abc123',
      rate: 120,
      notes: 'Call before dispatch',
    })

    expect(id).toBe('cust-123')
    expect(mockAddDoc).toHaveBeenCalledTimes(1)
    const [colRef, payload] = mockAddDoc.mock.calls[0]
    expect(colRef.path).toBe('customers')
    expect(payload).toEqual(
      expect.objectContaining({
        name: 'Sankalp Banquet',
        mobile: '9825011122',
        alternateMobile: '9825033344',
        mapLink: 'https://maps.app.goo.gl/abc123',
        notes: 'Call before dispatch',
        rate: 120,
      }),
    )

    await useClientStore.getState().updateClient('cust-123', {
      alternateMobile: '૯૮૯૮૦ ૪૪૫૫૬',
      notes: 'Updated note',
    })

    expect(mockUpdateDoc).toHaveBeenLastCalledWith(
      { path: 'customers/cust-123' },
      expect.objectContaining({
        alternateMobile: '9898044556',
        notes: 'Updated note',
      }),
    )
  })

  it('canonicalizes shorthand SKUs in addOrder and syncs items, totals, and unit in updateOrder', async () => {
    mockAddDoc.mockResolvedValueOnce({ id: 'ord-doc-1' })
    const created = await useClientStore.getState().addOrder({
      clientId: 'c1',
      clientName: 'Jay Ambe',
      sku: 'Bailey 1L',
      qty: 5,
      rate: 125,
      date: '2026-11-30',
    })

    expect(created.sku).toBe('Bailey 1 Liter')
    expect(created.items).toEqual([
      {
        sku: 'Bailey 1 Liter',
        qty: 5,
        rate: 125,
        amount: 625,
        unit: 'Case / Box',
      },
    ])

    useClientStore.setState({
      orders: [
        {
          id: 'ord-doc-1',
          clientId: 'c1',
          clientName: 'Jay Ambe',
          sku: 'Anjani 200ml',
          qty: 10,
          totalQty: 10,
          rate: 130,
          totalAmount: 1300,
          status: 'Pending',
          items: [{ sku: 'Anjani 200ml', qty: 10, rate: 130, amount: 1300, unit: 'Box' }],
        },
      ],
    })
    mockGetDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({
        clientId: 'c1',
        clientName: 'Jay Ambe',
        sku: 'Anjani 200ml',
        qty: 10,
        totalQty: 10,
        rate: 130,
        totalAmount: 1300,
        status: 'Pending',
        items: [{ sku: 'Anjani 200ml', qty: 10, rate: 130, amount: 1300, unit: 'Box' }],
      }),
    })
    mockUpdateDoc.mockResolvedValueOnce(undefined)

    await useClientStore.getState().updateOrder('ord-doc-1', {
      sku: 'Bisleri 1L',
      qty: 12,
    })

    expect(mockUpdateDoc).toHaveBeenCalledWith(
      { path: 'orders/ord-doc-1' },
      expect.objectContaining({
        sku: 'Bisleri 1 Liter',
        qty: 12,
        totalQty: 12,
        rate: 130,
        totalAmount: 1560,
        items: [
          {
            sku: 'Bisleri 1 Liter',
            qty: 12,
            rate: 130,
            amount: 1560,
            unit: 'Case / Box',
          },
        ],
      }),
    )
  })

  it('skips orphan outstanding reversal in deleteOrder when no matching invoice exists in payments', async () => {
    mockGetDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({
        orderId: 'ORD-NO-INV',
        clientId: 'c-annapurna',
        clientName: 'Annapurna Caterers',
        status: 'Delivered',
        items: [{ sku: 'Anjani 200ml', qty: 50, rate: 127 }],
      }),
    })
    mockAddDoc.mockResolvedValue({ id: 'stock-rev-1' })
    mockSetDoc.mockResolvedValue(undefined)
    mockDeleteDoc.mockResolvedValue(undefined)
    mockGetDocs.mockResolvedValueOnce({
      docs: [],
      forEach: () => {},
    })

    await useClientStore.getState().deleteOrder('ord-doc-no-inv')

    expect(mockUpdateDoc).not.toHaveBeenCalled()
    const paymentAdds = mockAddDoc.mock.calls.filter(([col]) => col.path === 'payments')
    expect(paymentAdds).toHaveLength(0)
    expect(mockDeleteDoc).toHaveBeenCalledWith({ path: 'orders/ord-doc-no-inv' })
  })

  it('posts reversal and decrements outstanding in deleteOrder when a matching active invoice exists', async () => {
    mockGetDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({
        orderId: 'ORD-HAS-INV',
        clientId: 'c-annapurna',
        clientName: 'Annapurna Caterers',
        status: 'Delivered',
        items: [{ sku: 'Anjani 200ml', qty: 50, rate: 127 }],
      }),
    })
    mockAddDoc.mockResolvedValue({ id: 'rev-doc-1' })
    mockSetDoc.mockResolvedValue(undefined)
    mockUpdateDoc.mockResolvedValue(undefined)
    mockDeleteDoc.mockResolvedValue(undefined)
    const invRow = {
      data: () => ({ type: 'invoice', amount: 6350, orderId: 'ORD-HAS-INV' }),
    }
    mockGetDocs.mockResolvedValueOnce({
      docs: [invRow],
      forEach: (fn) => [invRow].forEach(fn),
    })

    await useClientStore.getState().deleteOrder('ord-doc-has-inv')

    const paymentAdds = mockAddDoc.mock.calls.filter(([col]) => col.path === 'payments')
    expect(paymentAdds).toHaveLength(1)
    expect(paymentAdds[0][1]).toEqual(
      expect.objectContaining({
        type: 'reversal',
        amount: -6350,
        orderId: 'ORD-HAS-INV',
      }),
    )
    expect(mockUpdateDoc).toHaveBeenCalledWith(
      { path: 'customers/c-annapurna' },
      { outstanding: { __increment: -6350 } },
    )
  })

  it('indexes mobiles/searchTokens on addClient and supports loadMoreClients & searchClientsRemote for 10K scale', async () => {
    mockAddDoc.mockResolvedValueOnce({ id: 'c-idx-1' })
    mockUpdateDoc.mockResolvedValue(undefined)

    await useClientStore.getState().addClient({
      name: 'Narmada Soda Shop',
      contactPerson: 'Sureshbhai',
      mobile: '98251 22334',
      alternateMobile: '98252-44556',
    })

    const addedPayload = mockAddDoc.mock.calls[0][1]
    expect(addedPayload.mobiles).toEqual(['9825122334', '9825244556'])
    expect(addedPayload.searchTokens).toEqual(
      expect.arrayContaining(['narmada', 'sureshbhai', '22334', '44556']),
    )

    useClientStore.setState({
      clients: [{ id: 'c-1', name: 'Alpha', outstanding: 0, rate: 0 }],
      hasMoreClients: true,
      _lastClientDoc: { id: 'c-1' },
    })

    mockGetDocs.mockResolvedValueOnce({
      empty: false,
      docs: [
        { id: 'c-2', data: () => ({ name: 'Beta Traders', mobile: '9900112233', active: true }) },
      ],
    })
    const more = await useClientStore.getState().loadMoreClients(10)
    expect(more).toHaveLength(1)
    expect(useClientStore.getState().clients.map((c) => c.id)).toEqual(['c-1', 'c-2'])

    mockGetDocs.mockResolvedValue({
      empty: false,
      docs: [
        { id: 'c-9999', data: () => ({ name: 'Zed Remote Client', mobile: '9723400000', active: true }) },
      ],
    })
    const remoteRes = await useClientStore.getState().searchClientsRemote('9723400000')
    expect(remoteRes).toHaveLength(1)
    expect(useClientStore.getState().clients.some((c) => c.id === 'c-9999')).toBe(true)
  })
})
