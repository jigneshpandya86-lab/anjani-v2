import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { consolidateRetailSales } from '../utils/salesBatchUtils'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../firebase-config', () => ({
  app: {},
  db: {},
  auth: { currentUser: { uid: 'test' } },
  storage: {},
}))

const mockUploadBytes = vi.fn(() => Promise.resolve({ ref: {} }))
const mockGetDownloadURL = vi.fn(() => Promise.resolve('https://storage.googleapis.com/test-bucket/screenshot.png'))

const mockGetDocs = vi.fn(() => Promise.resolve({
  empty: false,
  docs: [{ id: 'pay-123', data: () => ({ id: 'pay-123', amount: 1500, clientId: 'c3', method: 'online' }) }]
}))

const mockUpdateDoc = vi.fn(() => Promise.resolve())
const mockDeleteDoc = vi.fn(() => Promise.resolve())

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(() => ({})),
  addDoc: vi.fn(),
  updateDoc: (...args) => mockUpdateDoc(...args),
  deleteDoc: (...args) => mockDeleteDoc(...args),
  doc: vi.fn(() => ({})),
  serverTimestamp: vi.fn(),
  Timestamp: { fromDate: vi.fn((d) => d) },
  getDocs: (...args) => mockGetDocs(...args),
  query: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  orderBy: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  startAfter: vi.fn(() => ({})),
}))

vi.mock('firebase/storage', () => ({
  getStorage: vi.fn(() => ({})),
  ref: vi.fn(() => ({})),
  uploadBytes: (...args) => mockUploadBytes(...args),
  getDownloadURL: (...args) => mockGetDownloadURL(...args),
}))

let mockHttpsCallableResponse = vi.fn(() => Promise.resolve({ data: {} }))

vi.mock('firebase/functions', () => ({
  getFunctions: vi.fn(),
  httpsCallable: vi.fn(() => (...args) => mockHttpsCallableResponse(...args)),
}))

vi.mock('../utils/aiImageHelper', () => ({
  processAiBillImage: vi.fn(async (file) => ({
    base64: 'mock-base64',
    dataUrl: 'data:image/jpeg;base64,mock',
    mimeType: 'image/jpeg',
    fileName: file.name,
    sizeKb: 120,
    isAudio: false,
  })),
}))

const mockAddClient = vi.fn()
const mockUpdateClient = vi.fn()
const mockAddPayment = vi.fn()
const mockUpdatePaymentAccountEntry = vi.fn(() => Promise.resolve())
const mockDeletePayment = vi.fn()
const mockAddExpense = vi.fn()
const mockDeleteAccountExpense = vi.fn()
const mockUpdateAccountExpense = vi.fn()
const mockAddStockBatch = vi.fn()
const mockRecalculateStockTotal = vi.fn(() => Promise.resolve())
const mockCreateBatchAccountEntries = vi.fn(() => Promise.resolve({ successCount: 1 }))
const mockRecordAccountTransfer = vi.fn()
const mockUpdateAccountTransfer = vi.fn()
const mockDeleteAccountTransfer = vi.fn()
const mockRecordStaffAdvance = vi.fn(() => Promise.resolve({ id: 'adv-new' }))
const mockUpdateStaffTransaction = vi.fn((id, patch) => Promise.resolve({ id, ...patch }))
const mockDeleteStaffTransaction = vi.fn(() => Promise.resolve())
const mockSettleStaffSalary = vi.fn(() => Promise.resolve({ id: 'sal-1' }))
const mockUpdateSalarySettlement = vi.fn((id, patch) => Promise.resolve({ id, month: '2026-11', grossEarnings: 16000, advancesDeducted: 1500, netPaid: 14500, payoutAccountId: 'counter', ...patch }))
const mockAddStaffMember = vi.fn((data) => Promise.resolve({ id: 'staff_new', ...data }))
const mockUpdateStaffProfile = vi.fn(() => Promise.resolve())
const mockDeleteStaffMember = vi.fn(() => Promise.resolve())
const mockDeleteStockEntry = vi.fn(() => Promise.resolve())
const mockUpdateStaffJobStage = vi.fn(() => Promise.resolve())
const mockAddAiMemory = vi.fn(() => Promise.resolve({ id: 'm2', rule: 'Test Rule', category: 'general_rule', active: true }))
const mockDeleteAiMemory = vi.fn(() => Promise.resolve())
const mockUpdateLead = vi.fn()
const mockDeleteLead = vi.fn(() => Promise.resolve())
let mockStaffTransactions = [
  { id: 'st1', employeeId: 'nilesh', amount: 1500, status: 'active' },
]
let mockSalarySettlements = []
const mockAddOrder = vi.fn()
const mockUpdateOrder = vi.fn()
const mockDeleteOrder = vi.fn(() => Promise.resolve())
const mockCreateBatchSales = vi.fn(() => Promise.resolve({ successCount: 1 }))
let mockOrders = [
  {
    id: 'o1',
    clientId: 'c1',
    status: 'Delivered',
    items: [{ sku: 'Bailey 500ml', rate: 85, qty: 10 }],
  },
]
const mockAddAiFeedback = vi.fn(() => Promise.resolve({ id: 'fb-new', status: 'pending_weekly_review' }))
const mockMarkAiFeedbackReviewed = vi.fn(() => Promise.resolve())
const mockDeleteAiFeedback = vi.fn(() => Promise.resolve())
const mockClearAllAiFeedbacks = vi.fn(() => Promise.resolve())

export const mockSendBackgroundSms = vi.fn(() => Promise.resolve({ success: true }))
vi.mock('../services/leadSmsService', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    sendBackgroundSms: (...args) => mockSendBackgroundSms(...args),
  }
})

let mockAiPrefillFile = null
const mockClearAiPrefill = vi.fn()
let mockStockEntries = []
let mockStockSummary = {}
let mockExtraClients = []
let mockStaffList = [
  { id: 'nilesh', name: 'Nilesh', mobile: '7990943652', role: 'Delivery Staff & Driver', baseSalary: 15000, active: true },
  { id: 'hiteshbhai', name: 'Hiteshbhai', mobile: '7778077617', role: 'Delivery Staff & Driver', baseSalary: 15000, active: true },
]
let mockAccountsSummary = { balances: {} }

vi.mock('../store/clientStore', () => ({
  useClientStore: (selector) => {
    const state = {
      aiPrefillFile: mockAiPrefillFile,
      clients: [
        { id: 'c1', name: 'Jay Ambe' },
        { id: 'c2', name: 'Rohitbhai' },
        { id: 'c3', name: 'Bhaveshbhai', mobile: '9876543210' },
        ...mockExtraClients,
      ],
      orders: mockOrders,
      stockSummary: mockStockSummary,
      stockTotal: 0,
      stockEntries: mockStockEntries,
      addStockBatch: mockAddStockBatch,
      recalculateStockTotal: mockRecalculateStockTotal,
      deleteStockEntry: mockDeleteStockEntry,
      createBatchSales: mockCreateBatchSales,
      createBatchAccountEntries: mockCreateBatchAccountEntries,
      updateOrder: mockUpdateOrder,
      deleteOrder: mockDeleteOrder,
      updateClient: mockUpdateClient,
      addClient: mockAddClient,
      addPayment: mockAddPayment,
      updatePaymentAccountEntry: mockUpdatePaymentAccountEntry,
      deletePayment: mockDeletePayment,
      addOrder: mockAddOrder,
      addExpense: mockAddExpense,
      expenseCategories: ['Fuel / Transport', 'Maintenance', 'Miscellaneous'],
      deleteAccountExpense: mockDeleteAccountExpense,
      updateAccountExpense: mockUpdateAccountExpense,
      recordAccountTransfer: mockRecordAccountTransfer,
      updateAccountTransfer: mockUpdateAccountTransfer,
      deleteAccountTransfer: mockDeleteAccountTransfer,
      recordStaffAdvance: mockRecordStaffAdvance,
      updateStaffTransaction: mockUpdateStaffTransaction,
      deleteStaffTransaction: mockDeleteStaffTransaction,
      settleStaffSalary: mockSettleStaffSalary,
      updateSalarySettlement: mockUpdateSalarySettlement,
      addStaffMember: mockAddStaffMember,
      updateStaffProfile: mockUpdateStaffProfile,
      deleteStaffMember: mockDeleteStaffMember,
      staffTransactions: mockStaffTransactions,
      salarySettlements: mockSalarySettlements,
      staffList: mockStaffList,
      leads: [
        { id: 'lead-1', name: 'Krishna Hotel', area: 'Manjalpur', mobile: '9988776655', business_type: 'Hotel' },
      ],
      updateLead: mockUpdateLead,
      deleteLead: mockDeleteLead,
      fetchLeads: vi.fn(),
      accountsSummary: mockAccountsSummary,
      jobs: [
        {
          id: 'job-1',
          text: 'Collect empty jars from Krishna Hotel',
          assignedTo: 'nilesh',
          assignedStaffName: 'Nilesh',
          staffPhone: '7990943652',
          stage: 'new',
          followUpCount: 0,
        },
      ],
      fetchJobs: vi.fn(),
      addStaffJob: vi.fn(() => Promise.resolve({ id: 'job-new', smsSent: true })),
      updateStaffJobStage: mockUpdateStaffJobStage,
      sendStaffJobFollowUp: vi.fn(() => Promise.resolve({ success: true, followUpCount: 1, message: 'Test SMS' })),
      aiSettings: {},
      aiPrefillPrompt: null,
      clearAiPrefill: mockClearAiPrefill,
      aiMemories: [
        { id: 'm1', rule: 'Royal Hotel rate is 115', category: 'client_rule', active: true }
      ],
      fetchAiMemories: vi.fn(),
      addAiMemory: mockAddAiMemory,
      toggleAiMemory: vi.fn(),
      deleteAiMemory: mockDeleteAiMemory,
      aiFeedbacks: [
        {
          id: 'fb-1',
          type: 'catering_sales',
          rating: 'positive',
          message: 'Parsed Maruti caterers perfectly with 3 separate dates and venues',
          status: 'pending_weekly_review',
          submittedAt: '2026-11-17T12:00:00Z',
        },
      ],
      fetchAiFeedbacks: vi.fn(),
      addAiFeedback: mockAddAiFeedback,
      markAiFeedbackReviewed: mockMarkAiFeedbackReviewed,
      deleteAiFeedback: mockDeleteAiFeedback,
      clearAllAiFeedbacks: mockClearAllAiFeedbacks,
    }
    return selector ? selector(state) : state
  },
}))

import AiAssistantDrawer from '../components/AiAssistantDrawer'

describe('AiAssistantDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockHttpsCallableResponse.mockReset()
    mockHttpsCallableResponse.mockImplementation(() => Promise.resolve({ data: {} }))
    mockAiPrefillFile = null
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.clear()
    }
  })

  it('renders without crashing when open in all modes', () => {
    const modes = [undefined, 'auto', 'retail_sales', 'receive_payment', 'create_client', 'accounts_cash']
    for (const mode of modes) {
      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          initialMode={mode}
          onClose={() => {}}
          onNavigateTab={() => {}}
          onOpenPaymentModal={() => {}}
          onOpenOrderModal={() => {}}
          onOpenAddClient={() => {}}
        />
      )
      expect(screen.getAllByRole('heading', { name: 'Anjani' })[0]).toBeInTheDocument()
      unmount()
    }
  })

  it('renders without crashing when closed and transitions to open', () => {
    const { rerender } = render(
      <AiAssistantDrawer
        isOpen={false}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenPaymentModal={() => {}}
        onOpenOrderModal={() => {}}
        onOpenAddClient={() => {}}
      />
    )
    rerender(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenPaymentModal={() => {}}
        onOpenOrderModal={() => {}}
        onOpenAddClient={() => {}}
      />
    )
    expect(screen.getAllByRole('heading', { name: 'Anjani' })[0]).toBeInTheDocument()
  })

  it('shows SKU autocomplete popup with pricing when user types /', () => {
    render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenPaymentModal={() => {}}
        onOpenOrderModal={() => {}}
        onOpenAddClient={() => {}}
      />
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '/' } })

    expect(screen.getByText(/Products & SKUs/i)).toBeInTheDocument()
    expect(screen.getByText('Bailey 500ml')).toBeInTheDocument()
    expect(screen.getByText('₹85')).toBeInTheDocument()
  })

  it('shows client autocomplete popup when user types @', () => {
    render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenPaymentModal={() => {}}
        onOpenOrderModal={() => {}}
        onOpenAddClient={() => {}}
      />
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '@jay' } })

    expect(screen.getByText('Jay Ambe')).toBeInTheDocument()
  })

  it('renders WhatsApp-style composer with attachment clip inside pill, no language selector, and dynamic Mic to Send button', () => {
    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenPaymentModal={() => {}}
        onOpenOrderModal={() => {}}
        onOpenAddClient={() => {}}
      />
    )

    // No language switcher dropdown
    expect(screen.queryByRole('button', { name: /switch speech language/i })).not.toBeInTheDocument()

    // Attachment paperclip button inside pill
    expect(screen.getByRole('button', { name: /attach file/i })).toBeInTheDocument()

    // Starts with Mic button when input is empty
    expect(screen.getByRole('button', { name: /start voice dictation/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /send message/i })).not.toBeInTheDocument()

    // Entering text dynamically converts Mic into Send button
    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Check stock' } })
    expect(screen.getByRole('button', { name: /send message/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /start voice dictation/i })).not.toBeInTheDocument()

    // Clearing text converts Send back to Mic button
    fireEvent.change(input, { target: { value: '' } })
    expect(screen.getByRole('button', { name: /start voice dictation/i })).toBeInTheDocument()

    unmount()
  })

  it('does not render Permanent AI Memory button or accordion in drawer', () => {
    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenPaymentModal={() => {}}
        onOpenOrderModal={() => {}}
        onOpenAddClient={() => {}}
      />
    )

    // Memory button and accordion are removed as requested
    expect(screen.queryByRole('button', { name: /view ai memories/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /toggle permanent ai memory/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/Permanent AI Memory/i)).not.toBeInTheDocument()

    unmount()
  })

  it('renders minimalist AI welcome screen without hardwired chips in empty state', () => {
    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    expect(screen.getByRole('heading', { level: 2, name: 'Anjani' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Anjani AI' })).toBeInTheDocument()
    expect(screen.queryByText('Powered by Gemini 3.5 Flash')).not.toBeInTheDocument()
    expect(screen.queryByText('Orders & Deliveries:')).not.toBeInTheDocument()

    // Unintelligent hardwired chips must NOT be in the document
    expect(screen.queryByText('💸 Record Expense')).not.toBeInTheDocument()
    expect(screen.queryByText('📦 Book Order')).not.toBeInTheDocument()
    expect(screen.queryByText('💰 Receive Payment (Jama)')).not.toBeInTheDocument()
    expect(screen.queryByText('🤝 Cash Handover')).not.toBeInTheDocument()
    expect(screen.queryByText('🚚 Staff Advance')).not.toBeInTheDocument()
    expect(screen.queryByText('Scan photo as:')).not.toBeInTheDocument()

    unmount()
  })

  it('operates in 100% minimalist chat mode with top quick action strip removed', () => {
    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    // Quick action strip buttons must NOT be present in minimalist UI
    expect(screen.queryByRole('button', { name: (content) => content.includes('Staff Tasks') })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: (content) => content.includes('Bot Menu') })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: (content) => content.includes('Order Creation') })).not.toBeInTheDocument()
    expect(screen.queryByText('📋 Assign Staff Task')).not.toBeInTheDocument()
    expect(screen.queryByText('⏰ Staff Tasks & Follow-up')).not.toBeInTheDocument()

    unmount()
  })

  it('renders Staff Tasks card with 1-tap WhatsApp and SMS follow-up buttons via natural chat query', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'tasks_query',
        data: { staffName: 'all' },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'show staff tasks' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    // Staff tasks list card appears with tasks
    expect(await screen.findByText((content) => content.includes('Staff Tasks (1)'))).toBeInTheDocument()
    expect(screen.getByText('Collect empty jars from Krishna Hotel')).toBeInTheDocument()

    // 1-tap WhatsApp and SMS follow-up buttons exist
    expect(screen.getByRole('button', { name: 'WhatsApp' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: (content) => content.includes('SMS Follow-up') })).toBeInTheDocument()

    unmount()
  })

  it('operates in pure auto mode for photo scan without hardwired scan mode chips', async () => {
    const { unmount, container } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const fileInput = container.querySelector('input[type="file"]')
    expect(fileInput).toBeInTheDocument()

    // Simulate attaching a photo using userEvent.upload
    const mockFile = new File(['photo-bytes'], 'payment_screenshot.jpg', { type: 'image/jpeg' })
    await userEvent.upload(fileInput, mockFile)

    // "Scan photo as:" bar must NOT appear in pure auto mode
    expect(screen.queryByText('Scan photo as:')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: (content) => content.includes('Auto') })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: (content) => content.includes('Payment') })).not.toBeInTheDocument()

    unmount()
  })

  it('renders neat and clean compound action card with default Anjani 200ml and default rate Rs 130', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'compound_action',
        data: {
          client: { name: 'Ramesh Patel', mobile: '9825012345' },
          payment: { amount: 1300, onlineProvider: 'GPay', utr: 'UPI98765' },
        },
      },
    })

    const mockOpenOrder = vi.fn()
    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenOrderModal={mockOpenOrder}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'client plus order plus payment' } })

    const form = input.closest('form')
    await fireEvent.submit(form)

    // Verify neat and clean card rendered with default SKU and Rs 130 rate
    expect(await screen.findByText('Ramesh Patel')).toBeInTheDocument()
    expect(screen.getByText('(9825012345)')).toBeInTheDocument()
    expect(screen.getByText(/Anjani 200ml/i)).toBeInTheDocument()
    expect(screen.getByText(/@ ₹130/i)).toBeInTheDocument()
    expect(screen.getAllByText(/₹1,300/i).length).toBeGreaterThanOrEqual(1)

    // Clutter-free check: marketing banner "Smart 3-in-1 Action" should NOT be present
    expect(screen.queryByText(/Smart 3-in-1 Action/i)).not.toBeInTheDocument()

    // Neat action button exists
    const saveBtn = screen.getByRole('button', { name: /Confirm & Save/i })
    expect(saveBtn).toBeInTheDocument()

    // Click Confirm & Save -> updates to Saved Cleanly AND provides option to Open Record post-save
    await fireEvent.click(saveBtn)
    expect(await screen.findByText(/Saved Cleanly ✓/i)).toBeInTheDocument()

    // Post-save option to open saved record is present
    const openRecBtn = screen.getByRole('button', { name: /Open Record/i })
    expect(openRecBtn).toBeInTheDocument()
    fireEvent.click(openRecBtn)
    expect(mockOpenOrder).toHaveBeenCalled()

    unmount()
  })

  it('rejects Annapurna Foods as client name in GPay payment receipt and prioritizes sender or phone', async () => {
    // Simulate Gemini incorrectly returning merchant name "Annapurna Foods" because it read "Paid to Annapurna Foods"
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'compound_action',
        data: {
          client: { name: 'Annapurna Foods', mobile: '9988776655' },
          payment: { payerName: 'Annapurna Foods', amount: 2600, onlineProvider: 'GPay', utr: 'GPAY12345' },
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'client plus order plus payment' } })

    const form = input.closest('form')
    await fireEvent.submit(form)

    // Verify "Annapurna Foods" is NEVER used as the client name!
    expect(screen.queryByText(/^Annapurna Foods$/i)).not.toBeInTheDocument()

    // Since mobile 9988776655 does not match an existing client, it should fall back to Customer (6655)
    expect(await screen.findByText('Customer (6655)')).toBeInTheDocument()
    expect(screen.getByText('(9988776655)')).toBeInTheDocument()

    // Order calculated correctly: 2600 / 130 = 20 boxes @ 130
    expect(screen.getByText(/20 × Anjani 200ml/i)).toBeInTheDocument()
    expect(screen.getAllByText(/₹2,600/i).length).toBeGreaterThanOrEqual(1)

    unmount()
  })

  it('when payment receipt is shared and processed in pure auto mode, matches best existing client and never creates new client', async () => {
    // Simulate backend returning receive_payment from a payment receipt
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        data: {
          payerName: 'Rohit K Patel',
          amount: 850,
          paymentMode: 'online',
          onlineProvider: 'UPI',
          utr: 'UPI5566',
        },
      },
    })

    const { container, unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    // Simulate attaching receipt photo
    const file = new File(['mock content'], 'upi_receipt.jpg', { type: 'image/jpeg' })
    const fileInput = container.querySelector('input[type="file"]')
    expect(fileInput).toBeInTheDocument()
    await userEvent.upload(fileInput, file)

    // In pure auto mode, "Scan photo as:" bar is NOT present
    expect(screen.queryByText('Scan photo as:')).not.toBeInTheDocument()

    // Submit form to scan payment receipt
    const form = container.querySelector('form')
    await fireEvent.submit(form)

    // Must render Payment Receipt Card (type: receive_payment)
    expect(await screen.findByText('Payment Receipt')).toBeInTheDocument()
    expect(screen.getByText(/Payment Receipt Detected: ₹850/i)).toBeInTheDocument()

    // Must NOT render order row or new client banner
    expect(screen.queryByText(/20 × Anjani 200ml/i)).not.toBeInTheDocument()

    // The Customer select dropdown must have preselected the best matching existing client: Rohitbhai (c2)
    const clientSelect = screen.getAllByRole('combobox')[0]
    expect(clientSelect.value).toBe('c2')

    // Confirm & Record Payment
    const confirmButtons = screen.getAllByRole('button', { name: (content) => content.includes('Confirm & Record Payment') })
    expect(confirmButtons.length).toBeGreaterThanOrEqual(1)
    expect(confirmButtons[0]).toBeEnabled()

    await fireEvent.click(confirmButtons[0])

    // Verify addClient was NEVER called
    expect(mockAddClient).not.toHaveBeenCalled()
    expect(mockAddPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: 'c2',
        amount: 850,
      }),
    )

    unmount()
  })

  it('opens in pure auto mode without hardwired chips when aiPrefillFile is shared', async () => {
    const mockFile = {
      file: new File(['mock'], 'gpay_receipt.jpg', { type: 'image/jpeg' }),
      dataUrl: 'data:image/jpeg;base64,mock',
      fileName: 'gpay_receipt.jpg',
      sizeKb: 120,
    }

    mockAiPrefillFile = mockFile

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    // In pure auto mode, no hardwired scan mode chips are displayed
    expect(screen.queryByText('Scan photo as:')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: (content) => content.includes('✨ Auto') })).not.toBeInTheDocument()
    // Attached receipt preview pill is visible in the input bar and store prefill is cleared once consumed
    expect(screen.getByText('gpay_receipt.jpg')).toBeInTheDocument()
    expect(screen.getByAltText('Selected bill')).toBeInTheDocument()
    expect(mockClearAiPrefill).toHaveBeenCalledTimes(1)

    mockAiPrefillFile = null
    unmount()
  })

  it('renders a PDF Receipt preview pill when a shared PDF receipt is prefilled', async () => {
    mockAiPrefillFile = {
      dataUrl: 'data:application/pdf;base64,JVBERi0xLjQ=',
      mimeType: 'application/pdf',
      fileName: 'gpay_receipt.pdf',
      sizeKb: 42,
      isAudio: false,
    }

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        isPage={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    expect(screen.getByText('gpay_receipt.pdf')).toBeInTheDocument()
    expect(screen.getByText(/PDF Receipt \(42 KB\)/)).toBeInTheDocument()
    expect(screen.queryByAltText('Selected bill')).not.toBeInTheDocument()

    mockAiPrefillFile = null
    unmount()
  })

  it('renders Feedback button, toggles single streamlined feedback modal, and empties chatbox on submission', async () => {
    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenPaymentModal={() => {}}
        onOpenOrderModal={() => {}}
        onOpenAddClient={() => {}}
      />
    )

    // Check Header Feedback button
    const feedbackBtn = screen.getByRole('button', { name: /AI Feedback/i })
    expect(feedbackBtn).toBeInTheDocument()

    // Manual trigger button beside feedback button
    const runBtn = screen.getByRole('button', { name: /Trigger Feedback Review Manually/i })
    expect(runBtn).toBeInTheDocument()
    fireEvent.click(runBtn)

    // Weekly review tab should not exist
    expect(screen.queryByText('Weekly Review')).not.toBeInTheDocument()

    // Toggle open Feedback modal
    fireEvent.click(feedbackBtn)

    expect(screen.getByText('Submit AI Feedback')).toBeInTheDocument()
    expect(screen.queryByText('Weekly Review')).not.toBeInTheDocument()
    expect(screen.queryByText('Accurate')).not.toBeInTheDocument()
    expect(screen.queryByText('Needs Correction')).not.toBeInTheDocument()
    expect(screen.queryByText('Catering / Multi-Date')).not.toBeInTheDocument()
    expect(screen.queryByText('Payment OCR')).not.toBeInTheDocument()

    // Put text in chat input to verify it gets emptied on submit
    const chatInput = screen.getByPlaceholderText(/Ask bot above/i)
    fireEvent.change(chatInput, { target: { value: 'some draft query in chatbox' } })
    expect(chatInput.value).toBe('some draft query in chatbox')

    // Fill submit feedback form
    const textarea = screen.getByPlaceholderText(/Enter your feedback or improvement request/i)
    fireEvent.change(textarea, {
      target: { value: 'Nung is Piece of bottle, 48 Pieces are equal to one box' },
    })

    const submitBtn = screen.getByRole('button', { name: /Send Feedback/i })
    await fireEvent.click(submitBtn)

    expect(mockAddAiFeedback).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Nung is Piece of bottle, 48 Pieces are equal to one box',
      })
    )

    // Verify chatbox is emptied and ready
    await waitFor(() => {
      expect(chatInput.value).toBe('')
      expect(screen.queryByText('Submit AI Feedback')).not.toBeInTheDocument()
    })

    unmount()
  })

  it('allows attaching and uploading screenshot in feedback modal and persists attachmentUrl', async () => {
    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenPaymentModal={() => {}}
        onOpenOrderModal={() => {}}
        onOpenAddClient={() => {}}
      />
    )

    // Open Feedback modal
    const feedbackBtn = screen.getByRole('button', { name: /AI Feedback/i })
    fireEvent.click(feedbackBtn)

    expect(screen.getByText('Submit AI Feedback')).toBeInTheDocument()
    expect(screen.getByText('Attach Screenshot')).toBeInTheDocument()

    // Attach screenshot file
    const file = new File(['fake-screenshot-content'], 'screenshot-ui-bug.png', { type: 'image/png' })
    const fileInput = document.querySelector('input[type="file"][accept="image/*"]')
    expect(fileInput).not.toBeNull()

    fireEvent.change(fileInput, { target: { files: [file] } })

    // Verify screenshot preview appears
    await waitFor(() => {
      expect(screen.getByText('screenshot-ui-bug.png')).toBeInTheDocument()
      expect(screen.getByText('Screenshot attached')).toBeInTheDocument()
    })

    // Submit feedback with screenshot
    const submitBtn = screen.getByRole('button', { name: /Send Feedback/i })
    fireEvent.click(submitBtn)

    // Check feedback saved with screenshot data
    await waitFor(() => {
      expect(mockAddAiFeedback).toHaveBeenCalledWith(
        expect.objectContaining({
          attachmentUrl: 'data:image/jpeg;base64,mock',
          attachmentName: 'screenshot-ui-bug.png',
          screenshotDataUrl: 'data:image/jpeg;base64,mock',
          screenshotBase64: 'mock-base64',
        })
      )
    })

    unmount()
  })

  it('renders interactive customer message draft card when AI returns client_message intent', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'client_message',
        text: 'Drafted cancellation inquiry message for Bhaveshbhai',
        data: {
          clientName: 'Bhaveshbhai',
          channel: 'sms',
          message: 'Hi Bhaveshbhai, regarding your Anjani Water order: do you want to cancel the order? Please confirm.',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenPaymentModal={() => {}}
        onOpenOrderModal={() => {}}
        onOpenAddClient={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Can you send SMS directly to Bhaveshbhai? To cancel the order?' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getAllByText(/Bhaveshbhai/i).length).toBeGreaterThanOrEqual(2)
      expect(screen.getByText('+91 9876543210')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /SMS Customer/i })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /WhatsApp Customer/i })).toBeInTheDocument()
    })

    unmount()
  })

  it('renders message draft cards with phone numbers resolved dynamically for multiple lead recipients', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'client_message',
        text: 'Drafted review messages for first 2 leads',
        data: {
          clientName: 'Shared Lead',
          channel: 'auto',
          message: 'Hello! Thank you for choosing Anjani Water. Please drop us a Google Maps review!',
          recipients: [
            { name: 'Shared Lead', phone: '7984875717' },
            { name: 'IndiaMART Lead', phone: '9313107250' },
          ],
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Send message for google map review to first 2' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getByText('Shared Lead')).toBeInTheDocument()
      expect(screen.getByText('+91 7984875717')).toBeInTheDocument()
      expect(screen.getByText('IndiaMART Lead')).toBeInTheDocument()
      expect(screen.getByText('+91 9313107250')).toBeInTheDocument()
    })

    unmount()
  })

  it('sends raw query without prompt rewriting when typing client plus order plus payment in text mode', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'chat_reply',
        text: 'Please provide the customer name, order quantity, and delivery details to proceed.',
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'client plus order plus payment' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    expect(mockHttpsCallableResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'client plus order plus payment',
        mode: 'auto',
      })
    )

    unmount()
  })

  it('prompts user for customer and quantity when typing Book Order without rendering dummy order card', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'chat_reply',
        text: 'Sure! Please specify the customer name and quantity (e.g. "Kamleshbhai 30 box tomorrow 11 AM").',
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Book Order' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(
        screen.getByText(/Please specify the customer name and quantity/i)
      ).toBeInTheDocument()
    })

    // Verify NO dummy order draft card was created
    expect(screen.queryByText(/Confirm & Book Order/i)).not.toBeInTheDocument()
    expect(screen.queryByText('Total (0 units):')).not.toBeInTheDocument()

    unmount()
  })

  it('renders interactive order edit card when AI invokes edit_order intent', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_order',
        text: 'Found order for Bhaveshbhai',
        data: {
          clientName: 'Bhaveshbhai',
          order: {
            id: 'ord-123',
            clientName: 'Bhaveshbhai',
            qty: 30,
            date: 'Today',
            time: '11 AM',
            address: 'Vadodara',
            status: 'Pending',
          },
        },
      },
    })

    const handleOpenOrderModal = vi.fn()

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenOrderModal={handleOpenOrderModal}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Bhaveshbhai' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getByText(/What would you like to update/i)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /✏️ Full Edit/i })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /📅 Reschedule to Tomorrow/i })).toBeInTheDocument()
    })

    // Clicking Full Edit invokes onOpenOrderModal
    fireEvent.click(screen.getByRole('button', { name: /✏️ Full Edit/i }))
    expect(handleOpenOrderModal).toHaveBeenCalled()

    unmount()
  })

  it('marks orders delivered for today and strictly avoids tomorrow orders', async () => {
    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
    const tomorrowDate = new Date(Date.now() + 24 * 60 * 60 * 1000)
    const tomorrowStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(tomorrowDate)

    // Setup mock orders: Maruti Caterers has an order today AND tomorrow
    mockOrders.length = 0
    mockOrders.push(
      // Note: Tomorrow's order is first in array (descending sort simulation)
      { id: 'ord-tomorrow', clientName: 'Maruti Caterers', status: 'Confirmed', date: tomorrowStr, deliveryDate: tomorrowStr },
      { id: 'ord-today', clientName: 'Maruti Caterers', status: 'Confirmed', date: todayStr, deliveryDate: todayStr },
      { id: 'ord-kamlesh-today', clientName: 'Kamleshbhai', status: 'Confirmed', date: todayStr, deliveryDate: todayStr }
    )

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'mark_orders_delivered',
        text: 'Marked orders as delivered',
        data: {
          clientNames: ['Kamleshbhai', 'Maruti Caterers'],
          targetDate: todayStr,
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: "Mark Kamleshbhai and Maruti Caterers today's orders as delivered" },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      // Must update today's orders
      expect(mockUpdateOrder).toHaveBeenCalledWith('ord-today', expect.objectContaining({ status: 'Delivered' }))
      expect(mockUpdateOrder).toHaveBeenCalledWith('ord-kamlesh-today', expect.objectContaining({ status: 'Delivered' }))
      // Must NEVER update tomorrow's order!
      expect(mockUpdateOrder).not.toHaveBeenCalledWith('ord-tomorrow', expect.anything())
    })

    unmount()
  })

  it('updates client agreed price when AI returns update_price', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'update_price',
        text: 'Updated price to 140',
        data: {
          clientName: 'Bhaveshbhai',
          rate: 140,
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Update price for Bhaveshbhai to 140' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockUpdateClient).toHaveBeenCalledWith('c3', expect.objectContaining({ rate: 140 }))
      expect(screen.getByText(/Rate Updated for Bhaveshbhai/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('updates order rate when edit_order specifies fieldToUpdate price', async () => {
    mockOrders.length = 0
    mockOrders.push({
      id: 'ord-bhav-1',
      clientName: 'Bhaveshbhai',
      status: 'Confirmed',
      qty: 10,
      rate: 130,
      totalAmount: 1300,
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_order',
        text: 'Price updated',
        data: {
          clientName: 'Bhaveshbhai',
          fieldToUpdate: 'price',
          newValue: '140',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Change price of Bhaveshbhai order to 140' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockUpdateOrder).toHaveBeenCalledWith('ord-bhav-1', expect.objectContaining({
        rate: 140,
        totalAmount: 1400,
      }))
      expect(screen.getByText(/Updated price for \*\*Bhaveshbhai\*\*\'s order to \*\*₹140\/box\*\*/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('updates order location and address when edit_order specifies fieldToUpdate location', async () => {
    mockOrders.length = 0
    mockOrders.push({
      id: 'ord-maruti-loc',
      clientName: 'Maruti Caterers',
      status: 'Confirmed',
      qty: 84,
      rate: 130,
      location: 'To be confirmed',
      address: 'To be confirmed',
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_order',
        text: 'Location updated',
        data: {
          clientName: 'Maruti Caterers',
          fieldToUpdate: 'location',
          newValue: 'P G Party Plot Harni',
          changes: 'Update location as P G Party Plot Harni',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Update location as P G Party Plot Harni' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockUpdateOrder).toHaveBeenCalledWith('ord-maruti-loc', expect.objectContaining({
        location: 'P G Party Plot Harni',
        address: 'P G Party Plot Harni',
        deliveryAddress: 'P G Party Plot Harni',
      }))
      expect(screen.getByText(/Updated delivery location for \*\*Maruti Caterers\*\*\'s order to \*\*P G Party Plot Harni\*\*/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('updates multiple order fields simultaneously via universal updates dictionary', async () => {
    mockOrders.length = 0
    mockOrders.push({
      id: 'ord-multi-test',
      clientName: 'Maruti Caterers',
      status: 'Confirmed',
      qty: 84,
      rate: 130,
      deliveryTime: '11 AM',
      location: 'Old Venue',
      sku: 'Anjani 200ml',
      notes: '',
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_order',
        text: 'Order updated',
        data: {
          clientName: 'Maruti Caterers',
          updates: {
            qty: 50,
            deliveryTime: '16:00',
            location: 'PG Party Plot',
            sku: 'Bailey 500ml',
            notes: 'Deliver backside',
            paymentMode: 'cash',
          },
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Change Maruti Caterers order to 50 boxes at 4 PM at PG Party Plot' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockUpdateOrder).toHaveBeenCalledWith('ord-multi-test', expect.objectContaining({
        qty: 50,
        totalQty: 50,
        totalAmount: 50 * 130,
        time: '16:00',
        deliveryTime: '16:00',
        location: 'PG Party Plot',
        sku: 'Bailey 500ml',
        notes: 'Deliver backside',
        paymentMode: 'cash',
      }))
      expect(screen.getByText(/Updated Order for Maruti Caterers/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('updates multiple client fields simultaneously via universal client updates dictionary', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_client',
        text: 'Client profile updated',
        data: {
          clientName: 'Bhaveshbhai',
          updates: {
            mobile: '9825099999',
            rate: 125,
            address: 'Karelibaug Vadodara',
          },
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Update Bhaveshbhai phone to 9825099999 and rate to 125' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockUpdateClient).toHaveBeenCalledWith('c3', expect.objectContaining({
        mobile: '9825099999',
        rate: 125,
        address: 'Karelibaug Vadodara',
      }))
      expect(screen.getByText(/Updated Client Profile for Bhaveshbhai/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('marks client as inactive when edit_client specifies inactive', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_client',
        text: 'Client marked inactive',
        data: {
          clientName: 'Bhaveshbhai',
          fieldToUpdate: 'inactive',
          active: false,
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Mark Bhaveshbhai as inactive' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockUpdateClient).toHaveBeenCalledWith('c3', expect.objectContaining({ active: false }))
      expect(screen.getByText(/marked as \*\*Inactive\*\*/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('does NOT mark client as inactive when edit_client is for notes or alias even if active boolean is passed (Feedback 9FCZmqxEJKT2cQCQXUrW)', async () => {
    mockUpdateClient.mockClear()
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_client',
        text: 'Updated notes',
        data: {
          clientName: 'Bhaveshbhai',
          fieldToUpdate: 'notes',
          newValue: 'Alternate name: Jieva Beverages',
          active: false,
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Record alternate name of Bhaveshbhai as Jieva Beverages' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockUpdateClient).toHaveBeenCalledWith('c3', expect.objectContaining({ notes: 'Alternate name: Jieva Beverages' }))
      const calls = mockUpdateClient.mock.calls
      const updatedFields = calls[0][1]
      expect(updatedFields.active).toBeUndefined()
    })

    unmount()
  })

  it('renders interactive Clients Directory card when clients_list tool is returned by AI (Feedbacks 2S3vuaratMl0IUHB5Fzr & NcT363914YMpScyxHQug)', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'clients_list',
        text: 'Clients Directory',
        data: {
          searchTerm: '',
          status: 'active',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'View Clients' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getByText(/Clients Directory/i)).toBeInTheDocument()
      expect(screen.getByText('Jay Ambe')).toBeInTheDocument()
      expect(screen.getByText('Bhaveshbhai')).toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: /Order/i })[0]).toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: /Bill/i })[0]).toBeInTheDocument()
    })

    unmount()
  })

  it('does NOT mutate an unrelated client when edit_client specifies an unknown client name', async () => {
    mockUpdateClient.mockClear()
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_client',
        text: 'Edit client',
        data: {
          clientName: 'Nonexistent XYZ Traders',
          fieldToUpdate: 'mobile',
          newValue: '9898989898',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Update mobile of Nonexistent XYZ Traders to 9898989898' },
    })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(screen.getByText(/Could not find client/i)).toBeInTheDocument()
    })
    expect(mockUpdateClient).not.toHaveBeenCalled()

    unmount()
  })

  it('supports updating isRegular, isDefaulter, and displayName via edit_client without altering active status', async () => {
    mockUpdateClient.mockClear()
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_client',
        text: 'Updated client',
        data: {
          clientName: 'Bhaveshbhai',
          updates: {
            displayName: 'Jieva Beverages (Bhaveshbhai)',
            isRegular: true,
            isDefaulter: false,
          },
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Mark Bhaveshbhai as regular and set display name Jieva Beverages (Bhaveshbhai)' },
    })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockUpdateClient).toHaveBeenCalledWith('c3', expect.objectContaining({
        displayName: 'Jieva Beverages (Bhaveshbhai)',
        isRegular: true,
        isDefaulter: false,
      }))
      const updatedFields = mockUpdateClient.mock.calls[0][1]
      expect(updatedFields.active).toBeUndefined()
    })

    unmount()
  })

  it('updates SKU-specific skuRates when update_price specifies a non-default SKU', async () => {
    mockUpdateClient.mockClear()
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'update_price',
        text: 'Updated Bailey 500ml rate',
        data: {
          clientName: 'Bhaveshbhai',
          rate: 115,
          sku: 'Bailey 500ml',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Set Bailey 500ml rate for Bhaveshbhai to 115' },
    })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockUpdateClient).toHaveBeenCalledWith('c3', expect.objectContaining({
        skuRates: expect.objectContaining({ 'Bailey 500ml': 115 }),
      }))
      const updatedFields = mockUpdateClient.mock.calls[0][1]
      expect(updatedFields.rate).toBeUndefined()
    })

    unmount()
  })

  it('preserves contactPerson, displayName, notes, and regular/defaulter flags when saving create_client card', async () => {
    mockAddClient.mockClear()
    mockAddClient.mockResolvedValueOnce('new-cli-101')
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'create_client',
        text: 'New client detected',
        data: {
          name: 'Jieva Beverages',
          displayName: 'Jieva Beverages - Afzal Mansuri',
          contactPerson: 'Afzal Mansuri',
          mobile: '9825011223',
          address: 'Manjalpur Vadodara',
          rate: 130,
          notes: 'Prefers morning delivery',
          isRegular: true,
          isDefaulter: false,
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Add regular client Jieva Beverages contact Afzal Mansuri 9825011223 Manjalpur rate 130' },
    })
    await fireEvent.submit(input.closest('form'))

    const createBtn = await screen.findByRole('button', { name: /Create Client Now/i })
    fireEvent.click(createBtn)

    await waitFor(() => {
      expect(mockAddClient).toHaveBeenCalledWith(expect.objectContaining({
        name: 'Jieva Beverages',
        displayName: 'Jieva Beverages - Afzal Mansuri',
        contactPerson: 'Afzal Mansuri',
        mobile: '9825011223',
        notes: 'Prefers morning delivery',
        isRegular: true,
        isDefaulter: false,
      }))
    })

    unmount()
  })

  it('wires clients_list Edit button and Add New Client chip to client modal callbacks', async () => {
    const mockOnOpenAddClient = vi.fn()
    const mockOnOpenEditClient = vi.fn()
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'clients_list',
        text: 'Clients Directory',
        data: {
          searchTerm: 'Bhaveshbhai',
          status: 'active',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenAddClient={mockOnOpenAddClient}
        onOpenEditClient={mockOnOpenEditClient}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Find client Bhaveshbhai' },
    })
    await fireEvent.submit(input.closest('form'))

    const editBtn = await screen.findByRole('button', { name: /^Edit$/i })
    fireEvent.click(editBtn)
    expect(mockOnOpenEditClient).toHaveBeenCalledWith(expect.objectContaining({ id: 'c3', name: 'Bhaveshbhai' }))

    const addClientChip = screen.getByRole('button', { name: /Add New Client/i })
    fireEvent.click(addClientChip)
    expect(mockOnOpenAddClient).toHaveBeenCalledTimes(1)

    unmount()
  })

  it('confirms order when edit_order specifies confirm', async () => {
    mockOrders.length = 0
    mockOrders.push({
      id: 'ord-confirm-1',
      clientName: 'Bhaveshbhai',
      status: 'Pending',
      qty: 15,
      rate: 130,
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_order',
        text: 'Order confirmed',
        data: {
          clientName: 'Bhaveshbhai',
          fieldToUpdate: 'confirm',
          newValue: 'Confirmed',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Confirm Bhaveshbhai order' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockUpdateOrder).toHaveBeenCalledWith('ord-confirm-1', expect.objectContaining({ status: 'Confirmed' }))
      expect(screen.getByText(/Order for \*\*Bhaveshbhai\*\* has been \*\*Confirmed\*\*/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('cancels payment when AI returns cancel_payment', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'cancel_payment',
        text: 'Payment cancelled',
        data: {
          clientName: 'Bhaveshbhai',
          amount: 1500,
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: 'Cancel payment of 1500 for Bhaveshbhai' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockDeletePayment).toHaveBeenCalledWith('pay-123')
      expect(screen.getByText(/Payment Cancelled/i)).toBeInTheDocument()
      expect(screen.getByText(/Ledger & outstanding balance have been reversed/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('strictly isolates orders when querying tomorrow orders and never leaks open orders', async () => {
    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
    const tomorrowDate = new Date(Date.now() + 24 * 60 * 60 * 1000)
    const tomorrowStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(tomorrowDate)

    // Setup orders: only today has orders, tomorrow has zero orders
    mockOrders.length = 0
    mockOrders.push(
      { id: 'ord-today-1', clientName: 'Maruti Caterers', status: 'Pending', date: todayStr, deliveryDate: todayStr },
      { id: 'ord-today-2', clientName: 'Kamleshbhai', status: 'Confirmed', date: todayStr, deliveryDate: todayStr }
    )

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'orders_query',
        text: 'Showing orders for tomorrow',
        data: {
          dateFilter: 'tomorrow',
          targetDate: tomorrowStr,
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: "tomorrow's order" },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      // Must show zero orders empty state for tomorrow
      expect(screen.getByText(/No delivery orders scheduled for tomorrow/i)).toBeInTheDocument()
      // Must NEVER display today's pending orders
      expect(screen.queryByText(/Maruti Caterers/i)).not.toBeInTheDocument()
      expect(screen.queryByText(/Kamleshbhai/i)).not.toBeInTheDocument()
    })

    unmount()
  })

  it('records bad output to Firebase with complete details when tiny thumbs down button is clicked', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'chat_reply',
        text: 'Found 12 orders across all dates',
        data: {},
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, {
      target: { value: "tomorrow's order" },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    // Wait for the assistant message to appear
    await waitFor(() => {
      expect(screen.getByText(/Found 12 orders across all dates/i)).toBeInTheDocument()
    })

    // Find the tiny Thumbs Down button on the message bubble
    const thumbsDownBtn = screen.getByRole('button', { name: /^Report Bad Output$/i })
    expect(thumbsDownBtn).toBeInTheDocument()

    // Click the tiny thumbs down button
    fireEvent.click(thumbsDownBtn)

    // Verify addAiFeedback was called with all required bad output details
    await waitFor(() => {
      expect(mockAddAiFeedback).toHaveBeenCalledWith(
        expect.objectContaining({
          rating: 'negative',
          category: 'bad_output',
          tag: 'bad_output',
          userQuery: "tomorrow's order",
          badOutput: expect.objectContaining({
            text: 'Found 12 orders across all dates',
            type: 'chat_reply',
          }),
          runtimeContext: expect.objectContaining({
            activeTab: 'ai',
          }),
          status: 'pending_review',
        })
      )
    })

    // Verify visual update to Reported state
    expect(screen.getByText(/Reported 👎/i)).toBeInTheDocument()

    unmount()
  })

  it('allows user to clear all existing AI feedbacks from the App UI', async () => {
    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    // Open feedback modal
    const feedbackBtn = screen.getByRole('button', { name: /AI Feedback/i })
    fireEvent.click(feedbackBtn)

    // Clear Queue button should be present in the modal
    const clearBtn = screen.getByRole('button', { name: /Clear all feedback records from Firebase/i })
    expect(clearBtn).toBeInTheDocument()

    // Click Clear Queue
    fireEvent.click(clearBtn)

    await waitFor(() => {
      expect(mockClearAllAiFeedbacks).toHaveBeenCalled()
      expect(screen.getByText(/All AI Feedbacks Cleared/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('updates unconfirmed payment draft amount when edit_payment is invoked with Edit to 2', async () => {
    // 1. Initial receive_payment returns draft for Jay Ambe with ₹1
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        data: {
          payerName: 'Jay Ambe',
          amount: 1,
          paymentMode: 'online',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: '1 Rs' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    expect(await screen.findByText(/Payment Receipt Detected: ₹1/i)).toBeInTheDocument()

    // 2. User says "Edit to 2", backend returns edit_payment
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_payment',
        data: {
          amount: 2,
          changes: 'Edit to 2',
        },
      },
    })

    fireEvent.change(input, { target: { value: 'Edit to 2' } })
    await fireEvent.submit(form)

    // Draft card should now show ₹2
    expect(await screen.findByText(/Payment Receipt Detected: ₹2/i)).toBeInTheDocument()

    unmount()
  })

  it('confirms pending payment when user types confirm payment', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        data: {
          payerName: 'Jay Ambe',
          amount: 1500,
          paymentMode: 'online',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Jay Ambe 1500 online' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    expect(await screen.findByText(/Payment Receipt Detected: ₹1,500/i)).toBeInTheDocument()

    // Now user types "confirm payment"
    fireEvent.change(input, { target: { value: 'confirm payment' } })
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockAddPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          clientId: 'c1',
          clientName: 'Jay Ambe',
          amount: 1500,
          method: 'online',
        })
      )
      expect(screen.getByText(/Payment Confirmed & Recorded/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('confirms pending payment when user clicks Confirm & Record Payment chip', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        data: {
          payerName: 'Jay Ambe',
          amount: 3000,
          paymentMode: 'cash',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Jay Ambe paid 3000 cash' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    expect(await screen.findByText(/Payment Receipt Detected: ₹3,000/i)).toBeInTheDocument()

    // Find and click the "Confirm & Record Payment" button
    const confirmButtons = await screen.findAllByRole('button', { name: /Confirm & Record Payment/i })
    expect(confirmButtons.length).toBeGreaterThanOrEqual(1)
    await fireEvent.click(confirmButtons[0])

    await waitFor(() => {
      expect(mockAddPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          clientId: 'c1',
          clientName: 'Jay Ambe',
          amount: 3000,
          method: 'cash',
          accountId: 'counter',
        })
      )
      expect(screen.getByText(/Payment Recorded & Confirmed/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('does not assign a random customer when payerName is empty for payment receipt', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        data: {
          payerName: '',
          amount: 1,
          paymentMode: 'cash',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Payment received 1 Rs' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    expect(await screen.findByText(/Payment Receipt Detected: ₹1/i)).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /-- Select Client --/i })).toBeInTheDocument()

    unmount()
  })

  it('cancels unconfirmed payment draft when cancel_payment is invoked', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        data: {
          payerName: 'Jay Ambe',
          amount: 500,
          paymentMode: 'online',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Jay Ambe 500' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    expect(await screen.findByText(/Payment Receipt Detected: ₹500/i)).toBeInTheDocument()

    // User cancels the draft
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'cancel_payment',
        data: {
          clientName: 'Jay Ambe',
          amount: 500,
        },
      },
    })

    fireEvent.change(input, { target: { value: 'cancel payment' } })
    await fireEvent.submit(form)

    expect(await screen.findByText(/Payment Draft Cancelled/i)).toBeInTheDocument()
    expect(screen.getByText(/No payment was recorded to ledger/i)).toBeInTheDocument()

    unmount()
  })

  it('records operational expense when record_expense is invoked for Loader', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'record_expense',
        data: {
          amount: 500,
          category: 'Loading / Labor',
          note: 'Loader',
          accountId: 'counter',
          date: '2026-11-20',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Record Expense of 500 Rs for Loader' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockAddExpense).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 500,
          category: 'Loading / Labor',
          note: 'Loader',
          accountId: 'counter',
        })
      )
      expect(screen.getByText(/Expense Recorded: ₹500/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('updates expense amount when edit_expense is invoked', async () => {
    mockGetDocs.mockResolvedValueOnce({
      empty: false,
      docs: [{
        id: 'exp-101',
        data: () => ({
          id: 'exp-101',
          amount: 500,
          category: 'Fuel / Transport',
          accountId: 'counter',
          note: 'Petrol',
        }),
      }],
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_expense',
        data: {
          expenseId: 'exp-101',
          amount: 600,
          newAmount: 600,
          oldAmount: 500,
          category: 'Fuel / Transport',
          changes: 'Edit to 600',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Edit expense to 600' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockUpdateAccountExpense).toHaveBeenCalledWith(
        'exp-101',
        expect.objectContaining({
          amount: 600,
          category: 'Fuel / Transport',
        })
      )
      expect(screen.getByText(/Expense Updated/i)).toBeInTheDocument()
      expect(screen.getByText(/₹600/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('deletes expense and refunds balance when cancel_expense is invoked', async () => {
    mockGetDocs.mockResolvedValueOnce({
      empty: false,
      docs: [{
        id: 'exp-202',
        data: () => ({
          id: 'exp-202',
          amount: 300,
          category: 'Maintenance',
          accountId: 'counter',
          note: 'Puncture',
        }),
      }],
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'cancel_expense',
        data: {
          expenseId: 'exp-202',
          amount: 300,
          category: 'Maintenance',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Cancel puncture expense 300' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockDeleteAccountExpense).toHaveBeenCalledWith('exp-202')
      expect(screen.getByText(/Expense Deleted/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('queries expenses and renders summary breakdown when query_expenses is invoked', async () => {
    mockGetDocs.mockResolvedValueOnce({
      empty: false,
      docs: [
        {
          id: 'exp-1',
          data: () => ({
            id: 'exp-1',
            amount: 800,
            category: 'Fuel / Transport',
            accountId: 'counter',
            date: new Date().toISOString().slice(0, 10),
          }),
        },
        {
          id: 'exp-2',
          data: () => ({
            id: 'exp-2',
            amount: 200,
            category: 'Food & Refreshments',
            accountId: 'counter',
            date: new Date().toISOString().slice(0, 10),
          }),
        },
      ],
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'query_expenses',
        data: {
          dateFilter: 'today',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: "Show today's expenses" } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getByText(/Expense Summary/i)).toBeInTheDocument()
      expect(screen.getByText(/₹1,000/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('records cash handover when record_transfer is invoked', async () => {
    mockRecordAccountTransfer.mockResolvedValueOnce({ id: 'transfer-123' })
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'record_transfer',
        data: {
          fromAccountId: 'nilesh',
          toAccountId: 'counter',
          amount: 5000,
          notes: 'Nilesh route cash handover',
          date: '2026-11-20',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Handover 5000 from Nilesh to Counter' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockRecordAccountTransfer).toHaveBeenCalledWith(
        expect.objectContaining({
          fromAccountId: 'nilesh',
          toAccountId: 'counter',
          amount: 5000,
          notes: 'Nilesh route cash handover',
        })
      )
      expect(screen.getByText(/Cash Handover Recorded/i)).toBeInTheDocument()
      expect(screen.getByText(/₹5,000/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('records inward stock when add_stock is invoked', async () => {
    mockAddStockBatch.mockResolvedValueOnce({ id: 'stock-456' })
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'add_stock',
        data: {
          sku: 'Anjani 200ml',
          qty: 200,
          narration: 'Plant delivery',
          date: '2026-11-20',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Add stock 200 boxes Anjani 200ml from factory' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockAddStockBatch).toHaveBeenCalledWith(
        [{ sku: 'Anjani 200ml', qty: 200, rate: 0 }],
        'Plant delivery'
      )
      expect(screen.getByText(/Stock Inward Recorded/i)).toBeInTheDocument()
      expect(screen.getAllByText(/200 boxes/i).length).toBeGreaterThanOrEqual(1)
    })

    unmount()
  })

  it('queries leads and displays matching results when query_leads is invoked', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'query_leads',
        data: {
          area: 'Manjalpur',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Show leads in Manjalpur' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getByText(/Prospective B2B Leads/i)).toBeInTheDocument()
      expect(screen.getByText(/Krishna Hotel/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('records stock damage and leakage when record_stock_damage is invoked', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'record_stock_damage',
        data: {
          sku: 'Anjani 200ml',
          qty: 5,
          reason: 'Transit breakage',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: '5 box 200ml damage thaya chhe' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockAddStockBatch).toHaveBeenCalledWith(
        [{ sku: 'Anjani 200ml', qty: -5, rate: 0 }],
        'Damage / Leakage: Transit breakage'
      )
      expect(screen.getByText(/Stock Damage \/ Leakage Recorded/i)).toBeInTheDocument()
      expect(screen.getByText(/-5 boxes/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('cancels and reverses a cash handover when cancel_transfer is invoked', async () => {
    mockGetDocs.mockResolvedValueOnce({
      empty: false,
      docs: [
        {
          id: 'trans-999',
          data: () => ({
            amount: 5000,
            fromAccountId: 'nilesh',
            toAccountId: 'counter',
            date: new Date(),
          }),
        },
      ],
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'cancel_transfer',
        data: {
          amount: 5000,
          fromAccountId: 'nilesh',
          reason: 'Mistake in entry',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Cancel handover of 5000 from Nilesh' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockDeleteAccountTransfer).toHaveBeenCalledWith('trans-999')
      expect(screen.getByText(/Cash Handover Cancelled & Reversed/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('converts a prospective lead to active client when convert_lead is invoked', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'convert_lead',
        data: {
          leadName: 'Krishna Hotel',
          rate: 125,
          mobile: '9988776655',
          address: 'Manjalpur Vadodara',
          notes: 'Converted from B2B radar',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Convert lead Krishna Hotel to client with rate 125' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(mockAddClient).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Krishna Hotel',
          rate: 125,
          mobile: '9988776655',
        })
      )
      expect(mockUpdateLead).toHaveBeenCalledWith(
        'lead-1',
        expect.objectContaining({ status: 'converted' })
      )
      expect(screen.getByText(/Lead Converted to Customer Client!/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('queries celebrations for today when query_celebrations is invoked', async () => {
    const now = new Date()
    const todayMD = String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0')

    mockGetDocs.mockResolvedValueOnce({
      empty: false,
      docs: [
        {
          id: 'cel-1',
          data: () => ({
            name: 'Jay Ambe Provision',
            birthday: todayMD,
            phone: '9876543210',
          }),
        },
      ],
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'query_celebrations',
        data: {
          period: 'today',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Whose birthday is it today?' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getByText(/Celebrations Today/i)).toBeInTheDocument()
      expect(screen.getByText(/Jay Ambe Provision/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('prepares celebration wish link when send_celebration_wish is invoked', async () => {
    mockGetDocs.mockResolvedValueOnce({
      empty: false,
      docs: [
        {
          id: 'cel-1',
          data: () => ({
            name: 'Jay Ambe Provision',
            phone: '9876543210',
          }),
        },
      ],
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'send_celebration_wish',
        data: {
          contactName: 'Jay Ambe Provision',
          type: 'birthday',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Send birthday wish to Jay Ambe' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getByText(/Celebration Wish Prepared for Jay Ambe Provision/i)).toBeInTheDocument()
      expect(screen.getByText(/Send WhatsApp to Jay Ambe Provision/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('saves celebration contact and prepares wish when add_celebration is invoked', async () => {
    mockGetDocs.mockResolvedValueOnce({
      empty: true,
      docs: [],
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'add_celebration',
        data: {
          name: 'Harshit N Pandya',
          celebrationType: 'anniversary',
          date: 'today',
          phone: '9879011111',
          relation: 'Client',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Harshit N Pandya, Happy Anniversary Today' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getByText((content) => content.includes('Saved to Celebrations Database!'))).toBeInTheDocument()
      expect(screen.getAllByText((content) => content.includes('Harshit N Pandya')).length).toBeGreaterThanOrEqual(1)
      expect(screen.getByText('Send WhatsApp to Harshit N Pandya')).toBeInTheDocument()
    })

    unmount()
  })

  it('updates celebration record when update_celebration is invoked', async () => {
    mockGetDocs.mockResolvedValueOnce({
      empty: false,
      docs: [
        {
          id: 'cel-harshit',
          data: () => ({
            name: 'Harshit N Pandya',
            anniversary: '11-23',
            phone: '9879011111',
            relation: 'Client',
          }),
        },
      ],
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'update_celebration',
        data: {
          contactName: 'Harshit N Pandya',
          fieldToUpdate: 'anniversary',
          newValue: '11-25',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Update Harshit anniversary to 25th Nov' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getByText((content) => content.includes('Updated Celebrations Record for Harshit N Pandya'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('11-25'))).toBeInTheDocument()
    })

    unmount()
  })

  it('creates prospective lead in database when create_lead is invoked', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'create_lead',
        data: {
          name: 'Ramesh Caterers',
          phone: '9825012345',
          area: 'Gotri',
          businessType: 'Caterer',
          notes: 'Requires 50 boxes daily',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Add new lead Ramesh Caterers Gotri 9825012345' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getByText((content) => content.includes('New Prospective Lead Added to Database!'))).toBeInTheDocument()
      expect(screen.getAllByText((content) => content.includes('Ramesh Caterers')).length).toBeGreaterThanOrEqual(1)
      expect(screen.getAllByText((content) => content.includes('9825012345')).length).toBeGreaterThanOrEqual(1)
      expect(screen.getByText('Send WhatsApp to Ramesh Caterers')).toBeInTheDocument()
      expect(screen.getByText('View Leads Tab')).toBeInTheDocument()
    })

    unmount()
  })

  it('confirms celebration in database when user asks "Added to Celebration?"', async () => {
    mockGetDocs.mockResolvedValueOnce({
      empty: false,
      docs: [
        {
          id: 'cel-harshit',
          data: () => ({
            name: 'Harshit N Pandya',
            anniversary: '11-23',
            phone: '9879011111',
            relation: 'Client',
          }),
        },
      ],
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Harshit N Pandya, Happy Anniversary Today' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    fireEvent.change(input, { target: { value: 'Added to Celebration?' } })
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getByText((content) => content.includes('Yes! Harshit N Pandya is saved in Celebrations'))).toBeInTheDocument()
      expect(screen.getByText('View Celebrations Tab')).toBeInTheDocument()
    })

    unmount()
  })

  it('prepares instant delivery invoice action card when generate_invoice is invoked', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'generate_invoice',
        data: {
          clientName: 'Jay Ambe',
          channel: 'whatsapp',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Send invoice to Jay Ambe' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    const pdfBtns = await screen.findAllByRole('button', { name: /Download Invoice PDF/i })
    expect(pdfBtns.length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByRole('button', { name: /WhatsApp Invoice/i }).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByRole('button', { name: /SMS Invoice/i }).length).toBeGreaterThanOrEqual(1)

    unmount()
  })

  it('prepares customer ledger statement report card when generate_statement is invoked', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'generate_statement',
        data: {
          clientName: 'Jay Ambe',
          dateRange: 'current-month',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Show ledger statement for Jay Ambe' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    const stmtBtns = await screen.findAllByRole('button', { name: /Download Statement PDF/i })
    expect(stmtBtns.length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByRole('button', { name: /WhatsApp Statement/i }).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByRole('button', { name: /Ledger/i }).length).toBeGreaterThanOrEqual(1)

    unmount()
  })

  it('prepares driver dispatch delivery roster card when send_roster is invoked', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'send_roster',
        data: {
          targetDate: 'today',
          staffName: 'Nilesh',
          channel: 'whatsapp',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Send today roster to Nilesh' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    const rosterBtns = await screen.findAllByRole('button', { name: /WhatsApp Roster/i })
    expect(rosterBtns.length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByRole('button', { name: /SMS Roster/i }).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByRole('button', { name: /Copy Roster/i }).length).toBeGreaterThanOrEqual(1)

    unmount()
  })

  it('queries driver cash custody and active advances when query_staff_balance is invoked', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'query_staff_balance',
        data: {
          staffName: 'Nilesh',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Nilesh nu ketlu baaki chhe?' } })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(screen.getByText(/Staff Driver Balances & Advances/i)).toBeInTheDocument()
      expect(screen.getByText(/Route Cash Custody/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('updates in-flight draft rate when user types Rate 127 without requiring prior Firestore order', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'order_draft',
        text: 'Drafted order for Twinkle Caterers',
        data: {
          clientId: 'c-twinkle',
          clientName: 'Twinkle Caterers',
          qty: 30,
          rate: 130,
          date: '2026-11-21',
          location: 'reva party plot',
          address: 'reva party plot',
          items: [{ sku: 'Anjani 200ml', qty: 30, rate: 130 }],
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) =>
      content.includes('Ask bot above, type @client')
    )
    fireEvent.change(input, {
      target: { value: 'Twinkle Caterers 30 box reva party plot today' },
    })
    const form = input.closest('form')
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(
        screen.getByText((content) => content.includes('Drafted order for Twinkle Caterers'))
      ).toBeInTheDocument()
    })

    // Now user types "Rate 127"
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_order',
        data: {
          clientName: 'Twinkle Caterers',
          fieldToUpdate: 'rate',
          newValue: '127',
        },
      },
    })

    fireEvent.change(input, { target: { value: 'Rate 127' } })
    await fireEvent.submit(form)

    await waitFor(() => {
      expect(
        screen.getByText((content) => content.includes('Confirm Order Booking'))
      ).toBeInTheDocument()
      expect(
        screen.getByText((content) => content.includes('₹127 / unit'))
      ).toBeInTheDocument()
      expect(
        screen.getAllByText((content) => content.includes('₹3,810')).length
      ).toBeGreaterThanOrEqual(1)
    })

    expect(
      screen.queryByText((content) => content.includes('No open active order found'))
    ).not.toBeInTheDocument()

    unmount()
  })

  it('handles incoming website order request with compound client and order creation', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'compound_action',
        data: {
          client: {
            name: 'Drumil Bhai',
            mobile: '9712636271',
            address: 'Shri rameshwar mahadev temple vadodara',
          },
          order: {
            sku: 'Anjani 200ml',
            qty: 25,
            rate: 130,
            totalAmount: 3250,
            deliveryDate: '2026-11-21',
            deliveryTime: '4:00 PM – 5:00 PM',
            location: 'Shri rameshwar mahadev temple vadodara',
          },
          payment: null,
        },
      },
    })

    const mockOpenOrder = vi.fn()
    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenOrderModal={mockOpenOrder}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, {
      target: {
        value: 'Name: DRUMIL BHAI, Phone: 9712636271, Address: Shri rameshwar mahadev temple, Quantity: 25 Boxes, Time: 4:00 PM – 5:00 PM, Date: 2026-11-21',
      },
    })

    const form = input.closest('form')
    await fireEvent.submit(form)

    // Verify both client details and order details are displayed
    expect(await screen.findByText('Drumil Bhai')).toBeInTheDocument()
    expect(screen.getByText('(9712636271)')).toBeInTheDocument()
    expect(screen.getByText((content) => content.includes('25 × Anjani 200ml'))).toBeInTheDocument()
    expect(screen.getByText((content) => content.includes('@ ₹130'))).toBeInTheDocument()
    expect(screen.getByText('📅 2026-11-21')).toBeInTheDocument()
    expect(screen.getByText('🕒 4:00 PM – 5:00 PM')).toBeInTheDocument()

    // Verify no payment row is displayed when payment is null
    expect(screen.queryByText('₹3,250')).not.toBeInTheDocument()

    // Confirm & Save button is present and clickable
    const saveBtn = screen.getByRole('button', { name: (content) => content.includes('Confirm & Save') })
    expect(saveBtn).toBeInTheDocument()

    await fireEvent.click(saveBtn)
    expect(await screen.findByText((content) => content.includes('Saved Cleanly ✓'))).toBeInTheDocument()

    unmount()
  })

  it('strictly decouples order booking from payment and never records payment when ordering for Shivshakti Caterers', async () => {
    mockAddPayment.mockClear()
    mockAddOrder.mockClear()
    mockAddClient.mockClear()

    // Even if backend accidentally returned a payment object with the order amount:
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'compound_action',
        data: {
          client: {
            name: 'Shivshakti Caterers',
            mobile: '9724112233',
            address: 'Waghodia Road Vadodara',
          },
          order: {
            sku: 'Anjani 200ml',
            qty: 20,
            rate: 130,
            totalAmount: 2600,
            deliveryDate: '2026-11-21',
            deliveryTime: '4:00 PM – 5:00 PM',
            location: 'Waghodia Road Vadodara',
          },
          payment: {
            amount: 2600,
            paymentMode: 'online',
            onlineProvider: 'GPay',
            payerName: 'Shivshakti Caterers',
          },
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, {
      target: {
        value: 'Shivshakti Caterers mobile 9724112233 address Waghodia Road 20 boxes at 130',
      },
    })

    const form = input.closest('form')
    await fireEvent.submit(form)

    // Verify client and order rendered
    expect(await screen.findByText('Shivshakti Caterers')).toBeInTheDocument()
    expect(screen.getByText('(9724112233)')).toBeInTheDocument()
    expect(screen.getByText((content) => content.includes('20 × Anjani 200ml'))).toBeInTheDocument()

    // Deterministic guard dropped the payment: button displays "Confirm & Save Order"
    const saveBtn = screen.getByRole('button', { name: (content) => content.includes('Confirm & Save Order') })
    expect(saveBtn).toBeInTheDocument()

    await fireEvent.click(saveBtn)
    expect(await screen.findByText((content) => content.includes('Saved Cleanly ✓'))).toBeInTheDocument()

    // Assert that order and client were created, but payment was NEVER called!
    expect(mockAddOrder).toHaveBeenCalled()
    expect(mockAddPayment).not.toHaveBeenCalled()

    unmount()
  })

  it('does not falsely assign an unmatched payment receipt payer (ANKUSH NAMDEV) to an unrelated client', async () => {
    mockAddPayment.mockClear()

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        data: {
          payerName: 'ANKUSH NAMDEV',
          amount: 7200,
          paymentMode: 'online',
          onlineProvider: 'UPI',
          notes: 'Paid to ANKUSH NAMDEV',
        },
      },
    })

    const { container, unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const file = new File(['mock receipt'], 'receipt.jpg', { type: 'image/jpeg' })
    const fileInput = container.querySelector('input[type="file"]')
    await userEvent.upload(fileInput, file)
    await fireEvent.submit(container.querySelector('form'))

    expect(await screen.findByText('Payment Receipt')).toBeInTheDocument()
    const clientSelect = screen.getAllByRole('combobox')[0]
    expect(clientSelect.value).toBe('')
    expect(screen.getByRole('option', { name: /-- Select Client -- \(ANKUSH NAMDEV\)/i })).toBeInTheDocument()

    const confirmBtns = screen.getAllByRole('button', { name: /Confirm & Record Payment/i })
    const cardConfirmBtn = confirmBtns.find((b) => b.className.includes('bg-emerald-600'))
    expect(cardConfirmBtn).toBeDisabled()
    expect(mockAddPayment).not.toHaveBeenCalled()

    unmount()
  })

  it('renders Expense Card for outgoing fuel/UPI receipt classified as accounts_cash and logs updated entry', async () => {
    mockCreateBatchAccountEntries.mockClear()

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'accounts_cash',
        data: {
          entries: [
            {
              type: 'expense',
              accountId: 'bank',
              category: 'Fuel / Transport',
              amount: 2000,
              notes: 'Payment made to Shree Sai Petroleum',
            },
          ],
        },
      },
    })

    const { container, unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const file = new File(['fuel receipt'], 'fuel_upi.jpg', { type: 'image/jpeg' })
    await userEvent.upload(container.querySelector('input[type="file"]'), file)
    await fireEvent.submit(container.querySelector('form'))

    expect(await screen.findByText('Expense Card')).toBeInTheDocument()
    expect(screen.getByText('Payment made to Shree Sai Petroleum')).toBeInTheDocument()
    expect(screen.queryByText('Payment Receipt')).not.toBeInTheDocument()

    const catSelect = screen.getByLabelText('Expense category')
    expect(catSelect.value).toBe('Fuel / Transport')
    fireEvent.change(catSelect, { target: { value: 'Maintenance' } })

    const confirmBtn = screen.getByRole('button', { name: /Confirm & Log Entries/i })
    await fireEvent.click(confirmBtn)

    await waitFor(() => {
      expect(mockCreateBatchAccountEntries).toHaveBeenCalledWith([
        expect.objectContaining({
          type: 'expense',
          accountId: 'bank',
          category: 'Maintenance',
          amount: 2000,
          notes: 'Payment made to Shree Sai Petroleum',
        }),
      ])
    })

    unmount()
  })

  it('normalizes flat accounts_cash expense payload into a confirmable expense entry', async () => {
    mockCreateBatchAccountEntries.mockClear()

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'accounts_cash',
        data: {
          type: 'expense',
          accountId: 'bank',
          category: 'Miscellaneous',
          amount: 7200,
          notes: 'Paid to ANKUSH NAMDEV',
        },
      },
    })

    const { container, unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const file = new File(['payout receipt'], 'payout.jpg', { type: 'image/jpeg' })
    await userEvent.upload(container.querySelector('input[type="file"]'), file)
    await fireEvent.submit(container.querySelector('form'))

    expect(await screen.findByText('Expense Card')).toBeInTheDocument()
    expect(screen.getByText('Paid to ANKUSH NAMDEV')).toBeInTheDocument()
    const confirmBtn = screen.getByRole('button', { name: /Confirm & Log Entries/i })
    expect(confirmBtn).toBeEnabled()

    unmount()
  })

  it('renders last 5 inward entries for stock_query without crashing on stockItems', async () => {
    mockStockSummary = { 'Anjani 200ml': 500, 'Bailey 500ml': 120 }
    mockStockEntries = [
      { id: 's-rev', sku: 'Anjani 200ml', qty: 10, type: 'reversal', narration: 'Order Deleted (Reversal)', date: '2026-11-25' },
      { id: 's-out', sku: 'Anjani 200ml', qty: -30, type: 'dispatch', narration: 'Order Delivered', date: '2026-11-25' },
      { id: 's-1', sku: 'Anjani 200ml', qty: 200, type: 'addition', narration: 'Inward Diavera Batch 1', date: '2026-11-24' },
      { id: 's-2', sku: 'Bailey 500ml', qty: 100, type: 'addition', narration: 'Inward Plant 2', date: '2026-11-23' },
    ]

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'stock_query',
        data: {
          sku: 'all',
          movementType: 'inward',
          limit: 5,
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'show last 5 inward entries' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(/Last 2 Inward Entries/i)).toBeInTheDocument()
    expect(screen.getByText('Inward Diavera Batch 1')).toBeInTheDocument()
    expect(screen.getByText('Inward Plant 2')).toBeInTheDocument()
    expect(screen.queryByText('Order Delivered')).not.toBeInTheDocument()
    expect(screen.queryByText(/\[object Object\]/i)).not.toBeInTheDocument()

    mockStockEntries = []
    mockStockSummary = {}
    unmount()
  })

  it('filters query_expenses accurately by this_month and staff accountId without forcing today', async () => {
    const now = new Date()
    const thisMonthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    const earlierDayInMonth = `${thisMonthPrefix}-04`
    const prevMonthObj = new Date(now.getFullYear(), now.getMonth() - 1, 10)
    const prevMonthDay = `${prevMonthObj.getFullYear()}-${String(prevMonthObj.getMonth() + 1).padStart(2, '0')}-10`

    mockGetDocs.mockResolvedValueOnce({
      empty: false,
      docs: [
        {
          id: 'exp-h1',
          data: () => ({
            id: 'exp-h1',
            amount: 1200,
            category: 'Fuel / Transport',
            accountId: 'hiteshbhai',
            note: 'Diesel',
            date: earlierDayInMonth,
          }),
        },
        {
          id: 'exp-h2',
          data: () => ({
            id: 'exp-h2',
            amount: 500,
            category: 'Fuel / Transport',
            accountId: 'counter',
            note: 'Paid to Hiteshbhai for petrol',
            date: earlierDayInMonth,
          }),
        },
        {
          id: 'exp-other',
          data: () => ({
            id: 'exp-other',
            amount: 900,
            category: 'Fuel / Transport',
            accountId: 'nilesh',
            note: 'Nilesh petrol',
            date: earlierDayInMonth,
          }),
        },
        {
          id: 'exp-old',
          data: () => ({
            id: 'exp-old',
            amount: 3000,
            category: 'Fuel / Transport',
            accountId: 'hiteshbhai',
            note: 'Last month fuel',
            date: prevMonthDay,
          }),
        },
      ],
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'query_expenses',
        data: {
          dateFilter: 'this_month',
          targetDate: '',
          category: 'Fuel / Transport',
          accountId: 'hiteshbhai',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'How much I have paid to Hiteshbhai this month for fuel expense' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(screen.getByText(/Expense Summary \(This Month for Hiteshbhai/i)).toBeInTheDocument()
      expect(screen.getByText(/₹1,700/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('renders concise context-aware follow-up prompts on latest assistant turn and executes on tap', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'chat_reply',
        text: 'Maruti Caterers ordered 20 boxes yesterday.',
        followUps: ['Check Maruti dues', 'Tomorrow orders'],
        data: {},
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Status of Maruti Caterers' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(screen.getByText((content) => content.includes('What would you like to do next?'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Check Maruti dues'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Tomorrow orders'))).toBeInTheDocument()
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'chat_reply',
        text: 'Jay Ambe balance is ₹1,500.',
        followUps: ['Send payment reminder'],
        data: {},
      },
    })

    const followUpBtn = screen.getByRole('button', { name: (content) => content.includes('Check Maruti dues') })
    await fireEvent.click(followUpBtn)

    await waitFor(() => {
      expect(screen.getByText((content) => content.includes('Jay Ambe balance is ₹1,500.'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Send payment reminder'))).toBeInTheDocument()
    })

    // Previous turn follow-up pills are hidden once new turn arrives
    expect(screen.queryByRole('button', { name: (content) => content.includes('Tomorrow orders') })).not.toBeInTheDocument()

    unmount()
  })

  it('defers follow-up prompts while order draft awaits confirmation and reveals them after save', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'order_create',
        followUps: ['Check Nilesh roster', 'Check stock'],
        data: {
          clientName: 'Jay Ambe',
          qty: 20,
          deliveryDate: '2026-11-26',
          time: '11 AM',
          items: [{ sku: 'Anjani 200ml', qty: 20, rate: 130 }],
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Book 20 boxes for Jay Ambe' } })
    await fireEvent.submit(input.closest('form'))

    const confirmBtn = await screen.findByRole('button', { name: (content) => content.includes('Confirm Order Now') })
    expect(confirmBtn).toBeInTheDocument()

    // While unconfirmed draft is active, follow-up strip stays deferred
    expect(screen.queryByText((content) => content.includes('What would you like to do next?'))).not.toBeInTheDocument()

    await fireEvent.click(confirmBtn)

    await waitFor(() => {
      expect(screen.getByText((content) => content.includes('What would you like to do next?'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Check Nilesh roster'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Check stock'))).toBeInTheDocument()
    })

    unmount()
  })

  it('preserves pasted Google Maps URL into mapLink when order_create is confirmed', async () => {
    mockAddOrder.mockClear()
    const gmapsUrl = 'https://maps.app.goo.gl/siwMf2vgrdWZHWom9?g_st=iw'

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'order_create',
        data: {
          clientName: 'Jay Ambe',
          qty: 20,
          deliveryDate: '2026-11-26',
          time: '11 AM',
          location: gmapsUrl,
          items: [{ sku: 'Anjani 200ml', qty: 20, rate: 130 }],
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: `Jay Ambe 20 box ${gmapsUrl}` } })
    await fireEvent.submit(input.closest('form'))

    const confirmBtn = await screen.findByRole('button', { name: (content) => content.includes('Confirm Order Now') })
    await fireEvent.click(confirmBtn)

    await waitFor(() => {
      expect(mockAddOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          mapLink: gmapsUrl,
          location: gmapsUrl,
          address: gmapsUrl,
        })
      )
    })

    unmount()
  })

  it('carries follow-up prompts onto payment_confirmed message after confirming payment receipt via button', async () => {
    mockAddPayment.mockClear()

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        followUps: ['Check Jay Ambe dues', 'Today collections'],
        data: {
          payerName: 'Jay Ambe',
          amount: 5625,
          paymentMode: 'online',
          onlineProvider: 'Google Pay',
          utr: '669694709088',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Jay Ambe paid 5625 via Google Pay' } })
    await fireEvent.submit(input.closest('form'))

    const confirmButtons = await screen.findAllByRole('button', { name: (content) => content.includes('Confirm & Record Payment') })
    expect(confirmButtons.length).toBeGreaterThanOrEqual(1)

    // Hidden while draft is unconfirmed
    expect(screen.queryByText((content) => content.includes('What would you like to do next?'))).not.toBeInTheDocument()

    // Click the card button (last button if chip is also rendered)
    await fireEvent.click(confirmButtons[confirmButtons.length - 1])

    await waitFor(() => {
      expect(mockAddPayment).toHaveBeenCalled()
      expect(screen.getByText((content) => content.includes('Payment Recorded & Confirmed'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('What would you like to do next?'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Check Jay Ambe dues'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Today collections'))).toBeInTheDocument()
    })

    unmount()
  })

  it('carries follow-up prompts onto payment_confirmed message after confirming payment receipt via text', async () => {
    mockAddPayment.mockClear()

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        followUps: ['Check Jay Ambe dues', 'Today collections'],
        data: {
          payerName: 'Jay Ambe',
          amount: 1500,
          paymentMode: 'online',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Jay Ambe 1500 online' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(screen.getByText((content) => content.includes('Payment Receipt Detected'))).toBeInTheDocument()
    })

    // Hidden while draft is unconfirmed
    expect(screen.queryByText((content) => content.includes('What would you like to do next?'))).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'confirm payment' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockAddPayment).toHaveBeenCalled()
      expect(screen.getByText((content) => content.includes('Payment Confirmed & Recorded'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('What would you like to do next?'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Check Jay Ambe dues'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Today collections'))).toBeInTheDocument()
    })

    unmount()
  })

  it('reveals follow-up prompts on accounts_cash card once entries are confirmed', async () => {
    mockCreateBatchAccountEntries.mockClear()

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'accounts_cash',
        followUps: ['Check bank balance', 'Today expenses'],
        data: {
          docType: 'accounts_cash',
          entries: [
            {
              type: 'expense',
              accountId: 'bank',
              category: 'Fuel / Transport',
              amount: 500,
              notes: 'Paid to HP Petroleum',
            },
          ],
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Fuel receipt 500' } })
    await fireEvent.submit(input.closest('form'))

    const confirmBtn = await screen.findByRole('button', { name: (content) => content.includes('Confirm & Log Entries') })
    expect(confirmBtn).toBeInTheDocument()

    // Hidden while draft is unconfirmed
    expect(screen.queryByText((content) => content.includes('What would you like to do next?'))).not.toBeInTheDocument()

    await fireEvent.click(confirmBtn)

    await waitFor(() => {
      expect(mockCreateBatchAccountEntries).toHaveBeenCalled()
      expect(screen.getByText((content) => content.includes('What would you like to do next?'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Check bank balance'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Today expenses'))).toBeInTheDocument()
    })

    unmount()
  })

  it('returns all 3 open deliveries for today even when orders have stale deliveryDate values', async () => {
    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
    const yesterdayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
      new Date(Date.now() - 24 * 60 * 60 * 1000),
    )

    mockOrders.length = 0
    mockOrders.push(
      { id: 'ord-delivered', clientName: 'Jaybhai', status: 'Delivered', date: todayStr, deliveryDate: '2026-11-06', qty: 45 },
      { id: 'ord-open-1', clientName: 'RajeshKPandya', status: 'Confirmed', date: todayStr, deliveryDate: todayStr, qty: 60 },
      { id: 'ord-open-2', clientName: 'Radhe Heights', status: 'Confirmed', date: todayStr, deliveryDate: yesterdayStr, qty: 10 },
      { id: 'ord-open-3', clientName: 'Vedant Shah', status: 'Confirmed', date: todayStr, deliveryDate: yesterdayStr, qty: 10 },
      { id: 'ord-future', clientName: 'Dhanlaxmi Caterers', status: 'Confirmed', date: '2099-12-01', deliveryDate: '2099-11-01', qty: 60 },
    )

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'orders_query',
        text: '',
        data: {
          dateFilter: 'today',
          targetDate: todayStr,
          status: 'open',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Open deliveries of today?' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText('RajeshKPandya')).toBeInTheDocument()
    expect(screen.getByText('Radhe Heights')).toBeInTheDocument()
    expect(screen.getByText('Vedant Shah')).toBeInTheDocument()
    expect(screen.queryByText('Jaybhai')).not.toBeInTheDocument()
    expect(screen.queryByText('Dhanlaxmi Caterers')).not.toBeInTheDocument()

    unmount()
  })

  it('marks deliveries step by step when sequential is true and offers content-aware next prompts without duplicate chips', async () => {
    mockUpdateOrder.mockClear()
    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())

    mockOrders.length = 0
    mockOrders.push(
      { id: 'seq-1', clientName: 'RajeshKPandya', status: 'Confirmed', date: todayStr, qty: 60, sku: 'Anjani 200ml' },
      { id: 'seq-2', clientName: 'Radhe Heights', status: 'Confirmed', date: todayStr, qty: 10, sku: 'Anjani 200ml' },
      { id: 'seq-3', clientName: 'Vedant Shah', status: 'Confirmed', date: todayStr, qty: 10, sku: 'Anjani 200ml' },
    )

    // Turn 1: User asks "Mark delivered one by one"
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'mark_orders_delivered',
        followUps: ['Check Maruti dues'],
        data: {
          clientNames: [],
          targetDate: todayStr,
          sequential: true,
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Mark delivered one by one' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockUpdateOrder).toHaveBeenCalledTimes(1)
      expect(mockUpdateOrder).toHaveBeenCalledWith('seq-1', expect.objectContaining({ status: 'Delivered' }))
    })
    expect(mockUpdateOrder).not.toHaveBeenCalledWith('seq-2', expect.anything())
    expect(mockUpdateOrder).not.toHaveBeenCalledWith('seq-3', expect.anything())

    // Single follow-up ask row only ("What would you like to do next?"), zero duplicate "View Remaining Orders" or unrelated "Maruti"
    expect(screen.getByText((content) => content.includes('What would you like to do next?'))).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /View Remaining Orders/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/Check Maruti dues/i)).not.toBeInTheDocument()

    // Update mock store state as Firestore listener would after step 1
    mockOrders[0].status = 'Delivered'

    const nextBtn1 = screen.getByRole('button', { name: (content) => content.includes('Mark Radhe Heights delivered') })
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'mark_orders_delivered',
        data: {
          clientNames: ['Radhe Heights'],
          targetDate: todayStr,
          sequential: true,
        },
      },
    })

    await fireEvent.click(nextBtn1)

    await waitFor(() => {
      expect(mockUpdateOrder).toHaveBeenCalledTimes(2)
      expect(mockUpdateOrder).toHaveBeenCalledWith('seq-2', expect.objectContaining({ status: 'Delivered' }))
    })

    mockOrders[1].status = 'Delivered'

    const nextBtn2 = await screen.findByRole('button', { name: (content) => content.includes('Mark Vedant Shah delivered') })
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'mark_orders_delivered',
        data: {
          clientNames: ['Vedant Shah'],
          targetDate: todayStr,
          sequential: true,
        },
      },
    })

    await fireEvent.click(nextBtn2)

    await waitFor(() => {
      expect(mockUpdateOrder).toHaveBeenCalledTimes(3)
      expect(mockUpdateOrder).toHaveBeenCalledWith('seq-3', expect.objectContaining({ status: 'Delivered' }))
      expect(screen.getByText(/All deliveries for/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('hides redundant navigation chips when What would you like to do next? followUps are shown', async () => {
    mockAddPayment.mockClear()

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        followUps: ['Check Jay Ambe dues', 'Today collections'],
        data: {
          payerName: 'Jay Ambe',
          amount: 1200,
          paymentMode: 'cash',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Jay Ambe 1200 cash' } })
    await fireEvent.submit(input.closest('form'))

    const confirmButtons = await screen.findAllByRole('button', { name: (content) => content.includes('Confirm & Record Payment') })
    await fireEvent.click(confirmButtons[confirmButtons.length - 1])

    await waitFor(() => {
      expect(screen.getByText((content) => content.includes('What would you like to do next?'))).toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Check Jay Ambe dues'))).toBeInTheDocument()
    })

    // Redundant static "View Ledger" navigation chip should NOT appear alongside followUps
    expect(screen.queryByRole('button', { name: 'View Ledger' })).not.toBeInTheDocument()

    unmount()
  })

  it('handles deliveryContactPerson across AI order_create, edit_order, and send_roster', async () => {
    mockAddOrder.mockClear()
    mockUpdateOrder.mockClear()

    // 1. order_create with deliveryContactPerson
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'order_create',
        data: {
          clientName: 'Jay Ambe',
          qty: 25,
          deliveryDate: '2026-11-26',
          time: '11 AM',
          location: 'Gotri Party Plot',
          deliveryContactPerson: 'Sureshbhai Patel',
          items: [{ sku: 'Anjani 200ml', qty: 25, rate: 130 }],
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText((content) => content.includes('Ask bot above'))
    fireEvent.change(input, { target: { value: 'Jay Ambe 25 box Gotri Party Plot contact Sureshbhai Patel' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(/Contact: Sureshbhai Patel/i)).toBeInTheDocument()
    const confirmOrderBtn = screen.getByRole('button', { name: (content) => content.includes('Confirm Order Now') })
    await fireEvent.click(confirmOrderBtn)

    await waitFor(() => {
      expect(mockAddOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          deliveryContactPerson: 'Sureshbhai Patel',
        })
      )
    })

    // 2. Live order with deliveryContactPerson appears in send_roster and can be edited
    mockOrders.length = 0
    mockOrders.push({
      id: 'ord-dc-1',
      clientName: 'Jay Ambe',
      status: 'Confirmed',
      date: '2026-11-26',
      time: '11:00',
      address: 'Gotri Party Plot',
      deliveryContactPerson: 'Sureshbhai Patel',
      qty: 25,
      rate: 130,
      items: [{ sku: 'Anjani 200ml', qty: 25, rate: 130 }],
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'send_roster',
        data: {
          targetDate: '2026-11-26',
          staffName: 'Nilesh',
        },
      },
    })

    fireEvent.change(input, { target: { value: 'Send today roster to Nilesh' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(/Dispatch Roster \(2026-11-26\)/i)).toBeInTheDocument()
    const contactLines = screen.getAllByText(/Contact: Sureshbhai Patel/i)
    expect(contactLines.length).toBeGreaterThanOrEqual(2)

    const waOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const waButtons = screen.getAllByRole('button', { name: 'WhatsApp Roster' })
    fireEvent.click(waButtons[waButtons.length - 1])
    expect(waOpenSpy).toHaveBeenCalled()
    expect(decodeURIComponent(waOpenSpy.mock.calls[0][0])).toContain('Delivery Contact:* Sureshbhai Patel')
    waOpenSpy.mockRestore()

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_order',
        data: {
          clientName: 'Jay Ambe',
          fieldToUpdate: 'deliveryContactPerson',
          newValue: 'Maheshbhai Shah',
        },
      },
    })

    fireEvent.change(input, { target: { value: 'Change Jay Ambe delivery contact person to Maheshbhai Shah' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockUpdateOrder).toHaveBeenCalledWith(
        'ord-dc-1',
        expect.objectContaining({
          deliveryContactPerson: 'Maheshbhai Shah',
        })
      )
    })

    unmount()
  })

  it('renders dispatch_roster with zero duplicate top action chips, non-overlapping header, and followUps below', async () => {
    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
    mockOrders.length = 0
    mockOrders.push({
      id: 'ord-harm-1',
      clientName: 'Hashmukhbhai',
      qty: 100,
      sku: 'Anjani 200ml',
      items: [{ sku: 'Anjani 200ml', qty: 100, rate: 130 }],
      deliveryDate: todayStr,
      date: todayStr,
      status: 'Pending',
      address: 'N',
      deliveryContactPerson: 'MUKESHBHAI 7778073222',
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'send_roster',
        data: {
          targetDate: todayStr,
          staffName: 'Nilesh',
          channel: 'whatsapp',
        },
        followUps: ['Check Nilesh balance', "View today's orders", 'Check stock'],
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Send roster to nilesh' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(new RegExp(`Dispatch Roster \\(${todayStr}\\)`, 'i'))).toBeInTheDocument()
    // Singular stop grammar & non-overlapping flex-wrap header
    expect(screen.getByText(/1 stop \(100 bxs\)/i)).toBeInTheDocument()
    // Exactly ONE set of action buttons (inside card, ZERO duplicate floating top pills)
    expect(screen.getAllByRole('button', { name: 'WhatsApp Roster' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'SMS Roster' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Copy Roster' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'View Orders' })).not.toBeInTheDocument()
    // Contextual "What would you like to do next?" still appears harmoniously below card
    expect(screen.getByText(/What would you like to do next\?/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Check Nilesh balance/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /View today's orders/i })).toBeInTheDocument()

    unmount()
  })

  it('re-analyzes prior user-uploaded photo when inspect_prior_image is returned for Take from above image', async () => {
    const { container, unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    // 1. User uploads photo -> classified initially as receive_payment
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        data: {
          payerName: 'Kantilal Bhogilal Pandya',
          amount: 5625,
          paymentMode: 'online',
          notes: 'Trinetra party plot waghodiya',
        },
      },
    })

    const fileInput = container.querySelector('input[type="file"]')
    const mockFile = new File(['mock'], 'receipt.jpg', { type: 'image/jpeg' })
    await userEvent.upload(fileInput, mockFile)
    const form = container.querySelector('form')
    await fireEvent.submit(form)

    expect(await screen.findByText(/Payment Receipt Detected: ₹5,625/i)).toBeInTheDocument()

    // 2. Follow-up: "Take from above image" -> backend emits inspect_prior_image -> drawer re-invokes with cached base64 & forceIntent: 'order'
    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'inspect_prior_image',
          data: {
            imageRefId: 'img-1',
            targetIntent: 'create_order',
            instructions: 'Book order from the uploaded photo, not payment',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'retail_sales',
          data: {
            summary: { totalOrders: 1, totalQty: 43, date: '2026-11-27' },
            sales: [
              {
                clientName: 'Kantilal Bhogilal Pandya',
                address: 'Trinetra party plot waghodiya',
                deliveryDate: '2026-11-27',
                deliveryTime: '11 AM',
                items: [{ sku: 'Anjani 200ml', qty: 43, rate: 130, unit: 'Box' }],
              },
            ],
          },
          followUps: ['Confirm order now'],
        },
      })

    const inputAfterUpload = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(inputAfterUpload, { target: { value: 'Take from above image' } })
    await fireEvent.submit(inputAfterUpload.closest('form'))

    const orderReadyEls = await screen.findAllByText(/1 Order Ready/i)
    expect(orderReadyEls.length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText(/Trinetra party plot waghodiya/i)).toBeInTheDocument()

    // Assert metadata was passed on text turn & base64 + forceIntent:'order' on re-scan call
    const textTurnPayload = mockHttpsCallableResponse.mock.calls[1][0]
    expect(textTurnPayload.recentUploadedImages).toHaveLength(1)
    expect(textTurnPayload.recentUploadedImages[0].imageRefId).toBe('img-1')

    const reinspectPayload = mockHttpsCallableResponse.mock.calls[2][0]
    expect(reinspectPayload.forceIntent).toBe('order')
    expect(reinspectPayload.imageBase64).toBeTruthy()

    unmount()
  })

  it('rejects shared-surname LLM substitution on order_create (Jay patel vs Himanshu Patel)', async () => {
    mockExtraClients = [{ id: 'c-hp', name: 'Himanshu Patel', mobile: '8128726952' }]

    try {
      mockHttpsCallableResponse.mockResolvedValueOnce({
        data: {
          type: 'order_create',
          data: {
            clientName: 'Himanshu Patel',
            qty: 50,
            sku: 'Anjani 200ml',
            rate: 130,
            address: 'Trinetra Party Plot',
            location: 'Trinetra Party Plot',
            deliveryDate: '2026-11-27',
            time: 'now',
          },
        },
      })

      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          onClose={() => {}}
          onNavigateTab={() => {}}
        />
      )

      const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
      fireEvent.change(input, { target: { value: 'Jay patel trinetra party plot 50 Box now' } })
      await fireEvent.submit(input.closest('form'))

      const jayMatches = await screen.findAllByText(/For Jay Patel/i)
      expect(jayMatches.length).toBeGreaterThanOrEqual(1)
      expect(screen.queryByText(/For Himanshu Patel/i)).not.toBeInTheDocument()

      unmount()
    } finally {
      mockExtraClients = []
    }
  })

  it('updates unconfirmed order_draft time in place without saving prematurely and passes updated time to Open Form', async () => {
    mockAddOrder.mockClear()
    const onOpenOrderModal = vi.fn()

    // 1. Create order draft at 11 AM
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'order_create',
        data: {
          clientName: 'Jay Ambe',
          qty: 20,
          sku: 'Anjani 200ml',
          rate: 130,
          time: '11 AM',
          deliveryDate: '2026-11-28',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenOrderModal={onOpenOrderModal}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Jay Ambe 20 box tomorrow 11 AM' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(/11 AM/i)).toBeInTheDocument()

    // 2. Edit time to 5 PM BEFORE confirmation (even if AI summary includes "booked") -> must NOT call addOrder
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'edit_order',
        data: {
          clientName: 'Jay Ambe',
          changes: 'change time of booked order to 5 PM',
          fieldToUpdate: 'time',
          newValue: '5 PM',
        },
      },
    })

    fireEvent.change(input, { target: { value: 'change time to 5 PM' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(/Confirm Order Booking — Draft Updated for Jay Ambe/i)).toBeInTheDocument()
    expect(mockAddOrder).not.toHaveBeenCalled()

    // Also verify update_time updates draft in place cleanly
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'update_time',
        data: {
          clientName: 'Jay Ambe',
          time: '6 PM',
        },
      },
    })

    fireEvent.change(input, { target: { value: 'make it 6 PM' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(/⏰ 6 PM/i)).toBeInTheDocument()
    expect(mockAddOrder).not.toHaveBeenCalled()

    // Only ONE Open Form button exists and clicking it passes edited time + _aiDraftMsgId
    const openFormBtns = screen.getAllByRole('button', { name: 'Open Form' })
    expect(openFormBtns).toHaveLength(1)
    fireEvent.click(openFormBtns[0])

    expect(onOpenOrderModal).toHaveBeenCalledTimes(1)
    expect(onOpenOrderModal.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        clientName: 'Jay Ambe',
        deliveryTime: '6 PM',
        time: '18:00',
        _aiDraftMsgId: expect.any(String),
      })
    )

    unmount()
  })

  it('restores active AI chat messages and typed input across remount via sessionStorage', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'chat_reply',
        text: 'Hello! All 3 deliveries are open today.',
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByPlaceholderText(/Ask bot above, type @client/i)
    fireEvent.change(input, { target: { value: 'Check open deliveries' } })
    await fireEvent.submit(input.closest('form'))
    expect(await screen.findByText(/All 3 deliveries are open today/i)).toBeInTheDocument()

    // User types a half-finished draft before switching Android app
    fireEvent.change(input, { target: { value: 'Maruti 40 box tomorrow' } })
    unmount()

    // Simulated remount (e.g., after OS discarded background tab) restores both message thread & typed input
    const remounted = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )
    expect(screen.getByText(/All 3 deliveries are open today/i)).toBeInTheDocument()
    expect(screen.getByDisplayValue('Maruti 40 box tomorrow')).toBeInTheDocument()
    remounted.unmount()
  })

  it('renders retail_sales without duplicate prose or duplicate header CTAs, preserves mapLink, and reveals followUps after Confirm', async () => {
    mockCreateBatchSales.mockClear()
    const onNavigateTab = vi.fn()
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'retail_sales',
        data: {
          summary: { totalOrders: 1, totalQty: 1, date: '2026-11-30' },
          sales: [
            {
              clientName: 'Akshar Imperial',
              mobile: '9898792650',
              address: 'Akshar Imperial, Vadodara',
              mapLink: 'https://maps.app.goo.gl/yVFSp8JAw148AbEb7',
              date: '2026-11-30',
              deliveryDate: '2026-11-30',
              deliveryTime: '11 AM',
              items: [{ sku: 'Anjani 200ml', qty: 1, rate: 145, unit: 'Box' }],
              totalAmount: 145,
              paymentMode: 'credit',
              notes: '',
            },
          ],
        },
        followUps: ['Open orders tab', 'Check stock level'],
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={onNavigateTab}
      />
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, {
      target: { value: '+91 98987 92650 Akshar Imperial https://maps.app.goo.gl/yVFSp8JAw148AbEb7 Rate 145' },
    })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText('1 Order Ready')).toBeInTheDocument()
    // Zero duplicate prose summary above card and zero duplicate header Confirm Now CTA
    expect(screen.queryByText('Confirm Now')).not.toBeInTheDocument()
    const confirmButtons = screen.getAllByRole('button', { name: 'Confirm & Log Orders (₹145)' })
    expect(confirmButtons).toHaveLength(1)

    // Interactive map pin badge preserves exact Google Maps URL
    const mapAnchor = screen.getByTitle('https://maps.app.goo.gl/yVFSp8JAw148AbEb7')
    expect(mapAnchor).toHaveAttribute('href', 'https://maps.app.goo.gl/yVFSp8JAw148AbEb7')

    fireEvent.click(confirmButtons[0])

    await waitFor(() => expect(mockCreateBatchSales).toHaveBeenCalledTimes(1))
    const passedSales = mockCreateBatchSales.mock.calls[0][0]
    expect(passedSales[0].mapLink).toBe('https://maps.app.goo.gl/yVFSp8JAw148AbEb7')

    const viewBtns = await screen.findAllByText('Orders Confirmed! View in Orders Tab ➔')
    expect(viewBtns).toHaveLength(1)
    expect(screen.queryByText('View in Orders ➔')).not.toBeInTheDocument()
    expect(await screen.findByText((content) => content.includes('Open orders tab'))).toBeInTheDocument()
    expect(screen.getByText((content) => content.includes('Check stock level'))).toBeInTheDocument()

    unmount()
  })

  it('renders accounts_cash without duplicate prose, Confirm Now button, or wrong footer label', async () => {
    mockCreateBatchAccountEntries.mockClear()
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'accounts_cash',
        data: {
          summary: { totalInward: 0, totalOutward: 500, entryCount: 1, date: '2026-11-30' },
          entries: [
            {
              type: 'expense',
              accountId: 'nilesh',
              category: 'Fuel / Petrol',
              amount: 500,
              notes: 'Petrol',
            },
          ],
        },
        followUps: ['Check daily cash balance'],
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Nilesh petrol 500' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText('Expense Card')).toBeInTheDocument()
    expect(screen.queryByText('Confirm Now')).not.toBeInTheDocument()
    expect(screen.queryByText('Catering & Retail Orders')).not.toBeInTheDocument()
    expect(screen.getByText('Accounts & Cash Entries')).toBeInTheDocument()

    const confirmBtn = screen.getByRole('button', { name: 'Confirm & Log Entries (₹500)' })
    fireEvent.click(confirmBtn)
    await waitFor(() => expect(mockCreateBatchAccountEntries).toHaveBeenCalledTimes(1))
    expect(await screen.findByText((content) => content.includes('Check daily cash balance'))).toBeInTheDocument()

    unmount()
  })

  it('consolidateRetailSales preserves mapLink when present in mapLink or notes', () => {
    const result = consolidateRetailSales(
      [
        {
          clientName: 'Akshar Imperial',
          mobile: '9898792650',
          address: 'Akshar Imperial, Vadodara',
          date: '2026-11-30',
          items: [{ sku: 'Anjani 200ml', qty: 1, rate: 145, unit: 'Box' }],
          notes: 'https://maps.app.goo.gl/yVFSp8JAw148AbEb7',
        },
      ],
      [],
      [],
      '2026-11-30'
    )
    expect(result).toHaveLength(1)
    expect(result[0].mapLink).toBe('https://maps.app.goo.gl/yVFSp8JAw148AbEb7')
  })

  it('preserves Send WhatsApp and Pick Contact buttons alongside followUps on send_celebration_wish while hiding nav chips', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    try {
      mockGetDocs.mockResolvedValueOnce({
        docs: [
          {
            id: 'cel-1',
            data: () => ({ name: 'Rajesh A Joshi', phone: '+91 98765 43210', relation: 'Friend' }),
          },
        ],
      })
      mockHttpsCallableResponse.mockResolvedValueOnce({
        data: {
          type: 'send_celebration_wish',
          data: { contactName: 'Rajesh A Joshi', type: 'anniversary' },
          followUps: ['Update relation', 'View upcoming birthdays'],
        },
      })

      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          onClose={() => {}}
          onNavigateTab={() => {}}
        />
      )

      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'Send anniversary wish to Rajesh A Joshi' } })
      await fireEvent.submit(input.closest('form'))

      const waBtn = await screen.findByRole('button', { name: 'Send WhatsApp to Rajesh A Joshi' })
      expect(waBtn).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'View Celebrations' })).not.toBeInTheDocument()
      expect(screen.getByText((content) => content.includes('Update relation'))).toBeInTheDocument()

      fireEvent.click(waBtn)
      expect(openSpy).toHaveBeenCalledTimes(1)
      expect(openSpy.mock.calls[0][0].startsWith('https://wa.me/919876543210?text=')).toBe(true)

      // Missing phone number also preserves Pick from Phone Contacts alongside followUps
      mockGetDocs.mockResolvedValueOnce({ docs: [] })
      mockHttpsCallableResponse.mockResolvedValueOnce({
        data: {
          type: 'send_celebration_wish',
          data: { contactName: 'Neha Verma', type: 'birthday' },
          followUps: ['View celebrations'],
        },
      })

      fireEvent.change(input, { target: { value: 'Send birthday wish to Neha Verma' } })
      await fireEvent.submit(input.closest('form'))

      expect(await screen.findByRole('button', { name: 'Send WhatsApp to Neha Verma' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '📇 Pick from Phone Contacts' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'View Celebrations' })).not.toBeInTheDocument()

      unmount()
    } finally {
      openSpy.mockRestore()
    }
  })

  it('preserves Send WhatsApp and Pick Contact alongside followUps on add_celebration and create_lead', async () => {
    mockGetDocs.mockResolvedValueOnce({ docs: [] })
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'add_celebration',
        data: { name: 'Kiran Dave', celebrationType: 'anniversary', date: '11-30', relation: 'Friend' },
        followUps: ['Send anniversary wish'],
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Marriage Anniversary of Kiran Dave' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByRole('button', { name: 'Send WhatsApp to Kiran Dave' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '📇 Pick from Phone Contacts' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'View Celebrations Tab' })).not.toBeInTheDocument()
    expect(screen.getByText((content) => content.includes('Send anniversary wish'))).toBeInTheDocument()

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'create_lead',
        data: { name: 'Royal Banquet', area: 'Alkapuri', businessType: 'Banquet' },
        followUps: ['View all leads'],
      },
    })

    fireEvent.change(input, { target: { value: 'Add lead Royal Banquet Alkapuri' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByRole('button', { name: 'Send WhatsApp to Royal Banquet' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '📇 Pick from Phone Contacts' })).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'View Leads Tab' })).not.toBeInTheDocument()

    unmount()
  })

  it('handles vendor_bill with canonical and fallback schema, preserves item rate, and inwards canonical SKUs', async () => {
    mockAddStockBatch.mockClear()
    mockHttpsCallableResponse.mockReset()
    const istToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())

    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'vendor_bill',
          data: {
            supplierName: 'Dievera Beverages',
            invoiceNumber: 'INV-908',
            items: [
              { sku: 'Bailey 1L', qty: 40, rate: 108, unit: 'Case / Box' },
              { sku: 'petli', qty: 25, rate: 95 },
            ],
            totalAmount: 6695,
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'chat_reply',
          text: 'Noted!',
        },
      })

    const { container, unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const fileInput = container.querySelector('input[type="file"]')
    const billFile = new File(['bill'], 'vendor-bill.jpg', { type: 'image/jpeg' })
    await userEvent.upload(fileInput, billFile)
    expect(await screen.findByAltText('Selected bill')).toBeInTheDocument()

    const input = screen.getByRole('textbox')
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText('Dievera Beverages')).toBeInTheDocument()
    expect(screen.getByText('Bill #INV-908 • ' + istToday + ' • ₹6,695')).toBeInTheDocument()
    expect(screen.getByText('Bailey 1 Liter')).toBeInTheDocument()
    expect(screen.getByText('Anjani 200ml')).toBeInTheDocument()
    expect(screen.getByText('Case / Box • ₹108')).toBeInTheDocument()
    expect(screen.getByText('Box • ₹95')).toBeInTheDocument()

    // Confirm inward preserves rate and canonical SKU
    const inwardBtn = screen.getByRole('button', { name: 'Confirm & Inward to Stock' })
    fireEvent.click(inwardBtn)
    await waitFor(() => expect(mockAddStockBatch).toHaveBeenCalledTimes(1))
    expect(mockAddStockBatch.mock.calls[0][0]).toEqual([
      { sku: 'Bailey 1 Liter', qty: 40, rate: 108, narration: 'Vendor Bill INV-908 (Dievera Beverages) - Bailey 1 Liter' },
      { sku: 'Anjani 200ml', qty: 25, rate: 95, narration: 'Vendor Bill INV-908 (Dievera Beverages) - Anjani 200ml' },
    ])

    // Subsequent turn serializes vendorName cleanly into conversationHistory
    fireEvent.change(input, { target: { value: 'Check stock' } })
    await fireEvent.submit(input.closest('form'))
    await waitFor(() => expect(mockHttpsCallableResponse).toHaveBeenCalledTimes(2))
    const historySent = mockHttpsCallableResponse.mock.calls[1][0].conversationHistory
    expect(historySent.some((m) => m.text.includes('Dievera Beverages'))).toBe(true)

    unmount()
  })

  it('defers follow-up prompts on order_draft_updated while the order draft remains unconfirmed', async () => {
    mockAddOrder.mockClear()
    mockHttpsCallableResponse.mockReset()
    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'order_create',
          data: {
            clientName: 'Jay Ambe',
            qty: 15,
            sku: 'Anjani 200ml',
            rate: 130,
            time: '11 AM',
            deliveryDate: '2026-11-30',
          },
          followUps: ['Check Jay Ambe dues'],
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'edit_order',
          data: {
            clientName: 'Jay Ambe',
            fieldToUpdate: 'time',
            newValue: '5 PM',
          },
          followUps: ['Send roster to driver'],
        },
      })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Jay Ambe 15 box 11 AM' } })
    await fireEvent.submit(input.closest('form'))
    expect(await screen.findByText('For Jay Ambe')).toBeInTheDocument()
    expect(screen.queryByText('What would you like to do next?')).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'change time to 5 PM' } })
    await fireEvent.submit(input.closest('form'))
    expect(await screen.findByText((c) => c.includes('Confirm Order Booking — Draft Updated for Jay Ambe'))).toBeInTheDocument()
    expect(screen.queryByText('What would you like to do next?')).not.toBeInTheDocument()
    expect(screen.queryByText((c) => c.includes('Send roster to driver'))).not.toBeInTheDocument()
    expect(mockAddOrder).not.toHaveBeenCalled()

    unmount()
  })

  it('preserves mapLink, alternateMobile, and notes end-to-end across create_client and compound_action', async () => {
    mockAddClient.mockReset()
    mockAddClient.mockResolvedValue('cli-new-1')
    mockAddOrder.mockReset()
    mockAddOrder.mockResolvedValue({ id: 'ord-new-1' })
    mockHttpsCallableResponse.mockReset()

    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'create_client',
          data: {
            name: 'Sankalp Banquet',
            contactPerson: 'Maheshbhai',
            mobile: '9825011122',
            alternateMobile: '9825033344',
            address: 'Harni Road, Vadodara',
            location: 'Harni Road',
            mapLink: 'https://maps.app.goo.gl/abc123',
            rate: 120,
            notes: 'Call before dispatch',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'compound_action',
          data: {
            client: {
              name: 'Tulsi Party Plot',
              contactPerson: 'Kiranbhai',
              mobile: '9898011122',
              alternateMobile: '9898033344',
              address: 'Sama Savli Road',
              location: 'Sama',
              mapLink: 'https://maps.app.goo.gl/xyz789',
              notes: 'VIP caterer',
            },
            order: {
              sku: 'Bailey 1L',
              qty: 12,
              rate: 125,
              deliveryDate: '2026-11-30',
              deliveryTime: '4 PM',
              location: 'Sama Savli Road',
              mapLink: 'https://maps.app.goo.gl/xyz789',
            },
            payment: null,
          },
        },
      })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Add client Sankalp Banquet' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByDisplayValue('9825033344')).toBeInTheDocument()
    expect(screen.getByDisplayValue('https://maps.app.goo.gl/abc123')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Call before dispatch')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Create Client Now' }))
    await waitFor(() => expect(mockAddClient).toHaveBeenCalledTimes(1))
    expect(mockAddClient.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        name: 'Sankalp Banquet',
        alternateMobile: '9825033344',
        mapLink: 'https://maps.app.goo.gl/abc123',
        notes: 'Call before dispatch',
      }),
    )

    fireEvent.change(input, { target: { value: 'Create client and order Tulsi Party Plot' } })
    await fireEvent.submit(input.closest('form'))
    const confirmCompoundBtn = await screen.findByRole('button', { name: 'Confirm & Save Order' })
    expect(screen.getByText((c, node) => node?.tagName === 'SPAN' && c.includes('Tulsi Party Plot'))).toBeInTheDocument()
    expect(screen.getByText((c) => c.includes('9898033344'))).toBeInTheDocument()
    expect(screen.getByText((c) => c.includes('VIP caterer'))).toBeInTheDocument()
    expect(screen.getByRole('link', { name: (c) => c.includes('Map Link') })).toHaveAttribute('href', 'https://maps.app.goo.gl/xyz789')

    fireEvent.click(confirmCompoundBtn)
    await waitFor(() => expect(mockAddClient).toHaveBeenCalledTimes(2))
    expect(mockAddClient.mock.calls[1][0]).toEqual(
      expect.objectContaining({
        name: 'Tulsi Party Plot',
        alternateMobile: '9898033344',
        mapLink: 'https://maps.app.goo.gl/xyz789',
        notes: 'VIP caterer',
      }),
    )
    expect(mockAddOrder.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        sku: 'Bailey 1 Liter',
        mapLink: 'https://maps.app.goo.gl/xyz789',
        items: [
          expect.objectContaining({
            sku: 'Bailey 1 Liter',
            unit: 'Case / Box',
          }),
        ],
      }),
    )

    unmount()
  })

  it('persists uploadedImagesRef across drawer remounts with monotonic imageRefIds', async () => {
    window.sessionStorage.setItem(
      'anjani_ai_uploaded_images_v1',
      JSON.stringify([
        { imageRefId: 'img-2', fileName: 'two.jpg', base64: 'b2', mimeType: 'image/jpeg' },
        { imageRefId: 'img-3', fileName: 'three.jpg', base64: 'b3', mimeType: 'image/jpeg' },
        { imageRefId: 'img-4', fileName: 'four.jpg', base64: 'b4', mimeType: 'image/jpeg' },
      ]),
    )
    mockHttpsCallableResponse.mockReset()
    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'receive_payment',
          data: {
            payerName: 'Bhaveshbhai',
            amount: 1300,
            paymentMode: 'cheque',
            utr: 'CHQ-4411',
            date: '2026-11-30',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'inspect_prior_image',
          data: {
            imageRefId: 'img-5',
            targetIntent: 'retail_sales',
            instructions: 'Book order from the uploaded screenshot',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'retail_sales',
          data: {
            summary: { totalOrders: 1, totalQty: 10, date: '2026-11-30' },
            sales: [
              {
                clientName: 'Bhaveshbhai',
                deliveryDate: '2026-11-30',
                deliveryTime: '11 AM',
                items: [{ sku: 'Anjani 200ml', qty: 10, rate: 130, unit: 'Box' }],
              },
            ],
          },
        },
      })

    const firstMount = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const fileInput = firstMount.container.querySelector('input[type="file"]')
    const imgFile = new File(['img-bytes'], 'prior-cheque.jpg', { type: 'image/jpeg' })
    await userEvent.upload(fileInput, imgFile)
    expect(await screen.findByAltText('Selected bill')).toBeInTheDocument()

    const firstInput = screen.getByRole('textbox')
    await fireEvent.submit(firstInput.closest('form'))
    expect(await screen.findByText('Payment Receipt')).toBeInTheDocument()
    // Cheque mode preserved rather than coerced to online
    expect(screen.getByDisplayValue('Cheque')).toBeInTheDocument()

    // Unmount simulates switching away from the AI tab
    firstMount.unmount()

    // Remount and ask to use the prior uploaded image
    const secondMount = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const secondInput = secondMount.container.querySelector('form textarea')
    fireEvent.change(secondInput, { target: { value: 'Take from above image as order' } })
    await fireEvent.submit(secondInput.closest('form'))

    expect(await screen.findByText('1 Order Ready')).toBeInTheDocument()
    const textTurnPayload = mockHttpsCallableResponse.mock.calls[1][0]
    expect(textTurnPayload.recentUploadedImages.some((img) => img.imageRefId === 'img-5')).toBe(true)
    const reinspectPayload = mockHttpsCallableResponse.mock.calls[2][0]
    expect(reinspectPayload.imageBase64).toBe('mock-base64')

    secondMount.unmount()
  })

  it('canonicalizes shorthand SKU on edit_order saved order update and preserves negotiated item rate on order_create', async () => {
    mockUpdateOrder.mockClear()
    mockAddOrder.mockClear()
    mockHttpsCallableResponse.mockReset()
    mockOrders.push({
      id: 'ord-sku-1',
      orderId: 'ORD-991',
      clientId: 'c1',
      clientName: 'Jay Ambe',
      qty: 10,
      rate: 130,
      sku: 'Anjani 200ml',
      status: 'Pending',
      date: '2026-11-30',
      deliveryDate: '2026-11-30',
    })

    try {
      mockHttpsCallableResponse
        .mockResolvedValueOnce({
          data: {
            type: 'edit_order',
            data: {
              clientName: 'Jay Ambe',
              fieldToUpdate: 'sku',
              newValue: 'Bisleri 1L',
            },
          },
        })
        .mockResolvedValueOnce({
          data: {
            type: 'order_create',
            data: {
              clientName: 'Jay Ambe',
              qty: 10,
              items: [{ sku: 'Bailey 1L', qty: 10, rate: 85 }],
              deliveryDate: '2026-11-30',
            },
          },
        })

      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          onClose={() => {}}
          onNavigateTab={() => {}}
        />,
      )

      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'Change Jay Ambe order SKU to Bisleri 1L' } })
      await fireEvent.submit(input.closest('form'))

      await waitFor(() => expect(mockUpdateOrder).toHaveBeenCalledTimes(1))
      expect(mockUpdateOrder).toHaveBeenCalledWith(
        'ord-sku-1',
        expect.objectContaining({
          sku: 'Bisleri 1 Liter',
        }),
      )

      fireEvent.change(input, { target: { value: 'Jay Ambe 10 box Bailey 1L at 85' } })
      await fireEvent.submit(input.closest('form'))
      const confirmBtn = await screen.findByRole('button', { name: 'Confirm Order Now' })
      expect(screen.getAllByText('₹850').length).toBeGreaterThanOrEqual(1)
      fireEvent.click(confirmBtn)
      await waitFor(() => expect(mockAddOrder).toHaveBeenCalledTimes(1))
      expect(mockAddOrder.mock.calls[0][0].items).toEqual([
        expect.objectContaining({ sku: 'Bailey 1 Liter', qty: 10, rate: 85 }),
      ])

      unmount()
    } finally {
      mockOrders.pop()
    }
  })

  it('prevents duplicate payment recording when Confirm & Record Payment is double-clicked before async save completes', async () => {
    mockAddPayment.mockClear()
    let resolvePayment
    mockAddPayment.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePayment = resolve
        }),
    )

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        data: {
          payerName: 'Jay Ambe',
          amount: 20000,
          paymentMode: 'cash',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '20000 received from Jay Ambe' } })
    await fireEvent.submit(input.closest('form'))

    const confirmBtn = await screen.findByRole('button', { name: /Confirm & Record Payment/i })
    // Rapid accidental double tap before the first promise settles
    fireEvent.click(confirmBtn)
    fireEvent.click(confirmBtn)

    expect(mockAddPayment).toHaveBeenCalledTimes(1)
    expect(confirmBtn).toBeDisabled()

    resolvePayment({ id: 'pay-double-guard', amount: 20000 })

    await waitFor(() => {
      expect(screen.getAllByText(/Payment Recorded & Confirmed/i)).toHaveLength(1)
    })
    expect(mockAddPayment).toHaveBeenCalledTimes(1)

    unmount()
  })

  it('suppresses duplicate Confirm & Book Order and Edit Draft chips on self-contained order_draft card', async () => {
    mockAddOrder.mockClear()
    let resolveOrder
    mockAddOrder.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOrder = resolve
        }),
    )

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'order_create',
        data: {
          clientId: 'c3',
          clientName: 'Jay Ambe Provision',
          qty: 50,
          sku: 'Anjani 200ml',
          rate: 130,
          deliveryDate: '2026-12-01',
          deliveryTime: '11 AM',
          location: 'Parul University',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Jay Ambe 50 box tomorrow' } })
    await fireEvent.submit(input.closest('form'))

    const orderConfirmBtn = await screen.findByRole('button', { name: 'Confirm Order Now' })
    expect(orderConfirmBtn).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Confirm & Book Order/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Edit Draft/i })).not.toBeInTheDocument()

    // Double-tap guard on Confirm Order Now as well
    fireEvent.click(orderConfirmBtn)
    fireEvent.click(orderConfirmBtn)
    expect(mockAddOrder).toHaveBeenCalledTimes(1)
    resolveOrder({ id: 'ord-double-guard' })
    await waitFor(() => expect(screen.getByRole('button', { name: /Order Placed/i })).toBeDisabled())

    unmount()
  })

  it('aggregates delivered order boxes across past 60 days when query_orders specifies completed status and days range', async () => {
    const recentDate1 = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10)
    const recentDate2 = new Date(Date.now() - 25 * 86400000).toISOString().slice(0, 10)
    const olderDateOut = new Date(Date.now() - 95 * 86400000).toISOString().slice(0, 10)

    mockOrders.push(
      {
        id: 'hist-1',
        clientId: 'c3',
        clientName: 'Jay Ambe Provision',
        status: 'Delivered',
        deliveryDate: recentDate1,
        items: [{ sku: 'Anjani 200ml', qty: 50, rate: 130 }],
        totalAmount: 6500,
      },
      {
        id: 'hist-2',
        clientId: 'c3',
        clientName: 'Jay Ambe Provision',
        status: 'Delivered',
        deliveryDate: recentDate2,
        items: [{ sku: 'Anjani 200ml', qty: 35, rate: 130 }],
        totalAmount: 4550,
      },
      {
        id: 'hist-old',
        clientId: 'c3',
        clientName: 'Jay Ambe Provision',
        status: 'Delivered',
        deliveryDate: olderDateOut,
        items: [{ sku: 'Anjani 200ml', qty: 99, rate: 130 }],
        totalAmount: 12870,
      },
    )

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'orders_query',
        data: {
          dateFilter: 'range',
          days: 60,
          clientName: 'Jay Ambe',
          status: 'completed',
        },
      },
    })

    try {
      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          onClose={() => {}}
          onNavigateTab={() => {}}
        />,
      )

      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'How many boxes delivered to Jay Ambe in past 60 days?' } })
      await fireEvent.submit(input.closest('form'))

      await waitFor(() => {
        expect(screen.getByText(/Delivered Summary/i)).toBeInTheDocument()
      })
      const summaryLine = screen.getByText(/Total Boxes\/Qty:/i).closest('p, div')
      expect(summaryLine?.textContent || '').toMatch(/Total Boxes\/Qty:\s*\*+85\*+\s*\(85\s*×\s*Anjani 200ml\)/i)
      expect(summaryLine?.textContent || '').toMatch(/Orders:\s*\*+2\*+/i)
      expect(summaryLine?.textContent || '').toMatch(/11,050/)
      expect(screen.queryByText(/No delivery orders scheduled for this date/i)).not.toBeInTheDocument()

      unmount()
    } finally {
      mockOrders.splice(mockOrders.findIndex((o) => o.id === 'hist-1'), 3)
    }
  })

  it('includes last-month delivered summary and contextual follow-ups when this month has zero deliveries on month-start', async () => {
    const now = new Date()
    const prevMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15))
    const prevMonthDateStr = prevMonthStart.toISOString().slice(0, 10)
    const thisMonthStart = `${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now).slice(0, 7)}-01`
    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now)

    // Legacy imported shape: customer (not clientName), boxes (not qty), amount (not totalAmount)
    mockOrders.push({
      id: 'legacy-prev-1',
      clientId: 'c3',
      customer: 'Jay Ambe Provision',
      status: 'Delivered',
      deliveryDate: prevMonthDateStr,
      boxes: 40,
      amount: 5400,
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'orders_query',
        data: {
          dateFilter: 'range',
          startDate: thisMonthStart,
          endDate: todayStr,
          clientName: 'Jay Ambe',
          status: 'completed',
        },
      },
    })

    try {
      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          onClose={() => {}}
          onNavigateTab={() => {}}
        />,
      )

      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'How many boxes delivered to Jay Ambe in this month?' } })
      await fireEvent.submit(input.closest('form'))

      await waitFor(() => {
        expect(screen.getByText(/0 delivered boxes/i)).toBeInTheDocument()
      })
      const msgNode = screen.getByText(/0 delivered boxes/i).closest('div')
      expect(msgNode?.textContent || '').toMatch(/Last Month/i)
      expect(msgNode?.textContent || '').toMatch(/40 boxes/i)
      expect(msgNode?.textContent || '').toMatch(/5,400/)
      expect(screen.getByRole('button', { name: /Last month Jay Ambe/i })).toBeInTheDocument()

      unmount()
    } finally {
      const idx = mockOrders.findIndex((o) => o.id === 'legacy-prev-1')
      if (idx !== -1) mockOrders.splice(idx, 1)
    }
  })

  it('passes dynamic knownSkus, knownAccounts, and staffDirectory payloads and handles submit_ai_feedback requests', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'submit_ai_feedback',
        text: 'You can add your AI output feedback here.',
        data: {
          actionType: 'open_form',
          message: '',
          category: 'general',
          rating: 3,
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Can you add feedback?' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockHttpsCallableResponse).toHaveBeenCalled()
    })

    const sentPayload = mockHttpsCallableResponse.mock.calls[0][0]
    expect(Array.isArray(sentPayload.knownSkus)).toBe(true)
    expect(sentPayload.knownSkus.length).toBeGreaterThan(0)
    expect(Array.isArray(sentPayload.knownAccounts)).toBe(true)
    expect(sentPayload.knownAccounts.length).toBeGreaterThan(0)
    expect(Array.isArray(sentPayload.staffDirectory)).toBe(true)

    await waitFor(() => {
      expect(screen.getByText(/You can add your AI output feedback here\./i)).toBeInTheDocument()
    })
    expect(screen.getAllByRole('button', { name: /Submit Feedback/i }).length).toBeGreaterThan(0)

    unmount()
  })

  it('logs feedback directly via addAiFeedback when submit_ai_feedback returns actionType log_feedback', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'submit_ai_feedback',
        text: 'Feedback saved to queue.',
        data: {
          actionType: 'log_feedback',
          message: 'Remove hardcoded names from skill.md',
          category: 'general',
          rating: 2,
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Log AI feedback: Remove hardcoded names from skill.md' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockAddAiFeedback).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Remove hardcoded names from skill.md',
          status: 'pending_review',
        }),
      )
    })

    unmount()
  })

  it('falls back cleanly to the latest uploaded session photo on multi-photo inspect_prior_image follow-up', async () => {
    window.sessionStorage.setItem(
      'anjani_ai_uploaded_images_v1',
      JSON.stringify([
        {
          imageRefId: 'img-1',
          fileName: 'old-payment.jpg',
          base64: 'old-base64-data',
          mimeType: 'image/jpeg',
          extractedSummary: 'Payment receipt 1500',
        },
        {
          imageRefId: 'img-2',
          fileName: 'whatsapp-order.jpg',
          base64: 'latest-order-base64',
          mimeType: 'image/jpeg',
          extractedSummary: 'WhatsApp screenshot',
        },
      ]),
    )

    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'inspect_prior_image',
          data: {
            imageRefId: '',
            targetIntent: 'create_order',
            instructions: 'Parse the shared screenshot as an order instead of a payment',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'chat_reply',
          text: 'Parsed prior shared image as an order draft.',
        },
      })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'the above shared image is for an order, not for payment' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockHttpsCallableResponse).toHaveBeenCalledTimes(2)
    })

    const reinspectPayload = mockHttpsCallableResponse.mock.calls[1][0]
    expect(reinspectPayload.imageBase64).toBe('latest-order-base64')
    expect(reinspectPayload.mode).toBe('retail_sales')
    expect(reinspectPayload.forceIntent).toBe('order')

    await waitFor(() => {
      expect(screen.getByText(/Parsed prior shared image as an order draft\./i)).toBeInTheDocument()
    })

    unmount()
  })

  it('records direct staff salary advance via record_staff_advance without treating it as plain expense', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'record_staff_advance',
        data: {
          staffName: 'Nilesh',
          amount: 6000,
          sourceAccountId: 'counter',
          note: 'Salary advance',
          date: '2026-12-01',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '6000 Nilesh Advance' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockRecordStaffAdvance).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 'nilesh',
          employeeName: 'Nilesh',
          amount: 6000,
          sourceAccountId: 'counter',
        }),
      )
    })
    expect(mockRecordStaffAdvance.mock.calls[0][0].skipAccountDebit).not.toBe(true)
    await waitFor(() => {
      expect(screen.getByText(/Salary Advance Recorded: ₹6,000/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('links prior expense cleanly on follow-up "Record in salary advance as well" with zero double debit', async () => {
    mockAddExpense.mockResolvedValueOnce({ id: 'exp-nilesh-6000', amount: 6000 })
    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'record_expense',
          data: {
            amount: 6000,
            category: 'Salary',
            note: 'Advance given to Nilesh',
            accountId: 'counter',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'record_staff_advance',
          data: {
            staffName: 'Nilesh',
            amount: 6000,
            sourceAccountId: 'counter',
            linkedExpenseId: 'exp-nilesh-6000',
            reclassifyExpense: false,
          },
        },
      })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '6000 Nilesh Advance' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(screen.getByText(/Expense Recorded: ₹6,000/i)).toBeInTheDocument()
    })

    fireEvent.change(input, { target: { value: 'Record in salary advance as well' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockHttpsCallableResponse).toHaveBeenCalledTimes(2)
    })

    const followUpPayload = mockHttpsCallableResponse.mock.calls[1][0]
    expect(
      followUpPayload.conversationHistory.some((h) => String(h.text || '').includes('id=exp-nilesh-6000')),
    ).toBe(true)

    await waitFor(() => {
      expect(mockRecordStaffAdvance).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 'nilesh',
          amount: 6000,
          linkedExpenseId: 'exp-nilesh-6000',
          skipAccountDebit: true,
        }),
      )
    })
    expect(mockDeleteAccountExpense).not.toHaveBeenCalled()

    unmount()
  })

  it('voids an active staff advance via cancel_staff_advance', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'cancel_staff_advance',
        data: {
          staffName: 'Nilesh',
          amount: 1500,
          reason: 'Mistaken entry',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Cancel Nilesh 1500 advance' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockDeleteStaffTransaction).toHaveBeenCalledWith('st1')
    })
    expect(screen.getByText(/Salary Advance Cancelled & Refunded/i)).toBeInTheDocument()

    unmount()
  })

  it('previews and settles monthly salary via settle_staff_salary', async () => {
    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'settle_staff_salary',
          data: {
            staffName: 'Nilesh',
            month: '2026-11',
            baseSalary: 15000,
            sourceAccountId: 'counter',
            confirmSettlement: false,
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'settle_staff_salary',
          data: {
            staffName: 'Nilesh',
            month: '2026-11',
            baseSalary: 15000,
            sourceAccountId: 'counter',
            confirmSettlement: true,
          },
        },
      })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Show Nilesh salary payable for November base 15000' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(screen.getByText(/Salary Breakdown Preview: Nilesh \(2026-11\)/i)).toBeInTheDocument()
    })
    expect(mockSettleStaffSalary).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: 'Settle Nilesh salary for 2026-11 base 15000' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockSettleStaffSalary).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 'nilesh',
          month: '2026-11',
          baseSalary: 15000,
          advancesDeducted: 1500,
          payoutAccountId: 'counter',
        }),
      )
    })

    unmount()
  })

  it('completes staff tasks, updates leads, reverses stock entries, and manages AI memory rules in chat', async () => {
    mockStockEntries.push({ id: 'stk-undo-1', sku: 'Anjani 200ml', qty: 200 })

    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'update_staff_task',
          data: { staffName: 'Nilesh', taskText: 'empty jars', stage: 'complete' },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'update_lead',
          data: { action: 'update', leadName: 'Krishna Hotel', status: 'contacted', notes: 'Called manager' },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'cancel_stock_entry',
          data: { sku: 'Anjani 200ml', qty: 200, reason: 'Duplicate entry' },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'manage_ai_memory',
          data: { action: 'add', rule: 'Gangotri Party Plot default time 4 PM', category: 'delivery_rule' },
        },
      })

    try {
      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          onClose={() => {}}
          onNavigateTab={() => {}}
        />,
      )

      const input = screen.getByRole('textbox')

      fireEvent.change(input, { target: { value: 'Mark Nilesh empty jars task complete' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(mockUpdateStaffJobStage).toHaveBeenCalledWith('job-1', 'complete')
      })

      fireEvent.change(input, { target: { value: 'Mark Krishna Hotel lead contacted' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(mockUpdateLead).toHaveBeenCalledWith(
          'lead-1',
          expect.objectContaining({ status: 'contacted', notes: 'Called manager' }),
        )
      })

      fireEvent.change(input, { target: { value: 'Undo last 200 boxes Anjani 200ml stock entry' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(mockDeleteStockEntry).toHaveBeenCalledWith('stk-undo-1')
      })

      fireEvent.change(input, { target: { value: 'Remember Gangotri Party Plot default time 4 PM' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(mockAddAiMemory).toHaveBeenCalledWith(
          expect.objectContaining({
            rule: 'Gangotri Party Plot default time 4 PM',
            category: 'delivery_rule',
          }),
        )
      })

      unmount()
    } finally {
      const idx = mockStockEntries.findIndex((e) => e.id === 'stk-undo-1')
      if (idx !== -1) mockStockEntries.splice(idx, 1)
    }
  })

  it('dynamically renders newly added staff custody balances in accounts_query and handles parity tools', async () => {
    const prevStaffList = mockStaffList
    const prevAccountsSummary = mockAccountsSummary
    mockOrders.push({
      id: 'o-del-1',
      clientId: 'c1',
      status: 'Delivered',
      items: [{ sku: 'Bailey 500ml', rate: 85, qty: 10 }],
    })
    mockStaffList = [
      ...prevStaffList,
      { id: 'ramesh', name: 'Ramesh', mobile: '9876500001', role: 'Driver', baseSalary: 14000, active: true },
    ]
    mockAccountsSummary = { nilesh: 1200, hiteshbhai: 800, ramesh: 3450, counter: 5000, bank: 12000 }

    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'accounts_query',
          data: { staffName: '' },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'manage_staff',
          data: { action: 'add', staffName: 'Suresh', mobile: '9898011223', role: 'Driver', baseSalary: 16000 },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'manage_staff',
          data: { action: 'update', staffName: 'Ramesh', baseSalary: 17500 },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'update_staff_task',
          data: { action: 'archive', staffName: 'Nilesh', taskText: 'empty jars' },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'stock_query',
          data: { sku: 'all', reconcile: true },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'edit_order',
          data: { clientName: 'Jay Ambe', fieldToUpdate: 'delete', deletePermanent: true },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'vendor_bill',
          data: {
            vendorName: 'Dievera Factory',
            billNumber: '45',
            billDate: '2026-12-02',
            items: [{ sku: 'Anjani 200ml', qty: 100, rate: 100, unit: 'Box' }],
            totalAmount: 10000,
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'discover_leads',
          data: {
            corridor: 'Vadodara',
            categories: ['Caterers & Wedding Event Planners', 'Banquet Halls & Party Plots'],
          },
        },
      })

    try {
      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          onClose={() => {}}
          onNavigateTab={() => {}}
        />,
      )

      const input = screen.getByRole('textbox')

      // 1. Dynamic staff custody card renders 3rd staff Ramesh (₹3,450)
      fireEvent.change(input, { target: { value: 'Check staff cash balances' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(screen.getAllByText('Ramesh').length).toBeGreaterThan(0)
        expect(screen.getAllByText('₹3,450').length).toBeGreaterThan(0)
      })

      // 2. manage_staff add + update
      fireEvent.change(input, { target: { value: 'Add staff Suresh 9898011223 salary 16000' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(mockAddStaffMember).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'Suresh',
            mobile: '9898011223',
            baseSalary: 16000,
          }),
        )
      })

      fireEvent.change(input, { target: { value: 'Update Ramesh salary to 17500' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(mockUpdateStaffProfile).toHaveBeenCalledWith('ramesh', expect.objectContaining({ baseSalary: 17500 }))
      })

      // 3. update_staff_task archive
      fireEvent.change(input, { target: { value: 'Archive Nilesh empty jars task' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(mockUpdateDoc).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ stage: 'archived' }),
        )
      })

      // 4. query_stock reconcile
      fireEvent.change(input, { target: { value: 'Recalculate stock totals' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(mockRecalculateStockTotal).toHaveBeenCalled()
      })

      // 5. edit_order permanent delete confirmation chip -> deleteOrder
      fireEvent.change(input, { target: { value: 'Delete order for Jay Ambe' } })
      await fireEvent.submit(input.closest('form'))
      const confirmDeleteBtn = await screen.findByText('🗑️ Confirm Delete Order')
      fireEvent.click(confirmDeleteBtn)
      await waitFor(() => {
        expect(mockDeleteOrder).toHaveBeenCalledWith('o-del-1')
      })

      // 6. vendor_bill optional expense logging
      fireEvent.change(input, { target: { value: 'Purchase bill Dievera 100 boxes @ 100' } })
      await fireEvent.submit(input.closest('form'))
      const logExpenseBtn = await screen.findByText('Log ₹10,000 Expense')
      fireEvent.click(logExpenseBtn)
      await waitFor(() => {
        expect(mockAddExpense).toHaveBeenCalledWith(
          expect.objectContaining({
            amount: 10000,
            category: 'Stock Purchase',
            accountId: 'counter',
          }),
        )
      })

      // 7. discover_leads passes marriage-season categories + Vadodara focus
      fireEvent.change(input, { target: { value: 'Search Caterers and Banquet Halls in Vadodara' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(mockHttpsCallableResponse).toHaveBeenCalledWith(
          expect.objectContaining({
            corridor: 'Vadodara',
            categories: ['Caterers & Wedding Event Planners', 'Banquet Halls & Party Plots'],
          }),
        )
      })

      unmount()
    } finally {
      mockStaffList = prevStaffList
      mockAccountsSummary = prevAccountsSummary
      const delIdx = mockOrders.findIndex((o) => o.id === 'o-del-1')
      if (delIdx !== -1) mockOrders.splice(delIdx, 1)
    }
  })

  it('routes payment custody to staff, edits recorded payment collector, computes client order rate, and breaks down unpaid bill boxes', async () => {
    mockExtraClients.push(
      {
        id: 'cli-afzal',
        name: 'Afzal Mansuri',
        displayName: 'Jieva Beverages (Afzal Mansuri)',
        rate: 125,
        skuRates: { 'Anjani 200ml': 125 },
        outstanding: 0,
      },
      {
        id: 'cli-hashmukh',
        name: 'Hashmukhbhai',
        displayName: 'Hashmukhbhai - Nandini Catering',
        rate: 120,
        outstanding: 25000,
      },
    )
    mockOrders.push(
      {
        id: 'ord-h-1',
        clientId: 'cli-hashmukh',
        clientName: 'Hashmukhbhai - Nandini Catering',
        status: 'Delivered',
        deliveryDate: '2026-11-28',
        sku: 'Anjani 200ml',
        qty: 100,
        rate: 125,
        totalAmount: 12500,
      },
      {
        id: 'ord-h-2',
        clientId: 'cli-hashmukh',
        clientName: 'Hashmukhbhai - Nandini Catering',
        status: 'Delivered',
        deliveryDate: '2026-11-26',
        sku: 'Anjani 200ml',
        qty: 200,
        rate: 125,
        totalAmount: 25000,
      },
    )
    mockGetDocs.mockResolvedValueOnce({
      empty: false,
      docs: [
        {
          id: 'pay-twinkle-20k',
          data: () => ({
            clientId: 'c1',
            amount: 20000,
            method: 'cash',
            accountId: 'counter',
          }),
        },
      ],
    })

    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'receive_payment',
          data: {
            payerName: 'Jay Ambe',
            amount: 25000,
            paymentMode: 'cash',
            accountId: 'nilesh',
            notes: 'Payment is with Nilesh',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'edit_payment',
          data: {
            clientName: 'Jay Ambe',
            oldAmount: 20000,
            amount: 20000,
            newAmount: 20000,
            paymentMode: 'cash',
            accountId: 'nilesh',
            receivedBy: 'Nilesh',
            changes: 'changed to received by Nilesh',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'order_create',
          data: {
            clientName: 'Afzal Mansuri',
            sku: 'Anjani 200ml',
            qty: 30,
            items: [{ sku: 'Anjani 200ml', qty: 30 }],
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'dues_query',
          data: {
            clientName: 'Hashmukhbhai',
            includeOrdersBreakdown: true,
          },
        },
      })

    try {
      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          onClose={() => {}}
          onNavigateTab={() => {}}
        />,
      )

      const input = screen.getByRole('textbox')

      // 1. receive_payment preserves staff custody accountId='nilesh'
      fireEvent.change(input, { target: { value: '25000 cash received from Jay Ambe, payment is with Nilesh' } })
      await fireEvent.submit(input.closest('form'))
      const confirmPayBtn = await screen.findByText('Confirm & Record Payment')
      fireEvent.click(confirmPayBtn)
      await waitFor(() => {
        expect(mockAddPayment).toHaveBeenCalledWith(
          expect.objectContaining({
            amount: 25000,
            method: 'cash',
            accountId: 'nilesh',
          }),
        )
      })

      // 2. edit_payment updates recorded custody account to 'nilesh' when amount is unchanged (20000)
      fireEvent.change(input, { target: { value: 'Jay Ambe last 20000 cash receipt changed to received by Nilesh' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(mockUpdatePaymentAccountEntry).toHaveBeenCalledWith(
          'pay-twinkle-20k',
          expect.objectContaining({
            amount: 20000,
            accountId: 'nilesh',
          }),
        )
      })

      // 3. order_create computes Afzal Mansuri client rate (125 * 30 = 3,750, no NaN/0)
      fireEvent.change(input, { target: { value: 'New Order Afzal Mansuri 30 Box now' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(screen.getAllByText('₹3,750').length).toBeGreaterThan(0)
      })

      // 4. dues_query with includeOrdersBreakdown shows FIFO unpaid bill boxes (100 + 100 = 200 boxes)
      fireEvent.change(input, { target: { value: 'Related to outstanding boxes for Hashmukhbhai' } })
      await fireEvent.submit(input.closest('form'))
      await waitFor(() => {
        expect(
          screen.getAllByText((_, node) => Boolean(node?.textContent?.includes('~200 boxes'))).length,
        ).toBeGreaterThan(0)
      })

      unmount()
    } finally {
      mockExtraClients.splice(mockExtraClients.findIndex((c) => c.id === 'cli-afzal'), 2)
      const h1 = mockOrders.findIndex((o) => o.id === 'ord-h-1')
      if (h1 !== -1) mockOrders.splice(h1, 2)
    }
  })

  it('renders last 5 transactions card with disambiguation chip when transactions_query targets Vedant Shah', async () => {
    mockExtraClients.push(
      { id: 'cli-palm', name: 'Palm360', displayName: 'Palm360 - Vedant Shah', contactPerson: 'Vedant Shah', mobile: '8511403528', outstanding: 1400 },
      { id: 'cli-vedant', name: 'Vedant Shah', displayName: 'Vedant Shah - Tirth Anand', contactPerson: 'Tirth Anand', mobile: '7878887838', outstanding: 2800 },
    )

    mockGetDocs.mockResolvedValue({
      empty: false,
      docs: [
        {
          id: 'tx-1',
          data: () => ({ clientId: 'cli-vedant', type: 'invoice', amount: 1400, method: 'SYSTEM', date: '2026-11-26', narration: 'Order Delivered: ORD-1' }),
        },
        {
          id: 'tx-2',
          data: () => ({ clientId: 'cli-vedant', type: 'reversal', amount: -1300, method: 'SYSTEM', date: '2026-11-25', narration: 'Order Deleted (Reversal): ORD-2' }),
        },
        {
          id: 'tx-3',
          data: () => ({ clientId: 'cli-vedant', type: 'payment', amount: 2800, method: 'upi', date: '2026-10-18', narration: 'UPI received' }),
        },
      ],
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'transactions_query',
        data: {
          clientName: 'Vedant Shah',
          limitCount: 5,
          dateRange: 'all',
          txType: 'all',
        },
      },
    })

    try {
      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          onClose={() => {}}
          onNavigateTab={() => {}}
        />,
      )

      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'Share me last 5 transaction from Vedant Shah' } })
      await fireEvent.submit(input.closest('form'))

      await waitFor(() => {
        expect(screen.getAllByText(/Vedant Shah - Tirth Anand/i).length).toBeGreaterThan(0)
      })
      expect(screen.getByText(/Order Delivered: ORD-1/i)).toBeInTheDocument()
      expect(screen.getByText(/UPI received/i)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Last 5 txns Palm360 - Vedant Shah/i })).toBeInTheDocument()

      unmount()
    } finally {
      const idx = mockExtraClients.findIndex((c) => c.id === 'cli-palm')
      if (idx !== -1) mockExtraClients.splice(idx, 2)
    }
  })

  it('renders generic records_view interactive card with metrics, rows, and Statement PDF/WhatsApp/Copy buttons', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'records_view',
        data: {
          title: 'Last 5 Transactions — Vedant Shah',
          subtitle: 'All Time',
          clientId: 'c1',
          clientName: 'Jay Ambe',
          clientMobile: '9876543210',
          currentDue: 2800,
          metrics: [
            { label: 'Billed', value: '₹4,100', tone: 'negative' },
            { label: 'Credited', value: '₹1,300', tone: 'positive' },
          ],
          rows: [
            { date: '26 Nov', badge: 'Billed', title: 'Order #ORD-103', amount: '+₹1,400', tone: 'negative' },
            { date: '25 Nov', badge: 'Reversal', title: 'Order Deleted #ORD-102', amount: '-₹1,300', tone: 'positive' },
          ],
        },
        followUps: ['Check Palm360 dues'],
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Compare billed vs credited for Vedant Shah' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(screen.getByText('Last 5 Transactions — Vedant Shah')).toBeInTheDocument()
    })
    expect(screen.getByText('Order #ORD-103')).toBeInTheDocument()
    expect(screen.getByText('₹4,100')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Statement PDF/i })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /WhatsApp/i }).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: /Check Palm360 dues/i })).toBeInTheDocument()

    unmount()
  })

  it('resolves receive_payment when backend sends clientName instead of payerName (e.g. RajeshbhaiMahakaliCaterers)', async () => {
    mockExtraClients.push({
      id: 'cli-rajesh-mc',
      name: 'RajeshbhaiMahakaliCaterers',
      mobile: '9624033482',
      outstanding: 1400,
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        data: {
          clientName: 'RajeshbhaiMahakaliCaterers',
          amount: 1400,
          paymentMode: 'cash',
          date: '2026-12-02',
        },
      },
    })

    try {
      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          onClose={() => {}}
          onNavigateTab={() => {}}
        />,
      )

      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '1400 received from RajeshbhaiMahakaliCaterers' } })
      await fireEvent.submit(input.closest('form'))

      await waitFor(() => {
        expect(screen.getAllByText(/RajeshbhaiMahakaliCaterers/i).length).toBeGreaterThan(0)
      })
      expect(screen.getAllByText(/₹1,400/i).length).toBeGreaterThan(0)

      unmount()
    } finally {
      const idx = mockExtraClients.findIndex((c) => c.id === 'cli-rajesh-mc')
      if (idx !== -1) mockExtraClients.splice(idx, 1)
    }
  })

  it('handles navigate_ui for opening tabs and ERP modals via AI', async () => {
    const onNavigateTab = vi.fn()
    const onOpenModal = vi.fn()

    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'navigate_ui',
          data: { target: 'intelligence' },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'navigate_ui',
          data: { target: 'accounts_ledger_modal', accountId: 'icici_bank' },
        },
      })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={onNavigateTab}
        onOpenModal={onOpenModal}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Open intelligence tab' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(onNavigateTab).toHaveBeenCalledWith('intelligence')
    })

    fireEvent.change(input, { target: { value: 'Open accounts ledger modal' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(onOpenModal).toHaveBeenCalledWith('accounts_ledger_modal', expect.objectContaining({ accountId: 'icici_bank' }))
    })

    unmount()
  })

  it('converts trailing DEFAULT-NEXT / ---NEXT--- bullets in chat_reply into clickable follow-up buttons', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'chat_reply',
        text: "I am Anjani AI, your operations assistant.\n\n---\nDEFAULT-NEXT\n- View today's orders\n- Check pending dues\n- Record a payment",
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Share your capabilities' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /View today's orders/i })).toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: /Check pending dues/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Record a payment/i })).toBeInTheDocument()
    expect(screen.queryByText(/DEFAULT-NEXT/i)).not.toBeInTheDocument()

    unmount()
  })

  it('supports UI parity: stock_report_modal navigation and fuel odometer KM expense recording', async () => {
    const onOpenModal = vi.fn()
    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'navigate_ui',
          data: { target: 'stock_report_modal' },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'record_expense',
          data: {
            amount: 1200,
            category: 'Fuel / Transport',
            accountId: 'counter',
            note: 'Diesel tempo',
            startKm: 1000,
            endKm: 1120,
          },
        },
      })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
        onOpenModal={onOpenModal}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Open stock statement modal' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(onOpenModal).toHaveBeenCalledWith('stock_report_modal', expect.any(Object))
    })

    fireEvent.change(input, { target: { value: 'Diesel 1200 km 1000 to 1120' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(screen.getByText(/120 km/i)).toBeInTheDocument()
    })

    unmount()
  })

  it('prompts concisely on send_celebration_wish when no contactName or today celebration matches instead of Dear Friend', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'send_celebration_wish',
        data: { contactName: '', type: 'anniversary', customMessage: '' },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Send anniversary wish' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(screen.getByText(/Which customer or contact should I prepare/i)).toBeInTheDocument()
    })
    expect(screen.queryByText(/Dear Friend/i)).not.toBeInTheDocument()

    unmount()
  })

  it('supports category/accountId-only edit_expense without amount change and mapLink on edit_order', async () => {
    const savedOrders = [...mockOrders]
    mockOrders.length = 0
    mockOrders.push({
      id: 'ord-map-1',
      clientId: 'c1',
      clientName: 'Jay Ambe',
      qty: 30,
      rate: 130,
      status: 'Pending',
      date: '2026-12-03',
    })

    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'edit_expense',
          data: {
            expenseId: 'doc-exp-cat-1',
            oldAmount: 600,
            amount: 0,
            newAmount: 0,
            category: 'Maintenance',
            accountId: 'hiteshbhai',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'edit_order',
          data: {
            clientName: 'Jay Ambe',
            fieldToUpdate: 'mapLink',
            newValue: 'https://maps.app.goo.gl/xyz123',
            updates: { mapLink: 'https://maps.app.goo.gl/xyz123' },
          },
        },
      })

    try {
      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          onClose={() => {}}
          onNavigateTab={() => {}}
        />,
      )

      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'Change last 600 expense category to Maintenance done by Hiteshbhai' } })
      await fireEvent.submit(input.closest('form'))

      await waitFor(() => {
        expect(mockUpdateAccountExpense).toHaveBeenCalledWith(
          'doc-exp-cat-1',
          expect.objectContaining({
            amount: 600,
            category: 'Maintenance',
            accountId: 'hiteshbhai',
          }),
        )
      })

      fireEvent.change(input, { target: { value: 'Update Jay Ambe order map link to https://maps.app.goo.gl/xyz123' } })
      await fireEvent.submit(input.closest('form'))

      await waitFor(() => {
        expect(mockUpdateOrder).toHaveBeenCalledWith(
          'ord-map-1',
          expect.objectContaining({
            mapLink: 'https://maps.app.goo.gl/xyz123',
          }),
        )
      })

      unmount()
    } finally {
      mockOrders.length = 0
      mockOrders.push(...savedOrders)
    }
  })

  it('keeps "Check stock" concise without dumping unwanted stock movements', async () => {
    mockStockSummary = { 'Anjani 200ml': 1230, 'Bailey 500ml': 86, 'Bailey 250ml': 0 }
    mockStockEntries = [
      { id: 's-1', sku: 'Anjani 200ml', qty: -50, type: 'dispatch', narration: 'Order Delivered: ORD-1', date: '2026-12-03' },
    ]

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'stock_query',
        data: { sku: 'all', movementType: '', limit: 0 },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Check stock' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(/Warehouse Stock/i)).toBeInTheDocument()
    expect(screen.queryByText(/Last \d+ Stock Movements/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Order Delivered: ORD-1/i)).not.toBeInTheDocument()

    mockStockEntries = []
    mockStockSummary = {}
    unmount()
  })

  it('renders Vision staff_advance confirmation card and records advance with utr note', async () => {
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'staff_advance',
        data: {
          staffName: 'Nilesh',
          payeeName: 'VANIYA NIHARKUMAR RAVAJIBHAI',
          amount: 1700,
          sourceAccountId: 'bank',
          date: '2026-12-03',
          utr: '670368518156',
          notes: 'Paid via Google Pay from JIGNESHKUMAR K PANDYA to VANIYA NIHARKUMAR RAVAJIBHAI',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Nilesh Salary Advance' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(/Staff Salary Advance/i)).toBeInTheDocument()
    const confirmBtn = screen.getByRole('button', { name: /Confirm & Record Advance/i })
    fireEvent.click(confirmBtn)

    await waitFor(() => {
      expect(mockRecordStaffAdvance).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 'nilesh',
          amount: 1700,
          sourceAccountId: 'bank',
        }),
      )
    })

    unmount()
  })

  it('edits active staff advance via edit_staff_advance and edits salary settlement via settle_staff_salary', async () => {
    mockSalarySettlements.push({
      id: 'sal-edit-1',
      employeeId: 'nilesh',
      employeeName: 'Nilesh',
      month: '2026-11',
      baseSalary: 15000,
      incentives: 0,
      overtime: 0,
      advancesDeducted: 1500,
      otherDeductions: 0,
      grossEarnings: 15000,
      netPaid: 13500,
      payoutAccountId: 'counter',
    })

    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'edit_staff_advance',
          data: {
            staffName: 'Nilesh',
            oldAmount: 1500,
            amount: 2000,
            sourceAccountId: 'bank',
            note: 'Corrected UPI amount',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'settle_staff_salary',
          data: {
            action: 'edit_settlement',
            staffName: 'Nilesh',
            month: '2026-11',
            incentives: 1000,
            note: 'Added bonus',
          },
        },
      })

    try {
      const { unmount } = render(
        <AiAssistantDrawer
          isOpen={true}
          onClose={() => {}}
          onNavigateTab={() => {}}
        />,
      )

      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: 'Edit Nilesh 1500 advance to 2000 from bank' } })
      await fireEvent.submit(input.closest('form'))

      await waitFor(() => {
        expect(mockUpdateStaffTransaction).toHaveBeenCalledWith(
          'st1',
          expect.objectContaining({
            amount: 2000,
            sourceAccountId: 'bank',
            note: 'Corrected UPI amount',
          }),
        )
      })
      expect(screen.getByText(/Salary Advance Updated: Nilesh/i)).toBeInTheDocument()

      fireEvent.change(input, { target: { value: 'Edit Nilesh November salary settlement incentives 1000' } })
      await fireEvent.submit(input.closest('form'))

      await waitFor(() => {
        expect(mockUpdateSalarySettlement).toHaveBeenCalledWith(
          'sal-edit-1',
          expect.objectContaining({
            incentives: 1000,
            note: 'Added bonus',
          }),
        )
      })
      expect(screen.getByText(/Salary Settlement Updated: Nilesh/i)).toBeInTheDocument()

      unmount()
    } finally {
      mockSalarySettlements.length = 0
    }
  })

  it('sends knownExpenseCategories and lets user 1-tap switch receive_payment to Expense Card + Remember rule', async () => {
    mockHttpsCallableResponse = vi.fn().mockResolvedValueOnce({
      data: {
        type: 'receive_payment',
        data: {
          payerName: 'Shree Sai Fuel Station',
          amount: 1000,
          method: 'online',
          accountId: 'bank',
          onlineProvider: 'Google Pay',
          utr: '633879140344',
          date: '2026-12-04',
          notes: 'UPI transaction ID: CICAgPjP5-SnEg',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Process uploaded receipt' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockHttpsCallableResponse).toHaveBeenCalledWith(
        expect.objectContaining({
          knownExpenseCategories: ['Fuel / Transport', 'Maintenance', 'Miscellaneous'],
        }),
      )
    })

    expect(await screen.findByText('Payment Receipt')).toBeInTheDocument()
    const rememberExpenseBtn = screen.getByRole('button', { name: /Expense & Remember/i })
    fireEvent.click(rememberExpenseBtn)

    await waitFor(() => {
      expect(mockAddAiMemory).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'error_correction',
          source: 'ui_correction',
          structured: expect.objectContaining({
            type: 'expense_payee_rule',
            actionType: 'expense',
            payeeName: 'Shree Sai Fuel Station',
          }),
        }),
      )
    })

    expect(await screen.findByText('Expense Card')).toBeInTheDocument()
    expect(mockHttpsCallableResponse).toHaveBeenCalledTimes(1)

    const confirmExpBtn = screen.getByRole('button', { name: /Confirm & Log Entries/i })
    fireEvent.click(confirmExpBtn)

    await waitFor(() => {
      expect(mockCreateBatchAccountEntries).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'expense',
            accountId: 'bank',
            amount: 1000,
            utr: '633879140344',
          }),
        ]),
      )
    })

    unmount()
  })

  it('filters knownClients on text queries instead of uploading all clients every turn', async () => {
    mockHttpsCallableResponse = vi
      .fn()
      .mockResolvedValueOnce({ data: { type: 'chat_reply', text: 'Stock OK' } })
      .mockResolvedValueOnce({ data: { type: 'chat_reply', text: 'Noted for Bhaveshbhai' } })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Check stock' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(mockHttpsCallableResponse).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          knownClients: [],
        }),
      )
    })

    fireEvent.change(input, { target: { value: 'Balance for Bhaveshbhai' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      const secondCallPayload = mockHttpsCallableResponse.mock.calls[1][0]
      expect(secondCallPayload.knownClients.length).toBeGreaterThan(0)
      expect(secondCallPayload.knownClients.every((c) => /bhaveshbhai/i.test(c))).toBe(true)
    })

    unmount()
  })

  it('drafts order locally in <5ms with zero AI calls when user pastes existing customer mobile + qty', async () => {
    mockHttpsCallableResponse = vi.fn()

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '+91 98765 43210 12 boxes tomorrow evening' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText('Order Card')).toBeInTheDocument()
    expect(screen.getByText('For Bhaveshbhai')).toBeInTheDocument()
    expect(mockHttpsCallableResponse).not.toHaveBeenCalled()

    unmount()
  })

  it('handles Fuel Odometer KM follow-up ("km?" / "KM 45210") on accounts_cash Fuel card', async () => {
    mockHttpsCallableResponse = vi.fn().mockResolvedValueOnce({
      data: {
        type: 'accounts_cash',
        data: {
          entries: [
            {
              type: 'expense',
              accountId: 'bank',
              category: 'Fuel / Transport',
              amount: 1000,
              date: '2026-12-05',
              notes: 'Paid to Sanghvi Petroleum',
            },
          ],
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Scan fuel receipt' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText('Expense Card')).toBeInTheDocument()
    expect(screen.getByLabelText('Odometer KM')).toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'km?' } })
    await fireEvent.submit(input.closest('form'))
    expect(await screen.findByText(/Enter the.*Start KM/i)).toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'KM 45210' } })
    await fireEvent.submit(input.closest('form'))
    expect(await screen.findByText(/Updated.*45,210/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Odometer KM')).toHaveValue(45210)

    unmount()
  })

  it('updates unconfirmed retail_sales draft clientName across rows via update_draft', async () => {
    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'retail_sales',
          data: {
            sales: [
              {
                id: 'sale-1',
                clientName: 'Utsavbahi Patel',
                mobile: '9825346637',
                deliveryDate: '2026-12-09',
                deliveryTime: '4 PM',
                address: 'Prasang Farm Undera',
                items: [{ sku: 'Anjani 200ml', qty: 70, rate: 130, unit: 'Box' }],
                totalQty: 70,
                totalAmount: 9100,
              },
              {
                id: 'sale-2',
                clientName: 'Utsavbahi Patel',
                mobile: '9825346637',
                deliveryDate: '2026-12-11',
                deliveryTime: '7 AM',
                address: 'Satyanarayan Party Plot Gotri',
                items: [{ sku: 'Anjani 200ml', qty: 130, rate: 130, unit: 'Box' }],
                totalQty: 130,
                totalAmount: 16900,
              },
            ],
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'update_draft',
          data: {
            draftType: 'retail_sales',
            targetIndex: -1,
            updates: { clientName: 'Utsavbhai Patel' },
          },
        },
      })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '09/12 Prasang farm 70 box Utsavbahi Patel' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findAllByText('Utsavbahi Patel')).toHaveLength(2)

    fireEvent.change(input, { target: { value: "I made spell error it's Utsavbhai Patel" } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(/Draft Updated/i)).toBeInTheDocument()
    expect(screen.getAllByText('Utsavbhai Patel')).toHaveLength(2)

    unmount()
  })

  it('shows beyond-capabilities message, copies problem statement, and opens feedback form on unhandled response', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'unknown_future_tool',
        text: '',
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Export Tally XML automatically every night' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(/beyond my current capabilities/i)).toBeInTheDocument()
    expect(writeTextMock).toHaveBeenCalledWith(expect.stringContaining('Export Tally XML automatically every night'))
    expect(screen.getByPlaceholderText(/Enter your feedback or improvement request/i)).toHaveValue(
      'User Query: Export Tally XML automatically every night',
    )

    unmount()
  })

  it('preserves canonical deliveryTime (e.g. 8 PM) when order_create omits legacy time field', async () => {
    mockAddOrder.mockClear()
    mockAddOrder.mockResolvedValueOnce({ id: 'ord-8pm-1' })

    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'order_create',
        data: {
          clientName: 'Jay Ambe Provision',
          qty: 80,
          sku: 'Anjani 200ml',
          deliveryDate: '2026-12-08',
          deliveryTime: '8 PM',
          location: 'Chhani Leva Patidar Hall',
        },
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Jay Ambe 80 Box 8 PM Chhani Leva patidar Hall' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(/8 PM/)).toBeInTheDocument()
    const confirmBtn = screen.getByRole('button', { name: 'Confirm Order Now' })
    fireEvent.click(confirmBtn)

    await waitFor(() => {
      expect(mockAddOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          deliveryTime: '8 PM',
          time: '20:00',
          location: 'Chhani Leva Patidar Hall',
        }),
      )
    })

    unmount()
  })

  it('renders stacked interactive cards when backend returns multi-domain batch_actions', async () => {
    mockAddOrder.mockClear()
    mockAddExpense.mockClear()
    mockAddExpense.mockResolvedValueOnce({ id: 'exp-batch-1' })
    mockHttpsCallableResponse.mockReset()
    mockHttpsCallableResponse.mockResolvedValueOnce({
      data: {
        type: 'batch_actions',
        modelUsed: 'gemini-4-hydrogen',
        data: {
          actions: [
            {
              type: 'order_create',
              modelUsed: 'gemini-4-hydrogen',
              data: {
                clientName: 'Jay Ambe Provision',
                qty: 20,
                sku: 'Anjani 200ml',
                rate: 130,
                deliveryDate: '2026-12-09',
                deliveryTime: '11 AM',
              },
            },
            {
              type: 'record_expense',
              modelUsed: 'gemini-4-hydrogen',
              data: {
                category: 'Fuel / Transport',
                amount: 350,
                accountId: 'counter',
                note: 'Van Petrol',
                date: '2026-12-09',
              },
            },
          ],
        },
        followUps: ['View today orders'],
      },
    })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Jay Ambe 20 box order and 350 petrol expense' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText('For Jay Ambe')).toBeInTheDocument()
    await waitFor(() => {
      expect(mockAddExpense).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 350,
          category: 'Fuel / Transport',
          note: 'Van Petrol',
        }),
      )
    })
    expect(screen.getByRole('button', { name: 'Confirm Order Now' })).toBeInTheDocument()

    unmount()
  })

  it('confirms an edited unconfirmed retail_sales draft when user asks to confirm order now via edit_order', async () => {
    mockCreateBatchSales.mockClear()
    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'retail_sales',
          data: {
            sales: [
              {
                id: 'sale-madanbhai-1',
                clientName: 'Madanbhai Purohit Caterers',
                mobile: '9825012345',
                deliveryDate: '2026-12-11',
                deliveryTime: '11 AM',
                address: 'Gotri Vadodara',
                items: [{ sku: 'Anjani 200ml', qty: 30, rate: 130, unit: 'Box' }],
                totalQty: 30,
                totalAmount: 3900,
              },
            ],
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'update_draft',
          data: {
            draftType: 'retail_sales',
            targetIndex: 0,
            updates: { qty: 40 },
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'edit_order',
          data: {
            clientName: 'MadanbhaiPurohitCaterers',
            changes: 'Confirm order now',
            updates: { status: 'Confirmed' },
          },
        },
      })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Book 30 box for Madanbhai Purohit Caterers today 11 AM' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText('Madanbhai Purohit Caterers')).toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'make it 40 box' } })
    await fireEvent.submit(input.closest('form'))

    expect(await screen.findByText(/Draft Updated/i)).toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'Confirm order now' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => expect(mockCreateBatchSales).toHaveBeenCalledTimes(1))
    expect(mockCreateBatchSales.mock.calls[0][0][0]).toEqual(
      expect.objectContaining({
        clientName: 'Madanbhai Purohit Caterers',
        totalQty: 40,
      }),
    )
    expect(await screen.findByText(/Order Confirmed for Madanbhai Purohit Caterers/i)).toBeInTheDocument()
    expect(screen.queryByText(/No open active order found/i)).not.toBeInTheDocument()

    unmount()
  })

  it('confirms both distinct order_draft cards once each on "Confirm both" without duplicating the same order or rendering old main menu chips', async () => {
    mockAddOrder.mockClear()
    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'batch_actions',
          data: {
            actions: [
              {
                type: 'order_draft',
                data: {
                  clientName: 'VijaybhaiPurohit',
                  qty: 50,
                  deliveryDate: '2026-12-30',
                  deliveryTime: '9 AM',
                  location: 'દર્શનમ પાર્ટી પ્લોટ',
                  items: [{ sku: 'Anjani 200ml', qty: 50, rate: 135, unit: 'Box' }],
                },
              },
              {
                type: 'order_draft',
                data: {
                  clientName: 'VijaybhaiPurohit',
                  qty: 100,
                  deliveryDate: '2026-12-31',
                  deliveryTime: '9 AM',
                  location: 'બીસ પાર્ટી પ્લોટ, તરસાલી',
                  items: [{ sku: 'Anjani 200ml', qty: 100, rate: 135, unit: 'Box' }],
                },
              },
            ],
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'batch_actions',
          followUps: ['Send roster to Nilesh', 'View VijaybhaiPurohit orders'],
          data: {
            actions: [
              {
                type: 'edit_order',
                data: {
                  clientName: 'VijaybhaiPurohit',
                  fieldToUpdate: 'confirm',
                  newValue: 'Confirmed',
                },
              },
              {
                type: 'edit_order',
                data: {
                  clientName: 'VijaybhaiPurohit',
                  fieldToUpdate: 'confirm',
                  newValue: 'Confirmed',
                },
              },
            ],
          },
        },
      })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'VijaybhaiPurohit 30th 50 box and 31st 100 box' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /Confirm Order Now/i })).toHaveLength(2)
    })

    fireEvent.change(input, { target: { value: 'Confirm both' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => expect(mockAddOrder).toHaveBeenCalledTimes(2))

    const savedDates = mockAddOrder.mock.calls.map((c) => c[0].deliveryDate).sort()
    const savedQtys = mockAddOrder.mock.calls.map((c) => c[0].totalQty).sort((a, b) => a - b)
    expect(savedDates).toEqual(['2026-12-30', '2026-12-31'])
    expect(savedQtys).toEqual([50, 100])

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /Order Placed/i })).toHaveLength(2)
    })

    // Contextual follow-ups shown; legacy static main menu chips must NOT appear
    expect(await screen.findByText(/What would you like to do next\?/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Send roster to Nilesh/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /📦 Book Order/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /💸 Record Expense/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /🤝 Cash Handover/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /🚚 Staff Advance/i })).not.toBeInTheDocument()

    unmount()
  })

  it('confirms all unplaced order_draft cards once each when edit_order returns confirmAll: true', async () => {
    mockAddOrder.mockClear()
    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'batch_actions',
          data: {
            actions: [
              {
                type: 'order_draft',
                data: {
                  clientName: 'VijaybhaiPurohit',
                  qty: 40,
                  deliveryDate: '2026-12-28',
                  deliveryTime: '9 AM',
                  location: 'Plot A',
                  items: [{ sku: 'Anjani 200ml', qty: 40, rate: 135, unit: 'Box' }],
                },
              },
              {
                type: 'order_draft',
                data: {
                  clientName: 'VijaybhaiPurohit',
                  qty: 80,
                  deliveryDate: '2026-12-29',
                  deliveryTime: '4 PM',
                  location: 'Plot B',
                  items: [{ sku: 'Anjani 200ml', qty: 80, rate: 135, unit: 'Box' }],
                },
              },
            ],
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'edit_order',
          followUps: ['View VijaybhaiPurohit orders'],
          data: {
            clientName: 'VijaybhaiPurohit',
            fieldToUpdate: 'confirm',
            newValue: 'Confirmed',
            confirmAll: true,
          },
        },
      })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Draft 2 orders for VijaybhaiPurohit' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(
      () => {
        expect(screen.getAllByRole('button', { name: /Confirm Order Now/i })).toHaveLength(2)
      },
      { timeout: 3000 },
    )

    fireEvent.change(input, { target: { value: 'Confirm all drafts' } })
    await fireEvent.submit(input.closest('form'))

    await waitFor(() => expect(mockAddOrder).toHaveBeenCalledTimes(2), { timeout: 3000 })

    const savedDates = mockAddOrder.mock.calls.map((c) => c[0].deliveryDate).sort()
    const savedQtys = mockAddOrder.mock.calls.map((c) => c[0].totalQty).sort((a, b) => a - b)
    expect(savedDates).toEqual(['2026-12-28', '2026-12-29'])
    expect(savedQtys).toEqual([40, 80])
    expect(await screen.findByRole('button', { name: /View VijaybhaiPurohit orders/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /📦 Book Order/i })).not.toBeInTheDocument()

    unmount()
  })

  it('applies Client Master rate on order_create when isExplicitRate is false and updates order_draft + staff_advance via update_draft', async () => {
    mockExtraClients = [
      { id: 'c-master', name: 'Master Rate Client', rate: 118, skuRates: { 'Bailey 500ml': 95 } },
    ]
    mockAddOrder.mockClear()
    mockAddOrder.mockResolvedValueOnce({ id: 'ord-master-1' })

    mockHttpsCallableResponse
      .mockResolvedValueOnce({
        data: {
          type: 'order_create',
          data: {
            clientName: 'Master Rate Client',
            qty: 10,
            deliveryDate: '2026-12-12',
            deliveryTime: '11 AM',
            items: [{ sku: 'Bailey 500ml', qty: 10, rate: 130, isExplicitRate: false }],
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'update_draft',
          data: {
            draftType: 'order_draft',
            updates: {
              qty: 15,
              deliveryTime: 'evening',
              location: 'Akota Garden',
              deliveryContactPerson: 'Ramesh',
            },
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'staff_advance',
          data: {
            staffName: '',
            payeeName: 'Unknown Payee',
            mobile: '7990943652',
            amount: 2500,
            sourceAccountId: 'bank',
            date: '2026-12-12',
            notes: 'Salary advance',
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          type: 'update_draft',
          data: {
            draftType: 'staff_advance',
            updates: { sourceAccountId: 'counter', notes: 'Cash advance given' },
          },
        },
      })

    const { unmount } = render(
      <AiAssistantDrawer
        isOpen={true}
        onClose={() => {}}
        onNavigateTab={() => {}}
      />,
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'Master Rate Client 10 Bailey 500ml' } })
    await fireEvent.submit(input.closest('form'))

    // Client Master skuRate (₹95 -> ₹950 item + total) applies instead of non-explicit 130
    expect(await screen.findAllByText(/₹950/)).toHaveLength(2)

    // update_draft modifies order_draft qty/deliveryTime/location/deliveryContactPerson in place
    fireEvent.change(input, { target: { value: 'make it 15 box evening at Akota Garden contact Ramesh' } })
    await fireEvent.submit(input.closest('form'))
    expect(await screen.findByText(/Draft Updated/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Confirm Order Now' }))
    await waitFor(() => expect(mockAddOrder).toHaveBeenCalledTimes(1))
    expect(mockAddOrder.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        totalQty: 15,
        deliveryTime: '4 PM',
        location: 'Akota Garden',
        deliveryContactPerson: 'Ramesh',
      }),
    )

    // staff_advance matches Nilesh via mobile when staffName omitted, and update_draft patches sourceAccountId/note
    fireEvent.change(input, { target: { value: 'advance screenshot' } })
    await fireEvent.submit(input.closest('form'))
    expect(await screen.findByText(/Salary Advance Detected/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Employee')).toHaveValue('nilesh')

    fireEvent.change(input, { target: { value: 'paid from counter' } })
    await fireEvent.submit(input.closest('form'))
    await waitFor(() => {
      expect(screen.getByLabelText('Paid From Account')).toHaveValue('counter')
      expect(screen.getByLabelText('Advance Note')).toHaveValue('Cash advance given')
    })

    mockExtraClients = []
    unmount()
  })
})
