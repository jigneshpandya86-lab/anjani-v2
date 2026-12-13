const logger = require('firebase-functions/logger')

const DAYTIME_START_HOUR = 9
const DAYTIME_END_HOUR = 20

const FREQUENCY_PRESET_MIN_GAP = {
  once_daily: 20,
  twice_daily: 4,
  three_times_daily: 3,
  every_2_hours: 1.5,
  every_1_hour: 0.75,
  custom: 1,
}

const KNOWN_STAFF_FALLBACKS = [
  {
    id: 'nilesh',
    name: 'Nilesh',
    mobile: '7990943652',
    loginEmail: 'nilesh@gmail.com',
    authUid: '7JhyNPnmLBUCH5f6YhZtMCeL0BA3',
  },
  {
    id: 'hiteshbhai',
    name: 'Hiteshbhai',
    mobile: '7778077617',
    loginEmail: '',
    authUid: '',
  },
]

function normalizeDaytimeHours(rawHours) {
  const arr = Array.isArray(rawHours) ? rawHours : [11, 16]
  const unique = [...new Set(arr.map((h) => Number(h)).filter((h) => Number.isInteger(h) && h >= DAYTIME_START_HOUR && h < DAYTIME_END_HOUR))]
  unique.sort((a, b) => a - b)
  return unique.length > 0 ? unique : [11, 16]
}

function normalizeStaffTasksFollowUpConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const hours = normalizeDaytimeHours(src.hours)
  const rawPreset = typeof src.frequencyPreset === 'string' ? src.frequencyPreset : ''
  const frequencyPreset = Object.prototype.hasOwnProperty.call(FREQUENCY_PRESET_MIN_GAP, rawPreset)
    ? rawPreset
    : hours.length === 1
      ? 'once_daily'
      : hours.length === 2
        ? 'twice_daily'
        : 'custom'

  const rawDays = Array.isArray(src.days) ? src.days : [0, 1, 2, 3, 4, 5, 6]
  const days = [...new Set(rawDays.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(
    (a, b) => a - b,
  )

  const rawMax = Number(src.maxFollowUps)
  const maxFollowUps = Number.isFinite(rawMax) && rawMax >= 1 && rawMax <= 20 ? Math.round(rawMax) : 3

  const rawChannels = String(src.channels || 'both').toLowerCase().trim()
  const channels = ['both', 'app', 'sms'].includes(rawChannels) ? rawChannels : 'both'

  const rawMinGap = Number(src.minGapHours)
  const minGapHours =
    Number.isFinite(rawMinGap) && rawMinGap >= 0
      ? rawMinGap
      : (FREQUENCY_PRESET_MIN_GAP[frequencyPreset] ?? (hours.length > 1 ? 1.5 : 20))

  return {
    enabled: src.enabled !== false,
    frequencyPreset,
    hours,
    days: days.length > 0 ? days : [0, 1, 2, 3, 4, 5, 6],
    maxFollowUps,
    minGapHours,
    channels,
  }
}

function isStaffTaskReminderWindow(config, currentHour, currentDayOfWeek = null) {
  if (currentHour < DAYTIME_START_HOUR || currentHour >= DAYTIME_END_HOUR) {
    return { allowed: false, reason: 'outside_daytime' }
  }
  const normalized = normalizeStaffTasksFollowUpConfig(config)
  if (!normalized.enabled) {
    return { allowed: false, reason: 'disabled' }
  }
  if (
    currentDayOfWeek !== null &&
    currentDayOfWeek !== undefined &&
    !normalized.days.includes(Number(currentDayOfWeek))
  ) {
    return { allowed: false, reason: 'day_excluded' }
  }
  if (!normalized.hours.includes(Number(currentHour))) {
    return { allowed: false, reason: 'hour_excluded' }
  }
  return { allowed: true, reason: 'scheduled' }
}

function toJsDate(val) {
  if (!val) return null
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val
  if (typeof val.toDate === 'function') {
    const d = val.toDate()
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null
  }
  if (typeof val === 'object' && typeof val.seconds === 'number') {
    return new Date(val.seconds * 1000)
  }
  const parsed = new Date(val)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function isStaffTaskEligibleForReminder(job = {}, config = {}, nowDate = new Date()) {
  if (!job || !['new', 'due'].includes(String(job.stage || ''))) {
    return { eligible: false, dueDateStr: '' }
  }

  const normalized = normalizeStaffTasksFollowUpConfig(config)
  const followUpCount = Number(job.followUpCount || 0)
  if (followUpCount >= normalized.maxFollowUps) {
    return { eligible: false, dueDateStr: '' }
  }

  const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(nowDate)
  const lastDate = toJsDate(job.lastFollowUpAt)
  if (lastDate) {
    const elapsedHours = (nowDate.getTime() - lastDate.getTime()) / (1000 * 60 * 60)
    if (elapsedHours < normalized.minGapHours) {
      return { eligible: false, dueDateStr: '' }
    }
    if (normalized.minGapHours >= 18) {
      const lastDayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(lastDate)
      if (lastDayStr === todayStr) {
        return { eligible: false, dueDateStr: '' }
      }
    }
  }

  let dueDateStr = ''
  const due = toJsDate(job.dueDate)
  if (due) {
    dueDateStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(due)
    if (dueDateStr > todayStr && !job.isFollowUp) {
      return { eligible: false, dueDateStr }
    }
  }

  return { eligible: true, dueDateStr }
}

function formatGujlishCore(cleanTask) {
  const core = String(cleanTask || '').trim().replace(/[?.!]+$/, '').trim()
  if (!core) return 'kaam kari dejo, ane thay aetle keje mane...'
  const coreLower = core.toLowerCase()
  if (/(?:karjo|dejo|aavjo|levjo|mokljo|aapjo|rakhjo)$/i.test(coreLower)) {
    return `${core}, ane thay aetle keje mane...`
  }
  if (
    String(cleanTask || '').trim().endsWith('?') ||
    /(?:aapyu|apiyu|didhu|lidhu|thayu|patavyu|pataavyu|moklyu|lidho|pahochyu|avyu|gayu)$/i.test(coreLower)
  ) {
    return `${core} ke nahi, keje mane...`
  }
  return `${core} kari dejo, ane thay aetle keje mane...`
}

function buildStaffTaskFollowUpMessage(job = {}, followUpCount = 0, dueDateStr = '') {
  const rawName = String(job.assignedStaffName || (job.assignedTo === 'hiteshbhai' ? 'Hiteshbhai' : 'Nilesh')).trim()
  const salutationName = /bhai/i.test(rawName) ? rawName : `${rawName}bhai`
  const cleanTask = String(job.text || '').trim().replace(/[\r\n]+/g, ' ')
  const core = cleanTask.replace(/[?.!]+$/, '').trim()

  if (followUpCount >= 2) {
    return `${salutationName}, ${core} thayu ke nahi? Jaldi patavjo ane keje mane...`
  }
  if (followUpCount === 1) {
    return `${salutationName}, ${core} ketle pahochyu? Keje mane update...`
  }
  const body = formatGujlishCore(cleanTask)
  return `${salutationName}, ${body}${dueDateStr ? ` (Target: ${dueDateStr})` : ''}`
}

function buildStaffTaskAssignmentBody(job = {}, dueDateStr = '') {
  const rawName = String(job.assignedStaffName || (job.assignedTo === 'hiteshbhai' ? 'Hiteshbhai' : 'Nilesh')).trim()
  const salutationName = /bhai/i.test(rawName) ? rawName : `${rawName}bhai`
  const cleanTask = String(job.text || '').trim().replace(/[\r\n]+/g, ' ')
  const body = formatGujlishCore(cleanTask)
  return `${salutationName}, ${body}${dueDateStr ? ` (Target: ${dueDateStr})` : ''}`
}

async function resolveStaffNotificationTargets(db, taskData = {}) {
  const assignedTo = String(taskData.assignedTo || '').trim()
  const assignedStaffName = String(taskData.assignedStaffName || '').trim()
  const staffPhoneRaw = String(taskData.staffPhone || '').replace(/\D/g, '').slice(-10)
  const explicitEmail = String(taskData.assignedLoginEmail || taskData.loginEmail || '').trim().toLowerCase()
  const explicitUid = String(taskData.assignedUserId || '').trim()

  let staffProfile = null
  try {
    if (assignedTo) {
      const staffDoc = await db.collection('staff').doc(assignedTo).get()
      if (staffDoc && staffDoc.exists) {
        staffProfile = { id: staffDoc.id, ...staffDoc.data() }
      }
    }
    if (!staffProfile && (assignedStaffName || staffPhoneRaw || explicitEmail)) {
      const staffSnap = await db.collection('staff').get()
      staffSnap.forEach((doc) => {
        if (staffProfile) return
        const d = doc.data() || {}
        const dMobile = String(d.mobile || '').replace(/\D/g, '').slice(-10)
        const dEmail = String(d.loginEmail || d.email || '').trim().toLowerCase()
        const dName = String(d.name || '').trim().toLowerCase()
        if (
          (explicitEmail && dEmail === explicitEmail) ||
          (staffPhoneRaw && dMobile === staffPhoneRaw) ||
          (assignedStaffName && dName === assignedStaffName.toLowerCase())
        ) {
          staffProfile = { id: doc.id, ...d }
        }
      })
    }
  } catch (err) {
    logger.warn('resolveStaffNotificationTargets: failed reading staff collection:', err.message)
  }

  const fallbackMatch = KNOWN_STAFF_FALLBACKS.find(
    (f) =>
      (assignedTo && f.id === assignedTo.toLowerCase()) ||
      (explicitEmail && f.loginEmail === explicitEmail) ||
      (staffPhoneRaw && f.mobile === staffPhoneRaw) ||
      (assignedStaffName && f.name.toLowerCase() === assignedStaffName.toLowerCase()),
  )

  const resolvedEmail = (
    explicitEmail ||
    String(staffProfile?.loginEmail || staffProfile?.email || '').trim().toLowerCase() ||
    fallbackMatch?.loginEmail ||
    ''
  )
  const resolvedStaffName =
    assignedStaffName || staffProfile?.name || fallbackMatch?.name || (assignedTo === 'hiteshbhai' ? 'Hiteshbhai' : 'Nilesh')
  const resolvedPhone =
    staffPhoneRaw || String(staffProfile?.mobile || '').replace(/\D/g, '').slice(-10) || fallbackMatch?.mobile || ''

  const uidSet = new Set()
  if (explicitUid) uidSet.add(explicitUid)
  if (staffProfile?.authUid) uidSet.add(String(staffProfile.authUid).trim())

  if (resolvedEmail || resolvedStaffName) {
    try {
      const usersSnap = await db.collection('users').get()
      usersSnap.forEach((doc) => {
        const u = doc.data() || {}
        const uEmail = String(u.email || '').trim().toLowerCase()
        const uName = String(u.name || u.displayName || '').trim().toLowerCase()
        const uMobile = String(u.mobile || u.phone || '').replace(/\D/g, '').slice(-10)
        if (
          (resolvedEmail && uEmail === resolvedEmail) ||
          (resolvedPhone && uMobile === resolvedPhone) ||
          (resolvedStaffName && uName === resolvedStaffName.toLowerCase() && u.role === 'staff')
        ) {
          uidSet.add(doc.id)
        }
      })
    } catch (err) {
      logger.warn('resolveStaffNotificationTargets: failed querying users collection:', err.message)
    }
  }

  // Fallback: match token records in userDevices where loginId matches resolvedEmail
  if (uidSet.size === 0 && resolvedEmail) {
    try {
      const groupSnap = await db.collectionGroup('tokens').get()
      groupSnap.forEach((doc) => {
        const t = doc.data() || {}
        const loginId = String(t.loginId || '').trim().toLowerCase()
        if (loginId && loginId === resolvedEmail) {
          const parentUser = doc.ref?.parent?.parent
          if (parentUser?.id) {
            uidSet.add(parentUser.id)
          }
        }
      })
    } catch (err) {
      logger.warn('resolveStaffNotificationTargets: failed querying token loginIds:', err.message)
    }
  }

  if (uidSet.size === 0 && fallbackMatch?.authUid) {
    uidSet.add(fallbackMatch.authUid)
  }

  return {
    uids: [...uidSet].filter(Boolean),
    email: resolvedEmail,
    staffName: resolvedStaffName,
    staffPhone: resolvedPhone,
  }
}

async function dispatchStaffTaskAppNotification(
  db,
  messaging,
  adminModule,
  { jobId, job = {}, title = 'Task Notification', body = '', tag = 'staff-task' },
) {
  const targetInfo = await resolveStaffNotificationTargets(db, job)
  if (targetInfo.uids.length === 0) {
    logger.info(`dispatchStaffTaskAppNotification (${jobId}): No target UID resolved for ${targetInfo.staffName}.`)
    return { targetInfo, tokensNotified: 0, tokenCount: 0, notificationDocIds: [] }
  }

  const notificationDocIds = []
  const tokens = []
  const tokenRefs = []
  const seenTokens = new Set()
  const clickAction = 'https://anjaniappnew.web.app/#tasks'

  for (const uid of targetInfo.uids) {
    try {
      const notifRef = await db.collection('notifications').add({
        title,
        message: body,
        tag,
        targetTab: 'tasks',
        taskId: jobId || '',
        targetRole: 'staff',
        targetUserId: uid,
        targetStaffId: String(job.assignedTo || ''),
        assignedStaffName: targetInfo.staffName,
        timestamp: adminModule.firestore.FieldValue.serverTimestamp(),
      })
      notificationDocIds.push(notifRef.id)
    } catch (err) {
      logger.error(`dispatchStaffTaskAppNotification (${jobId}): failed writing notification doc for ${uid}:`, err)
    }

    try {
      const tokenSnap = await db.collection('userDevices').doc(uid).collection('tokens').get()
      tokenSnap.forEach((doc) => {
        const d = doc.data() || {}
        if (d.token && d.status !== 'invalid' && !seenTokens.has(d.token)) {
          seenTokens.add(d.token)
          tokens.push(d.token)
          tokenRefs.push(doc.ref)
        }
      })
    } catch (err) {
      logger.error(`dispatchStaffTaskAppNotification (${jobId}): failed reading tokens for ${uid}:`, err)
    }
  }

  if (tokens.length === 0) {
    logger.info(`dispatchStaffTaskAppNotification (${jobId}): Saved bell alert for ${targetInfo.uids.join(',')}, 0 active FCM tokens.`)
    return { targetInfo, tokensNotified: 0, tokenCount: 0, notificationDocIds }
  }

  const messages = tokens.map((token) => ({
    token,
    notification: { title, body },
    data: {
      title,
      body,
      tag,
      targetTab: 'tasks',
      taskId: String(jobId || ''),
      click_action: clickAction,
    },
    webpush: {
      fcmOptions: {
        link: clickAction,
      },
    },
  }))

  let successCount = 0
  try {
    const response = await messaging.sendEach(messages)
    successCount = Number(response?.successCount || 0)
    if (Array.isArray(response?.responses)) {
      const invalidCleanup = []
      response.responses.forEach((resp, idx) => {
        const code = resp?.error?.code
        if (
          !resp?.success &&
          (code === 'messaging/registration-token-not-registered' ||
            code === 'messaging/invalid-registration-token')
        ) {
          invalidCleanup.push(tokenRefs[idx]?.delete?.().catch(() => {}))
        }
      })
      if (invalidCleanup.length > 0) {
        await Promise.all(invalidCleanup)
      }
    }
  } catch (err) {
    logger.error(`dispatchStaffTaskAppNotification (${jobId}): messaging.sendEach failed:`, err)
  }

  return {
    targetInfo,
    tokensNotified: successCount,
    tokenCount: tokens.length,
    notificationDocIds,
  }
}

module.exports = {
  DAYTIME_START_HOUR,
  DAYTIME_END_HOUR,
  normalizeStaffTasksFollowUpConfig,
  isStaffTaskReminderWindow,
  isStaffTaskEligibleForReminder,
  buildStaffTaskFollowUpMessage,
  buildStaffTaskAssignmentBody,
  resolveStaffNotificationTargets,
  dispatchStaffTaskAppNotification,
}
