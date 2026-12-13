/**
 * Zero-Token Post-OCR Vision Reconciliation & Continuous-Learning Resolver
 *
 * Pure deterministic helpers (zero hardcoded vendor or keyword lists) that reconcile
 * Vision OCR output against:
 *   1. Visual transaction direction (fromParty vs toParty & visualActionText)
 *   2. Known Active Clients & Staff Directory
 *   3. Learned continuous-learning rules stored in Firestore `aiMemories`
 *   4. Cached historical payee -> category mappings from Firestore `expenses`
 *   5. Dynamic expense categories configured in Firestore `config/expenseCategories`
 */

function normalizeEntityToken(value = '') {
  return String(value || '')
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function escapeRegExp(str = '') {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function containsWholePhrase(haystackNorm = '', needleNorm = '') {
  if (!haystackNorm || !needleNorm || needleNorm.length < 3) return false
  if (haystackNorm === needleNorm) return true
  const rx = new RegExp(`(?:^|\\s)${escapeRegExp(needleNorm)}(?:$|\\s)`, 'i')
  return rx.test(haystackNorm)
}

function cleanClientDisplayString(rawClient = '') {
  return String(rawClient || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function matchesKnownCustomer(candidateName = '', clientEntries = []) {
  const candNorm = normalizeEntityToken(candidateName)
  if (!candNorm || candNorm.length < 3 || !Array.isArray(clientEntries)) return false
  for (const raw of clientEntries) {
    if (raw && typeof raw === 'object') {
      const tupleNames = [raw.n, raw.d, raw.name, raw.displayName, raw.formatted]
      for (const tn of tupleNames) {
        if (!tn) continue
        const cleanStr = cleanClientDisplayString(tn)
        const basePart = normalizeEntityToken(String(tn).split('[')[0].split('(')[0])
        if (
          normalizeEntityToken(cleanStr) === candNorm ||
          (basePart && basePart === candNorm)
        ) {
          return true
        }
      }
      continue
    }
    const cleaned = cleanClientDisplayString(raw)
    const fullNorm = normalizeEntityToken(raw)
    const strippedNorm = normalizeEntityToken(cleaned.replace(/\([^)]*\)/g, ''))
    const rawExactNorm = normalizeEntityToken(String(raw || '').split('[')[0].split('(')[0])
    if (
      (fullNorm && fullNorm === candNorm) ||
      (strippedNorm && strippedNorm === candNorm) ||
      (rawExactNorm && rawExactNorm === candNorm)
    ) {
      return true
    }
  }
  return false
}

function matchStaffMember(candidateName = '', staffDirectory = []) {
  const candNorm = normalizeEntityToken(candidateName)
  if (!candNorm || candNorm.length < 3 || !Array.isArray(staffDirectory)) return null
  for (const st of staffDirectory) {
    const stName = normalizeEntityToken(st?.name || st?.id || '')
    if (!stName || stName.length < 3) continue
    if (candNorm === stName || containsWholePhrase(candNorm, stName)) {
      return st
    }
  }
  return null
}

function extractPayeeFromExpenseNote(note = '') {
  let text = String(note || '').trim()
  if (!text) return ''
  // Cut trailing metadata separators like UTR / ref / parenthetical suffixes
  text = text.split(/\s*(?:\||•|\bUTR\b|\bRef\b|\bTxn\b|\bUPI\s+ID\b)/i)[0].trim()
  text = text.replace(/\s+[-–—]\s+.*$/, '').trim()
  // Strip common transactional prefixes dynamically
  text = text.replace(/^(?:paid\s+to|payment\s+(?:made\s+)?to|sent\s+to|to)\s+/i, '').trim()
  return text
}

function buildHistoricalPayeeMap(expenseDocs = []) {
  const map = new Map()
  if (!Array.isArray(expenseDocs)) return map
  for (const doc of expenseDocs) {
    if (!doc || typeof doc !== 'object') continue
    const rawPayee =
      String(doc.payeeName || '').trim() ||
      extractPayeeFromExpenseNote(doc.note || doc.narration || '')
    const norm = normalizeEntityToken(rawPayee)
    if (!norm || norm.length < 4) continue
    const category = String(doc.category || '').trim() || 'Miscellaneous'
    const prev = map.get(norm)
    if (!prev || (prev.category === 'Miscellaneous' && category !== 'Miscellaneous')) {
      map.set(norm, {
        payee: rawPayee,
        category,
        count: (prev?.count || 0) + 1,
      })
    } else {
      prev.count += 1
    }
  }
  return map
}

function matchCategoryFromList(text = '', expenseCategories = []) {
  const normText = normalizeEntityToken(text)
  if (!normText || !Array.isArray(expenseCategories) || expenseCategories.length === 0) return ''

  // Prefer exact normalized match first
  for (const cat of expenseCategories) {
    const catNorm = normalizeEntityToken(cat)
    if (catNorm && normText === catNorm) return String(cat).trim()
  }

  // Next, phrase/token containment using user's configured categories
  let best = ''
  let bestScore = 0
  for (const cat of expenseCategories) {
    const catStr = String(cat || '').trim()
    const catNorm = normalizeEntityToken(catStr)
    if (!catNorm) continue
    if (containsWholePhrase(normText, catNorm)) {
      return catStr
    }
    const tokens = catNorm.split(' ').filter((t) => t.length >= 4)
    let hits = 0
    for (const t of tokens) {
      if (containsWholePhrase(normText, t)) hits += 1
    }
    if (hits > bestScore) {
      bestScore = hits
      best = catStr
    }
  }
  return bestScore > 0 ? best : ''
}

function parseExpenseClassificationRuleText(ruleText = '') {
  const clean = String(ruleText || '').trim()
  if (!clean) return null

  const patterns = [
    /^(.+?)\s+is\s+(?:an?\s+|always\s+(?:an?\s+)?)?(?:[\w&\s]{1,30}\s+)?expense(?:\s+only|\s+entry|\s+card)?\.?$/i,
    /^(?:mark|treat|classify|record|log)\s+(.+?)\s+as\s+(?:an?\s+)?(?:[\w&\s]{1,30}\s+)?expense\b/i,
    /^always\s+(?:mark|treat|classify|record|log)\s+(.+?)\s+as\s+(?:an?\s+)?expense\b/i,
  ]

  for (const rx of patterns) {
    const m = clean.match(rx)
    if (m && m[1]) {
      const cleanedSubject = m[1]
        .replace(/^(?:all|any|payments?\s+to|paid\s+to|receipts?\s+(?:for|from|of))\s+/i, '')
        .replace(/\s+(?:payments?|receipts?|bills?|vendors?)$/i, '')
        .trim()
      const subjectNorm = normalizeEntityToken(cleanedSubject)
      if (subjectNorm.length >= 3) {
        return subjectNorm
      }
    }
  }
  return null
}

function matchExpenseMemoryRule(candidateText = '', activeMemories = [], expenseCategories = []) {
  const candNorm = normalizeEntityToken(candidateText)
  if (!candNorm || !Array.isArray(activeMemories)) return null

  for (const m of activeMemories) {
    if (!m || m.active === false) continue
    const struct = m.structured || {}

    // 1. Structured continuous-learning rule (e.g. from 1-tap UI "Mark as Expense + Remember")
    const structPayee = struct.payeeName || struct.expenseTerm || ''
    if (
      structPayee &&
      (struct.type === 'expense_payee_rule' || struct.actionType === 'expense')
    ) {
      const payeeNorm = normalizeEntityToken(structPayee)
      if (payeeNorm && (candNorm === payeeNorm || containsWholePhrase(candNorm, payeeNorm))) {
        const catFromRule =
          (struct.expenseCategory && String(struct.expenseCategory).trim()) ||
          matchCategoryFromList(m.rule || '', expenseCategories) ||
          'Miscellaneous'
        return {
          rule: m.rule || '',
          matchedTerm: structPayee,
          category: catFromRule,
        }
      }
    }

    // 2. Natural-language continuous-learning rule (e.g. "<Term> is expense")
    if (m.rule) {
      const ruleSubject = parseExpenseClassificationRuleText(m.rule)
      if (ruleSubject && (candNorm === ruleSubject || containsWholePhrase(candNorm, ruleSubject))) {
        const matchedCat =
          matchCategoryFromList(m.rule, expenseCategories) || 'Miscellaneous'
        return {
          rule: m.rule,
          matchedTerm: ruleSubject,
          category: matchedCat,
        }
      }
    }
  }
  return null
}

function lookupHistoricalPayee(candidateName = '', historicalPayeeMap = null) {
  if (!candidateName || !historicalPayeeMap || typeof historicalPayeeMap.get !== 'function') {
    return null
  }
  const candNorm = normalizeEntityToken(candidateName)
  if (!candNorm) return null
  if (historicalPayeeMap.has(candNorm)) {
    return historicalPayeeMap.get(candNorm)
  }
  return null
}

function reconcileVisionClassification({
  parsedData = {},
  clientNames = [],
  staffDirectory = [],
  activeMemories = [],
  expenseCategories = [],
  historicalPayeeMap = null,
  isMerchantName = () => false,
  istToday = '',
  mode = 'auto',
}) {
  if (!parsedData || typeof parsedData !== 'object') {
    return { parsedData, reconciledBy: null }
  }

  // Skip structural overrides when explicit retail_sales / compound_action / vendor_bill / create_client
  const docType = parsedData.docType || ''
  if (
    ['retail_sales', 'compound_action', 'vendor_bill', 'create_client'].includes(docType) ||
    mode === 'retail_sales' ||
    mode === 'create_client'
  ) {
    return { parsedData, reconciledBy: null }
  }

  const fromParty = String(
    parsedData.fromParty || parsedData.senderName || parsedData.fromName || '',
  ).trim()
  const toParty = String(
    parsedData.toParty || parsedData.payeeName || parsedData.receiverName || parsedData.toName || '',
  ).trim()
  const rawPayer = String(
    parsedData.payerName || parsedData.payment?.payerName || '',
  ).trim()

  const candidateCounterparty =
    (toParty && !isMerchantName(toParty) && toParty) ||
    (rawPayer && !isMerchantName(rawPayer) && rawPayer) ||
    (fromParty && !isMerchantName(fromParty) && fromParty) ||
    ''

  const visualText = String(parsedData.visualActionText || '').trim()
  const visualSaysOutgoing =
    /\b(paid\s+to|sent\s+to|payment\s+(?:made\s+)?to|transferred\s+to|debited\s+(?:for|to)|you\s+paid|money\s+sent)\b/i.test(
      visualText,
    )
  const merchantIsSender =
    isMerchantName(fromParty || rawPayer) && Boolean(toParty) && !isMerchantName(toParty)

  const explicitOutgoing =
    parsedData.transactionDirection === 'outgoing' ||
    parsedData.direction === 'outgoing' ||
    parsedData.isOutgoing === true ||
    merchantIsSender ||
    visualSaysOutgoing

  const isKnownCustomer = matchesKnownCustomer(candidateCounterparty, clientNames)
  const matchedStaff = matchStaffMember(candidateCounterparty, staffDirectory)
  const memorySearchText = [candidateCounterparty, toParty, rawPayer, visualText, parsedData.notes]
    .filter(Boolean)
    .join(' ')
  const matchedMemory = matchExpenseMemoryRule(memorySearchText, activeMemories, expenseCategories)
  const matchedHistory = lookupHistoricalPayee(candidateCounterparty, historicalPayeeMap)

  const resolveExpenseCategory = (rawCat = '') => {
    const cleanRaw = String(rawCat || '').trim()
    if (matchedMemory?.category && matchedMemory.category !== 'Miscellaneous') {
      return matchedMemory.category
    }
    const matchedFromRaw = cleanRaw ? matchCategoryFromList(cleanRaw, expenseCategories) : ''
    if (matchedFromRaw) return matchedFromRaw
    if (cleanRaw && cleanRaw.toLowerCase() !== 'miscellaneous') return cleanRaw
    const matchedFromSuggested = parsedData.suggestedCategory
      ? matchCategoryFromList(parsedData.suggestedCategory, expenseCategories)
      : ''
    if (matchedFromSuggested) return matchedFromSuggested
    if (matchedHistory?.category && matchedHistory.category !== 'Miscellaneous') {
      return matchedHistory.category
    }
    const matchedFromPayee = matchCategoryFromList(
      [candidateCounterparty, parsedData.notes, visualText].filter(Boolean).join(' '),
      expenseCategories,
    )
    if (matchedFromPayee) return matchedFromPayee
    return cleanRaw || matchedHistory?.category || matchedMemory?.category || 'Miscellaneous'
  }

  // Case A: Already accounts_cash -> enrich expense category from history/memory/config if weak
  if (docType === 'accounts_cash' || docType === 'record_expense') {
    if (Array.isArray(parsedData.entries) && parsedData.entries.length > 0) {
      const updatedEntries = parsedData.entries.map((entry) => {
        if (!entry || entry.type !== 'expense') return entry
        return {
          ...entry,
          category: resolveExpenseCategory(entry.category),
        }
      })
      return {
        parsedData: { ...parsedData, entries: updatedEntries },
        reconciledBy: null,
      }
    }
    return {
      parsedData: {
        ...parsedData,
        category: resolveExpenseCategory(parsedData.category),
      },
      reconciledBy: null,
    }
  }

  // Case B: Ambiguous or misclassified receive_payment -> reconcile using zero-token signals
  const looksLikePaymentCard =
    docType === 'receive_payment' ||
    (!docType && Number(parsedData.amount || parsedData.payment?.amount) > 0)

  if (looksLikePaymentCard && !isKnownCustomer) {
    if (matchedStaff && explicitOutgoing && !matchedMemory && mode !== 'receive_payment') {
      return {
        parsedData: {
          ...parsedData,
          docType: 'staff_advance',
          transactionDirection: 'outgoing',
          staffName: matchedStaff.name || matchedStaff.id || candidateCounterparty,
          payeeName: matchedStaff.name || candidateCounterparty,
          mobile: parsedData.mobile || matchedStaff.mobile || '',
          sourceAccountId: parsedData.sourceAccountId || (parsedData.paymentMode === 'cash' ? 'counter' : 'bank'),
        },
        reconciledBy: 'staff_directory',
      }
    }

    if (
      (explicitOutgoing || matchedMemory || matchedHistory) &&
      mode !== 'receive_payment'
    ) {
      const amount = Number(parsedData.amount || parsedData.payment?.amount) || 0
      const resolvedCat = resolveExpenseCategory(parsedData.category)
      const acctId =
        parsedData.accountId || (parsedData.paymentMode === 'cash' ? 'counter' : 'bank')
      const baseNote = String(parsedData.notes || parsedData.payment?.notes || '').trim()
      const payeeLabel = candidateCounterparty || toParty || rawPayer
      const finalNotes = payeeLabel
        ? (baseNote && baseNote.toLowerCase().includes(payeeLabel.toLowerCase())
            ? baseNote
            : `Paid to ${payeeLabel}${baseNote ? ` (${baseNote})` : ''}`)
        : baseNote

      const reconciledBy = matchedMemory
        ? 'ai_memory'
        : matchedHistory
          ? 'ledger_history'
          : 'visual_direction'

      return {
        parsedData: {
          ...parsedData,
          docType: 'accounts_cash',
          transactionDirection: 'outgoing',
          payeeName: payeeLabel,
          category: resolvedCat,
          accountId: acctId,
          notes: finalNotes,
          reconciledBy,
          entries: [
            {
              type: 'expense',
              accountId: acctId,
              category: resolvedCat,
              amount,
              utr: parsedData.utr || parsedData.payment?.utr || '',
              date: parsedData.date || parsedData.payment?.date || istToday,
              notes: finalNotes,
            },
          ],
        },
        reconciledBy,
      }
    }
  }

  return { parsedData, reconciledBy: null }
}

module.exports = {
  normalizeEntityToken,
  extractPayeeFromExpenseNote,
  buildHistoricalPayeeMap,
  matchCategoryFromList,
  parseExpenseClassificationRuleText,
  matchExpenseMemoryRule,
  reconcileVisionClassification,
}
