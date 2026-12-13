import { sanitizeTabForRole } from './roleAccess'

const VALID_ROUTE_TABS = new Set([
  'orders',
  'clients',
  'ai',
  'payments',
  'stock',
  'expenses',
  'tasks',
  'accounts',
  'intelligence',
  'celebrations',
  'leads',
  'settings',
  'staff',
])

const SYSTEM_TAGS = new Set([
  'admin-notification',
  'broadcast-notification',
  'daily-expense-summary',
  'ai-feedback-resolved',
  'ai-code-deployed',
  'dormant-clients-archived',
  'order-alert',
  'staff-task',
])

const KEYWORD_ROUTES = [
  { tab: 'expenses', match: /(expense|daily expense|petrol|fuel|labour)/i },
  { tab: 'ai', match: /(feedback|correction deployed|ai-code-deployed|ai-feedback|anjani ai)/i },
  { tab: 'clients', match: /(dormant client|inactive client|client|customer|defaulter)/i },
  { tab: 'leads', match: /(lead|facebook lead|indiamart|b2b)/i },
  { tab: 'stock', match: /(stock|inventory|batch|damage)/i },
  { tab: 'payments', match: /(payment|dues|outstanding|upi|receipt|collection)/i },
  { tab: 'celebrations', match: /(birthday|anniversary|celebration)/i },
  { tab: 'tasks', match: /(staff task|follow-up|task reminder)/i },
  { tab: 'accounts', match: /(handover|cash transfer|custody|passbook|balance)/i },
  { tab: 'orders', match: /(order|delivery|deliver|dispatch|roster)/i },
]

/**
 * Resolves the destination app tab (and optional orderId) for an in-app bell item
 * or FCM push payload, respecting role-based tab permissions.
 */
export function resolveNotificationDestination(item = {}, { userRole = 'staff' } = {}) {
  const rawTab = String(item.targetTab || item.tab || '').trim().toLowerCase()
  const hashFromLink = String(item.click_action || item.link || '').match(/#\/?([a-z]+)/i)?.[1]?.toLowerCase() || ''
  const rawTag = String(item.tag || '').trim()
  const rawOrderId = String(
    item.orderId || (rawTag && !SYSTEM_TAGS.has(rawTag.toLowerCase()) ? rawTag : ''),
  ).trim()

  let targetTab = ''
  if (VALID_ROUTE_TABS.has(rawTab)) {
    targetTab = rawTab
  } else if (VALID_ROUTE_TABS.has(hashFromLink)) {
    targetTab = hashFromLink
  } else if (rawOrderId) {
    targetTab = 'orders'
  } else {
    const haystack = `${rawTag} ${item.title || ''} ${item.message || item.body || ''}`
    const matched = KEYWORD_ROUTES.find((entry) => entry.match.test(haystack))
    targetTab = matched ? matched.tab : 'orders'
  }

  targetTab = sanitizeTabForRole(targetTab, userRole)

  return {
    targetTab,
    orderId: rawOrderId,
  }
}
