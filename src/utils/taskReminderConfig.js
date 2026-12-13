export const STAFF_TASK_DAYTIME_HOURS = [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]

export const STAFF_TASK_FREQUENCY_PRESETS = [
  {
    id: 'once_daily',
    label: 'Once Daily (11:00 AM IST)',
    hours: [11],
    minGapHours: 20,
  },
  {
    id: 'twice_daily',
    label: 'Twice Daily (11 AM & 4 PM IST)',
    hours: [11, 16],
    minGapHours: 4,
  },
  {
    id: 'three_times_daily',
    label: '3 Times Daily (10 AM, 2 PM & 6 PM IST)',
    hours: [10, 14, 18],
    minGapHours: 3,
  },
  {
    id: 'every_2_hours',
    label: 'Every 2 Hours (10 AM – 6 PM IST)',
    hours: [10, 12, 14, 16, 18],
    minGapHours: 1.5,
  },
  {
    id: 'every_1_hour',
    label: 'Every Hour (9 AM – 7 PM IST)',
    hours: [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
    minGapHours: 0.75,
  },
  {
    id: 'custom',
    label: 'Custom Daytime Hours',
    hours: [11, 16],
    minGapHours: 1,
  },
]

export const STAFF_TASK_CHANNEL_OPTIONS = [
  {
    id: 'both',
    label: 'App Notification + SMS (Both)',
    description: 'Push notification + in-app alert AND daytime SMS',
  },
  {
    id: 'app',
    label: 'App Notification Only',
    description: 'Push notification + in-app bell alert only',
  },
  {
    id: 'sms',
    label: 'SMS Only',
    description: 'MacroDroid background SMS only',
  },
]

export const DEFAULT_STAFF_TASKS_FOLLOWUP_CONFIG = {
  enabled: true,
  frequencyPreset: 'twice_daily',
  hours: [11, 16],
  days: [0, 1, 2, 3, 4, 5, 6],
  maxFollowUps: 3,
  minGapHours: 4,
  channels: 'both',
}

/**
 * Formats an integer 24h hour (0-23) as a short readable label (e.g. "11 AM", "4 PM").
 */
export function formatDaytimeHourLabel(hour) {
  const h = Number(hour)
  if (Number.isNaN(h)) return ''
  if (h === 0) return '12 AM'
  if (h < 12) return `${h} AM`
  if (h === 12) return '12 PM'
  return `${h - 12} PM`
}

/**
 * Infers the matching frequencyPreset ID from an hours array when legacy config omits frequencyPreset.
 */
export function inferStaffTaskFrequencyPreset(hours = []) {
  const normalized = normalizeDaytimeHours(hours)
  const key = normalized.join(',')
  const match = STAFF_TASK_FREQUENCY_PRESETS.find(
    (p) => p.id !== 'custom' && p.hours.join(',') === key,
  )
  return match ? match.id : 'custom'
}

export function normalizeDaytimeHours(rawHours) {
  const arr = Array.isArray(rawHours) ? rawHours : DEFAULT_STAFF_TASKS_FOLLOWUP_CONFIG.hours
  const unique = [...new Set(arr.map((h) => Number(h)).filter((h) => Number.isInteger(h) && h >= 9 && h < 20))]
  unique.sort((a, b) => a - b)
  return unique.length > 0 ? unique : [...DEFAULT_STAFF_TASKS_FOLLOWUP_CONFIG.hours]
}

export function normalizeStaffTasksFollowUpConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const hours = normalizeDaytimeHours(src.hours)
  const presetFromRaw = typeof src.frequencyPreset === 'string' ? src.frequencyPreset : ''
  const validPresetIds = new Set(STAFF_TASK_FREQUENCY_PRESETS.map((p) => p.id))
  const frequencyPreset = validPresetIds.has(presetFromRaw)
    ? presetFromRaw
    : inferStaffTaskFrequencyPreset(hours)

  const presetMeta = STAFF_TASK_FREQUENCY_PRESETS.find((p) => p.id === frequencyPreset)
  const rawDays = Array.isArray(src.days) ? src.days : DEFAULT_STAFF_TASKS_FOLLOWUP_CONFIG.days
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
      : (presetMeta?.minGapHours ?? (hours.length > 1 ? 1.5 : 20))

  return {
    enabled: src.enabled !== false,
    frequencyPreset,
    hours,
    days: days.length > 0 ? days : [...DEFAULT_STAFF_TASKS_FOLLOWUP_CONFIG.days],
    maxFollowUps,
    minGapHours,
    channels,
  }
}
