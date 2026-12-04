import { ensureEnglishText } from './textUtils'

/**
 * Extracts clean word tokens from a name or phrase, splitting camelCase/PascalCase
 * and filtering out common honorifics and generic business descriptors.
 *
 * @param {string} str
 * @returns {string[]}
 */
export function extractNameTokens(str) {
  return (str || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b([a-z]{3,})(?:bhai|ben|kumar|sinh|singh|seth|sheth|babu|ji|lal|chand)\b/g, '$1')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['bhai', 'ben', 'kumar', 'store', 'kirana', 'general', 'shree', 'om'].includes(w))
}

/**
 * Computes candidate token coverage against a target token set.
 * Returns the proportion of candidate name tokens matched in the target (0.0 to 1.0).
 *
 * @param {string[]} targetTokens
 * @param {string[]} candidateTokens
 * @returns {number}
 */
export function computeCandidateCoverage(targetTokens = [], candidateTokens = []) {
  if (!candidateTokens || candidateTokens.length === 0) return 0
  if (!targetTokens || targetTokens.length === 0) return 0

  let matched = 0
  for (const ct of candidateTokens) {
    const ctPhon = getPhoneticKey(ct)
    if (targetTokens.includes(ct)) {
      matched += 1.0
    } else if (targetTokens.some((tt) => {
      const ttPhon = getPhoneticKey(tt)
      return ct === tt || (ctPhon && ttPhon && ctPhon === ttPhon)
    })) {
      matched += 0.95
    } else if (targetTokens.some((tt) => tt.includes(ct) || ct.includes(tt))) {
      matched += 0.7
    }
  }
  return matched / candidateTokens.length
}

const BUSINESS_DESCRIPTOR_WORDS = [
  'provision', 'provisions', 'store', 'stores', 'kirana', 'general',
  'super', 'market', 'supermarket', 'mart', 'agency', 'agencies',
  'enterprise', 'enterprises', 'trader', 'traders', 'trading',
  'hotel', 'restaurant', 'dhaba', 'cafe', 'parlor', 'parlour',
  'center', 'centre', 'dairy', 'farm', 'tea', 'stall', 'ice', 'cream',
  'cold', 'drink', 'drinks', 'beverage', 'beverages', 'foods', 'food',
  'bakery', 'sweets', 'farsan', 'point', 'corner',
  'caterer', 'caterers', 'catering', 'decorators', 'decorator', 'mandap', 'party', 'plot',
  'bhai', 'ben', 'kumar', 'sinh', 'singh', 'seth', 'sheth', 'babu', 'ji',
  'shree', 'shri', 'sri', 'om',
]

function extractCoreTokens(str) {
  const tokens = extractNameTokens(str)
  const core = tokens.filter((w) => !BUSINESS_DESCRIPTOR_WORDS.includes(w))
  return core.length > 0 ? core : tokens
}

/**
 * Normalizes an Indian personal or business name to its core phonetic signature.
 * Strips honorifics, common business descriptors, vowel variations (ee/i, oo/u),
 * consonant variations (w/v, ph/f, sh/s), and collapses repeated letters.
 *
 * @param {string} raw - Name or phrase to normalize
 * @returns {string} Phonetic key in uppercase
 */
export function getPhoneticKey(raw) {
  if (!raw || typeof raw !== 'string') return ''

  // 1. Transliterate if Gujarati or Devanagari, and split camelCase/PascalCase (e.g. AlpeshbhaiParmar -> Alpeshbhai Parmar)
  let str = ensureEnglishText(raw)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .trim()

  // 2. Remove punctuation and non-alphanumeric (keep spaces)
  str = str.replace(/[^a-z0-9\s]/g, ' ')

  // 3. Remove common business suffixes, prefixes, and honorific words (as separate words)
  const words = str.split(/\s+/).filter(Boolean)
  const filteredWords = words.filter((w) => !BUSINESS_DESCRIPTOR_WORDS.includes(w))
  str = (filteredWords.length > 0 ? filteredWords : words).join(' ')

  // 4. Remove Indian honorific suffixes attached to words (e.g., "sandipbhai" -> "sandip")
  str = str.replace(/\b([a-z]{3,})(?:bhai|ben|kumar|sinh|singh|seth|sheth|babu|ji|lal|chand)\b/g, '$1')

  // 5. Phonetic transformations:
  // Vowels and digraphs
  str = str.replace(/ee|ea/g, 'i')
  str = str.replace(/oo|ou/g, 'u')
  str = str.replace(/ai|ay|ey/g, 'e')
  str = str.replace(/au|aw/g, 'o')
  str = str.replace(/y\b/g, 'i') // e.g. Rony -> Roni

  // Indian aspirated consonants / digraphs:
  // Gujarati/Hindi mahaprana letters (ધ, થ, ભ, ખ, ઘ, ઝ, છ) commonly transliterated with 'h'
  str = str.replace(/dh/g, 'd')
  str = str.replace(/th/g, 't')
  str = str.replace(/bh/g, 'b')
  str = str.replace(/kh/g, 'k')
  str = str.replace(/gh/g, 'g')
  str = str.replace(/jh/g, 'j')
  str = str.replace(/chh/g, 'c')
  str = str.replace(/ch/g, 'c')

  // Consonants
  str = str.replace(/ph/g, 'f')
  str = str.replace(/w/g, 'v')
  str = str.replace(/sh/g, 's')
  str = str.replace(/z/g, 'j')
  str = str.replace(/ck|c/g, 'k')

  // 6. Collapse duplicate letters: "dd" -> "d", "pp" -> "p", "tt" -> "t"
  str = str.replace(/([a-z])\1+/g, '$1')

  // 7. Strip remaining whitespace for a tight comparison key
  return str.replace(/\s+/g, '').toUpperCase()
}

/**
 * Computes Levenshtein distance between two strings.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function levenshteinDistance(a, b) {
  if (a === b) return 0
  if (!a) return b ? b.length : 0
  if (!b) return a.length

  const m = a.length
  const n = b.length
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))

  for (let i = 0; i <= m; i++) dp[i][0] = i
  for (let j = 0; j <= n; j++) dp[0][j] = j

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,       // deletion
        dp[i][j - 1] + 1,       // insertion
        dp[i - 1][j - 1] + cost // substitution
      )
    }
  }

  return dp[m][n]
}

/**
 * Computes similarity ratio (0 to 1) between two strings using Levenshtein distance.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} 1 = identical, 0 = completely different
 */
export function similarityRatio(a, b) {
  if (!a && !b) return 1
  if (!a || !b) return 0
  const dist = levenshteinDistance(a, b)
  const maxLen = Math.max(a.length, b.length)
  if (maxLen === 0) return 1
  return (maxLen - dist) / maxLen
}

/**
 * Finds a matching client from an array of clients using multi-stage matching:
 * 1. Exact Name match (case-insensitive)
 * 2. Mobile match (if 10-digit mobile provided)
 * 3. Phonetic Key match (e.g. Sandeep === Sandip, Sandipbhai === Sandeep, Pradeep === Pradip)
 * 4. Business Substring match (e.g. "Jay Ambe" in "Jay Ambe Provision Store")
 * 5. Fuzzy match (Levenshtein distance <= 2, similarity >= 0.82)
 *
 * @param {string} rawName - The name to search for
 * @param {Array} clients - Array of customer documents
 * @param {Object} options - { mobile, threshold }
 * @returns {Object|null} { matched: true, client, matchType, confidence, canonicalName }
 */
export function findMatchingClient(rawName, clients = [], options = {}) {
  if (!rawName && !options.mobile) return null
  if (!Array.isArray(clients) || clients.length === 0) return null

  const targetName = String(rawName || '').trim()
  const targetLower = targetName.toLowerCase()
  const targetMobile = options.mobile ? String(options.mobile).replace(/\D/g, '').slice(-10) : ''

  // Tier 1: Mobile Match (Highest fidelity if provided — checks primary, phone, and alternateMobile)
  if (targetMobile && targetMobile.length === 10) {
    const mobileMatch = clients.find((c) => {
      const candidates = [c.mobile, c.phone, c.alternateMobile]
        .filter(Boolean)
        .map((m) => String(m).replace(/\D/g, '').slice(-10))
      return candidates.some((cMob) => cMob.length === 10 && cMob === targetMobile)
    })
    if (mobileMatch) {
      return {
        matched: true,
        client: mobileMatch,
        matchType: 'mobile',
        confidence: 1.0,
        canonicalName: mobileMatch.name,
      }
    }
  }

  if (!targetName) return null

  // Special Isolation: Generic walk-in / retail customers should NEVER be phonetically
  // or fuzzily matched to named business clients or individuals (e.g. Dr. Rahul Vasava).
  const isGenericRetail =
    targetLower === 'retail' ||
    targetLower === 'counter' ||
    targetLower === 'walk-in' ||
    targetLower === 'walkin' ||
    targetLower === 'unknown' ||
    /^customer\s*\d*$/i.test(targetName)

  if (isGenericRetail) {
    const retailClient = clients.find(
      (c) => c?.name && c.name.toLowerCase().trim() === 'retail'
    )
    if (retailClient) {
      return {
        matched: true,
        client: retailClient,
        matchType: 'exact',
        confidence: 1.0,
        canonicalName: 'Retail',
      }
    }
    return null
  }

  // Tier 2: Exact Name Match (Prioritize official name / displayName / alias before contactPerson)
  const exactNameOrAliasMatch = clients.find((c) => {
    const cName = c?.name ? c.name.toLowerCase().trim() : ''
    const cDisplay = c?.displayName ? c.displayName.toLowerCase().trim() : ''
    const cBase = c?.displayName
      ? c.displayName.replace(/\s*\([^)]*\)/g, '').toLowerCase().trim()
      : ''
    const cParen = c?.displayName
      ? (c.displayName.match(/\(([^)]+)\)/)?.[1] || '').toLowerCase().trim()
      : ''
    return (
      (cDisplay && cDisplay === targetLower) ||
      (cBase && cBase === targetLower) ||
      (cParen && cParen === targetLower) ||
      (cName && cName === targetLower)
    )
  })
  const exactMatch =
    exactNameOrAliasMatch ||
    clients.find((c) => {
      const cContact = c?.contactPerson ? c.contactPerson.toLowerCase().trim() : ''
      return Boolean(cContact && cContact === targetLower)
    })
  if (exactMatch) {
    return {
      matched: true,
      client: exactMatch,
      matchType: 'exact',
      confidence: 1.0,
      canonicalName: exactMatch.displayName || exactMatch.name,
    }
  }

  const isCompatiblePartialMatch = (tName, candidate) => {
    const tTokens = extractCoreTokens(tName)
    if (tTokens.length < 2) return true
    const cTokens = extractCoreTokens(
      `${candidate?.displayName || ''} ${candidate?.name || ''} ${candidate?.contactPerson || ''}`
    )
    if (cTokens.length === 0) return false
    const candCov = computeCandidateCoverage(tTokens, cTokens)
    if (candCov >= 0.75) return true
    const targetCov = computeCandidateCoverage(cTokens, tTokens)
    return tTokens.length >= 2 && targetCov >= 0.99
  }

  // Tier 3: Phonetic Key Match (Sandeep <-> Sandip, Pradeep <-> Pradip, Nilesh <-> Neelesh, plus contactPerson & parenthetical aliases)
  const targetPhonetic = getPhoneticKey(targetName)
  if (targetPhonetic && targetPhonetic.length >= 3) {
    const getClientPhoneticKeys = (c) => {
      const cBase = c?.displayName ? c.displayName.replace(/\s*\([^)]*\)/g, '').trim() : ''
      const cParen = c?.displayName ? (c.displayName.match(/\(([^)]+)\)/)?.[1] || '').trim() : ''
      const nameParen = c?.name ? (c.name.match(/\(([^)]+)\)/)?.[1] || '').trim() : ''
      return [c?.name, c?.displayName, c?.contactPerson, cBase, cParen, nameParen]
        .filter(Boolean)
        .map((val) => getPhoneticKey(val))
        .filter(Boolean)
    }
    let phoneticMatch = clients.find((c) => getClientPhoneticKeys(c).includes(targetPhonetic))
    if (!phoneticMatch && targetPhonetic.length >= 4) {
      const candidates = clients.filter(
        (c) =>
          isCompatiblePartialMatch(targetName, c) &&
          getClientPhoneticKeys(c).some(
            (k) => k.includes(targetPhonetic) || (k.length >= 4 && targetPhonetic.includes(k))
          )
      )
      if (candidates.length > 0) {
        // Rank candidates by candidate name coverage in target, then key specificity
        const targetTokens = extractNameTokens(targetName)
        candidates.sort((a, b) => {
          const tokensA = extractNameTokens(`${a.displayName || a.name || ''} ${a.contactPerson || ''}`)
          const tokensB = extractNameTokens(`${b.displayName || b.name || ''} ${b.contactPerson || ''}`)
          const covA = computeCandidateCoverage(targetTokens, tokensA)
          const covB = computeCandidateCoverage(targetTokens, tokensB)
          if (covB !== covA) return covB - covA
          const keyA = getPhoneticKey(a.displayName || a.name || '')
          const keyB = getPhoneticKey(b.displayName || b.name || '')
          return keyB.length - keyA.length
        })
        phoneticMatch = candidates[0]
      }
    }
    if (phoneticMatch) {
      return {
        matched: true,
        client: phoneticMatch,
        matchType: 'phonetic',
        confidence: 0.95,
        canonicalName: phoneticMatch.displayName || phoneticMatch.name,
      }
    }
  }

  // Tier 4: Business Word / Core Substring Match
  // E.g. Query "Jay Ambe" matches "Jay Ambe Provision Store" or vice-versa
  const cleanTarget = targetLower.replace(/[^a-z0-9]/g, '')
  if (cleanTarget.length >= 4) {
    const substringCandidates = clients.filter((c) => {
      if (!isCompatiblePartialMatch(targetName, c)) return false
      const cBase = c?.displayName ? c.displayName.replace(/\s*\([^)]*\)/g, '').trim() : ''
      const cParen = c?.displayName ? (c.displayName.match(/\(([^)]+)\)/)?.[1] || '').trim() : ''
      const cleanValues = [c?.name, c?.displayName, c?.contactPerson, cBase, cParen]
        .filter(Boolean)
        .map((v) => v.toLowerCase().replace(/[^a-z0-9]/g, ''))
        .filter((v) => v.length >= 4)
      return cleanValues.some((cv) => cleanTarget.includes(cv) || cv.includes(cleanTarget))
    })
    if (substringCandidates.length > 0) {
      const targetTokens = extractNameTokens(targetName)
      substringCandidates.sort((a, b) => {
        const tokensA = extractNameTokens(a.displayName || a.name || '')
        const tokensB = extractNameTokens(b.displayName || b.name || '')
        const covA = computeCandidateCoverage(targetTokens, tokensA)
        const covB = computeCandidateCoverage(targetTokens, tokensB)
        if (covB !== covA) return covB - covA
        const keyA = getPhoneticKey(a.displayName || a.name || '')
        const keyB = getPhoneticKey(b.displayName || b.name || '')
        return keyB.length - keyA.length
      })
      const substringMatch = substringCandidates[0]
      return {
        matched: true,
        client: substringMatch,
        matchType: 'substring',
        confidence: 0.90,
        canonicalName: substringMatch.displayName || substringMatch.name,
      }
    }
  }

  // Tier 5: Fuzzy Similarity Match (Typos like "Sundip" or "Sandep")
  let bestMatch = null
  let bestScore = 0
  const threshold = options.threshold || 0.82

  for (const c of clients) {
    if (!c?.name && !c?.displayName) continue
    const cLower = (c.name || '').toLowerCase().trim()
    const dLower = (c.displayName || '').toLowerCase().trim()
    const cBase = c?.displayName ? c.displayName.replace(/\s*\([^)]*\)/g, '').toLowerCase().trim() : ''
    const score = Math.max(
      cLower ? similarityRatio(targetLower, cLower) : 0,
      dLower ? similarityRatio(targetLower, dLower) : 0,
      cBase ? similarityRatio(targetLower, cBase) : 0
    )
    if (score >= threshold && score > bestScore) {
      bestScore = score
      bestMatch = c
    }
  }

  if (bestMatch) {
    return {
      matched: true,
      client: bestMatch,
      matchType: 'fuzzy',
      confidence: bestScore,
      canonicalName: bestMatch.displayName || bestMatch.name,
    }
  }

  return null
}

/**
 * Finds the single best matching client from existing clients.
 * ALWAYS returns an existing client if the clients list is non-empty.
 * Never returns null when clients are available, ensuring payment receipts
 * are attributed strictly to an existing client without creating new ones.
 *
 * @param {string} rawName - Payer name, merchant text, or receipt note
 * @param {Array} clients - Array of existing customer documents
 * @param {Object} options - { mobile, upi, threshold }
 * @returns {Object|null} The best matched existing client object
 */
export function findBestExistingClientMatch(rawName, clients = [], options = {}) {
  if (!Array.isArray(clients) || clients.length === 0) return null

  const targetStr = String(rawName || '').trim()
  const targetMobile = options?.mobile ? String(options.mobile).replace(/\D/g, '').slice(-10) : ''

  // If no name and no mobile number was provided, there is no entity to match
  if (!targetStr && !targetMobile) {
    return null
  }

  if (clients.length === 1 && (targetStr || targetMobile)) return clients[0]

  // 1. First attempt standard multi-tier matching (exact, mobile, phonetic, substring, fuzzy)
  const standardMatch = findMatchingClient(rawName, clients, options)
  if (standardMatch?.client) {
    return standardMatch.client
  }

  // 2. Extract potential 10-digit mobile from rawName string if mobile option was not provided
  if (!options.mobile && targetStr) {
    const digitsOnly = targetStr.replace(/\D/g, '')
    if (digitsOnly.length >= 10) {
      const last10 = digitsOnly.slice(-10)
      const foundByPhone = clients.find((c) => {
        const cMob = String(c.mobile || c.phone || '').replace(/\D/g, '').slice(-10)
        return cMob === last10
      })
      if (foundByPhone) return foundByPhone
    }
  }

  const targetLower = targetStr.toLowerCase()
  const targetPhonetic = getPhoneticKey(targetStr)

  const targetTokens = extractNameTokens(targetStr)

  let bestClient = null
  let bestScore = -1

  for (const client of clients) {
    if (!client) continue
    const cName = String(client.displayName || client.name || '').trim()
    if (!cName) continue

    const cLower = cName.toLowerCase()
    const cPhonetic = getPhoneticKey(cName)
    const cTokens = extractNameTokens(cName)

    let score = 0

    // Direct similarity
    const sim = similarityRatio(targetLower, cLower)
    score += sim * 0.4

    // Phonetic similarity
    if (targetPhonetic && cPhonetic) {
      const phonSim = similarityRatio(targetPhonetic, cPhonetic)
      score += phonSim * 0.35
    }

    // Token overlap: candidate precision coverage & token overlap
    if (targetTokens.length > 0 && cTokens.length > 0) {
      let matchedCount = 0
      for (const ct of cTokens) {
        const ctPhon = getPhoneticKey(ct)
        if (targetTokens.includes(ct)) {
          matchedCount += 1.0
        } else if (targetTokens.some((tt) => {
          const ttPhon = getPhoneticKey(tt)
          return ct === tt || (ctPhon && ttPhon && ctPhon === ttPhon)
        })) {
          matchedCount += 0.95
        } else if (targetTokens.some((tt) => tt.includes(ct) || ct.includes(tt))) {
          matchedCount += 0.7
        }
      }
      const candidateCoverage = matchedCount / cTokens.length
      const diceScore = (2 * matchedCount) / (targetTokens.length + cTokens.length)
      score += (diceScore * 0.20) + (candidateCoverage * 0.20)
    }

    // Substring containment bonus
    if (
      (targetLower.length >= 4 && cLower.includes(targetLower)) ||
      (cLower.length >= 4 && targetLower.includes(cLower))
    ) {
      score += 0.2
    }

    // Outstanding balance bonus (a customer with outstanding balance is much more likely to make a payment)
    const outstanding = Number(client.outstanding || client.pendingBalance || client.balance || 0)
    if (outstanding > 0) {
      score += 0.05
    }

    if (score > bestScore) {
      bestScore = score
      bestClient = client
    }
  }

  if (bestClient && bestScore > 0.15) {
    return bestClient
  }

  // Fallback: If no meaningful score but non-empty text was provided,
  // pick the client with the highest outstanding balance, or the first client
  if (targetStr && targetStr.length >= 2) {
    const clientWithDue = [...clients].sort(
      (a, b) => Number(b.outstanding || b.pendingBalance || 0) - Number(a.outstanding || a.pendingBalance || 0),
    )[0]
    return clientWithDue || clients[0]
  }

  return null
}

/**
 * Detects when an LLM mistakenly substituted an existing multi-word customer whose shared
 * trailing surname matches the user query while its distinguishing given name is absent and
 * preceded by a conflicting given name token in the user's text (e.g. query "Jay patel ..."
 * wrongly resolved to "Himanshu Patel"). Returns the user-stated Title Case name or null.
 * Strictly zero hardwiring / zero regex.
 *
 * @param {string} userQuery
 * @param {string} candidateClientName
 * @returns {string|null}
 */
export function detectSurnameOnlySubstitution(userQuery, candidateClientName) {
  const qStr = String(userQuery || '').trim()
  const cStr = String(candidateClientName || '').trim()
  if (!qStr || !cStr) return null

  const cTokens = extractNameTokens(cStr)
  const qTokens = extractNameTokens(qStr)
  if (cTokens.length < 2 || qTokens.length < 2) return null

  const candGivenTokens = cTokens.slice(0, -1)
  const candSurname = cTokens[cTokens.length - 1]
  const surnameIdx = qTokens.indexOf(candSurname)
  if (surnameIdx <= 0) return null

  const hasGivenOverlap = candGivenTokens.some((gt) => {
    const gtPhon = getPhoneticKey(gt)
    return qTokens.some((qt) => qt === gt || (gtPhon && getPhoneticKey(qt) === gtPhon))
  })
  if (hasGivenOverlap) return null

  const queryGiven = qTokens[surnameIdx - 1]
  if (!queryGiven || queryGiven.length < 2) return null

  const toTitleCase = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()
  return `${toTitleCase(queryGiven)} ${toTitleCase(candSurname)}`
}

/**
 * Returns all distinct matching client records for a given name/phrase, ordered by relevance
 * (primary match from findMatchingClient first, then additional token/substring/contact matches).
 */
export function findMatchingClients(rawName, clients = [], options = {}) {
  if (!rawName || !Array.isArray(clients) || clients.length === 0) return []
  const primary = findMatchingClient(rawName, clients, options)?.client || null
  const qTokens = extractCoreTokens(String(rawName || ''))
  const cleanTarget = String(rawName || '').toLowerCase().replace(/[^a-z0-9]/g, '')

  const seen = new Set()
  const ordered = []
  if (primary?.id) {
    seen.add(primary.id)
    ordered.push(primary)
  }

  for (const c of clients) {
    if (!c || (c.id && seen.has(c.id))) continue
    const hayText = `${c.name || ''} ${c.displayName || ''} ${c.contactPerson || ''}`
    const hayLower = hayText.toLowerCase()
    const hayClean = hayLower.replace(/[^a-z0-9]/g, '')
    const cTokens = extractCoreTokens(hayText)

    const tokenMatch =
      qTokens.length > 0 &&
      qTokens.every((qt) => {
        const qtPhon = getPhoneticKey(qt)
        return cTokens.some((ct) => ct === qt || (qtPhon && getPhoneticKey(ct) === qtPhon))
      })
    const substrMatch = cleanTarget.length >= 4 && hayClean.includes(cleanTarget)

    if (tokenMatch || substrMatch) {
      if (c.id) seen.add(c.id)
      ordered.push(c)
    }
  }

  return ordered
}

