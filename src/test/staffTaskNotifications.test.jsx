import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import {
  normalizeStaffTasksFollowUpConfig,
  STAFF_TASK_FREQUENCY_PRESETS,
} from '../utils/taskReminderConfig'
import taskNotificationsModule from '../../functions/taskNotifications.js'

const {
  isStaffTaskReminderWindow,
  isStaffTaskEligibleForReminder,
  resolveStaffNotificationTargets,
  dispatchStaffTaskAppNotification,
} = taskNotificationsModule

const mockUpdateDoc = vi.fn().mockResolvedValue({})
const mockDocs = [
  {
    id: 'job-nilesh-1',
    data: () => ({
      text: 'Collect empty jars from Krishna Hotel',
      stage: 'new',
      assignedTo: 'nilesh',
      assignedStaffName: 'Nilesh',
      assignedLoginEmail: 'nilesh@gmail.com',
      dueDate: { toDate: () => new Date('2026-12-13T05:00:00Z') },
      followUpCount: 1,
    }),
  },
  {
    id: 'job-hitesh-1',
    data: () => ({
      text: 'Check factory stock loading',
      stage: 'new',
      assignedTo: 'hiteshbhai',
      assignedStaffName: 'Hiteshbhai',
      dueDate: { toDate: () => new Date('2026-12-13T05:00:00Z') },
      followUpCount: 0,
    }),
  },
]

vi.mock('../firebase-config', () => ({
  db: {},
  app: {},
}))

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  query: vi.fn(),
  orderBy: vi.fn(),
  onSnapshot: vi.fn((_q, onNext) => {
    onNext({ docs: mockDocs })
    return () => {}
  }),
  doc: vi.fn((_db, col, id) => ({ col, id })),
  updateDoc: (...args) => mockUpdateDoc(...args),
  addDoc: vi.fn().mockResolvedValue({ id: 'new-job-1' }),
  Timestamp: {
    now: () => ({ toDate: () => new Date('2026-12-13T05:00:00Z') }),
    fromDate: (d) => ({ toDate: () => d }),
  },
  serverTimestamp: () => 'SERVER_TIMESTAMP',
  increment: (n) => n,
  arrayUnion: (v) => v,
  getDocs: vi.fn().mockResolvedValue({ docs: [] }),
}))

vi.mock('../store/clientStore', () => {
  const state = {
    staffList: [
      {
        id: 'nilesh',
        name: 'Nilesh',
        mobile: '7990943652',
        loginEmail: 'nilesh@gmail.com',
        role: 'Delivery Staff & Driver',
        active: true,
      },
      {
        id: 'hiteshbhai',
        name: 'Hiteshbhai',
        mobile: '7778077617',
        loginEmail: '',
        role: 'Delivery Staff & Driver',
        active: true,
      },
    ],
    fetchStaff: vi.fn(() => () => {}),
  }
  const useClientStore = (selector) => (typeof selector === 'function' ? selector(state) : state)
  useClientStore.getState = () => state
  return { useClientStore }
})

vi.mock('react-hot-toast', () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

import TasksPage from '../TasksPage'

describe('Staff task app notifications, configurable auto-reminder frequency & role UI', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('normalizes configurable reminder frequency presets and channel options', () => {
    const every2h = STAFF_TASK_FREQUENCY_PRESETS.find((p) => p.id === 'every_2_hours')
    expect(every2h.hours).toEqual([10, 12, 14, 16, 18])

    const cfg = normalizeStaffTasksFollowUpConfig({
      enabled: true,
      frequencyPreset: 'every_2_hours',
      hours: [10, 12, 14, 16, 18],
      days: [1, 2, 3, 4, 5, 6],
      channels: 'both',
    })
    expect(cfg.channels).toBe('both')
    expect(cfg).not.toHaveProperty('maxFollowUps')
    expect(cfg.minGapHours).toBe(1.5)

    // Window check respects daytime bounds, weekday list, and configured hours
    expect(isStaffTaskReminderWindow(cfg, 12, 1)).toEqual({ allowed: true, reason: 'scheduled' })
    expect(isStaffTaskReminderWindow(cfg, 12, 0)).toEqual({ allowed: false, reason: 'day_excluded' })
    expect(isStaffTaskReminderWindow(cfg, 21, 1)).toEqual({ allowed: false, reason: 'outside_daytime' })
    expect(isStaffTaskReminderWindow(cfg, 11, 1)).toEqual({ allowed: false, reason: 'hour_excluded' })
  })

  it('supports multiple auto-reminders per day based on minGapHours for higher-frequency presets', () => {
    const now = new Date('2026-12-13T08:30:00Z') // 2:00 PM IST
    const twoHoursAgo = new Date('2026-12-13T06:30:00Z') // 12:00 PM IST
    const thirtyMinsAgo = new Date('2026-12-13T08:00:00Z') // 1:30 PM IST

    const every2hCfg = {
      enabled: true,
      frequencyPreset: 'every_2_hours',
      hours: [10, 12, 14, 16, 18],
      minGapHours: 1.5,
      channels: 'both',
    }

    expect(
      isStaffTaskEligibleForReminder(
        {
          stage: 'due',
          followUpCount: 15, // no arbitrary count cap when remindUntilDate is unset
          lastFollowUpAt: twoHoursAgo,
          dueDate: new Date('2026-12-13T03:00:00Z'),
        },
        every2hCfg,
        now,
      ).eligible,
    ).toBe(true)

    expect(
      isStaffTaskEligibleForReminder(
        {
          stage: 'due',
          followUpCount: 1,
          lastFollowUpAt: thirtyMinsAgo,
          dueDate: new Date('2026-12-13T03:00:00Z'),
        },
        every2hCfg,
        now,
      ).eligible,
    ).toBe(false)

    // Optional remindUntilDate stops reminders after the cutoff date while allowing through the date itself
    expect(
      isStaffTaskEligibleForReminder(
        {
          stage: 'due',
          followUpCount: 2,
          dueDate: new Date('2026-12-10T03:00:00Z'),
          remindUntilDate: new Date('2026-12-12T12:00:00Z'),
        },
        every2hCfg,
        now,
      ).eligible,
    ).toBe(false)

    expect(
      isStaffTaskEligibleForReminder(
        {
          stage: 'due',
          followUpCount: 2,
          dueDate: new Date('2026-12-10T03:00:00Z'),
          remindUntilDate: new Date('2026-12-13T12:00:00Z'),
        },
        every2hCfg,
        now,
      ).eligible,
    ).toBe(true)
  })

  it('resolves nilesh@gmail.com dynamically and dispatches targeted FCM push + notification doc', async () => {
    const addedNotifications = []
    const deletedTokenRefs = []
    const fakeDb = {
      collection: (name) => {
        if (name === 'staff') {
          return {
            doc: () => ({
              get: async () => ({
                exists: true,
                id: 'nilesh',
                data: () => ({ name: 'Nilesh', mobile: '7990943652', loginEmail: 'nilesh@gmail.com' }),
              }),
            }),
            get: async () => ({ forEach: () => {} }),
          }
        }
        if (name === 'users') {
          return {
            get: async () => ({
              forEach: (cb) =>
                cb({
                  id: 'uid-nilesh-live',
                  data: () => ({ email: 'nilesh@gmail.com', role: 'staff' }),
                }),
            }),
          }
        }
        if (name === 'notifications') {
          return {
            add: async (payload) => {
              addedNotifications.push(payload)
              return { id: 'notif-task-1' }
            },
          }
        }
        if (name === 'userDevices') {
          return {
            doc: () => ({
              collection: () => ({
                get: async () => ({
                  forEach: (cb) => {
                    cb({
                      ref: { delete: async () => deletedTokenRefs.push('dead-tok') },
                      data: () => ({ token: 'dead-tok', status: 'active' }),
                    })
                    cb({
                      ref: { delete: async () => {} },
                      data: () => ({ token: 'live-tok', status: 'active' }),
                    })
                  },
                }),
              }),
            }),
          }
        }
        return { get: async () => ({ forEach: () => {} }) }
      },
      collectionGroup: () => ({ get: async () => ({ forEach: () => {} }) }),
    }

    const fakeMessaging = {
      sendEach: vi.fn().mockResolvedValue({
        successCount: 1,
        failureCount: 1,
        responses: [
          { success: false, error: { code: 'messaging/registration-token-not-registered' } },
          { success: true },
        ],
      }),
    }

    const fakeAdmin = {
      firestore: { FieldValue: { serverTimestamp: () => 'SERVER_TS' } },
    }

    const resolved = await resolveStaffNotificationTargets(fakeDb, {
      assignedTo: 'nilesh',
      assignedStaffName: 'Nilesh',
    })
    expect(resolved.uids).toEqual(['uid-nilesh-live'])
    expect(resolved.email).toBe('nilesh@gmail.com')

    const res = await dispatchStaffTaskAppNotification(fakeDb, fakeMessaging, fakeAdmin, {
      jobId: 'job-123',
      job: { assignedTo: 'nilesh', assignedStaffName: 'Nilesh' },
      title: 'New Task Assigned',
      body: 'Nileshbhai, Collect empty jars kari dejo...',
    })

    expect(res.tokensNotified).toBe(1)
    expect(deletedTokenRefs).toEqual(['dead-tok'])
    expect(addedNotifications[0]).toEqual(
      expect.objectContaining({
        targetRole: 'staff',
        targetUserId: 'uid-nilesh-live',
        targetTab: 'tasks',
        taskId: 'job-123',
      }),
    )
    expect(fakeMessaging.sendEach).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          token: 'live-tok',
          data: expect.objectContaining({
            targetTab: 'tasks',
            taskId: 'job-123',
            click_action: 'https://anjaniappnew.web.app/#tasks',
          }),
        }),
      ]),
    )
  })

  it('renders scoped My Assigned Tasks view for staff without admin/manual-remind controls and allows Mark Done', async () => {
    render(
      <TasksPage
        userRole="staff"
        currentUser={{ uid: 'uid-nilesh-live', email: 'nilesh@gmail.com' }}
        highlightTaskId="job-nilesh-1"
      />,
    )

    expect(screen.getByText('My Assigned Tasks')).toBeInTheDocument()
    expect(screen.getByText('Collect empty jars from Krishna Hotel')).toBeInTheDocument()
    expect(screen.queryByText('Check factory stock loading')).not.toBeInTheDocument()
    expect(screen.queryByTitle('Create new task')).not.toBeInTheDocument()
    expect(screen.queryByText('AI Chatbot')).not.toBeInTheDocument()

    const markDoneBtn = screen.getByRole('button', { name: /Mark Done/i })
    fireEvent.click(markDoneBtn)

    await waitFor(() => {
      expect(mockUpdateDoc).toHaveBeenCalledWith(
        { col: 'Jobs', id: 'job-nilesh-1' },
        expect.objectContaining({
          stage: 'complete',
          completedBy: 'nilesh@gmail.com',
        }),
      )
    })
  })
})
