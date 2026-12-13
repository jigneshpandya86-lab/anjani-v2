import { describe, it, expect } from 'vitest'
import { resolveNotificationDestination } from '../utils/notificationRouting'

describe('notificationRouting (Bell & Push Notification Click Navigation)', () => {
  it('uses explicit targetTab / orderId / click_action hash when present', () => {
    expect(
      resolveNotificationDestination({ targetTab: 'expenses', title: 'Summary' }, { userRole: 'admin' }),
    ).toEqual({ targetTab: 'expenses', orderId: '' })

    expect(
      resolveNotificationDestination(
        { click_action: 'https://anjaniappnew.web.app/#leads', title: 'Alert' },
        { userRole: 'admin' },
      ),
    ).toEqual({ targetTab: 'leads', orderId: '' })

    expect(
      resolveNotificationDestination({ tag: 'ord-abc-123', title: 'NEW ORDER' }, { userRole: 'staff' }),
    ).toEqual({ targetTab: 'orders', orderId: 'ord-abc-123' })
  })

  it('infers destination tabs for legacy Firestore notifications without targetTab', () => {
    expect(
      resolveNotificationDestination(
        { title: 'Daily Expense Summary', message: 'Today Expense Summary: Total ₹643' },
        { userRole: 'admin' },
      ),
    ).toEqual({ targetTab: 'expenses', orderId: '' })

    expect(
      resolveNotificationDestination(
        { title: 'Delivery Reminder', message: 'Upcoming Delivery: Order for Hashmukhbhai' },
        { userRole: 'staff' },
      ),
    ).toEqual({ targetTab: 'orders', orderId: '' })

    expect(
      resolveNotificationDestination(
        { title: 'Inactive Clients Archived', tag: 'dormant-clients-archived' },
        { userRole: 'admin' },
      ),
    ).toEqual({ targetTab: 'clients', orderId: '' })

    expect(
      resolveNotificationDestination(
        { title: '✅ Correction Deployed & Live', tag: 'ai-code-deployed' },
        { userRole: 'admin' },
      ),
    ).toEqual({ targetTab: 'ai', orderId: '' })
  })

  it('prevents staff users from navigating into admin-only or AI tabs', () => {
    expect(
      resolveNotificationDestination({ targetTab: 'expenses', title: 'Daily Expense Summary' }, { userRole: 'staff' }),
    ).toEqual({ targetTab: 'orders', orderId: '' })

    expect(
      resolveNotificationDestination({ targetTab: 'settings' }, { userRole: 'staff' }),
    ).toEqual({ targetTab: 'orders', orderId: '' })

    expect(
      resolveNotificationDestination({ targetTab: 'ai', tag: 'ai-code-deployed' }, { userRole: 'staff' }),
    ).toEqual({ targetTab: 'orders', orderId: '' })

    expect(
      resolveNotificationDestination({ targetTab: 'clients', title: 'Customer Alert' }, { userRole: 'staff' }),
    ).toEqual({ targetTab: 'orders', orderId: '' })
  })

  it('routes staff task notifications to tasks tab for staff users without treating staff-task as an orderId', () => {
    expect(
      resolveNotificationDestination(
        { targetTab: 'tasks', tag: 'staff-task', title: 'New Task Assigned', taskId: 'job-99' },
        { userRole: 'staff' },
      ),
    ).toEqual({ targetTab: 'tasks', orderId: '' })
  })
})
