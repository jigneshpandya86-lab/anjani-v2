export const STAFF_ALLOWED_TABS = new Set(['orders', 'tasks'])

/**
 * Normalizes a resolved userRole string and determines whether administrator
 * privileges (AI access, mutations, accounting, clients, etc.) are enabled.
 */
export function isAdminRole(userRole) {
  return String(userRole || '').trim().toLowerCase() === 'admin'
}

export function isStaffRole(userRole) {
  const norm = String(userRole || '').trim().toLowerCase()
  return norm === 'staff' || norm === 'driver'
}

/**
 * Restricts active tab routing: non-admin users (staff/driver) have access
 * to Orders and Tasks only, and are denied AI and all financial/admin screens.
 */
export function sanitizeTabForRole(requestedTab, userRole) {
  if (isAdminRole(userRole)) {
    return requestedTab || 'orders'
  }
  if (isStaffRole(userRole)) {
    return STAFF_ALLOWED_TABS.has(requestedTab) ? requestedTab : 'orders'
  }
  return 'orders'
}

/**
 * Returns whether the given userRole is permitted to open or call Anjani AI.
 */
export function canAccessAi(userRole) {
  return isAdminRole(userRole)
}
