import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  collection,
  query,
  doc,
  where,
  limit,
  orderBy,
  getDocs,
  updateDoc,
} from 'firebase/firestore'
import { db } from '../firebase-config'
import { useClientStore } from '../store/clientStore'
import { MessageSquare, Trash2, Plus, Zap, RefreshCw, Users, ChevronDown, PhoneCall } from 'lucide-react'
import toast from 'react-hot-toast'
import React from 'react'
import ImportCallLogModal from './ImportCallLogModal'
import { showConfirmDialog } from '../utils/confirmDialog'
import {
  DEFAULT_MACRO_URL,
  buildFollowUpSmsMessage,
  buildFollowUpUpdate,
  buildInitialSmsMessage,
  buildInitialSmsUpdate,
  buildLeadWhatsAppMessage,
  getDueReminderContext,
  getLeadPhone,
  sendBackgroundSms,
} from '../services/leadSmsService'

// ─── Module-level constants ──────────────────────────────────────────────────

const MACRO_URL = import.meta.env.VITE_MACRO_URL || DEFAULT_MACRO_URL

const TAG_CONFIG = {
  SMS_SENT: {
    label: 'SMS Sent',
    badge: 'bg-orange-100 text-orange-600',
    avatar: 'bg-orange-100 text-orange-600',
  },
  FOLLOWUP_DONE: {
    label: 'Done',
    badge: 'bg-green-100 text-green-700',
    avatar: 'bg-green-100 text-green-600',
  },
  NO_PHONE: {
    label: 'No Phone',
    badge: 'bg-rose-100 text-rose-600',
    avatar: 'bg-rose-100 text-rose-600',
  },
  FAILED_NO_MOBILE: {
    label: 'No Phone',
    badge: 'bg-rose-100 text-rose-600',
    avatar: 'bg-rose-100 text-rose-600',
  },
  _default: {
    label: 'New',
    badge: 'bg-gray-100 text-gray-500',
    avatar: 'bg-gray-100 text-gray-500',
  },
}

const formatDate = (lead) => {
  const raw = lead.createdAt || lead.createdDate || lead.date
  if (!raw) return 'No date'
  if (raw.toDate) return raw.toDate().toLocaleDateString('en-IN')
  if (typeof raw === 'string') return raw
  return new Date(raw).toLocaleDateString('en-IN')
}

const isLeadUntagged = (lead = {}) => {
  if (!lead) return false
  const tag = lead.Tag ?? lead.tag
  if (tag === 'NO_PHONE' || tag === 'FAILED_NO_MOBILE') return false
  if (tag === 'SMS_SENT' || tag === 'FOLLOWUP_DONE' || tag === 'SENDING') return false
  if (tag === null || tag === undefined || tag === '' || tag === 'null' || tag === 'undefined') return true
  return false
}

// ─── Sub-components (memoized) ───────────────────────────────────────────────

const ButtonSpinner = React.memo(function ButtonSpinner() {
  return (
    <svg className="animate-spin w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" fill="none">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
    </svg>
  )
})

const StatusBadge = React.memo(function StatusBadge({ tag }) {
  const config = TAG_CONFIG[tag] ?? TAG_CONFIG._default
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide ${config.badge}`}
    >
      {config.label}
    </span>
  )
})

const SkeletonCard = React.memo(function SkeletonCard() {
  return (
    <div className="bg-white rounded-2xl px-4 py-3 shadow-sm border border-gray-100 animate-pulse">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-xl bg-gray-100 flex-shrink-0" />
        <div className="flex-1 space-y-2">
          <div className="h-3 bg-gray-100 rounded-full w-2/5" />
          <div className="h-2.5 bg-gray-100 rounded-full w-3/5" />
        </div>
        <div className="flex gap-2">
          <div className="w-14 h-8 bg-gray-100 rounded-xl" />
          <div className="w-8 h-8 bg-gray-100 rounded-xl" />
          <div className="w-8 h-8 bg-gray-100 rounded-xl" />
        </div>
      </div>
    </div>
  )
})

const LeadCard = React.memo(function LeadCard({ lead, onWhatsApp, onDelete }) {
  const smsCount = lead.smsCount || 0
  const showSmsCounter = lead.Tag === 'SMS_SENT'
  const displayPhone = getLeadPhone(lead) || lead.mobile

  return (
    <div className="relative bg-white rounded-2xl px-3 py-2.5 shadow-sm border border-gray-100">
      {showSmsCounter && (
        <span className="absolute top-1.5 right-1.5 text-[10px] leading-none font-semibold text-orange-500 bg-orange-50 px-1.5 py-0.5 rounded-md">
          {smsCount}
        </span>
      )}
      <div className="flex items-center gap-3">
        {/* Info */}
        <div className="flex-1 min-w-0">
          {lead.name && (
            <p className="text-xs font-bold text-gray-900 truncate">{lead.name}</p>
          )}
          {lead.Tag !== 'SMS_SENT' && (
            <div className="flex items-center gap-2 mt-0.5 flex-wrap">
              <StatusBadge tag={lead.Tag} />
              {(lead.source === 'share_target' ||
                lead.source === 'call_log' ||
                lead.source === 'call_share_target') && (
                <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-blue-50 text-blue-600">
                  📞 Call/Share
                </span>
              )}
            </div>
          )}
          <p className="text-xs text-gray-500 mt-1 truncate">
            {displayPhone ? `+91 ${displayPhone}` : 'No number'}
            <span className="text-gray-300 mx-1">·</span>
            {formatDate(lead)}
          </p>
          {lead.Tag === 'FOLLOWUP_DONE' && (
            <p className="text-xs text-green-600 mt-1 font-medium">✓ All follow-ups complete</p>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            onClick={() => onWhatsApp(lead)}
            className="flex items-center justify-center gap-1 bg-[#25D366] text-white px-3 py-2 rounded-xl font-black text-[10px] uppercase tracking-wider active:scale-95 transition-transform"
            aria-label={`WhatsApp ${lead.name || displayPhone || 'lead'}`}
          >
            <MessageSquare size={13} />
            WA
          </button>
          <button
            onClick={() => onDelete(lead.id, lead.name || displayPhone || 'lead')}
            className="text-red-400 p-2 bg-red-50 rounded-xl active:scale-90 transition-transform"
            aria-label={`Delete ${lead.name || displayPhone || 'lead'}`}
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>
    </div>
  )
})

// ─── Main component ──────────────────────────────────────────────────────────

export default function LeadsDashboard({
  pendingAction = null,
  onPendingActionHandled,
  incomingSharedLead = null,
  onClearSharedLead,
}) {
  const leads = useClientStore((state) => state.leads)
  const fetchLeads = useClientStore((state) => state.fetchLeads)
  const updateLead = useClientStore((state) => state.updateLead)
  const addLead = useClientStore((state) => state.addLead)
  const deleteLead = useClientStore((state) => state.deleteLead)
  const purgeOldLeads = useClientStore((state) => state.purgeOldLeads)

  const [loading, setLoading] = useState(true)
  const [purgingOld, setPurgingOld] = useState(false)
  const [showAddForm, setShowAddForm] = useState(false)
  const [newLeadName, setNewLeadName] = useState('')
  const [newLeadMobile, setNewLeadMobile] = useState('')
  const [isSavingLead, setIsSavingLead] = useState(false)
  const [isConnecting, setIsConnecting] = useState(false)
  const [isRemessaging, setIsRemessaging] = useState(false)
  const [isActionPanelOpen, setIsActionPanelOpen] = useState(false)

  // Call log & Android Share Target import modal
  const [callImportModalOpen, setCallImportModalOpen] = useState(false)
  const [activeImportData, setActiveImportData] = useState(null)

  useEffect(() => {
    if (incomingSharedLead) {
      setActiveImportData(incomingSharedLead)
      setCallImportModalOpen(true)
    }
  }, [incomingSharedLead])

  const handleCloseImportModal = useCallback(() => {
    setCallImportModalOpen(false)
    setActiveImportData(null)
    if (onClearSharedLead) onClearSharedLead()
  }, [onClearSharedLead])

  useEffect(() => {
    const unsub = fetchLeads()
    setLoading(false)
    return unsub
  }, [fetchLeads])

  // Derived counts — memoized, only recalculate when leads change
  const connectableLeads = useMemo(
    () => leads.filter((l) => isLeadUntagged(l) && Boolean(getLeadPhone(l))),
    [leads],
  )
  const untaggedCount = connectableLeads.length
  const noPhoneUntaggedCount = useMemo(
    () => leads.filter((l) => isLeadUntagged(l) && !getLeadPhone(l)).length,
    [leads],
  )
  const smsSentCount = useMemo(() => leads.filter((l) => l.Tag === 'SMS_SENT').length, [leads])

  // ── Handlers (stable references via useCallback) ────────────────────────

  const sendWhatsApp = useCallback((lead) => {
    const phone = getLeadPhone(lead)
    if (!phone) {
      toast.error('No valid phone number for WhatsApp')
      return
    }
    const msg = buildLeadWhatsAppMessage(lead)
    window.open(`https://wa.me/91${phone}?text=${encodeURIComponent(msg)}`, '_blank')
  }, [])

  const deleteLeadHandler = useCallback(
    (leadId, leadLabel) => {
      const undoTimeout = setTimeout(async () => {
        try {
          await deleteLead(leadId)
        } catch (error) {
          console.error('Failed to delete lead:', error)
          toast.error('Delete failed — please try again')
        }
      }, 3000)

      toast(
        (t) => (
          <span className="flex items-center gap-3 text-sm">
            <span>
              <strong>{leadLabel}</strong> deleted
            </span>
            <button
              className="text-orange-600 font-bold text-xs uppercase"
              onClick={() => {
                clearTimeout(undoTimeout)
                toast.dismiss(t.id)
                // Rollback: onSnapshot will restore the lead automatically
                // because we haven't actually deleted from Firestore yet
              }}
            >
              Undo
            </button>
          </span>
        ),
        { duration: 3000 },
      )
    },
    [deleteLead],
  )

  const saveManualLead = useCallback(
    async (e) => {
      e.preventDefault()
      const name = newLeadName.trim()

      // Normalize mobile number: strip non-digits (spaces, +, -, etc.)
      let mobile = newLeadMobile.replace(/\D/g, '')

      // Remove leading 0 if 11 digits
      if (mobile.length === 11 && mobile.startsWith('0')) {
        mobile = mobile.substring(1)
      }
      // Remove leading 91 country code if 12 digits
      else if (mobile.length === 12 && mobile.startsWith('91')) {
        mobile = mobile.substring(2)
      }

      if (!/^\d{10}$/.test(mobile)) {
        toast.error('Please enter a valid 10-digit mobile number')
        return
      }

      setIsSavingLead(true)
      try {
        const leadData = {
          name,
          mobile,
          source: 'manual',
          Tag: null,
        }
        await addLead(leadData)
        setNewLeadName('')
        setNewLeadMobile('')
        setShowAddForm(false)

        // Automatically open WhatsApp outreach with formatted greeting and direct links
        if (mobile && typeof window !== 'undefined' && typeof window.open === 'function') {
          const msg = buildLeadWhatsAppMessage(leadData)
          window.open(`https://wa.me/91${mobile}?text=${encodeURIComponent(msg)}`, '_blank')
        }
        toast.success('Lead added! WhatsApp greeting opened.')
      } catch (error) {
        console.error('Failed to add lead:', error)
        toast.error('Failed to add lead')
      } finally {
        setIsSavingLead(false)
      }
    },
    [newLeadName, newLeadMobile, addLead],
  )

  const closeAddForm = useCallback(() => {
    if (isSavingLead) return
    setShowAddForm(false)
    setNewLeadName('')
    setNewLeadMobile('')
  }, [isSavingLead])

  const connectTopFiveUntaggedLeads = useCallback(async () => {
    if (isConnecting) return
    setIsConnecting(true)
    try {
      // 1. Prioritize active leads from the store (already sorted by createdAt desc)
      let candidates = leads.filter(isLeadUntagged)

      // 2. If store doesn't have untagged leads, query Firestore with orderBy createdAt desc
      if (candidates.length === 0) {
        try {
          const q = query(collection(db, 'leads'), orderBy('createdAt', 'desc'), limit(100))
          const snapshot = await getDocs(q)
          candidates = snapshot.docs
            .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
            .filter(isLeadUntagged)
        } catch (_err) {
          const fallbackQ = query(collection(db, 'leads'), limit(100))
          const snapshot = await getDocs(fallbackQ)
          candidates = snapshot.docs
            .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
            .filter(isLeadUntagged)
        }
      }

      if (candidates.length === 0) {
        toast('No untagged leads found')
        return
      }

      const untaggedWithPhone = []
      const phonelessDocs = []

      for (const lead of candidates) {
        const mobile = getLeadPhone(lead)
        if (mobile) {
          if (untaggedWithPhone.length < 5) {
            untaggedWithPhone.push({ lead, mobile })
          }
        } else {
          phonelessDocs.push(lead)
        }
      }

      // Auto-tag phoneless leads with NO_PHONE so they never stall the queue or get falsely counted
      if (phonelessDocs.length > 0) {
        Promise.allSettled(
          phonelessDocs.slice(0, 20).map((d) =>
            updateDoc(doc(db, 'leads', d.id), {
              Tag: 'NO_PHONE',
            })
          )
        ).catch((err) => console.error('Failed to mark phoneless leads:', err))
      }

      if (untaggedWithPhone.length === 0) {
        toast('Untagged leads found, but none have a valid phone number (marked as NO_PHONE)')
        return
      }

      let sentCount = 0
      for (const item of untaggedWithPhone) {
        const { lead, mobile } = item
        await sendBackgroundSms({
          macroUrl: MACRO_URL,
          phone: mobile,
          message: buildInitialSmsMessage(),
        })
        await updateDoc(
          doc(db, 'leads', lead.id),
          buildInitialSmsUpdate({ lead, leadId: lead.id, now: new Date() }),
        )
        sentCount += 1
      }

      toast.success(`Connected ${sentCount} lead${sentCount > 1 ? 's' : ''}`)
    } catch (error) {
      console.error('Failed to connect leads:', error)
      toast.error('Failed to send SMS for leads')
    } finally {
      setIsConnecting(false)
    }
  }, [isConnecting, leads])

  const sendDueFollowUpSms = useCallback(async () => {
    if (isRemessaging) return
    setIsRemessaging(true)
    try {
      const q = query(collection(db, 'leads'), where('Tag', '==', 'SMS_SENT'), limit(100))
      const snapshot = await getDocs(q)

      if (snapshot.empty) {
        toast('No SMS sent leads found')
        return
      }

      const now = new Date()
      let sentCount = 0
      const processedMobiles = new Set()

      for (const leadDoc of snapshot.docs) {
        const lead = leadDoc.data()
        const mobile = getLeadPhone(lead)
        if (!mobile) {
          await updateLead(leadDoc.id, { Tag: 'NO_PHONE' })
          continue
        }

        const cleanPhone = String(mobile).replace(/\D/g, '')
        const last10 = cleanPhone.slice(-10)

        if (processedMobiles.has(last10)) {
          console.log(`Duplicate mobile ${last10} found in follow-up batch. Marking doc ${leadDoc.id} as FOLLOWUP_DONE.`)
          await updateLead(leadDoc.id, { Tag: 'FOLLOWUP_DONE' })
          continue
        }
        processedMobiles.add(last10)

        const context = getDueReminderContext(lead, now)
        if (!context) continue

        if (context.shouldMarkComplete) {
          await updateLead(leadDoc.id, { Tag: 'FOLLOWUP_DONE' })
          continue
        }

        await sendBackgroundSms({
          macroUrl: MACRO_URL,
          phone: mobile,
          message: buildFollowUpSmsMessage({ reminderDay: context.reminderDay }),
        })
        await updateLead(
          leadDoc.id,
          buildFollowUpUpdate({
            lead,
            reminderDay: context.reminderDay,
            nextStep: context.nextStep,
            now,
          }),
        )
        sentCount += 1
      }

      if (sentCount === 0) {
        toast('No follow-ups are due right now')
        return
      }
      toast.success(`Sent ${sentCount} follow-up SMS`)
    } catch (error) {
      console.error('Failed to send follow-up SMS:', error)
      toast.error('Failed to send due follow-up SMS')
    } finally {
      setIsRemessaging(false)
    }
  }, [isRemessaging, updateLead])

  const connectAndSendDueFollowUps = useCallback(async () => {
    if (isConnecting || isRemessaging) return
    setIsActionPanelOpen(true)
    await connectTopFiveUntaggedLeads()
    await sendDueFollowUpSms()
  }, [isConnecting, isRemessaging, connectTopFiveUntaggedLeads, sendDueFollowUpSms])

  useEffect(() => {
    if (!pendingAction) return

    const runPendingAction = async () => {
      setIsActionPanelOpen(true)
      if (pendingAction === 'connect') {
        await connectTopFiveUntaggedLeads()
      } else if (pendingAction === 'both') {
        await connectAndSendDueFollowUps()
      }
      if (onPendingActionHandled) onPendingActionHandled()
    }

    runPendingAction()
  }, [
    pendingAction,
    connectTopFiveUntaggedLeads,
    connectAndSendDueFollowUps,
    onPendingActionHandled,
  ])

  // ── Render ───────────────────────────────────────────────────────────────

  return (
    <div className="space-y-4 pb-24">
      {/* Header */}
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-black text-gray-800 tracking-tight">Leads</h2>
          <span className="bg-orange-100 text-orange-600 px-2.5 py-1 rounded-lg text-xs font-bold">
            {leads.length}
          </span>
          {leads.length > 0 && (
            <button
              type="button"
              disabled={purgingOld || leads.length <= 50}
              onClick={async () => {
                if (leads.length <= 50) return
                const purgeCount = leads.length - 50
                const confirmed = await showConfirmDialog({
                  title: 'Purge Old Leads?',
                  message: `Keep the latest 50 leads and purge ${purgeCount} older leads? This cannot be undone.`,
                  confirmText: 'Purge Leads',
                  variant: 'danger',
                })
                if (!confirmed) {
                  return
                }
                setPurgingOld(true)
                try {
                  let deleted = 0
                  if (typeof purgeOldLeads === 'function') {
                    deleted = await purgeOldLeads(50)
                  } else {
                    const older = leads.slice(50)
                    await Promise.all(older.map((l) => deleteLead(l.id)))
                    deleted = older.length
                  }
                  toast.success(`Purged ${deleted} older leads (kept latest 50)`)
                } catch (err) {
                  toast.error('Failed to purge older leads: ' + err.message)
                } finally {
                  setPurgingOld(false)
                }
              }}
              aria-label="Purge older leads and keep latest 50"
              title={
                leads.length <= 50
                  ? 'Keep latest 50 leads (nothing older to purge)'
                  : `Keep latest 50 leads & purge ${leads.length - 50} older`
              }
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Trash2 size={11} />
              <span>{purgingOld ? 'Purging...' : 'Purge'}</span>
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            setActiveImportData(null)
            setCallImportModalOpen(true)
          }}
          className="inline-flex items-center gap-1.5 bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200 text-xs font-bold px-3 py-1.5 rounded-xl active:scale-95 transition-all shadow-sm cursor-pointer"
          aria-label="Import lead from call log or clipboard"
          title="Import lead from call log or clipboard"
        >
          <PhoneCall size={14} className="text-orange-500" />
          <span>From Call / Paste</span>
        </button>
      </div>

      {/* Action Panel (Click to Expand / Collapse) */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden transition-all">
        {/* Click to expand toggle header */}
        <button
          type="button"
          onClick={() => setIsActionPanelOpen((prev) => !prev)}
          className="w-full px-4 py-3.5 flex items-center justify-between cursor-pointer select-none hover:bg-gray-50/80 transition-colors text-left"
          aria-expanded={isActionPanelOpen}
          aria-label="Toggle lead automations"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-orange-50 text-orange-500 flex items-center justify-center shrink-0">
              <Zap size={18} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <p className="text-sm font-black text-gray-900 leading-tight">
                  Lead Automations & SMS
                </p>
                {untaggedCount > 0 && (
                  <span className="bg-orange-100 text-orange-600 text-[10px] font-black px-2 py-0.5 rounded-full">
                    {untaggedCount} New
                  </span>
                )}
                {noPhoneUntaggedCount > 0 && (
                  <span className="bg-rose-100 text-rose-600 text-[10px] font-black px-2 py-0.5 rounded-full">
                    {noPhoneUntaggedCount} No Phone
                  </span>
                )}
                {smsSentCount > 0 && (
                  <span className="bg-blue-100 text-blue-600 text-[10px] font-black px-2 py-0.5 rounded-full">
                    {smsSentCount} In Follow-up
                  </span>
                )}
              </div>
              <p className="text-xs text-gray-400 mt-0.5 truncate">
                {isActionPanelOpen
                  ? 'Click to collapse options'
                  : 'Click to expand options (Connect, Re-message, Run Both)'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider hidden sm:inline">
              {isActionPanelOpen ? 'Collapse' : 'Expand'}
            </span>
            <ChevronDown
              size={16}
              className={`text-gray-400 transition-transform duration-200 ${
                isActionPanelOpen ? 'rotate-180 text-orange-500' : ''
              }`}
            />
          </div>
        </button>

        {/* Collapsible Action Rows */}
        {isActionPanelOpen && (
          <div className="border-t border-gray-100 animate-in fade-in duration-150">
            {/* Connect row */}
            <div className="flex items-center gap-4 px-4 py-3.5">
              <div className="flex-shrink-0 w-8 h-8 rounded-xl bg-orange-50 flex items-center justify-center">
                <Zap size={16} className="text-orange-500" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-gray-900 leading-tight">Connect New Leads</p>
                <p className="text-xs text-gray-400 mt-0.5">
                  {untaggedCount > 0
                    ? `Send SMS to top ${Math.min(untaggedCount, 5)} untagged leads`
                    : noPhoneUntaggedCount > 0
                    ? `${noPhoneUntaggedCount} untagged leads missing valid phone numbers`
                    : 'Send SMS to top 5 untagged leads'}
                </p>
              </div>
              {untaggedCount > 0 && (
                <span className="flex-shrink-0 bg-orange-100 text-orange-600 text-xs font-bold px-2 py-0.5 rounded-full">
                  {untaggedCount}
                </span>
              )}
              <button
                type="button"
                disabled={isConnecting || isRemessaging || (untaggedCount === 0 && noPhoneUntaggedCount === 0)}
                onClick={connectTopFiveUntaggedLeads}
                className="flex-shrink-0 inline-flex items-center gap-1.5 bg-orange-500 hover:bg-orange-600 active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-bold px-4 py-2 rounded-xl transition-all cursor-pointer"
              >
                {isConnecting ? (
                  <>
                    <ButtonSpinner />
                    <span>Connecting…</span>
                  </>
                ) : (
                  <span>{untaggedCount > 0 ? `Connect ${Math.min(untaggedCount, 5)}` : 'Connect'}</span>
                )}
              </button>
            </div>

            <div className="h-px bg-gray-100 mx-4" />

            {/* Re-message row */}
            <div className="flex items-center gap-4 px-4 py-3.5">
              <div className="flex-shrink-0 w-8 h-8 rounded-xl bg-blue-50 flex items-center justify-center">
                <RefreshCw size={16} className="text-blue-500" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-gray-900 leading-tight">Send Follow-ups</p>
                <p className="text-xs text-gray-400 mt-0.5">Deliver due follow-up messages</p>
              </div>
              {smsSentCount > 0 && (
                <span className="flex-shrink-0 bg-blue-100 text-blue-600 text-xs font-bold px-2 py-0.5 rounded-full">
                  {smsSentCount}
                </span>
              )}
              <button
                type="button"
                disabled={isConnecting || isRemessaging}
                onClick={sendDueFollowUpSms}
                className="flex-shrink-0 inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-bold px-4 py-2 rounded-xl transition-all cursor-pointer"
              >
                {isRemessaging ? (
                  <>
                    <ButtonSpinner />
                    <span>Sending…</span>
                  </>
                ) : (
                  <span>Re-message</span>
                )}
              </button>
            </div>

            <div className="h-px bg-gray-100 mx-4" />

            {/* Quick Action row */}
            <div className="flex items-center gap-4 px-4 py-3.5">
              <div className="flex-shrink-0 w-8 h-8 rounded-xl bg-violet-50 flex items-center justify-center">
                <RefreshCw size={16} className="text-violet-500" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-gray-900 leading-tight">Quick Action</p>
                <p className="text-xs text-gray-400 mt-0.5">Connect + send due follow-ups</p>
              </div>
              <button
                type="button"
                disabled={isConnecting || isRemessaging}
                onClick={connectAndSendDueFollowUps}
                className="flex-shrink-0 inline-flex items-center gap-1.5 bg-violet-600 hover:bg-violet-700 active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-bold px-4 py-2 rounded-xl transition-all cursor-pointer"
              >
                <span>Run Both</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Add Lead Modal */}
      {showAddForm && (
        <div
          role="presentation"
          className="fixed inset-0 bg-black/50 z-[1000] flex items-end md:items-center justify-center p-4"
          onClick={closeAddForm}
          onKeyDown={(e) => {
            if (e.key === 'Escape') closeAddForm()
          }}
        >
          <form
            role="presentation"
            onSubmit={saveManualLead}
            className="bg-white rounded-2xl w-full max-w-lg p-5 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black uppercase text-gray-800 tracking-wide">Add Lead</h3>
              <button
                type="button"
                onClick={closeAddForm}
                disabled={isSavingLead}
                className="text-gray-400 hover:text-gray-600 p-1 rounded-lg transition-colors disabled:opacity-40"
                aria-label="Close"
              >
                <svg
                  className="w-4 h-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="newLeadName"
                  className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1 block"
                >
                  Name (optional)
                </label>
                <input
                  id="newLeadName"
                  type="text"
                  value={newLeadName}
                  onChange={(e) => setNewLeadName(e.target.value)}
                  placeholder="e.g. Ravi Patel"
                  className="w-full p-3 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-orange-200 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="newLeadMobile"
                  className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1 block"
                >
                  Mobile *
                </label>
                <input
                  id="newLeadMobile"
                  required
                  type="tel"
                  value={newLeadMobile}
                  onChange={(e) => setNewLeadMobile(e.target.value)}
                  placeholder="e.g. +91 99259 97750 or 09925997750"
                  className="w-full p-3 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-orange-200 text-sm"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={closeAddForm}
                disabled={isSavingLead}
                className="px-4 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-xs uppercase transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSavingLead}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold text-xs uppercase disabled:opacity-60 transition-colors"
              >
                {isSavingLead ? (
                  <>
                    <ButtonSpinner />
                    <span>Saving…</span>
                  </>
                ) : (
                  'Save Lead'
                )}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Lead List */}
      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }, (_, i) => (
            <SkeletonCard key={i} />
          ))}
        </div>
      ) : leads.length === 0 ? (
        <div className="bg-white rounded-2xl border border-dashed border-gray-200 py-16 flex flex-col items-center gap-3">
          <Users size={40} className="text-gray-200" />
          <p className="text-sm font-bold text-gray-500">No leads yet</p>
          <p className="text-xs text-gray-400">Add your first lead using the + button</p>
        </div>
      ) : (
        <div className="space-y-2">
          {leads.map((lead) => (
            <LeadCard
              key={lead.id}
              lead={lead}
              onWhatsApp={sendWhatsApp}
              onDelete={deleteLeadHandler}
            />
          ))}
        </div>
      )}

      {/* FAB */}
      <button
        type="button"
        onClick={() => setShowAddForm((prev) => !prev)}
        className="fixed right-4 bottom-24 z-[998] h-14 w-14 rounded-full bg-orange-500 text-white flex items-center justify-center shadow-lg shadow-orange-300/50 active:scale-95 transition-all"
        aria-label="Manually add lead"
        title="Manually add lead"
      >
        <Plus size={24} strokeWidth={2.5} />
      </button>

      {/* Import from Call Log / Android Share Target Modal */}
      <ImportCallLogModal
        isOpen={callImportModalOpen}
        onClose={handleCloseImportModal}
        initialData={activeImportData}
      />
    </div>
  )
}
