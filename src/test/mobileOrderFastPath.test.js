import { describe, it, expect } from 'vitest'
import {
  extractIndianMobileNumbers,
  selectClientPayloadForAi,
  tryBuildFastMobileOrder,
} from '../utils/mobileOrderFastPath'

describe('mobileOrderFastPath (Zero-Token Speed + Full Mobile Accuracy)', () => {
  const sampleClients = [
    {
      id: 'c1',
      name: 'Annapurna Caterers',
      mobile: '9876543210',
      alternateMobile: '9988776655',
      address: 'Gotri Road, Vadodara',
      skuRates: { 'Anjani 200ml': 120 },
    },
    {
      id: 'c2',
      name: 'Royal Hotel',
      mobile: '9123456789',
      rate: 125,
      address: 'Alkapuri',
    },
  ]

  it('extracts 10-digit Indian mobiles across spaced, +91, hyphenated, and Gujarati inputs', () => {
    expect(extractIndianMobileNumbers('+91 98765 43210 10 boxes')).toEqual(['9876543210'])
    expect(extractIndianMobileNumbers('98765-43210 5 petli')).toEqual(['9876543210'])
    expect(extractIndianMobileNumbers('૯૮૭૬૫૪૩૨૧૦ 12 box')).toEqual(['9876543210'])
  })

  it('instantly builds accurate order_draft for spaced mobile + SKU + tomorrow evening shift', () => {
    const res = tryBuildFastMobileOrder({
      text: '+91 98765 43210 15 boxes tomorrow evening',
      clients: sampleClients,
      istToday: '2026-12-04',
      istTomorrow: '2026-12-05',
      istDayAfter: '2026-12-06',
    })

    expect(res).not.toBeNull()
    expect(res.draftOrder).toMatchObject({
      clientId: 'c1',
      clientName: 'Annapurna Caterers',
      mobile: '9876543210',
      sku: 'Anjani 200ml',
      qty: 15,
      rate: 120,
      totalAmount: 1800,
      deliveryDate: '2026-12-05',
      deliveryTime: '4 PM',
      address: 'Gotri Road, Vadodara',
    })
  })

  it('resolves alternateMobile and converts pieces/nung to boxes cleanly', () => {
    const res = tryBuildFastMobileOrder({
      text: '9988776655 96 nung 200ml',
      clients: sampleClients,
      istToday: '2026-12-04',
      istTomorrow: '2026-12-05',
      istDayAfter: '2026-12-06',
    })

    expect(res).not.toBeNull()
    expect(res.draftOrder.clientId).toBe('c1')
    expect(res.draftOrder.qty).toBe(2)
    expect(res.draftOrder.sku).toBe('Anjani 200ml')
    expect(res.draftOrder.rate).toBe(120)
  })

  it('defers payment, edit, query, and unknown mobile messages to Gemini AI cleanly', () => {
    expect(
      tryBuildFastMobileOrder({
        text: 'Paid 1500 from 9876543210',
        clients: sampleClients,
        istToday: '2026-12-04',
      }),
    ).toBeNull()
    expect(
      tryBuildFastMobileOrder({
        text: 'Check balance for 9876543210',
        clients: sampleClients,
        istToday: '2026-12-04',
      }),
    ).toBeNull()
    expect(
      tryBuildFastMobileOrder({
        text: '9000011111 10 boxes',
        clients: sampleClients,
        istToday: '2026-12-04',
      }),
    ).toBeNull()
  })

  it('sends 0 KB delta clients for large image scan rosters and matches spaced mobiles on text turns', () => {
    const now = Date.now()
    const largeRoster = Array.from({ length: 40 }, (_, i) => ({
      id: `c-${i}`,
      name: `Client ${i}`,
      mobile: `98000000${String(i).padStart(2, '0')}`,
      alternateMobile: i === 5 ? '9777766666' : '',
      updatedAt: i === 0 ? now - 60_000 : now - 2 * 60 * 60_000,
    }))

    const imageSel = selectClientPayloadForAi({
      clients: largeRoster,
      filePayload: { base64: 'abc' },
      apiMode: 'auto',
      nowMs: now,
    })
    expect(imageSel.knownClientsMode).toBe('delta')
    expect(imageSel.knownClients).toHaveLength(1)
    expect(imageSel.knownClients[0]).toContain('Client 0')

    const textSel = selectClientPayloadForAi({
      clients: largeRoster,
      filePayload: null,
      apiMode: 'auto',
      promptText: 'Balance for +91 97777 66666',
    })
    expect(textSel.knownClientsMode).toBe('filtered')
    expect(textSel.knownClients).toEqual(['Client 5 [9800000005]'])

    const rateAltSel = selectClientPayloadForAi({
      clients: [
        {
          id: 'c-alt',
          name: 'Upendrabhai',
          displayName: 'Unnati Caterers',
          contactPerson: 'Sureshbhai',
          mobile: '9879656042',
          alternateMobile: '9988776655',
          rate: 130,
          active: true,
        },
      ],
      filePayload: null,
      apiMode: 'auto',
      promptText: 'Order for Unnati Caterers',
    })
    expect(rateAltSel.knownClients).toEqual(['Unnati Caterers [Upendrabhai | ₹130 | 9879656042]'])
    expect(rateAltSel.knownClients[0]).not.toContain('contact:')
    expect(rateAltSel.knownClients[0]).not.toContain('9988776655')
  })
})
