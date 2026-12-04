import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import OrdersDashboard from '../components/OrdersDashboard'
import { getNormalizedOrderStatus, normalizeOrderDoc } from '../utils/orderUtils'

vi.mock('../firebase-config', () => ({
  app: {},
  db: {},
}))

vi.mock('firebase/storage', () => ({
  getStorage: vi.fn(),
  ref: vi.fn(),
  uploadBytes: vi.fn(),
  getDownloadURL: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

let mockUserRole = 'staff'
let mockOrders = []
const mockClients = [
  { id: 'c1', name: 'Krishna Enterprise', mobile: '9998887771', address: 'Shop 1, Vadodara' },
  { id: 'c2', name: 'Radhe Provision Store', mobile: '9998887772', address: 'Shop 2, Vadodara' },
]

vi.mock('../store/clientStore', () => ({
  useClientStore: (selector) => {
    const state = {
      orders: mockOrders,
      clients: mockClients,
      userRole: mockUserRole,
      hasMoreOrders: false,
      loadingOlderOrders: false,
      loadOlderOrders: vi.fn(),
      loadAllPastOrders: vi.fn(),
      updateOrder: vi.fn(),
      deleteOrder: vi.fn(),
    }
    return selector ? selector(state) : state
  },
}))

describe('Order Status Normalization', () => {
  it('normalizes missing, open, pending, and legacy statuses to Pending', () => {
    expect(getNormalizedOrderStatus(undefined)).toBe('Pending')
    expect(getNormalizedOrderStatus(null)).toBe('Pending')
    expect(getNormalizedOrderStatus('')).toBe('Pending')
    expect(getNormalizedOrderStatus('pending')).toBe('Pending')
    expect(getNormalizedOrderStatus('Pending')).toBe('Pending')
    expect(getNormalizedOrderStatus('open')).toBe('Pending')
    expect(getNormalizedOrderStatus('Open')).toBe('Pending')
    expect(getNormalizedOrderStatus('legacy')).toBe('Pending')
    expect(getNormalizedOrderStatus('LEGACY')).toBe('Pending')
  })

  it('normalizes confirmed variations to Confirmed', () => {
    expect(getNormalizedOrderStatus('confirmed')).toBe('Confirmed')
    expect(getNormalizedOrderStatus('Confirmed')).toBe('Confirmed')
  })

  it('normalizes delivered variations to Delivered', () => {
    expect(getNormalizedOrderStatus('delivered')).toBe('Delivered')
    expect(getNormalizedOrderStatus('Delivered')).toBe('Delivered')
  })

  it('normalizeOrderDoc automatically normalizes order status', () => {
    const docWithNullStatus = normalizeOrderDoc({ id: 'ord-1', clientName: 'Test' })
    expect(docWithNullStatus.status).toBe('Pending')

    const docWithOpenStatus = normalizeOrderDoc({ id: 'ord-2', status: 'open', clientName: 'Test' })
    expect(docWithOpenStatus.status).toBe('Pending')

    const docWithConfirmedStatus = normalizeOrderDoc({
      id: 'ord-3',
      status: 'confirmed',
      clientName: 'Test',
    })
    expect(docWithConfirmedStatus.status).toBe('Confirmed')
  })
})

describe('OrdersDashboard Staff Visibility vs Admin Visibility', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUserRole = 'staff'
    mockOrders = [
      {
        id: 'ord-pending',
        clientName: 'Krishna Enterprise',
        clientId: 'c1',
        status: 'Pending',
        date: '2026-10-20',
        qty: 10,
        rate: 50,
        totalAmount: 500,
        sku: '250ml',
      },
      {
        id: 'ord-confirmed',
        clientName: 'Radhe Provision Store',
        clientId: 'c2',
        status: 'Confirmed',
        date: '2026-10-20',
        qty: 20,
        rate: 50,
        totalAmount: 1000,
        sku: '500ml',
      },
      {
        id: 'ord-delivered',
        clientName: 'Jay Ambe Store',
        clientId: 'c3',
        status: 'Delivered',
        date: '2026-10-19',
        qty: 5,
        rate: 100,
        totalAmount: 500,
        sku: '1L',
      },
    ]
  })

  it('renders prominent status badges for staff (Nilesh) without admin action buttons', () => {
    mockUserRole = 'staff'
    render(<OrdersDashboard />)

    // Staff sees explicit status indicators on cards
    expect(screen.getByText('Open Order')).toBeInTheDocument()
    expect(screen.getByText('Confirmed Order')).toBeInTheDocument()
    expect(screen.getAllByText('Delivered').length).toBeGreaterThanOrEqual(1)

    // Staff must NOT see admin mutation buttons
    expect(screen.queryByRole('button', { name: /^confirm$/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^mark delivered$/i })).not.toBeInTheDocument()
  })

  it('allows staff (Nilesh) to take invoice PDF copies from order cards', () => {
    mockUserRole = 'staff'
    const onShareInvoice = vi.fn()
    render(<OrdersDashboard onShareInvoice={onShareInvoice} />)

    // Staff sees PDF buttons on order cards
    const pdfButtons = screen.getAllByRole('button', { name: /invoice pdf/i })
    expect(pdfButtons.length).toBeGreaterThanOrEqual(1)

    // Clicking PDF button triggers invoice sharing/download
    fireEvent.click(pdfButtons[0])
    expect(onShareInvoice).toHaveBeenCalledWith(expect.objectContaining({ id: 'ord-pending' }))
  })

  it('renders action buttons for admin users', () => {
    mockUserRole = 'admin'
    render(<OrdersDashboard />)

    // Admin should see action buttons
    expect(screen.getByRole('button', { name: /^confirm$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^mark delivered$/i })).toBeInTheDocument()
  })

  it('allows staff to filter orders by OPEN / CONFIRM, OPEN, CONFIRMED, and DELIVERED tabs', () => {
    mockUserRole = 'staff'
    render(<OrdersDashboard />)

    // Initially Open / Confirm view: Open and Confirmed orders are visible, Delivered is excluded
    expect(screen.getByText('Krishna Enterprise')).toBeInTheDocument()
    expect(screen.getByText('Radhe Provision Store')).toBeInTheDocument()
    expect(screen.queryByText('Jay Ambe Store')).not.toBeInTheDocument()

    // Click ALL filter to see all orders including delivered
    const allFilterBtn = screen.getByRole('button', { name: /^ALL$/i })
    fireEvent.click(allFilterBtn)

    expect(screen.getByText('Krishna Enterprise')).toBeInTheDocument()
    expect(screen.getByText('Radhe Provision Store')).toBeInTheDocument()
    expect(screen.getByText('Jay Ambe Store')).toBeInTheDocument()

    // Click OPEN filter
    const openFilterBtn = screen.getByRole('button', { name: /^OPEN$/i })
    fireEvent.click(openFilterBtn)

    expect(screen.getByText('Krishna Enterprise')).toBeInTheDocument()
    expect(screen.queryByText('Radhe Provision Store')).not.toBeInTheDocument()
    expect(screen.queryByText('Jay Ambe Store')).not.toBeInTheDocument()

    // Click CONFIRMED filter
    const confirmedFilterBtn = screen.getByRole('button', { name: /^CONFIRMED$/i })
    fireEvent.click(confirmedFilterBtn)

    expect(screen.queryByText('Krishna Enterprise')).not.toBeInTheDocument()
    expect(screen.getByText('Radhe Provision Store')).toBeInTheDocument()
    expect(screen.queryByText('Jay Ambe Store')).not.toBeInTheDocument()

    // Click DELIVERED filter
    const deliveredFilterBtn = screen.getByRole('button', { name: /^DELIVERED$/i })
    fireEvent.click(deliveredFilterBtn)

    expect(screen.queryByText('Krishna Enterprise')).not.toBeInTheDocument()
    expect(screen.queryByText('Radhe Provision Store')).not.toBeInTheDocument()
    expect(screen.getByText('Jay Ambe Store')).toBeInTheDocument()

    // Click OPEN / CONFIRM filter
    const openConfirmFilterBtn = screen.getByRole('button', { name: /open \/ confirm/i })
    fireEvent.click(openConfirmFilterBtn)

    expect(screen.getByText('Krishna Enterprise')).toBeInTheDocument()
    expect(screen.getByText('Radhe Provision Store')).toBeInTheDocument()
    expect(screen.queryByText('Jay Ambe Store')).not.toBeInTheDocument()
  })

  it('sorts open/confirm orders by date older first (yesterday -> today -> tomorrow)', () => {
    const now = new Date()
    const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const yesterdayStr = fmt(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
    const todayStr = fmt(now)
    const tomorrowStr = fmt(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))
    const oldStr = fmt(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3))

    mockOrders = [
      {
        id: 'ord-tomorrow',
        clientName: 'Tomorrow Client',
        status: 'Pending',
        date: tomorrowStr,
        time: '11:00',
        qty: 15,
        sku: '200ml',
      },
      {
        id: 'ord-yesterday',
        clientName: 'Yesterday Client',
        status: 'Confirmed',
        date: yesterdayStr,
        time: '09:00',
        qty: 25,
        sku: '250ml',
      },
      {
        id: 'ord-today',
        clientName: 'Today Client',
        status: 'Pending',
        date: todayStr,
        time: '14:00',
        qty: 10,
        sku: '500ml',
      },
      {
        id: 'ord-delivered-old',
        clientName: 'Delivered Old Client',
        status: 'Delivered',
        date: oldStr,
        qty: 50,
      },
    ]

    render(<OrdersDashboard />)

    // Delivered order must NOT be visible in default Open / Confirm view
    expect(screen.queryByText('Delivered Old Client')).not.toBeInTheDocument()

    // Get rendered client headings in order
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent.trim())

    // Must be sorted older first: Yesterday (Oct 19) -> Today (Oct 20) -> Tomorrow (Oct 21)
    expect(headings).toEqual([
      'Yesterday Client',
      'Today Client',
      'Tomorrow Client',
    ])

    // Verify relative date badge pills
    expect(screen.getByText('Yesterday')).toBeInTheDocument()
    expect(screen.getAllByText('Today').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('Tomorrow')).toBeInTheDocument()
  })

  it('shares today dispatch roster with mobile numbers, order amounts, and separators', () => {
    const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => {})
    const now = new Date()
    const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const todayStr = fmt(now)
    const tomorrowStr = fmt(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))

    mockOrders = [
      {
        id: 'ord-today-1',
        clientName: 'Drumil Bhai',
        mobile: '9712636271',
        status: 'Pending',
        date: todayStr,
        time: '16:00',
        qty: 25,
        rate: 130,
        totalAmount: 3250,
        address: 'Shri rameshwar mahadev temple vadodara',
        sku: 'Anjani 200ml',
      },
      {
        id: 'ord-tomorrow',
        clientName: 'Tomorrow Party Plot',
        mobile: '9825099999',
        status: 'Confirmed',
        date: tomorrowStr,
        time: '11:00',
        qty: 50,
        rate: 130,
        totalAmount: 6500,
        address: 'Harni Road',
        sku: 'Anjani 200ml',
      },
      {
        id: 'ord-today-delivered',
        clientName: 'Already Delivered Client',
        mobile: '9111111111',
        status: 'Delivered',
        date: todayStr,
        time: '09:00',
        qty: 10,
        rate: 130,
        totalAmount: 1300,
        sku: 'Anjani 200ml',
      },
    ]

    render(<OrdersDashboard />)

    const rosterBtn = screen.getByRole('button', { name: (content) => content.includes('Roster') })
    expect(rosterBtn).toBeInTheDocument()

    fireEvent.click(rosterBtn)

    expect(windowOpenSpy).toHaveBeenCalled()
    const sharedUrl = windowOpenSpy.mock.calls[0][0]
    expect(sharedUrl.includes('https://wa.me/?text=')).toBe(true)

    const decodedMsg = decodeURIComponent(sharedUrl.replace('https://wa.me/?text=', ''))

    // Header check
    expect(decodedMsg.includes("TODAY'S DISPATCH PLAN")).toBe(true)

    // Today's pending client included with details
    expect(decodedMsg.includes('Drumil Bhai')).toBe(true)
    expect(decodedMsg.includes('9712636271')).toBe(true)
    expect(decodedMsg.includes('25 × Anjani 200ml')).toBe(true)
    expect(decodedMsg.includes('₹3,250')).toBe(true)
    expect(decodedMsg.includes('16:00')).toBe(true)
    expect(decodedMsg.includes('Shri rameshwar mahadev temple vadodara')).toBe(true)
    expect(decodedMsg.includes('━━━━━━━━━━━━━━━━━━━━')).toBe(true)

    // Tomorrow and delivered orders excluded
    expect(decodedMsg.includes('Tomorrow Party Plot')).toBe(false)
    expect(decodedMsg.includes('Already Delivered Client')).toBe(false)

    windowOpenSpy.mockRestore()
  })

  it('WhatsApp delivery assignment falls back to address when coordinates are 0,0', () => {
    mockUserRole = 'admin'
    const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => {})
    mockOrders = [
      {
        id: 'ord-123',
        orderId: 'ORD-1795249895659',
        clientName: 'TwinkleCaterers',
        mobile: '9879014832',
        status: 'Confirmed',
        date: '2026-11-21',
        time: '14:01',
        qty: 30,
        rate: 127,
        totalAmount: 3810,
        sku: 'Anjani 200ml',
        address: 'reva party plot',
        locationLat: 0,
        locationLng: 0,
      },
    ]

    render(<OrdersDashboard />)
    const sendBtn = screen.getByTitle('Share details')
    fireEvent.click(sendBtn)

    expect(windowOpenSpy).toHaveBeenCalled()
    const sharedUrl = windowOpenSpy.mock.calls[0][0]
    const decodedMsg = decodeURIComponent(sharedUrl.replace('https://wa.me/?text=', ''))

    expect(decodedMsg).toContain('*Client:* TwinkleCaterers')
    expect(decodedMsg).toContain('*Address:*\nreva party plot')
    expect(decodedMsg).not.toContain('query=0,0')
    expect(decodedMsg).toContain('https://www.google.com/maps/search/?api=1&query=reva%20party%20plot')

    windowOpenSpy.mockRestore()
  })

  it('opens direct Google Maps link on Go button when order address or location contains a pasted gmaps URL', () => {
    const pastedUrl = 'https://maps.app.goo.gl/siwMf2vgrdWZHWom9?g_st=iw'
    mockOrders = [
      {
        id: 'ord-jaybhai',
        clientName: 'Jaybhai',
        mobile: '9825012345',
        status: 'Pending',
        date: '2026-11-26',
        time: '11:00',
        qty: 20,
        rate: 130,
        totalAmount: 2600,
        sku: 'Anjani 200ml',
        address: pastedUrl,
        location: pastedUrl,
        mapLink: '',
      },
    ]

    render(<OrdersDashboard />)
    const goLink = screen.getByTitle('Get Directions')
    expect(goLink).toHaveAttribute('href', pastedUrl)
    expect(goLink.getAttribute('href').includes('api=1&query=https')).toBe(false)
  })

  it('renders single PDF button and replaces duplicate action button with Call Delivery Contact when deliveryContactPerson exists', () => {
    const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => {})
    mockOrders = [
      {
        id: 'ord-no-contact',
        clientName: 'TwinkleCaterers',
        mobile: '9879014832',
        status: 'Confirmed',
        date: '2026-11-28',
        time: '09:00',
        qty: 50,
        rate: 127,
        totalAmount: 6350,
        sku: 'Anjani 200ml',
        address: 'Ashapuri farm manjalpur',
      },
      {
        id: 'ord-with-contact',
        clientName: 'Hashmukhbhai',
        mobile: '9825011111',
        deliveryContactPerson: 'MUKESHBHAI 7778073222',
        status: 'Confirmed',
        date: '2026-11-28',
        time: '09:56',
        qty: 250,
        rate: 130,
        totalAmount: 32500,
        sku: 'Anjani 200ml',
        address: 'Nandini Catering Kalol',
      },
    ]

    render(<OrdersDashboard />)

    // Exactly 1 Invoice PDF button per order card (total 2 across 2 orders)
    const pdfButtons = screen.getAllByRole('button', { name: (content) => content.includes('Invoice PDF') })
    expect(pdfButtons.length).toBe(2)

    // Only 1 Call Delivery Contact button (for Hashmukhbhai, who has deliveryContactPerson)
    const contactCallButtons = screen.getAllByRole('button', { name: (content) => content.includes('Call delivery contact') })
    expect(contactCallButtons.length).toBe(1)

    fireEvent.click(contactCallButtons[0])
    expect(windowOpenSpy).toHaveBeenCalledWith('tel:7778073222', '_self')

    windowOpenSpy.mockRestore()
  })

  it('orders the top toolbar controls with Open / Confirm 1st, Delivered 2nd, and Roster 3rd', () => {
    render(<OrdersDashboard />)

    const toolbarButtons = Array.from(document.querySelectorAll('div.scrollbar-hide > button')).map((btn) =>
      btn.textContent.replace(/\d+$/, '').trim(),
    )

    expect(toolbarButtons.slice(0, 6)).toEqual([
      'Open / Confirm',
      'Delivered',
      'Roster',
      'Open',
      'Confirmed',
      'All',
    ])
  })

  it('omits the SKU filter bar and places Pay and PDF in the bottom card action bar', () => {
    mockUserRole = 'admin'
    const onRecordPayment = vi.fn()
    const onShareInvoice = vi.fn()
    mockOrders = [
      {
        id: 'ord-ui-1',
        clientName: 'Customer',
        mobile: '8460293212',
        status: 'Confirmed',
        date: '2026-12-03',
        time: '11:00',
        qty: 230,
        rate: 120,
        totalAmount: 27600,
        sku: 'Anjani 200ml',
        address: 'Jilani Dairy, Jambusar',
      },
    ]

    render(<OrdersDashboard onRecordPayment={onRecordPayment} onShareInvoice={onShareInvoice} />)

    expect(screen.queryByText(/All SKUs/i)).not.toBeInTheDocument()

    const payBtn = screen.getByRole('button', { name: /Pay/i })
    const pdfBtn = screen.getByRole('button', { name: /Invoice PDF/i })
    const deleteBtn = screen.getByRole('button', { name: /Delete order/i })

    expect(payBtn.parentElement).toBe(deleteBtn.parentElement)
    expect(pdfBtn.parentElement).toBe(deleteBtn.parentElement)
    expect(deleteBtn.parentElement.className).toContain('flex-nowrap')

    fireEvent.click(payBtn)
    expect(onRecordPayment).toHaveBeenCalledTimes(1)
    fireEvent.click(pdfBtn)
    expect(onShareInvoice).toHaveBeenCalledTimes(1)
  })
})
