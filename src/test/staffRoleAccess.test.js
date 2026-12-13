import { describe, it, expect } from 'vitest'
import { isAdminRole, sanitizeTabForRole, canAccessAi } from '../utils/roleAccess'

describe('roleAccess (Staff zero-AI & Orders view-only boundaries)', () => {
  it('allows AI and all ERP tabs only for admin role', () => {
    expect(isAdminRole('admin')).toBe(true)
    expect(isAdminRole('Admin')).toBe(true)
    expect(canAccessAi('admin')).toBe(true)
    expect(sanitizeTabForRole('ai', 'admin')).toBe('ai')
    expect(sanitizeTabForRole('clients', 'admin')).toBe('clients')
    expect(sanitizeTabForRole('expenses', 'admin')).toBe('expenses')
  })

  it('denies AI and all non-order tabs for staff and unset roles', () => {
    for (const role of ['staff', 'driver', '', null, undefined]) {
      expect(isAdminRole(role)).toBe(false)
      expect(canAccessAi(role)).toBe(false)
      expect(sanitizeTabForRole('ai', role)).toBe('orders')
      expect(sanitizeTabForRole('clients', role)).toBe('orders')
      expect(sanitizeTabForRole('payments', role)).toBe('orders')
      expect(sanitizeTabForRole('expenses', role)).toBe('orders')
      expect(sanitizeTabForRole('accounts', role)).toBe('orders')
      expect(sanitizeTabForRole('tasks', role)).toBe('orders')
      expect(sanitizeTabForRole('leads', role)).toBe('orders')
      expect(sanitizeTabForRole('intelligence', role)).toBe('orders')
      expect(sanitizeTabForRole('settings', role)).toBe('orders')
      expect(sanitizeTabForRole('orders', role)).toBe('orders')
    }
  })
})
