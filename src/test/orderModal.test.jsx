import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import OrderModal from '../components/OrderModal'

const mockAddOrder = vi.fn(() => Promise.resolve({ id: 'ord-new' }))
const mockUpdateOrder = vi.fn(() => Promise.resolve())
const mockSearchClientsRemote = vi.fn(() => Promise.resolve([]))
let mockHasMoreClients = false
const mockPlacedAiDrafts = {}
const mockMarkAiDraftPlaced = vi.fn((id, ord) => {
  mockPlacedAiDrafts[id] = ord
})

const mockClients = [
  { id: 'c1', name: 'Drumil Bhai', mobile: '9712636271', address: 'Ajwa Road' },
  {
    id: 'c2',
    name: 'Annapurna Caterers',
    mobile: '9537819795',
    rate: 123,
    address: 'Samata',
    location: 'Samta Char Rasta, Vadodara',
    mapLink: 'https://maps.app.goo.gl/annapurna123',
    locationLat: 22.3125,
    locationLng: 73.1542,
  },
]

vi.mock('../store/clientStore', () => ({
  useClientStore: (selector) =>
    selector({
      clients: mockClients,
      hasMoreClients: mockHasMoreClients,
      searchClientsRemote: mockSearchClientsRemote,
      searchingClientsRemote: false,
      addOrder: mockAddOrder,
      updateOrder: mockUpdateOrder,
      placedAiDrafts: mockPlacedAiDrafts,
      markAiDraftPlaced: mockMarkAiDraftPlaced,
    }),
}))

vi.mock('../components/GoogleMapPicker', () => ({
  default: () => <div data-testid="mock-google-map-picker">Map Picker</div>,
}))

describe('OrderModal - Natural Time Population (Strictly NO REGEX)', () => {
  it('correctly passes and populates time slot "4:00 PM – 5:00 PM" as "16:00" in time input', () => {
    const orderToEdit = {
      clientId: 'c1',
      clientName: 'Drumil Bhai',
      deliveryTime: '4:00 PM – 5:00 PM',
      deliveryDate: '2026-11-21',
      qty: 25,
      sku: 'Anjani 200ml',
      rate: 130,
    }

    render(<OrderModal orderToEdit={orderToEdit} onClose={vi.fn()} />)

    const timeInput = screen.getByLabelText('Time')
    expect(timeInput.value).toBe('16:00')
  })

  it('correctly populates "11 AM" as "11:00" in time input', () => {
    const orderToEdit = {
      clientId: 'c1',
      time: '11 AM',
      qty: 10,
    }

    render(<OrderModal orderToEdit={orderToEdit} onClose={vi.fn()} />)

    const timeInput = screen.getByLabelText('Time')
    expect(timeInput.value).toBe('11:00')
  })

  it('correctly populates "4 PM" as "16:00" in time input', () => {
    const orderToEdit = {
      clientId: 'c1',
      time: '4 PM',
      qty: 10,
    }

    render(<OrderModal orderToEdit={orderToEdit} onClose={vi.fn()} />)

    const timeInput = screen.getByLabelText('Time')
    expect(timeInput.value).toBe('16:00')
  })

  it('correctly populates preferredTime property as "16:00"', () => {
    const orderToEdit = {
      clientId: 'c1',
      preferredTime: '4:00 PM – 5:00 PM',
      qty: 10,
    }

    render(<OrderModal orderToEdit={orderToEdit} onClose={vi.fn()} />)

    const timeInput = screen.getByLabelText('Time')
    expect(timeInput.value).toBe('16:00')
  })

  it('includes optional Delivery Contact Person field and submits it in order payload', async () => {
    mockAddOrder.mockClear()
    const onClose = vi.fn()

    render(<OrderModal onClose={onClose} />)

    fireEvent.change(screen.getByLabelText('Select Client'), { target: { value: 'c1' } })
    fireEvent.change(screen.getByPlaceholderText('Qty'), { target: { value: '20' } })
    fireEvent.change(screen.getByPlaceholderText('Rate'), { target: { value: '130' } })

    const contactInput = screen.getByLabelText(/Delivery Contact Person/i)
    expect(contactInput).not.toBeRequired()
    fireEvent.change(contactInput, { target: { value: 'Rameshbhai (Site)' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save Order' }))

    await waitFor(() => {
      expect(mockAddOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          clientId: 'c1',
          deliveryContactPerson: 'Rameshbhai (Site)',
        })
      )
      expect(onClose).toHaveBeenCalled()
    })
  })

  it('links saved _aiDraftMsgId via markAiDraftPlaced and uses updateOrder instead of addOrder if reopened', async () => {
    mockAddOrder.mockClear()
    mockUpdateOrder.mockClear()
    mockMarkAiDraftPlaced.mockClear()
    delete mockPlacedAiDrafts['draft-msg-99']

    const onClose1 = vi.fn()
    const draftOrder = {
      _aiDraftMsgId: 'draft-msg-99',
      clientId: 'c1',
      clientName: 'Drumil Bhai',
      time: '17:00',
      deliveryTime: '5 PM',
      deliveryDate: '2026-11-28',
      qty: 20,
      sku: 'Anjani 200ml',
      rate: 130,
    }

    const { unmount } = render(<OrderModal orderToEdit={draftOrder} onClose={onClose1} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save Order' }))

    await waitFor(() => {
      expect(mockAddOrder).toHaveBeenCalledTimes(1)
      expect(mockMarkAiDraftPlaced).toHaveBeenCalledWith('draft-msg-99', { id: 'ord-new' })
    })
    const firstPayload = mockAddOrder.mock.calls[0][0]
    expect(firstPayload._aiDraftMsgId).toBeUndefined()
    unmount()

    // Re-opening the same AI draft (even without explicit id property) must update existing order, NOT add a duplicate
    const onClose2 = vi.fn()
    render(<OrderModal orderToEdit={draftOrder} onClose={onClose2} />)
    expect(screen.getByText('Edit Order')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save Order' }))

    await waitFor(() => {
      expect(mockAddOrder).toHaveBeenCalledTimes(1)
      expect(mockUpdateOrder).toHaveBeenCalledWith('ord-new', expect.objectContaining({ time: '17:00' }))
    })
  })

  it('auto-populates client master rate when preselected or changed and pulls location on Client Location tick button', () => {
    render(<OrderModal orderToEdit={{ clientId: 'c2', clientName: 'Annapurna Caterers' }} onClose={vi.fn()} />)

    const rateInput = screen.getByLabelText('Rate (₹)')
    expect(rateInput.value).toBe('123')

    // Simulate clearing location and tapping Client Location tick button
    const locInput = screen.getByLabelText(/Location/i)
    fireEvent.change(locInput, { target: { value: '' } })
    expect(locInput.value).toBe('')

    fireEvent.click(screen.getByRole('button', { name: /Client Location/i }))
    expect(locInput.value).toBe('Samta Char Rasta, Vadodara')
    expect(screen.getByRole('link', { name: /Open Google Map/i })).toHaveAttribute(
      'href',
      'https://maps.app.goo.gl/annapurna123',
    )
  })

  it('triggers remote client directory search when hasMoreClients is true', async () => {
    mockHasMoreClients = true
    mockSearchClientsRemote.mockClear()

    render(<OrderModal onClose={vi.fn()} />)

    const searchInput = screen.getByLabelText(/Search client directory/i)
    fireEvent.change(searchInput, { target: { value: 'Zebra' } })

    await waitFor(() => {
      expect(mockSearchClientsRemote).toHaveBeenCalledWith('Zebra')
    })

    mockHasMoreClients = false
  })

  it('closes cleanly after editing rate when offlineQueued is returned', async () => {
    mockUpdateOrder.mockResolvedValueOnce({ id: 'ord-offline-1', offlineQueued: true })
    const onClose = vi.fn()

    render(
      <OrderModal
        orderToEdit={{
          id: 'ord-offline-1',
          clientId: 'c1',
          clientName: 'Maruti Caterers',
          qty: 10,
          rate: 120,
          sku: 'Anjani 200ml',
          status: 'Pending',
        }}
        onClose={onClose}
      />,
    )

    const rateInput = screen.getByLabelText('Rate (₹)')
    fireEvent.change(rateInput, { target: { value: '135' } })
    fireEvent.submit(rateInput.closest('form'))

    await waitFor(() => {
      expect(mockUpdateOrder).toHaveBeenCalledWith(
        'ord-offline-1',
        expect.objectContaining({ rate: 135 }),
      )
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })
})
