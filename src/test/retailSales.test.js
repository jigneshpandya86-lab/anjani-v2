import { describe, it, expect } from 'vitest'
import { getSkuMeta } from '../constants/skus'
import {
  isRetailCustomer,
  consolidateRetailSales,
  normalizeDateString,
  normalizeDeliveryTime,
  extractDeliveryTimeFromText,
  parseLocalSalesText,
  parseStructuredFormOrder,
} from '../utils/salesBatchUtils'
import { getRecentSkuPrice } from '../utils/orderUtils'

describe('Retail Sales Batch Normalization', () => {
  const mockClients = [
    {
      id: 'cli_1',
      name: 'Jay Ambe Provision',
      mobile: '9876543210',
      rate: 110,
      skuRates: {
        'Anjani 200ml': 105,
        'Bailey 1 Liter': 130,
      },
    },
    {
      id: 'cli_2',
      name: 'Rohitbhai',
      mobile: '9898012345',
      rate: 115,
    },
  ]

  it('normalizes common SKU aliases to canonical SKUs', () => {
    expect(getSkuMeta('200ml').label).toBe('Anjani 200ml')
    expect(getSkuMeta('1L').label).toBe('Bailey 1 Liter')
    expect(getSkuMeta('500ml').label).toBe('Bailey 500ml')
    expect(getSkuMeta('250ml').label).toBe('Bailey 250ml')
    expect(getSkuMeta('2L').label).toBe('Bailey 2 Liter')
  })

  it('correctly matches client by name or mobile', () => {
    const findClient = (rawName, mobile) => {
      return mockClients.find(
        (c) =>
          c.name.toLowerCase().trim() === rawName.toLowerCase().trim() ||
          (mobile && c.mobile === String(mobile).replace(/\D/g, ''))
      )
    }

    const match1 = findClient('jay ambe provision', '')
    expect(match1).toBeDefined()
    expect(match1.id).toBe('cli_1')

    const match2 = findClient('Rohit', '9898012345')
    expect(match2).toBeDefined()
    expect(match2.id).toBe('cli_2')

    const match3 = findClient('New Unknown Customer', '9999999999')
    expect(match3).toBeUndefined()
  })

  it('resolves custom client rates when parsed rate is zero or missing', () => {
    const resolveItemRate = (client, skuLabel, parsedRate) => {
      let rate = Number(parsedRate) || 0
      if (rate <= 0 && client) {
        rate = Number(client.skuRates?.[skuLabel] ?? client.rate ?? 0)
      }
      return rate
    }

    const client1 = mockClients[0]
    expect(resolveItemRate(client1, 'Anjani 200ml', 0)).toBe(105)
    expect(resolveItemRate(client1, 'Bailey 1 Liter', 0)).toBe(130)
    // Custom item rate given in note takes precedence
    expect(resolveItemRate(client1, 'Anjani 200ml', 100)).toBe(100)

    const client2 = mockClients[1]
    expect(resolveItemRate(client2, 'Bailey 500ml', 0)).toBe(115) // falls back to client.rate
  })

  it('calculates order total correctly and defaults payment modes', () => {
    const items = [
      { sku: 'Anjani 200ml', qty: 10, rate: 105 },
      { sku: 'Bailey 1 Liter', qty: 5, rate: 130 },
    ]
    const totalAmount = items.reduce((s, it) => s + it.qty * it.rate, 0)
    expect(totalAmount).toBe(10 * 105 + 5 * 130) // 1050 + 650 = 1700

    const validModes = ['cash', 'online', 'credit']
    const normalizeMode = (mode) => (validModes.includes(mode) ? mode : 'credit')

    expect(normalizeMode('cash')).toBe('cash')
    expect(normalizeMode('online')).toBe('online')
    expect(normalizeMode('credit')).toBe('credit')
    expect(normalizeMode('unknown')).toBe('credit')
  })

  it('normalizes unknown, walk-in, or unnamed clients to Retail using isRetailCustomer', () => {
    expect(isRetailCustomer('')).toBe(true)
    expect(isRetailCustomer(null)).toBe(true)
    expect(isRetailCustomer(undefined)).toBe(true)
    expect(isRetailCustomer('Customer 1')).toBe(true)
    expect(isRetailCustomer('customer 4')).toBe(true)
    expect(isRetailCustomer('Customer')).toBe(true)
    expect(isRetailCustomer('walk-in')).toBe(true)
    expect(isRetailCustomer('Walk in Customer')).toBe(true)
    expect(isRetailCustomer('unknown')).toBe(true)
    expect(isRetailCustomer('Retail')).toBe(true)
    expect(isRetailCustomer('retail')).toBe(true)
    expect(isRetailCustomer('Jay Ambe Provision')).toBe(false)
  })

  it('consolidates multiple retail sales into a SINGLE Retail order with summed quantities', () => {
    const rawSales = [
      {
        clientName: 'Retail',
        items: [{ sku: 'Anjani 200ml', qty: 10, rate: 105 }],
        paymentMode: 'cash',
        totalAmount: 1050,
      },
      {
        clientName: 'Jay Ambe Provision',
        items: [{ sku: 'Anjani 200ml', qty: 20, rate: 105 }],
        paymentMode: 'credit',
        totalAmount: 2100,
      },
      {
        clientName: 'Walk-in',
        items: [{ sku: 'Anjani 200ml', qty: 5, rate: 105 }],
        paymentMode: 'cash',
        totalAmount: 525,
      },
      {
        clientName: 'Customer 3',
        items: [{ sku: 'Bailey 500ml', qty: 4, rate: 150 }],
        paymentMode: 'online',
        totalAmount: 600,
      },
    ]

    const consolidated = consolidateRetailSales(rawSales, mockClients)

    // Should contain exactly 2 orders: 1 for Retail, 1 for Jay Ambe Provision
    expect(consolidated.length).toBe(2)

    const retailOrder = consolidated.find((s) => s.clientName === 'Retail')
    expect(retailOrder).toBeDefined()
    expect(retailOrder.isConsolidatedRetail).toBe(true)

    // Check items in Retail order: Anjani 200ml = 10 + 5 = 15; Bailey 500ml = 4
    const anjaniItem = retailOrder.items.find((it) => it.sku === 'Anjani 200ml')
    expect(anjaniItem).toBeDefined()
    expect(anjaniItem.qty).toBe(15)

    const baileyItem = retailOrder.items.find((it) => it.sku === 'Bailey 500ml')
    expect(baileyItem).toBeDefined()
    expect(baileyItem.qty).toBe(4)

    // Total amount for retail: 1050 + 525 + 600 = 2175
    expect(retailOrder.totalAmount).toBe(2175)

    // Check Jay Ambe Provision order: intact and separate
    const jayAmbeOrder = consolidated.find((s) => s.clientName === 'Jay Ambe Provision')
    expect(jayAmbeOrder).toBeDefined()
    expect(jayAmbeOrder.items[0].qty).toBe(20)
    expect(jayAmbeOrder.totalAmount).toBe(2100)
    expect(jayAmbeOrder.isMatched).toBe(true)
  })

  it('ensures orders are created with Confirmed status so they can be edited prior to delivery', () => {
    const createOrderPayload = (sale, clientDocId, clientName) => ({
      clientId: clientDocId || '',
      clientName: clientName || 'Retail',
      status: 'Confirmed',
      source: 'whatsapp_sales',
    })

    const order = createOrderPayload({}, 'cli_retail', 'Retail')
    expect(order.status).toBe('Confirmed')
    expect(order.clientName).toBe('Retail')
    expect(order.source).toBe('whatsapp_sales')
  })

  it('preserves separate line items for the same SKU when different rates are specified', () => {
    const rawSales = [
      {
        clientName: 'Retail',
        items: [
          { sku: 'Bailey 1 Liter', qty: 10, rate: 120 },
          { sku: 'Bailey 1 Liter', qty: 5, rate: 125 },
        ],
        paymentMode: 'cash',
      },
    ]

    const consolidated = consolidateRetailSales(rawSales, mockClients)
    expect(consolidated.length).toBe(1)
    const retailOrder = consolidated[0]

    // Must have 2 distinct line items, NOT merged into one
    expect(retailOrder.items.length).toBe(2)
    expect(retailOrder.items[0].sku).toBe('Bailey 1 Liter')
    expect(retailOrder.items[0].qty).toBe(10)
    expect(retailOrder.items[0].rate).toBe(120)

    expect(retailOrder.items[1].sku).toBe('Bailey 1 Liter')
    expect(retailOrder.items[1].qty).toBe(5)
    expect(retailOrder.items[1].rate).toBe(125)

    // Total amount: (10 * 120) + (5 * 125) = 1200 + 625 = 1825
    expect(retailOrder.totalAmount).toBe(1825)
  })

  it('populates SKU price from recent orders when rate is not provided', () => {
    const mockOrders = [
      {
        id: 'ord_1',
        createdAt: '2026-09-25T10:00:00.000Z',
        clientId: 'cli_3',
        status: 'Delivered',
        items: [
          { sku: 'Bailey 500ml', qty: 10, rate: 85 },
          { sku: 'Bailey 250ml', qty: 5, rate: 55 },
        ],
      },
      {
        id: 'ord_2',
        createdAt: '2026-09-24T10:00:00.000Z',
        clientId: 'cli_2',
        status: 'Delivered',
        items: [
          { sku: 'Bailey 500ml', qty: 5, rate: 80 },
        ],
      },
    ]

    // 1. Test getRecentSkuPrice directly
    const recent500Price = getRecentSkuPrice('Bailey 500ml', mockOrders)
    expect(recent500Price).toBe(85)

    const clientSpecificPrice = getRecentSkuPrice('Bailey 500ml', mockOrders, 'cli_2')
    expect(clientSpecificPrice).toBe(80)

    // 2. Test consolidateRetailSales auto-populating rate from orders
    const rawSales = [
      {
        clientName: 'Walk-in Cash Customer',
        items: [
          { sku: 'Bailey 500ml', qty: 2 },
        ],
        paymentMode: 'cash',
      },
    ]

    const consolidated = consolidateRetailSales(rawSales, mockClients, mockOrders)
    expect(consolidated.length).toBe(1)
    expect(consolidated[0].items[0].rate).toBe(85)
    expect(consolidated[0].totalAmount).toBe(170)
  })

  it('enforces learned AI memory rate rule when rate is not provided in raw sale', () => {
    const mockMemories = [
      {
        id: 'mem_1',
        rule: 'Hotel Radhika gets Bailey 500ml at 115',
        active: true,
        structured: {
          clientId: 'cli_1', // Hotel Radhika
          clientName: 'Hotel Radhika',
          skuLabel: 'Bailey 500ml',
          enforcedRate: 115,
        },
      },
    ]

    const rawSales = [
      {
        clientName: 'Hotel Radhika',
        items: [{ sku: 'aadho liter', qty: 10 }], // uses slang "aadho liter"
        paymentMode: 'credit',
      },
    ]

    const consolidated = consolidateRetailSales(rawSales, mockClients, [], mockMemories)
    expect(consolidated.length).toBe(1)
    expect(consolidated[0].items[0].sku).toBe('Bailey 500ml')
    expect(consolidated[0].items[0].rate).toBe(115)
    expect(consolidated[0].items[0].ruleApplied).toBe('Learned Rate: ₹115')
    expect(consolidated[0].totalAmount).toBe(1150)
  })

  it('normalizes various date string formats including Gujarati digits', () => {
    expect(normalizeDateString('18/11/26')).toBe('2026-11-18')
    expect(normalizeDateString('20/11/2026')).toBe('2026-11-20')
    expect(normalizeDateString('2026-11-21')).toBe('2026-11-21')
    expect(normalizeDateString('૧૮/૧૧/૨૬')).toBe('2026-11-18')
    expect(normalizeDateString('Date: 21-11-2026')).toBe('2026-11-21')
    expect(normalizeDateString('')).toBeNull()
  })

  it('correctly parses multi-date Gujarati catering orders into discrete individual orders', () => {
    const rawCateringMessage = `Maruti caterers 

Date 18/11/26

1000 nung બોટલ 

Maruti caterers 

20/11/26

બાલાજી પાર્ટી પ્લોટ હરણી રોડ વડોદરા 

4000 નંગ bottle 200ml

Maruti caterers 

Date 21/11/26

Sanje 

4000 hajar nung bottel

PG party plot harni baroda`

    const parsed = parseLocalSalesText(rawCateringMessage, mockClients)
    expect(parsed).toBeDefined()
    expect(parsed.type).toBe('retail_sales')
    expect(parsed.data.sales.length).toBe(3)

    // Order 1: 18/11/26 -> Maruti Caterers, 1000 bottles (rounded up to 21 boxes), default time 11 AM when not defined
    const order1 = parsed.data.sales[0]
    expect(order1.clientName).toContain('Maruti Caterers')
    expect(order1.date).toBe('2026-11-18')
    expect(order1.deliveryTime).toBe('11 AM')
    expect(order1.items[0].qty).toBe(21)
    expect(order1.items[0].originalPieces).toBe(1000)
    expect(order1.items[0].sku).toBe('Anjani 200ml')
    expect(order1.items[0].unit).toBe('Box')

    // Order 2: 20/11/26 -> Balaji Party Plot, Harni Road, Vadodara, 4000 bottles 200ml (4000 / 48 = 83.33 -> rounded up to 84 boxes), default time 11 AM
    const order2 = parsed.data.sales[1]
    expect(order2.clientName).toContain('Maruti Caterers')
    expect(order2.date).toBe('2026-11-20')
    expect(order2.deliveryTime).toBe('11 AM')
    expect(order2.address).toMatch(/Balaji Party Plot.*Harni Road.*Vadodara/i)
    expect(order2.items[0].qty).toBe(84)
    expect(order2.items[0].originalPieces).toBe(4000)
    expect(order2.items[0].sku).toBe('Anjani 200ml')
    expect(order2.items[0].unit).toBe('Box')

    // Order 3: 21/11/26 -> Evening (Sanje -> 4 PM), 4000 hajar nung (vernacular 4000 pcs / 48 = 83.33 -> rounded up to 84 boxes), PG party plot
    const order3 = parsed.data.sales[2]
    expect(order3.clientName).toContain('Maruti Caterers')
    expect(order3.date).toBe('2026-11-21')
    expect(order3.deliveryTime).toBe('4 PM')
    expect(order3.address).toMatch(/PG Party Plot.*Harni.*Baroda/i)
    expect(order3.items[0].qty).toBe(84) // 4000 pieces converted to 84 boxes
    expect(order3.items[0].originalPieces).toBe(4000)
    expect(order3.items[0].sku).toBe('Anjani 200ml')
    expect(order3.items[0].unit).toBe('Box')

    // Consolidation retains individual dates & venue locations
    const enriched = consolidateRetailSales(parsed.data.sales, mockClients)
    expect(enriched.length).toBe(3)
    expect(enriched[0].date).toBe('2026-11-18')
    expect(enriched[0].deliveryTime).toBe('11 AM')
    expect(enriched[1].date).toBe('2026-11-20')
    expect(enriched[1].deliveryTime).toBe('11 AM')
    expect(enriched[2].date).toBe('2026-11-21')
    expect(enriched[2].deliveryTime).toBe('4 PM')
  })

  it('correctly converts pieces (nung / bottle) to boxes using 48 pieces = 1 box rule', () => {
    const note = `Jay Ambe Provision
48 nung 200ml

Rohit Store
96 nung

Maruti Caterers
4800 nung`

    const parsed = parseLocalSalesText(note, mockClients)
    expect(parsed).toBeDefined()
    expect(parsed.data.sales.length).toBe(3)

    // 48 pieces = 1 box
    expect(parsed.data.sales[0].items[0].qty).toBe(1)
    expect(parsed.data.sales[0].items[0].originalPieces).toBe(48)
    expect(parsed.data.sales[0].items[0].unit).toBe('Box')

    // 96 pieces = 2 boxes
    expect(parsed.data.sales[1].items[0].qty).toBe(2)
    expect(parsed.data.sales[1].items[0].originalPieces).toBe(96)
    expect(parsed.data.sales[1].items[0].unit).toBe('Box')

    // 4800 pieces = 100 boxes
    expect(parsed.data.sales[2].items[0].qty).toBe(100)
    expect(parsed.data.sales[2].items[0].originalPieces).toBe(4800)
    expect(parsed.data.sales[2].items[0].unit).toBe('Box')
  })

  it('normalizes delivery times: sanje/evening -> 4 PM, savare -> 9 AM, no time -> 11 AM', () => {
    expect(normalizeDeliveryTime('sanje')).toBe('4 PM')
    expect(normalizeDeliveryTime('Sanje')).toBe('4 PM')
    expect(normalizeDeliveryTime('saanj')).toBe('4 PM')
    expect(normalizeDeliveryTime('સાંજે')).toBe('4 PM')
    expect(normalizeDeliveryTime('Evening')).toBe('4 PM')
    expect(normalizeDeliveryTime('savare')).toBe('9 AM')
    expect(normalizeDeliveryTime('સવારે')).toBe('9 AM')
    expect(normalizeDeliveryTime('bapore')).toBe('1 PM')
    expect(normalizeDeliveryTime('બપોરે')).toBe('1 PM')
    expect(normalizeDeliveryTime('')).toBe('11 AM')
    expect(normalizeDeliveryTime(null)).toBe('11 AM')
    expect(normalizeDeliveryTime(undefined)).toBe('11 AM')
    expect(normalizeDeliveryTime('N/A')).toBe('11 AM')
    expect(normalizeDeliveryTime('2:30 PM')).toBe('2:30 PM')
  })

  it('correctly parses structured web form / lead orders without double-counting SKU ml (Feedback SptaF7AKxvKSncQAfOB0)', () => {
    const rawFormText = `Hi Anjani Water, I would like to submit this request:

Request: Water Order
SKU Code: ANJ-200
SKU / Product: Anjani Premium Water 200ml (Factory Direct Sale)
Quantity: 21 Boxes
Preferred time: Any time
Required date: 2026-11-22
Name: Atul Tiwari
Phone: 7802023598
Area: Gotri
Address: Nilamber Triumph, Gotri - Vasna Road, Saiyed Vasna, Vadodara, Gujarat
Google Maps location: https://www.google.com/maps/search/?api=1&query=22.307428896764883%2C73.1415809616383

Please confirm price, stock and delivery availability.`

    const structuredOrders = parseStructuredFormOrder(rawFormText, mockClients)
    expect(structuredOrders).not.toBeNull()
    expect(structuredOrders.length).toBe(1)

    const order = structuredOrders[0]
    expect(order.clientName).toBe('Atul Tiwari')
    expect(order.mobile).toBe('7802023598')
    expect(order.deliveryDate).toBe('2026-11-22')
    expect(order.deliveryTime).toBe('11 AM')
    expect(order.items.length).toBe(1)
    expect(order.items[0].qty).toBe(21)
    expect(order.items[0].sku).toBe('Anjani 200ml')
    expect(order.mapLink).toContain('google.com/maps')
    expect(order.address).toContain('Nilamber Triumph')

    // Also verify parseLocalSalesText delegates to structured parser
    const parsedViaLocal = parseLocalSalesText(rawFormText, mockClients)
    expect(parsedViaLocal).not.toBeNull()
    expect(parsedViaLocal.data.summary.totalQty).toBe(21)
    expect(parsedViaLocal.data.sales[0].clientName).toBe('Atul Tiwari')
  })

  it('normalizeDateString clamps past years to current year and resolves relative terms (Feedback Rx2C0FJRrcNNOwwNidsg)', () => {
    const now = new Date()
    const currentYear = now.getFullYear()
    const todayStr = `${currentYear}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

    expect(normalizeDateString('today')).toBe(todayStr)
    expect(normalizeDateString('aaj')).toBe(todayStr)

    // Clamps past year 2024 to current year
    const pastDate = normalizeDateString('15-05-24')
    expect(pastDate).toBe(`${currentYear}-05-15`)

    const pastIso = normalizeDateString('2024-05-15')
    expect(pastIso).toBe(`${currentYear}-05-15`)

    // Dot-separated Indian dates (e.g. 30.11.26 -> 2026-11-30)
    const dotDate = normalizeDateString('30.11.26')
    expect(dotDate).toBe('2026-11-30')

    const dotDateFull = normalizeDateString('30.11.2026')
    expect(dotDateFull).toBe('2026-11-30')
  })

  it('correctly parses catering order with dot-separated date, time, and address from note', () => {
    const note = `97144 17771
30.11.26 -  60 Box -5 Pm
Add:- Gangotri Party plot, Sama`

    const mockClientsWithDhanlaxmi = [
      ...mockClients,
      { id: 'cli-dhanlaxmi', name: 'Dhanlaxmi Caterers', mobile: '9714417771', rate: 128 },
    ]

    const parsed = parseLocalSalesText(note, mockClientsWithDhanlaxmi)
    expect(parsed).not.toBeNull()
    expect(parsed.data.sales).toHaveLength(1)

    const sale = parsed.data.sales[0]
    expect(sale.clientName).toBe('Dhanlaxmi Caterers')
    expect(sale.mobile).toBe('9714417771')
    expect(sale.date).toBe('2026-11-30')
    expect(sale.deliveryDate).toBe('2026-11-30')
    expect(sale.deliveryTime).toBe('5 PM')
    expect(sale.address).toContain('Gangotri Party Plot')
    expect(sale.items[0].qty).toBe(60)
    expect(sale.items[0].sku).toBe('Anjani 200ml')
  })

  it('preserves client mobile on line 3 and defaults SKU to Anjani 200ml without collapsing into Retail (Feedbacks mVqw7e2SW1NJGVdmog85 & 74kEbipFvuh6B3zzIvM9)', () => {
    // Exact user query from Firestore feedback
    const query = `30.11.26 -  60 Box -5 Pm
Add:- Gangotri Party plot, Sama

97144 17771`

    // Case A: Unregistered phone number
    const parsed = parseLocalSalesText(query, mockClients)
    expect(parsed).not.toBeNull()
    expect(parsed.data.sales).toHaveLength(1)

    const order = parsed.data.sales[0]
    expect(order.clientName).toBe('Customer (9714417771)')
    expect(order.mobile).toBe('9714417771')
    expect(order.deliveryDate).toBe('2026-11-30')
    expect(order.deliveryTime).toBe('5 PM')
    expect(order.address).toContain('Gangotri Party Plot')
    expect(order.items[0].sku).toBe('Anjani 200ml')
    expect(order.items[0].qty).toBe(60)

    // Verify consolidateRetailSales does NOT collapse this into anonymous Retail
    const enriched = consolidateRetailSales(parsed.data.sales, mockClients, [], [])
    expect(enriched).toHaveLength(1)
    expect(enriched[0].clientName).toBe('Customer (9714417771)')
    expect(enriched[0].mobile).toBe('9714417771')
    expect(enriched[0].items[0].sku).toBe('Anjani 200ml')
    expect(enriched[0].items[0].rate).toBe(130)
    expect(enriched[0].totalAmount).toBe(7800) // 60 * 130
    expect(enriched[0].isConsolidatedRetail).toBeFalsy()

    // Case B: Registered customer with phone 9714417771
    const clientsWithDhanlaxmi = [
      ...mockClients,
      { id: 'cli-dhanlaxmi', name: 'Dhanlaxmi Caterers', mobile: '9714417771', rate: 128 },
    ]
    const parsedMatched = parseLocalSalesText(query, clientsWithDhanlaxmi)
    expect(parsedMatched.data.sales[0].clientName).toBe('Dhanlaxmi Caterers')
    const enrichedMatched = consolidateRetailSales(parsedMatched.data.sales, clientsWithDhanlaxmi, [], [])
    expect(enrichedMatched[0].clientName).toBe('Dhanlaxmi Caterers')
    expect(enrichedMatched[0].mobile).toBe('9714417771')
    expect(enrichedMatched[0].items[0].rate).toBe(128)
    expect(enrichedMatched[0].totalAmount).toBe(7680) // 60 * 128

    // Case C: Raw sale labeled "Retail" by AI but has phone number
    const rawSalesFromAi = [
      {
        clientName: 'Retail',
        mobile: '9714417771',
        address: 'Gangotri Party Plot, Sama',
        deliveryDate: '2026-11-30',
        deliveryTime: '5 PM',
        items: [{ sku: 'Anjani 200ml', qty: 60, rate: 0 }],
      },
    ]
    const rescued = consolidateRetailSales(rawSalesFromAi, clientsWithDhanlaxmi, [], [])
    expect(rescued).toHaveLength(1)
    expect(rescued[0].clientName).toBe('Dhanlaxmi Caterers')
    expect(rescued[0].mobile).toBe('9714417771')
    expect(rescued[0].items[0].sku).toBe('Anjani 200ml')
    expect(rescued[0].items[0].rate).toBe(128)
    expect(rescued[0].isConsolidatedRetail).toBeFalsy()
  })

  it('attributes venue-only drops from a WhatsApp chat screenshot to the matched header sender while preserving addresses', () => {
    const mockClients = [
      {
        id: 'cli-hdr-1',
        name: 'Shreeji Caterers',
        displayName: 'Kamleshbhai (Shreeji Caterers)',
        contactPerson: 'Kamleshbhai',
        mobile: '9825011223',
        rate: 128,
      },
    ]
    const rawSales = [
      {
        clientName: 'Ashapuri',
        address: 'manjalpur',
        deliveryDate: '2026-11-28',
        deliveryTime: '9 AM',
        items: [{ sku: 'Anjani 200ml', qty: 50, rate: 130 }],
      },
      {
        clientName: 'P. G banquet',
        address: '',
        deliveryDate: '2026-11-28',
        deliveryTime: '1 PM',
        items: [{ sku: 'Anjani 200ml', qty: 75, rate: 130 }],
      },
      {
        clientName: 'Lalita party plot',
        isVenueOnly: true,
        address: '',
        deliveryDate: '2026-11-28',
        deliveryTime: '4 PM',
        items: [{ sku: 'Anjani 200ml', qty: 50, rate: 130 }],
      },
    ]

    const result = consolidateRetailSales(rawSales, mockClients, [], [], {
      senderName: 'Kamleshbhai',
      senderMobile: '+91 98250 11223',
    })

    expect(result).toHaveLength(3)
    expect(result.every((s) => s.clientId === 'cli-hdr-1' && s.isMatched === true)).toBe(true)
    expect(result.every((s) => s.clientName === 'Shreeji Caterers')).toBe(true)
    expect(result[0].address).toBe('Ashapuri, manjalpur')
    expect(result[1].address).toBe('P. G banquet')
    expect(result[2].address).toBe('Lalita party plot')
  })

  it('prioritizes client master rate over non-explicit catalog fallback when isExplicitRate is false', () => {
    const masterClients = [
      {
        id: 'C-1768282790206',
        name: 'Annapurna Caterers',
        mobile: '9537819795',
        rate: 123,
      },
    ]

    const result = consolidateRetailSales(
      [
        {
          clientName: 'Annapurna Caterers',
          mobile: '9537819795',
          deliveryDate: '2026-12-04',
          deliveryTime: 'Now',
          items: [{ sku: 'Anjani 200ml', qty: 40, rate: 127, isExplicitRate: false, unit: 'Box' }],
          totalAmount: 5080,
          paymentMode: 'online',
        },
      ],
      masterClients,
    )

    expect(result).toHaveLength(1)
    expect(result[0].items[0].rate).toBe(123)
    expect(result[0].totalAmount).toBe(4920)
    expect(result[0].deliveryTime).toMatch(/\b\d{1,2}:\d{2}\s*(?:AM|PM)\b/)
  })

  it('resolves "Now", "Abhi bhejna", and "Urgent" to current IST time in normalizeDeliveryTime & extractDeliveryTimeFromText', () => {
    const fixedNow = new Date('2026-12-04T07:19:00.000Z') // 12:49 PM IST
    expect(normalizeDeliveryTime('Now', fixedNow)).toBe('12:49 PM')
    expect(normalizeDeliveryTime('abhi bhejna', fixedNow)).toBe('12:49 PM')
    expect(extractDeliveryTimeFromText('20box 200ml\nNow', fixedNow)).toBe('12:49 PM')
    expect(extractDeliveryTimeFromText('Urgent dispatch needed', fixedNow)).toBe('12:49 PM')
  })

  it('preserves amountCollected across consolidateRetailSales for named and retail sales', () => {
    const enriched = consolidateRetailSales(
      [
        {
          clientName: 'Jay Ambe',
          date: '2026-12-12',
          deliveryDate: '2026-12-12',
          deliveryTime: '11 AM',
          items: [{ sku: 'Anjani 200ml', qty: 10, rate: 130, isExplicitRate: true }],
          paymentMode: 'cash',
          amountCollected: 1000,
        },
        {
          clientName: 'Retail',
          items: [{ sku: 'Anjani 200ml', qty: 2, rate: 130, isExplicitRate: true }],
          paymentMode: 'cash',
          amountCollected: 260,
        },
      ],
      mockClients,
    )
    expect(enriched.find((s) => s.clientName === 'Retail')?.amountCollected).toBe(260)
    expect(enriched.find((s) => s.clientName === 'Jay Ambe Provision')?.amountCollected).toBe(1000)
  })
})
