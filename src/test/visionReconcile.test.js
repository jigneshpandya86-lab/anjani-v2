import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  buildHistoricalPayeeMap,
  parseExpenseClassificationRuleText,
  reconcileVisionClassification,
} = require('../../functions/visionReconcile')

describe('functions/visionReconcile (Zero-Token Post-OCR Continuous Learning)', () => {
  const dynamicCategories = ['Fuel / Transport', 'Maintenance', 'Packaging', 'Miscellaneous']
  const mockIsMerchantName = (val) => /annapurna|anjani/i.test(String(val || ''))

  it('extracts learned expense subjects dynamically without hardcoded vendor words', () => {
    expect(parseExpenseClassificationRuleText('Petroleum is expense')).toBe('petroleum')
    expect(parseExpenseClassificationRuleText('Mark Maa Krupa Xerox as Packaging expense')).toBe(
      'maa krupa xerox',
    )
    expect(parseExpenseClassificationRuleText('Royal Hotel rate is 115')).toBeNull()
  })

  it('converts misclassified receive_payment to accounts_cash expense via active aiMemories rule ("Petroleum is expense")', () => {
    const result = reconcileVisionClassification({
      parsedData: {
        docType: 'receive_payment',
        payerName: 'Shree Sai Petroleum',
        amount: 1000,
        paymentMode: 'online',
        utr: '633879140344',
        date: '2026-12-04',
        notes: 'UPI transaction ID: CICAgPjP5-SnEg',
      },
      clientNames: ['Annapurna Caterers [9876543210]', 'Shree Sai Caterers'],
      staffDirectory: [{ id: 'nilesh', name: 'Nilesh' }],
      activeMemories: [
        { id: 'fb-1', category: 'error_correction', rule: 'Petroleum is expense', active: true },
      ],
      expenseCategories: dynamicCategories,
      historicalPayeeMap: new Map(),
      isMerchantName: mockIsMerchantName,
      istToday: '2026-12-04',
    })

    expect(result.reconciledBy).toBe('ai_memory')
    expect(result.parsedData.docType).toBe('accounts_cash')
    expect(result.parsedData.transactionDirection).toBe('outgoing')
    expect(result.parsedData.entries).toHaveLength(1)
    expect(result.parsedData.entries[0]).toMatchObject({
      type: 'expense',
      accountId: 'bank',
      amount: 1000,
      utr: '633879140344',
      date: '2026-12-04',
    })
    expect(result.parsedData.entries[0].notes).toContain('Shree Sai Petroleum')
  })

  it('converts repeat payee using zero-token cached historical expenses ledger even before explicit rule exists', () => {
    const historyMap = buildHistoricalPayeeMap([
      {
        note: 'Paid to Shree Sai Petroleum - UTR 111222333',
        category: 'Fuel / Transport',
        amount: 500,
      },
    ])

    const result = reconcileVisionClassification({
      parsedData: {
        docType: 'receive_payment',
        payerName: 'Shree Sai Petroleum',
        amount: 1000,
        paymentMode: 'online',
        utr: '633879140344',
      },
      clientNames: ['Shree Sai Caterers'],
      activeMemories: [],
      expenseCategories: dynamicCategories,
      historicalPayeeMap: historyMap,
      isMerchantName: mockIsMerchantName,
      istToday: '2026-12-04',
    })

    expect(result.reconciledBy).toBe('ledger_history')
    expect(result.parsedData.docType).toBe('accounts_cash')
    expect(result.parsedData.entries[0].category).toBe('Fuel / Transport')
  })

  it('respects ordered visual direction cues (visualActionText / fromParty / toParty) when merchant pays external payee', () => {
    const result = reconcileVisionClassification({
      parsedData: {
        visualActionText: 'Paid to Metro Auto Garage',
        fromParty: 'Annapurna Foods',
        toParty: 'Metro Auto Garage',
        transactionDirection: 'outgoing',
        suggestedCategory: 'Maintenance',
        docType: 'receive_payment',
        payerName: 'Metro Auto Garage',
        amount: 750,
        paymentMode: 'online',
      },
      clientNames: ['Royal Hotel'],
      activeMemories: [],
      expenseCategories: dynamicCategories,
      historicalPayeeMap: new Map(),
      isMerchantName: mockIsMerchantName,
      istToday: '2026-12-04',
    })

    expect(result.reconciledBy).toBe('visual_direction')
    expect(result.parsedData.docType).toBe('accounts_cash')
    expect(result.parsedData.entries[0].category).toBe('Maintenance')
  })

  it('does NOT misclassify a legitimate known customer even if note shares partial tokens', () => {
    const historyMap = buildHistoricalPayeeMap([
      { note: 'Paid to Shree Sai Petroleum', category: 'Fuel / Transport', amount: 500 },
    ])

    const result = reconcileVisionClassification({
      parsedData: {
        docType: 'receive_payment',
        payerName: 'Shree Sai Caterers',
        amount: 2500,
        paymentMode: 'online',
        utr: '999888777666',
      },
      clientNames: ['Shree Sai Caterers [9999999999]'],
      activeMemories: [{ id: '1', rule: 'Petroleum is expense', active: true }],
      expenseCategories: dynamicCategories,
      historicalPayeeMap: historyMap,
      isMerchantName: mockIsMerchantName,
      istToday: '2026-12-04',
    })

    expect(result.reconciledBy).toBeNull()
    expect(result.parsedData.docType).toBe('receive_payment')
  })

  it('routes outgoing payment matching active staff member to staff_advance', () => {
    const result = reconcileVisionClassification({
      parsedData: {
        visualActionText: 'Paid to Nilesh',
        fromParty: 'Annapurna Foods',
        toParty: 'Nilesh',
        transactionDirection: 'outgoing',
        docType: 'receive_payment',
        payerName: 'Nilesh',
        amount: 1500,
        paymentMode: 'cash',
        sourceAccountId: 'hiteshbhai',
      },
      clientNames: [],
      staffDirectory: [{ id: 'nilesh', name: 'Nilesh', mobile: '7990943652' }],
      activeMemories: [],
      expenseCategories: dynamicCategories,
      historicalPayeeMap: new Map(),
      isMerchantName: mockIsMerchantName,
      istToday: '2026-12-04',
    })

    expect(result.reconciledBy).toBe('staff_directory')
    expect(result.parsedData.docType).toBe('staff_advance')
    expect(result.parsedData.staffName).toBe('Nilesh')
    expect(result.parsedData.sourceAccountId).toBe('hiteshbhai')
    expect(result.parsedData.mobile).toBe('7990943652')
  })
})
