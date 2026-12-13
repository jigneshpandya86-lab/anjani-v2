export const STAFF_ALLOWED_TABS = new Set(['orders'])

/**
 * Normalizes a resolved userRole string and determines whether administrator
 * privileges (AI access, mutations, accounting, clients, etc.) are enabled.
 */
export function isAdminRole(userRole) {
  return String(userRole || '').trim().toLowerCase() === 'admin'
}

/**
 * Restricts active tab routing: non-admin users (staff) only have view access
 * to Orders and are denied AI and every other operational/financial screen.
 */
export function sanitizeTabForRole(requestedTab, userRole) {
  if (isAdminRole(userRole)) {
    return requestedTab || 'orders'
  }
  return STAFF_ALLOWED_TABS.has(requestedTab) ? requestedTab : 'orders'
}

/**
 * Returns whether the given userRole is permitted to open or call Anjani AI.
 */
export function canAccessAi(userRole) {
  return isAdminRole(userRole)
}
