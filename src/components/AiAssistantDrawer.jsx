import React, { useState, useRef, useEffect, useMemo } from 'react'
import {
  Sparkles,
  X,
  Send,
  Camera,
  Bot,
  User,
  Package,
  CheckCircle2,
  Truck,
  IndianRupee,
  Plus,
  Minus,
  MessageSquare,
  RotateCcw,
  Loader2,
  ClipboardList,
  Trash2,
  Zap,
  Check,
  ArrowRightLeft,
  UserPlus,
  CreditCard,
  Mic,
  MicOff,
  Volume2,
  MapPin,
  AtSign,
  ArrowLeft,
  Paperclip,
  Sun,
  Moon,
  Edit2,
  MessageCircle,
  ExternalLink,
  FileText,
  MessageSquarePlus,
  RefreshCw,
  Copy,
  ThumbsDown,
} from 'lucide-react'
import { getFunctions, httpsCallable } from 'firebase/functions'
import { collection, addDoc, updateDoc, deleteDoc, doc, serverTimestamp, Timestamp, getDocs, query as firestoreQuery, where, orderBy, limit } from 'firebase/firestore'
import toast from 'react-hot-toast'
import { app, db, auth } from '../firebase-config'
import { useClientStore } from '../store/clientStore'
import { WATER_SKUS, getSkuMeta } from '../constants/skus'
import { findMatchingSku } from '../utils/skuAliasUtils'
import { DEFAULT_ACCOUNTS, getAccountMeta } from '../constants/accounts'
import { processAiBillImage } from '../utils/aiImageHelper'
import {
  consolidateRetailSales,
  normalizeDateString,
  normalizeDeliveryTime,
  extractDeliveryTimeFromText,
} from '../utils/salesBatchUtils'
import { findMatchingClient, findMatchingClients, detectSurnameOnlySubstitution } from '../utils/clientMatchingUtils'
import {
  extractIndianMobileNumbers,
  selectClientPayloadForAi,
  tryBuildFastMobileOrder,
} from '../utils/mobileOrderFastPath'
import { ensureEnglishText, sanitizeClientForEnglish, isMerchantOrSelfName, normalizeDigits } from '../utils/textUtils'
import { extractGoogleMapsUrl, normalizeCoordinate, parseGoogleMapsLocation } from '../utils/locationUtils'
import { buildDispatchRosterPlan } from '../utils/rosterUtils'
import {
  getRecentSkuPrice,
  formatPaymentNarration,
  normalizeTimeToHHmm,
  getEffectiveOrderDate,
  getOrderBoxes,
  getOrderTotalAmount,
} from '../utils/orderUtils'
import {
  getMainMenuMessage,
  startChatbotFlow,
  advanceChatbotFlow,
  executeFlowSave,
  FLOW_TYPES,
} from '../utils/chatbotFlowEngine'
import {
  checkIsDayTime,
  buildHumanLikeFollowUpMessage,
  buildNewTaskAssignmentMessage,
  buildTaskWhatsAppUrl,
  recordTaskFollowUpHistory,
} from '../services/taskService'
import {
  sendBackgroundSms,
  normalizeIndianPhone,
  buildLeadWhatsAppMessage,
  buildInitialSmsMessage,
  getLeadPhone,
} from '../services/leadSmsService'
import {
  buildSimpleInvoicePdfFile,
  buildLedgerPdf,
  buildStaffStatementPdf,
  buildAccountsLedgerPdf,
  buildSalarySlipPdf,
  buildTabularReportPdf,
  shareOrDownloadPdf,
} from '../utils/pdf'
import { readIdbCache, writeIdbCache } from '../utils/idbCache'
import { showConfirmDialog, showPromptDialog } from '../utils/confirmDialog'
import {
  resolveLedgerDateRange,
  fetchCustomerLedgerData,
  fetchPaginatedDocs,
  getTxDate,
  getLedgerTxDelta,
} from '../utils/ledgerData'

export const AI_SESSION_STORAGE_KEY = 'anjani_ai_session_v1'
export const AI_UPLOADED_IMAGES_STORAGE_KEY = 'anjani_ai_uploaded_images_v1'

const getIstTodayStr = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())

const digitsOnly = (value) =>
  Array.from(normalizeDigits(String(value || '')))
    .filter((ch) => ch >= '0' && ch <= '9')
    .join('')

function readUploadedImagesFromSession() {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return []
    const raw = window.sessionStorage.getItem(AI_UPLOADED_IMAGES_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((img) => img && typeof img === 'object' && img.imageRefId && img.base64)
      .slice(-5)
  } catch {
    return []
  }
}

function persistUploadedImagesToSession(imagesList) {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return
    const list = Array.isArray(imagesList) ? imagesList.filter((img) => img && img.imageRefId && img.base64).slice(-3) : []
    if (list.length === 0) {
      window.sessionStorage.removeItem(AI_UPLOADED_IMAGES_STORAGE_KEY)
      return
    }
    try {
      window.sessionStorage.setItem(AI_UPLOADED_IMAGES_STORAGE_KEY, JSON.stringify(list))
    } catch {
      try {
        window.sessionStorage.setItem(AI_UPLOADED_IMAGES_STORAGE_KEY, JSON.stringify(list.slice(-1)))
      } catch {
        // Ignore quota / privacy mode errors
      }
    }
  } catch {
    // Ignore storage errors
  }
}

function readAiSessionState() {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null
    const raw = window.sessionStorage.getItem(AI_SESSION_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    return {
      ...parsed,
      messages: Array.isArray(parsed.messages)
        ? parsed.messages.map((m) => ({
            ...m,
            timestamp: m?.timestamp ? new Date(m.timestamp) : new Date(),
          }))
        : [],
    }
  } catch {
    return null
  }
}

const SPEECH_LANGUAGES = [
  { code: 'en-IN', label: 'English', short: 'EN', hint: 'English (India)' },
  { code: 'gu-IN', label: 'ગુજરાતી', short: 'GU', hint: 'Gujarati (ગુજરાત)' },
  { code: 'hi-IN', label: 'हिंदी', short: 'HI', hint: 'Hindi (भारत)' },
]

export default function AiAssistantDrawer({
  isOpen,
  onClose,
  onNavigateTab,
  onOpenPaymentModal,
  onOpenOrderModal,
  onOpenAddClient,
  onOpenEditClient,
  onOpenModal,
  onShareInvoice,
  initialMode,
  isPage = false,
}) {
  const fileInputRef = useRef(null)
  const messagesEndRef = useRef(null)
  const messagesContainerRef = useRef(null)
  const inputRef = useRef(null)
  const uploadedImagesRef = useRef(readUploadedImagesFromSession())

  const clients = useClientStore((state) => state.clients)
  const orders = useClientStore((state) => state.orders)
  const stockSummary = useClientStore((state) => state.stockSummary)
  const stockTotal = useClientStore((state) => state.stockTotal)
  const stockEntries = useClientStore((state) => state.stockEntries)
  const addStockBatch = useClientStore((state) => state.addStockBatch)
  const recalculateStockTotal = useClientStore((state) => state.recalculateStockTotal)
  const deleteStockEntry = useClientStore((state) => state.deleteStockEntry)
  const createBatchSales = useClientStore((state) => state.createBatchSales)
  const createBatchAccountEntries = useClientStore((state) => state.createBatchAccountEntries)
  const updateOrder = useClientStore((state) => state.updateOrder)
  const deleteOrder = useClientStore((state) => state.deleteOrder)
  const updateClient = useClientStore((state) => state.updateClient)
  const addClient = useClientStore((state) => state.addClient)
  const hasMoreClients = useClientStore((state) => state.hasMoreClients)
  const searchClientsRemote = useClientStore((state) => state.searchClientsRemote)
  const addPayment = useClientStore((state) => state.addPayment)
  const updatePaymentAccountEntry = useClientStore((state) => state.updatePaymentAccountEntry)
  const deletePayment = useClientStore((state) => state.deletePayment)
  const addOrder = useClientStore((state) => state.addOrder)
  const addExpense = useClientStore((state) => state.addExpense)
  const expenseCategories = useClientStore((state) => state.expenseCategories)
  const deleteAccountExpense = useClientStore((state) => state.deleteAccountExpense)
  const updateAccountExpense = useClientStore((state) => state.updateAccountExpense)
  const recordAccountTransfer = useClientStore((state) => state.recordAccountTransfer)
  const updateAccountTransfer = useClientStore((state) => state.updateAccountTransfer)
  const deleteAccountTransfer = useClientStore((state) => state.deleteAccountTransfer)
  const updateAccountBalanceDirect = useClientStore((state) => state.updateAccountBalanceDirect)
  const recordStaffAdvance = useClientStore((state) => state.recordStaffAdvance)
  const updateStaffTransaction = useClientStore((state) => state.updateStaffTransaction)
  const deleteStaffTransaction = useClientStore((state) => state.deleteStaffTransaction)
  const settleStaffSalary = useClientStore((state) => state.settleStaffSalary)
  const updateSalarySettlement = useClientStore((state) => state.updateSalarySettlement)
  const deleteSalarySettlement = useClientStore((state) => state.deleteSalarySettlement)
  const restoreExcessAdvance = useClientStore((state) => state.restoreExcessAdvance)
  const addStaffMember = useClientStore((state) => state.addStaffMember)
  const updateStaffProfile = useClientStore((state) => state.updateStaffProfile)
  const deleteStaffMember = useClientStore((state) => state.deleteStaffMember)
  const staffList = useClientStore((state) => state.staffList)
  const accountsSummary = useClientStore((state) => state.accountsSummary)
  const staffTransactions = useClientStore((state) => state.staffTransactions || [])
  const salarySettlements = useClientStore((state) => state.salarySettlements || [])
  const jobs = useClientStore((state) => state.jobs || [])
  const fetchJobs = useClientStore((state) => state.fetchJobs)
  const addStaffJob = useClientStore((state) => state.addStaffJob)
  const updateStaffJobStage = useClientStore((state) => state.updateStaffJobStage)
  const sendStaffJobFollowUp = useClientStore((state) => state.sendStaffJobFollowUp)
  const aiSettings = useClientStore((state) => state.aiSettings)
  const aiPrefillPrompt = useClientStore((state) => state.aiPrefillPrompt)
  const aiPrefillFile = useClientStore((state) => state.aiPrefillFile)
  const clearAiPrefill = useClientStore((state) => state.clearAiPrefill)
  const aiMemories = useClientStore((state) => state.aiMemories)
  const addAiMemory = useClientStore((state) => state.addAiMemory)
  const deleteAiMemory = useClientStore((state) => state.deleteAiMemory)
  const addAiFeedback = useClientStore((state) => state.addAiFeedback)
  const fetchAiFeedbacks = useClientStore((state) => state.fetchAiFeedbacks)
  const clearAllAiFeedbacks = useClientStore((state) => state.clearAllAiFeedbacks)
  const leads = useClientStore((state) => state.leads || [])
  const updateLead = useClientStore((state) => state.updateLead)
  const deleteLead = useClientStore((state) => state.deleteLead)
  const fetchLeads = useClientStore((state) => state.fetchLeads)

  const getAvailableStaffDirectory = () =>
    staffList && staffList.length > 0
      ? staffList
      : (DEFAULT_ACCOUNTS || [])
          .filter((a) => a.type === 'custody')
          .map((a) => ({ id: a.id, name: a.name || a.shortLabel || a.id, mobile: '' }))

  const resolveStaffMemberFromText = (rawText) => {
    const lower = String(rawText || '').toLowerCase().trim()
    if (!lower) return null
    const dir = getAvailableStaffDirectory()
    return (
      dir.find((s) => {
        const sid = String(s.id || '').toLowerCase()
        const sname = String(s.name || '').toLowerCase()
        return (sid && sid === lower) || (sname && sname === lower)
      }) ||
      dir.find((s) => {
        const sid = String(s.id || '').toLowerCase()
        const sname = String(s.name || '').toLowerCase()
        const firstToken = sname.split(/\s+/)[0]
        return (
          (sid && lower.includes(sid)) ||
          (sname && lower.includes(sname)) ||
          (firstToken && firstToken.length >= 3 && lower.includes(firstToken))
        )
      }) ||
      null
    )
  }

  // Dynamically builds all staff custody balance entries without hardcoding staff IDs
  const getCustodyAccountEntries = (balancesMap = accountsSummary) => {
    const summary = balancesMap || {}
    const dir = getAvailableStaffDirectory()
    const seen = new Set()
    const entries = []

    for (const s of dir) {
      if (!s || s.active === false) continue
      const id = String(s.id || '').trim()
      if (!id || id === 'counter' || id === 'bank' || seen.has(id)) continue
      seen.add(id)
      const label = s.name || getAccountMeta(id).shortLabel || id
      const bal = Number(summary[id] ?? summary[id.toLowerCase()] ?? 0)
      entries.push({ id, label, balance: bal })
    }

    for (const [key, rawVal] of Object.entries(summary)) {
      if (!key || key === 'counter' || key === 'bank' || seen.has(key)) continue
      if (typeof rawVal !== 'number' && Number.isNaN(Number(rawVal))) continue
      seen.add(key)
      entries.push({
        id: key,
        label: getAccountMeta(key).shortLabel || key,
        balance: Number(rawVal) || 0,
      })
    }

    return entries
  }

  // Zero-regex helper to resolve payment custody account ID from explicit value or text notes
  const resolvePaymentCustodyAccount = (rawAccountId, rawNotesText = '', method = '') => {
    const rawLower = String(rawAccountId || '').toLowerCase().trim()
    if (rawLower === 'bank' || rawLower === 'upi' || rawLower === 'online') return 'bank'
    if (rawLower === 'counter') return 'counter'
    if (rawAccountId) {
      const explicitStaff = resolveStaffMemberFromText(rawAccountId)
      if (explicitStaff?.id) return explicitStaff.id
    }
    const modeLower = String(method || '').toLowerCase().trim()
    if (modeLower !== 'online' && modeLower !== 'upi' && rawNotesText) {
      const staffFromNotes = resolveStaffMemberFromText(rawNotesText)
      if (staffFromNotes?.id) return staffFromNotes.id
    }
    return ''
  }

  const formatAccountDisplayLabel = (accountId) => {
    const cleanId = String(accountId || '').trim()
    if (!cleanId) return 'Counter Cash'
    if (cleanId === 'bank') return 'Bank / UPI'
    if (cleanId === 'counter') return 'Counter Cash'
    const matchedStaff = resolveStaffMemberFromText(cleanId)
    if (matchedStaff?.name) return `${matchedStaff.name} (Staff Custody)`
    return getAccountMeta(cleanId).name || cleanId
  }
  const storePlacedAiDrafts = useClientStore((state) => state.placedAiDrafts || {})
  const markAiDraftPlaced = useClientStore((state) => state.markAiDraftPlaced)

  const [activeChatbotFlow, setActiveChatbotFlow] = useState(null)

  const [showFeedbackModal, setShowFeedbackModal] = useState(false)
  const [feedbackType, setFeedbackType] = useState('catering_sales')
  const [feedbackRating] = useState('positive')
  const [feedbackText, setFeedbackText] = useState('')
  const [feedbackSnippet, setFeedbackSnippet] = useState('')
  const [feedbackImage, setFeedbackImage] = useState(null)
  const feedbackFileInputRef = useRef(null)
  const [isSubmittingFeedback, setIsSubmittingFeedback] = useState(false)
  const [isCheckingFeedback, setIsCheckingFeedback] = useState(false)
  const [reportedBadOutputs, setReportedBadOutputs] = useState(() => {
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        return JSON.parse(window.sessionStorage.getItem('anjani_bad_outputs') || '{}')
      }
    } catch {
      // ignore
    }
    return {}
  })
  const [isReportingBadOutput, setIsReportingBadOutput] = useState(false)

  const [initialSessionCache] = useState(() => readAiSessionState())
  const [inputMessage, setInputMessage] = useState(() => initialSessionCache?.inputMessage || '')
  const [selectedFile, setSelectedFile] = useState(null)
  const [extraFiles, setExtraFiles] = useState([])
  const [filePreview, setFilePreview] = useState(null)
  const [loading, setLoading] = useState(false)
  const [isSalesMode, setIsSalesMode] = useState(false)
  const [isPaymentMode, setIsPaymentMode] = useState(false)
  const [isClientMode, setIsClientMode] = useState(false)
  const [isAccountsMode, setIsAccountsMode] = useState(false)
  const [inwardedBills, setInwardedBills] = useState(() => initialSessionCache?.inwardedBills || {})
  const [loggedBillExpenses, setLoggedBillExpenses] = useState({})
  const [processedSalesBatches, setProcessedSalesBatches] = useState(() => initialSessionCache?.processedSalesBatches || {})
  const [createdClients, setCreatedClients] = useState(() => initialSessionCache?.createdClients || {})
  const [recordedPayments, setRecordedPayments] = useState(() => initialSessionCache?.recordedPayments || {})
  const [recordedExpenses, setRecordedExpenses] = useState(() => initialSessionCache?.recordedExpenses || {})
  const [recordedAdvances, setRecordedAdvances] = useState(() => initialSessionCache?.recordedAdvances || {})
  const [placedOrders, setPlacedOrders] = useState(() => initialSessionCache?.placedOrders || {})
  const placedOrdersRef = useRef(initialSessionCache?.placedOrders || {})
  const [executedCompounds, setExecutedCompounds] = useState(() => initialSessionCache?.executedCompounds || {})
  const [executingCompoundId, setExecutingCompoundId] = useState(null)
  const inFlightActionsRef = useRef(new Set())
  const completedActionsRef = useRef(new Set())
  const msgSeqRef = useRef(0)
  const nextMsgId = (prefix = 'asst') => `${prefix}-${Date.now()}-${++msgSeqRef.current}`
  const [inFlightActions, setInFlightActions] = useState({})

  // Synchronously prevents duplicate submissions from rapid double-taps before React re-renders
  const runIdempotentAction = async (actionKey, fn, { alreadyDone = false } = {}) => {
    if (
      !actionKey ||
      alreadyDone ||
      completedActionsRef.current.has(actionKey) ||
      inFlightActionsRef.current.has(actionKey)
    ) {
      return undefined
    }
    inFlightActionsRef.current.add(actionKey)
    setInFlightActions((prev) => ({ ...prev, [actionKey]: true }))
    try {
      const res = await fn()
      if (res !== false) {
        completedActionsRef.current.add(actionKey)
      }
      return res
    } finally {
      inFlightActionsRef.current.delete(actionKey)
      setInFlightActions((prev) => {
        if (!prev[actionKey]) return prev
        const next = { ...prev }
        delete next[actionKey]
        return next
      })
    }
  }
  const [createdTasks, setCreatedTasks] = useState({})
  const [, setSentFollowUps] = useState({})
  const [sendingFollowUpId, setSendingFollowUpId] = useState(null)
  const [editingDraftTexts, setEditingDraftTexts] = useState({})
  const [editingDraftIds, setEditingDraftIds] = useState({})
  const [sentOrderReminders, setSentOrderReminders] = useState({})
  const [sendingReminderId, setSendingReminderId] = useState(null)
  const [editingReminderTexts, setEditingReminderTexts] = useState({})
  const [editingReminderIds, setEditingReminderIds] = useState({})
  const [sentClientMessages, setSentClientMessages] = useState({})
  const [, setSentInvoices] = useState({})
  const [, setSentRosters] = useState({})

  const [messages, setMessages] = useState(() => initialSessionCache?.messages || [])

  // Hydrate persistent AI chat thread from IndexedDB if sessionStorage was cleared (e.g. phone restart)
  useEffect(() => {
    if (initialSessionCache) return
    let active = true
    readIdbCache(AI_SESSION_STORAGE_KEY)
      .then((cached) => {
        if (!active || !cached || typeof cached !== 'object') return
        if (Array.isArray(cached.messages) && cached.messages.length > 0) {
          setMessages((prev) => (prev.length === 0 ? cached.messages : prev))
        }
        if (cached.inputMessage) setInputMessage((prev) => prev || cached.inputMessage)
        if (cached.placedOrders) {
          placedOrdersRef.current = { ...cached.placedOrders, ...placedOrdersRef.current }
          setPlacedOrders((prev) => ({ ...cached.placedOrders, ...prev }))
        }
        if (cached.recordedPayments) setRecordedPayments((prev) => ({ ...cached.recordedPayments, ...prev }))
        if (cached.recordedExpenses) setRecordedExpenses((prev) => ({ ...cached.recordedExpenses, ...prev }))
        if (cached.recordedAdvances) setRecordedAdvances((prev) => ({ ...cached.recordedAdvances, ...prev }))
        if (cached.createdClients) setCreatedClients((prev) => ({ ...cached.createdClients, ...prev }))
        if (cached.inwardedBills) setInwardedBills((prev) => ({ ...cached.inwardedBills, ...prev }))
        if (cached.processedSalesBatches) setProcessedSalesBatches((prev) => ({ ...cached.processedSalesBatches, ...prev }))
        if (cached.executedCompounds) setExecutedCompounds((prev) => ({ ...cached.executedCompounds, ...prev }))
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [initialSessionCache])

  // Preserve active AI chat & typed draft across Android OS background memory discards + restarts
  useEffect(() => {
    try {
      const hasState = (messages && messages.length > 0) || Boolean(inputMessage)
      if (!hasState) {
        if (typeof window !== 'undefined' && window.sessionStorage) {
          window.sessionStorage.removeItem(AI_SESSION_STORAGE_KEY)
        }
        writeIdbCache(AI_SESSION_STORAGE_KEY, null).catch(() => {})
        return
      }
      const serializableMessages = (messages || []).slice(-30).map((m) => {
        const nextMsg = { ...m }
        if (typeof nextMsg.imagePreview === 'string' && nextMsg.imagePreview.length > 120000) {
          nextMsg.imagePreview = null
        }
        return nextMsg
      })
      const sessionSnapshot = {
        inputMessage,
        messages: serializableMessages,
        placedOrders,
        recordedPayments,
        recordedExpenses,
        recordedAdvances,
        createdClients,
        inwardedBills,
        processedSalesBatches,
        executedCompounds,
      }
      if (typeof window !== 'undefined' && window.sessionStorage) {
        window.sessionStorage.setItem(AI_SESSION_STORAGE_KEY, JSON.stringify(sessionSnapshot))
      }
      writeIdbCache(AI_SESSION_STORAGE_KEY, sessionSnapshot).catch(() => {})
    } catch {
      // Ignore quota / privacy mode errors
    }
  }, [
    inputMessage,
    messages,
    placedOrders,
    recordedPayments,
    recordedExpenses,
    recordedAdvances,
    createdClients,
    inwardedBills,
    processedSalesBatches,
    executedCompounds,
  ])

  const [isDictating, setIsDictating] = useState(false)
  const dictatingActiveRef = useRef(false)
  const speechLang = 'en-IN'
  const recognitionRef = useRef(null)
  const speechBaseTextRef = useRef('')

  useEffect(() => {
    return () => {
      dictatingActiveRef.current = false
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort ? recognitionRef.current.abort() : recognitionRef.current.stop()
        } catch {
          // ignore
        }
      }
    }
  }, [])

  useEffect(() => {
    if (!isOpen) {
      if (dictatingActiveRef.current) {
        stopDictation()
      }
    }
  }, [isOpen])

  useEffect(() => {
    const unsubJobs = fetchJobs?.()
    const unsubLeads = fetchLeads?.()
    return () => {
      unsubJobs?.()
      unsubLeads?.()
    }
  }, [fetchJobs, fetchLeads])

  const handleOpenFeedbackForMessage = (msg) => {
    let snippet = ''
    let type = 'general'
    if (msg) {
      if (msg.type === 'retail_sales') {
        type = 'catering_sales'
        const count = msg.data?.sales?.length || 0
        const names = (msg.data?.sales || [])
          .map((s) => s.clientName)
          .filter(Boolean)
          .slice(0, 3)
          .join(', ')
        snippet = `Retail/Catering: ${count} orders (${names})`
      } else if (msg.type === 'order_draft') {
        type = 'order_draft'
        snippet = `Order: ${msg.data?.clientName || 'Customer'} - ${msg.data?.qty || 0} ${msg.data?.sku || ''}`
      } else if (msg.type === 'receive_payment') {
        type = 'receive_payment'
        snippet = `Payment: ₹${msg.data?.amount || 0} from ${msg.data?.payerName || 'Client'}`
      } else {
        snippet = String(msg.text || '').slice(0, 120)
      }
    }
    setFeedbackSnippet(snippet)
    setFeedbackType(type)
    setShowFeedbackModal(true)
  }

  const lastAssistantMessage = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].sender === 'assistant') {
        return messages[i]
      }
    }
    return null
  }, [messages])

  const getPlacedOrderForMsg = (msgId) =>
    (msgId
      ? (placedOrdersRef.current[msgId] || placedOrders[msgId] || storePlacedAiDrafts?.[msgId])
      : null) || null

  const recordPlacedOrder = (msgId, placedRecord) => {
    if (!msgId || !placedRecord) return
    placedOrdersRef.current = { ...placedOrdersRef.current, [msgId]: placedRecord }
    completedActionsRef.current.add(`order:${msgId}`)
    setPlacedOrders((prev) => ({ ...prev, [msgId]: placedRecord }))
    markAiDraftPlaced?.(msgId, placedRecord)
  }

  // Check if assistant message holds an interactive draft awaiting Save/Confirm
  const isUnconfirmedDraftMsg = (msg) => {
    if (!msg) return false
    if (msg.type === 'order_draft_updated') {
      return msg.data?.draftMsgId ? !getPlacedOrderForMsg(msg.data.draftMsgId) : true
    }
    if (!msg.data) return false
    if (msg.type === 'order_draft') return !getPlacedOrderForMsg(msg.id)
    if (msg.type === 'receive_payment') return !recordedPayments[msg.paymentId || msg.id]
    if (msg.type === 'compound_action') return !executedCompounds[msg.compoundId || msg.id]
    if (msg.type === 'create_client') return !createdClients[msg.clientId || msg.id]
    if (msg.type === 'vendor_bill') return !inwardedBills[msg.id]
    if (msg.type === 'retail_sales') return !processedSalesBatches[msg.id]
    if (msg.type === 'accounts_cash') return !processedSalesBatches[msg.id] && !recordedExpenses[msg.id]
    if (msg.type === 'record_expense') return !recordedExpenses[msg.expenseId || msg.id]
    if (msg.type === 'staff_advance') return !recordedAdvances[msg.id]
    return false
  }

  const IMPERATIVE_CHIP_ACTIONS = new Set([
    'confirm_latest_payment',
    'confirm_latest_expense',
    'save_celebration_now',
    'pick_phone_contact',
    'pick_contact_celebration',
    'pick_contact_lead',
    'open_order_modal',
    'open_add_client_modal',
    'book_order',
    'download_invoice_pdf',
    'open_feedback_modal',
    'manual_feedback_check',
    'clear_all_feedback',
    'confirm_delete_order',
    'confirm_delete_staff',
  ])

  const IMPERATIVE_CHIP_PREFIXES = ['open_url:', 'create_order:', 'share_invoice:']

  const isImperativeChip = (chip) => {
    if (!chip) return false
    if (chip.isPrimary === true || chip.isImperative === true) return true
    const act = chip.action
    if (typeof act !== 'string' || !act) return false
    return IMPERATIVE_CHIP_ACTIONS.has(act) || IMPERATIVE_CHIP_PREFIXES.some((prefix) => act.startsWith(prefix))
  }

  // Cards with built-in interactive action bars never render duplicate floating top chips
  const SELF_CONTAINED_ACTION_CARDS = new Set([
    'dispatch_roster',
    'invoice_ready',
    'statement_ready',
    'order_draft',
    'receive_payment',
    'create_client',
    'staff_advance',
  ])

  const shouldShowAiFollowUps = (msg, lastAsstMsg) =>
    Boolean(
      msg &&
      msg.sender === 'assistant' &&
      msg === lastAsstMsg &&
      !isUnconfirmedDraftMsg(msg) &&
      Array.isArray(msg.followUps) &&
      msg.followUps.length > 0
    )

  const getVisibleMessageChips = (msg, _lastAsstMsg) => {
    if (!Array.isArray(msg?.chips) || msg.chips.length === 0) return []
    const isConfirmedDraft =
      (msg.type === 'receive_payment' && Boolean(recordedPayments[msg.paymentId || msg.id])) ||
      (msg.type === 'order_draft' && Boolean(getPlacedOrderForMsg(msg.id))) ||
      (msg.type === 'create_client' && Boolean(createdClients[msg.clientId || msg.id]))
    if (isConfirmedDraft) return []
    if (!msg.isMainMenu && msg.data && SELF_CONTAINED_ACTION_CARDS.has(msg.type)) {
      return []
    }
    if (!isUnconfirmedDraftMsg(msg) && Array.isArray(msg.followUps) && msg.followUps.length > 0 && !msg.flowState) {
      return msg.chips.filter((c) => isImperativeChip(c))
    }
    return msg.chips
  }

  const handleReportBadOutput = async (targetMsg) => {
    if (!targetMsg || targetMsg.sender !== 'assistant') return
    const msgKey = targetMsg.id || String(targetMsg.timestamp || targetMsg.text || 'msg')
    if (reportedBadOutputs[msgKey]) {
      toast('Output already marked as bad output.', { icon: 'ℹ️' })
      return
    }

    setIsReportingBadOutput(true)
    try {
      // Find the user query that triggered this assistant message
      const msgIndex = messages.findIndex((m) => m.id === targetMsg.id)
      let userPromptText = ''
      let userPromptImage = null
      if (msgIndex > 0) {
        for (let i = msgIndex - 1; i >= 0; i--) {
          if (messages[i].sender === 'user') {
            userPromptText = String(messages[i].text || '')
            userPromptImage = messages[i].imagePreview || null
            break
          }
        }
      }

      // Capture recent conversation context (last 6 messages)
      const recentChat = (messages || [])
        .slice(Math.max(0, msgIndex - 5), msgIndex + 1)
        .map((m) => ({
          sender: m.sender,
          text: String(m.text || '').slice(0, 500),
          type: m.type || null,
          dataSummary: m.data ? JSON.stringify(m.data).slice(0, 300) : null,
          timestamp: m.timestamp instanceof Date ? m.timestamp.toISOString() : (m.timestamp || null),
        }))

      const now = new Date()
      const istNow = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'full',
        timeStyle: 'medium',
      }).format(now)
      const istToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now)
      const istTomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
        new Date(now.getTime() + 24 * 60 * 60 * 1000)
      )

      let safeData = null
      if (targetMsg.data) {
        try {
          safeData = JSON.parse(JSON.stringify(targetMsg.data, (k, v) => (typeof v === 'function' ? undefined : v)))
        } catch {
          safeData = { summary: String(targetMsg.data) }
        }
      }

      const snippet = String(targetMsg.text || targetMsg.type || 'AI Output').slice(0, 200)

      const feedbackPayload = {
        rating: 'negative',
        tag: 'bad_output',
        category: 'bad_output',
        type: targetMsg.type || 'general_response',
        message: `Thumbs Down (Bad Output): User rejected AI output for query: "${userPromptText || 'unknown'}".`,
        userQuery: userPromptText,
        hasUserImage: Boolean(userPromptImage),
        rawSnippet: snippet,
        badOutput: {
          id: targetMsg.id || null,
          type: targetMsg.type || 'chat_reply',
          text: String(targetMsg.text || '').slice(0, 1000),
          data: safeData,
          modelUsed: targetMsg.modelUsed || aiSettings?.activeModel || 'gemini-4-hydrogen',
          timestamp: targetMsg.timestamp instanceof Date ? targetMsg.timestamp.toISOString() : (targetMsg.timestamp || null),
        },
        recentChat,
        runtimeContext: {
          istNow,
          istToday,
          istTomorrow,
          url: typeof window !== 'undefined' ? window.location.href : '',
          activeTab: 'ai',
          totalOrders: orders?.length || 0,
          totalClients: clients?.length || 0,
        },
        status: 'pending_review',
        submittedAt: now.toISOString(),
        sessionRef: 'conversation://2fe98da8-c236-4285-8f51-3bc6624c743b',
      }

      await addAiFeedback?.(feedbackPayload)

      setReportedBadOutputs((prev) => {
        const next = { ...prev, [msgKey]: true }
        try {
          if (typeof window !== 'undefined' && window.sessionStorage) {
            window.sessionStorage.setItem('anjani_bad_outputs', JSON.stringify(next))
          }
        } catch {
          // ignore storage error
        }
        return next
      })

      toast.success(
        (t) => (
          <div className="flex items-center justify-between gap-3 text-xs">
            <span>👎 Marked as bad output & sent to Firebase!</span>
            <button
              type="button"
              onClick={() => {
                toast.dismiss(t.id)
                handleOpenFeedbackForMessage(targetMsg)
              }}
              className="font-black text-[#ff9900] underline hover:text-amber-600 shrink-0"
            >
              Add Note
            </button>
          </div>
        ),
        { id: `bad-out-${msgKey}`, duration: 5000, icon: '👎' }
      )
    } catch (err) {
      console.error('Failed to report bad output:', err)
      toast.error('Failed to save feedback to Firebase: ' + (err.message || 'Error'))
    } finally {
      setIsReportingBadOutput(false)
    }
  }

  const handleReportLatestBadOutput = () => {
    if (lastAssistantMessage) {
      handleReportBadOutput(lastAssistantMessage)
    } else {
      toast('No AI output to report yet.', { icon: 'ℹ️' })
    }
  }

  const handleClearFeedbackImage = () => {
    setFeedbackImage(null)
    if (feedbackFileInputRef.current) {
      feedbackFileInputRef.current.value = ''
    }
  }

  const handleFeedbackFileSelect = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    const isImage =
      (file.type && file.type.startsWith('image/')) ||
      /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(file.name)
    if (!isImage) {
      toast.error('Please select an image file (PNG, JPG, WebP, etc.)')
      return
    }
    try {
      toast.loading('Processing screenshot...', { id: 'fb-img-proc' })
      const processed = await processAiBillImage(file, 800, 0.7)
      toast.dismiss('fb-img-proc')
      setFeedbackImage(processed)
      toast.success('Screenshot attached!', { icon: '📸' })
    } catch (err) {
      toast.dismiss('fb-img-proc')
      toast.error('Failed to process image: ' + err.message)
    }
  }

  const handleFeedbackPaste = async (e) => {
    const items = e.clipboardData?.items
    if (!items) return
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file) {
          e.preventDefault()
          try {
            toast.loading('Processing screenshot...', { id: 'fb-img-proc' })
            const processed = await processAiBillImage(file, 800, 0.7)
            toast.dismiss('fb-img-proc')
            setFeedbackImage(processed)
            toast.success('Screenshot pasted from clipboard!', { icon: '📸' })
          } catch (err) {
            toast.dismiss('fb-img-proc')
            toast.error('Failed to process pasted screenshot: ' + err.message)
          }
          break
        }
      }
    }
  }

  const handleSubmitFeedback = async (e) => {
    e?.preventDefault()
    if (!feedbackText.trim() && !feedbackImage) {
      toast.error('Please enter your feedback comments or attach a screenshot')
      return
    }
    setIsSubmittingFeedback(true)
    try {
      // Map recent chat messages so the feedback carries full conversation context to improve AI responses
      const recentChat = (messages || [])
        .slice(-6)
        .map((m) => ({
          sender: m.sender,
          text: String(m.text || '').slice(0, 500),
          type: m.type || null,
          dataSummary: m.data ? JSON.stringify(m.data).slice(0, 300) : null,
          timestamp: m.timestamp instanceof Date ? m.timestamp.toISOString() : m.timestamp || null,
        }))

      const effectiveMessage =
        feedbackText.trim() || (feedbackImage ? 'Screenshot attached for visual review and enhancement' : '')

      await addAiFeedback?.({
        type: feedbackType,
        rating: feedbackRating,
        message: effectiveMessage,
        attachmentUrl: feedbackImage?.dataUrl || null,
        attachmentName: feedbackImage?.fileName || null,
        screenshotDataUrl: feedbackImage?.dataUrl || null,
        screenshotBase64: feedbackImage?.base64 || null,
        rawSnippet: feedbackSnippet || (recentChat.length > 0 ? recentChat[recentChat.length - 1].text : ''),
        recentChat,
        sessionRef: 'conversation://2fe98da8-c236-4285-8f51-3bc6624c743b',
        url: typeof window !== 'undefined' ? window.location.href : '',
        status: 'pending_review',
        submittedAt: new Date().toISOString(),
      })

      toast.success(
        feedbackImage
          ? 'Feedback & screenshot saved to Firebase! Stored for review.'
          : 'Feedback saved to Firebase! Stored for review.',
        { icon: '📝', duration: 2500 }
      )
      setFeedbackText('')
      setFeedbackSnippet('')
      handleClearFeedbackImage()
      setInputMessage('')
      setShowFeedbackModal(false)
    } catch (err) {
      toast.error('Failed to submit feedback: ' + err.message)
    } finally {
      setIsSubmittingFeedback(false)
    }
  }

  const handleTriggerFeedbackCheck = async () => {
    setIsCheckingFeedback(true)
    try {
      toast.loading('Checking feedback queue in Firebase...', { id: 'manual-fb-check' })
      const list = (await fetchAiFeedbacks?.()) || []
      const pending = list.filter(
        (f) => f.status === 'pending_review' || f.status === 'pending_weekly_review' || f.status === 'pending'
      )

      if (pending.length === 0) {
        toast.success('Feedback queue up to date! 0 pending items.', {
          id: 'manual-fb-check',
          icon: '✅',
        })
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: `✅ **Feedback Queue Status**:\n\nAll caught up! There are **0 pending feedback requests** in Firestore.\n\nAny feedback or screenshot you submit is saved safely to Firebase for developer review and implementation.`,
            type: 'feedback_status',
            chips: [{ label: 'Submit Feedback', action: 'open_feedback_modal' }],
            isLocal: true,
            timestamp: new Date(),
          },
        ])
      } else {
        toast.success(`Found ${pending.length} pending feedback item(s) in queue.`, {
          id: 'manual-fb-check',
          icon: '📋',
        })
        setShowFeedbackModal(false)

        const summaryLines = pending
          .map(
            (f, i) =>
              `${i + 1}. **"${f.message}"**${f.attachmentUrl ? ' 📸 [Screenshot Attached]' : ''}`
          )
          .join('\n')

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: `📋 **Found ${pending.length} Pending Feedback Request(s) in Queue**:\n\n${summaryLines}\n\n*These feedback items are safely stored in Firebase and will be addressed by your developer in chat.*`,
            type: 'feedback_status',
            chips: [
              { label: 'Submit Feedback', action: 'open_feedback_modal' },
              { label: 'Check Again', action: 'manual_feedback_check' },
              { label: '🗑️ Clear Queue', action: 'clear_all_feedback', isDestructive: true },
            ],
            isLocal: true,
            timestamp: new Date(),
          },
        ])
      }
    } catch (err) {
      toast.error('Failed to check feedback: ' + (err.message || 'Network error'), {
        id: 'manual-fb-check',
      })
    } finally {
      setIsCheckingFeedback(false)
    }
  }

  const handleClearAllFeedbacks = async () => {
    try {
      toast.loading('Clearing all AI feedbacks from Firebase...', { id: 'clear-fb' })
      await clearAllAiFeedbacks?.()
      setReportedBadOutputs({})
      try {
        if (typeof window !== 'undefined' && window.sessionStorage) {
          window.sessionStorage.removeItem('anjani_bad_outputs')
        }
      } catch {
        // ignore
      }
      toast.success('All AI feedbacks have been cleared from Firebase!', { id: 'clear-fb' })
      setShowFeedbackModal(false)
      setMessages((prev) => [
        ...prev,
        {
          id: 'asst-' + Date.now(),
          sender: 'assistant',
          text: `🗑️ **All AI Feedbacks Cleared**\n\nThe feedback queue in Firebase has been completely cleared. You now have a fresh slate!`,
          type: 'feedback_status',
          chips: [
            { label: 'Submit Feedback', action: 'open_feedback_modal' },
            { label: 'Check Queue', action: 'manual_feedback_check' },
          ],
          isLocal: true,
          timestamp: new Date(),
        },
      ])
    } catch (err) {
      console.error('Failed to clear feedbacks:', err)
      toast.error('Failed to clear feedbacks: ' + (err.message || 'Error'), { id: 'clear-fb' })
    }
  }

  useEffect(() => {
    if (isOpen && initialMode) {
      setIsSalesMode(initialMode === 'retail_sales')
      setIsPaymentMode(initialMode === 'receive_payment')
      setIsClientMode(initialMode === 'create_client')
      setIsAccountsMode(initialMode === 'accounts_cash')
    }
  }, [isOpen, initialMode])

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.style.height = 'auto'
      inputRef.current.style.height = `${Math.min(inputRef.current.scrollHeight, 140)}px`
    }
  }, [inputMessage])

  const stopDictation = () => {
    dictatingActiveRef.current = false
    setIsDictating(false)
    toast.dismiss('voice-rec')
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort ? recognitionRef.current.abort() : recognitionRef.current.stop()
      } catch (_err) {
        // Ignore speech recognition abort errors
      }
      recognitionRef.current = null
    }
  }

  const startDictation = (langCode = speechLang) => {
    const SpeechRec = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition)
    if (!SpeechRec) {
      toast.error('Voice input is not supported in this browser. Please use Chrome or Edge.')
      return
    }

    try {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort ? recognitionRef.current.abort() : recognitionRef.current.stop()
        } catch (_err) {
          // Ignore speech recognition abort errors
        }
        recognitionRef.current = null
      }

      const recognition = new SpeechRec()
      recognition.continuous = false
      recognition.interimResults = true
      recognition.lang = langCode

      const baseText = inputMessage.trim()
      speechBaseTextRef.current = baseText

      const targetLang = SPEECH_LANGUAGES.find((l) => l.code === langCode) || { label: 'English' }

      dictatingActiveRef.current = true
      setIsDictating(true)

      recognition.onstart = () => {
        toast(`Dictating in ${targetLang.label}... Speak now`, {
          icon: '🎙️',
          id: 'voice-rec',
          duration: 2500,
        })
      }

      recognition.onresult = (event) => {
        let fullTranscript = ''
        for (let i = 0; i < event.results.length; i++) {
          fullTranscript += event.results[i][0].transcript
        }
        const spoken = fullTranscript.trim()
        if (spoken) {
          const base = speechBaseTextRef.current
          setInputMessage(base ? `${base} ${spoken}` : spoken)
        }
      }

      recognition.onerror = (e) => {
        toast.dismiss('voice-rec')
        if (e.error !== 'no-speech' && e.error !== 'aborted') {
          console.warn('Dictation speech error:', e.error)
        }
        dictatingActiveRef.current = false
        setIsDictating(false)
      }

      recognition.onend = () => {
        toast.dismiss('voice-rec')
        dictatingActiveRef.current = false
        setIsDictating(false)
        recognitionRef.current = null
        inputRef.current?.focus()
      }

      recognitionRef.current = recognition
      recognition.start()
    } catch (err) {
      toast.dismiss('voice-rec')
      toast.error('Could not start dictation microphone: ' + err.message)
      dictatingActiveRef.current = false
      setIsDictating(false)
    }
  }

  const toggleMic = () => {
    if (isDictating) {
      stopDictation()
    } else {
      startDictation(speechLang)
    }
  }

  useEffect(() => {
    if (!aiPrefillPrompt && !aiPrefillFile) return
    if (aiPrefillPrompt) {
      setInputMessage(aiPrefillPrompt)
    }
    if (aiPrefillFile) {
      setSelectedFile(aiPrefillFile)
      setFilePreview(aiPrefillFile.dataUrl || null)
      // Pure Auto mode: keep chips unselected so AI auto-detects from image content
      setIsClientMode(false)
      setIsSalesMode(false)
      setIsPaymentMode(false)
      setIsAccountsMode(false)
    }
    clearAiPrefill?.()
  }, [aiPrefillPrompt, aiPrefillFile, clearAiPrefill])

  useEffect(() => {
    if (messagesContainerRef.current) {
      if (typeof messagesContainerRef.current.scrollTo === 'function') {
        messagesContainerRef.current.scrollTo({
          top: messagesContainerRef.current.scrollHeight,
          behavior: 'smooth',
        })
      } else {
        messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight
      }
    }
  }, [messages, loading])

  const handleFileSelect = async (e) => {
    const selectedList = Array.from(e.target.files || []).slice(0, 4)
    if (selectedList.length === 0) return

    try {
      toast.loading(
        selectedList.length > 1
          ? `Optimizing ${selectedList.length} documents...`
          : 'Optimizing image tokens...',
        { id: 'compress-img' },
      )
      const processedList = await Promise.all(
        selectedList.map((f) => processAiBillImage(f, 1024, 0.75)),
      )
      toast.dismiss('compress-img')
      const [first, ...rest] = processedList
      setSelectedFile(first)
      setExtraFiles(rest)
      setFilePreview(first.dataUrl)
      // Reset chips to Pure Auto by default on file upload
      setIsClientMode(false)
      setIsSalesMode(false)
      setIsPaymentMode(false)
      setIsAccountsMode(false)
      if (processedList.length > 1) {
        const totalKb = processedList.reduce((sum, p) => sum + (Number(p.sizeKb) || 0), 0)
        toast.success(`${processedList.length} documents ready (~${totalKb} KB)`)
      } else {
        const label = first.isAudio ? 'Voice note' : 'Document'
        toast.success(`${label} ready (~${first.sizeKb} KB)`)
      }
    } catch (err) {
      toast.dismiss('compress-img')
      toast.error('Could not process media: ' + err.message)
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  // Autocomplete queries for @ (Clients) and / (SKUs)
  const atMatch = inputMessage.match(/@([a-zA-Z0-9\s]*)$/)
  const slashMatch = inputMessage.match(/\/([a-zA-Z0-9\s]*)$/)

  const matchingClients = atMatch
    ? clients
        .filter((c) => {
          const q = atMatch[1].trim().toLowerCase()
          if (!q) return true
          return (
            c.name?.toLowerCase().includes(q) ||
            c.mobile?.includes(q) ||
            c.location?.toLowerCase().includes(q) ||
            c.address?.toLowerCase().includes(q)
          )
        })
        .slice(0, 5)
    : []

  // Context client for SKU price lookup
  const contextClient = useMemo(() => {
    try {
      if (!Array.isArray(clients) || clients.length === 0) return null
      if (atMatch && atMatch[1]) {
        const q = atMatch[1].trim().toLowerCase()
        if (!q) return null
        return clients.find((c) => typeof c?.name === 'string' && c.name.toLowerCase().includes(q)) || null
      }
      const clean = inputMessage.trim().toLowerCase()
      if (!clean || clean.length < 2) return null
      return clients.find((c) => typeof c?.name === 'string' && c.name.trim().length > 1 && clean.includes(c.name.toLowerCase().trim())) || null
    } catch {
      return null
    }
  }, [inputMessage, atMatch, clients])

  // SKU list enriched with label, category, and recent order price
  const enrichedWaterSkus = useMemo(() => {
    return WATER_SKUS.map((s) => {
      let price = 0
      try {
        price = getRecentSkuPrice(s.id, orders, contextClient?.id)
      } catch {
        price = 0
      }
      return {
        ...s,
        name: s.label,
        category: `${s.brand} • ${s.unit}`,
        price,
      }
    })
  }, [orders, contextClient])

  const matchingSkus = slashMatch
    ? enrichedWaterSkus
        .filter((s) => {
          const q = slashMatch[1].trim().toLowerCase()
          if (!q) return true
          return (
            s.label.toLowerCase().includes(q) ||
            s.shortLabel.toLowerCase().includes(q) ||
            s.id.toLowerCase().includes(q) ||
            s.brand.toLowerCase().includes(q)
          )
        })
        .slice(0, 5)
    : []

  const handleSelectClient = (client) => {
    if (atMatch) {
      setInputMessage(inputMessage.replace(/@[a-zA-Z0-9\s]*$/, client.name + ' '))
    } else if (isSalesMode) {
      setInputMessage(client.name + ' ')
    } else if (isPaymentMode) {
      setInputMessage(`Received from ${client.name} `)
    } else {
      setInputMessage(client.name + ' ')
    }
    inputRef.current?.focus()
  }

  const handleSelectSku = (sku) => {
    const textToInsert = sku.label || sku.name
    if (slashMatch) {
      setInputMessage(inputMessage.replace(/\/([a-zA-Z0-9\s]*)$/, textToInsert + ' '))
    } else {
      setInputMessage((prev) => (prev ? `${prev.trim()} ${textToInsert} ` : `${textToInsert} `))
    }
    inputRef.current?.focus()
  }

  const buildStockSummaryPayload = ({ skuFilter = 'all', movementType = '', limitCount = 0 } = {}) => {
    const summary = stockSummary || {}
    const skuList = Array.isArray(WATER_SKUS) ? WATER_SKUS : []
    const requestedSku =
      skuFilter && String(skuFilter).toLowerCase() !== 'all'
        ? getSkuMeta(skuFilter)?.label || skuFilter
        : ''

    const rawStockItems = skuList
      .filter((s) => !requestedSku || s.label.toLowerCase() === requestedSku.toLowerCase())
      .map((s) => {
        const rawVal = summary[s.label]
        const qty =
          rawVal !== undefined && rawVal !== null
            ? Number(typeof rawVal === 'object' ? rawVal.currentStock : rawVal) || 0
            : (stockEntries || []).reduce((acc, entry) => {
                const entryLabel = getSkuMeta(entry.sku || 'Anjani 200ml')?.label
                return entryLabel === s.label ? acc + (Number(entry.qty) || 0) : acc
              }, 0)
        return {
          sku: s.id || s.label,
          label: s.label,
          unit: s.unit || 'Box',
          qty,
          color: s.color || '#2563eb',
        }
      })

    const nonZeroItems = !requestedSku ? rawStockItems.filter((item) => Number(item.qty) !== 0) : rawStockItems
    const stockItems = nonZeroItems.length > 0 ? nonZeroItems : rawStockItems

    const total = Number(stockTotal) || rawStockItems.reduce((sum, item) => sum + (Number(item.qty) || 0), 0)
    const rawMove = String(movementType || '').toLowerCase().trim()
    const normalizedMoveType = ['inward', 'outward', 'all'].includes(rawMove) && (Number(limitCount) > 0 || rawMove !== 'all') ? rawMove : ''
    const effectiveLimit = Number(limitCount) > 0 ? Number(limitCount) : (normalizedMoveType ? 5 : 0)

    let recentMovements = []
    if (effectiveLimit > 0 || normalizedMoveType) {
      let pool = Array.isArray(stockEntries) ? [...stockEntries] : []
      if (requestedSku) {
        pool = pool.filter(
          (e) => getSkuMeta(e.sku || 'Anjani 200ml')?.label?.toLowerCase() === requestedSku.toLowerCase(),
        )
      }
      if (normalizedMoveType === 'inward') {
        const additions = pool.filter((e) => Number(e.qty) > 0 && e.type !== 'reversal')
        pool = additions.length > 0 ? additions : pool.filter((e) => Number(e.qty) > 0)
      } else if (normalizedMoveType === 'outward') {
        pool = pool.filter((e) => Number(e.qty) < 0)
      }
      recentMovements = pool.slice(0, effectiveLimit || 5).map((e) => {
        const rawDate = e.date?.toDate
          ? e.date.toDate()
          : e.createdAt?.toDate
            ? e.createdAt.toDate()
            : (e.date || e.createdAt)
        let dateStr = ''
        if (rawDate instanceof Date && !Number.isNaN(rawDate.getTime())) {
          dateStr = rawDate.toLocaleDateString('en-IN')
        } else if (typeof rawDate === 'string' && rawDate.trim()) {
          dateStr = rawDate.trim()
        }
        return {
          id: e.id || `${e.sku}-${dateStr}-${e.qty}`,
          sku: getSkuMeta(e.sku || 'Anjani 200ml')?.label || e.sku || 'Anjani 200ml',
          qty: Number(e.qty) || 0,
          type: e.type || (Number(e.qty) > 0 ? 'addition' : 'dispatch'),
          narration: e.narration || e.note || 'Stock entry',
          date: dateStr || 'Recent',
        }
      })
    }

    let text =
      requestedSku && stockItems.length === 1
        ? `📦 **${stockItems[0].label} Stock**: **${stockItems[0].qty.toLocaleString('en-IN')}** ${stockItems[0].unit}`
        : `📦 **Warehouse Stock** — Total: **${total.toLocaleString('en-IN')}** units`
    if (effectiveLimit > 0 || normalizedMoveType) {
      const moveTitle =
        normalizedMoveType === 'inward'
          ? `Last ${recentMovements.length} Inward Entries`
          : normalizedMoveType === 'outward'
            ? `Last ${recentMovements.length} Outward Entries`
            : `Last ${recentMovements.length} Stock Movements`
      if (recentMovements.length > 0) {
        const moveLines = recentMovements
          .map((m) => `• **${m.qty > 0 ? '+' : ''}${m.qty}** ${m.sku} — ${m.narration} (${m.date})`)
          .join('\n')
        text = `📦 **${moveTitle}**${requestedSku ? ` (${requestedSku})` : ''}:\n${moveLines}\n\n• **Current Total Stock**: **${total.toLocaleString('en-IN')}** units`
      } else {
        text = `📦 No ${normalizedMoveType || 'stock'} movement entries found${requestedSku ? ` for **${requestedSku}**` : ''}.\n\n• **Current Total Stock**: **${total.toLocaleString('en-IN')}** units`
      }
    }

    return {
      text,
      type: 'stock_summary',
      data: {
        summary,
        total,
        stockItems,
        movementType: normalizedMoveType,
        movements: recentMovements,
      },
      chips: [
        { label: '📦 Book Order', value: 'book order' },
        { label: "📦 Today's Orders", action: 'query_orders' },
        { label: '🚚 Inward Stock', value: 'add 100 boxes 200ml to production' },
      ],
    }
  }

  const handleConfirmExpenseDraft = async (targetMsg = null) => {
    const expMsg =
      targetMsg ||
      [...messages]
        .reverse()
        .find((m) => m.type === 'record_expense' && m.data && !recordedExpenses[m.expenseId || m.id])
    if (!expMsg || !expMsg.data) {
      toast.info('No pending expense draft found to record.')
      return false
    }

    const expData = expMsg.data
    const expKey = expMsg.expenseId || expMsg.id
    if (recordedExpenses[expKey] && recordedExpenses[expKey] !== 'superseded') {
      toast.info('Expense has already been recorded.')
      return false
    }

    const amount = Number(expData.amount) || 0
    if (amount <= 0) {
      toast.error('Expense amount must be greater than zero.')
      return false
    }

    const category = expData.category || 'Miscellaneous'
    const accountId = expData.accountId || 'counter'
    const note = expData.note ? String(expData.note).trim() : category
    const date = expData.date ? new Date(expData.date) : new Date()

    const result = await runIdempotentAction(
      `expense:${expKey}`,
      async () => {
        try {
          const savedExp = await addExpense({
            amount,
            category,
            accountId,
            note,
            date,
          })

          setRecordedExpenses((prev) => ({
            ...prev,
            [expKey]: savedExp || expData,
          }))
          const acctMeta = getAccountMeta(accountId)
          const acctLabel = acctMeta?.shortLabel || acctMeta?.name || accountId
          toast.success(`Expense of ₹${amount.toLocaleString('en-IN')} recorded!`)
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `✅ **Expense of ₹${amount.toLocaleString('en-IN')} Recorded!**\n• Category: **${category}**\n• Paid From: **${acctLabel}**\n• Note: *${note}*\n• Account balance automatically debited ✓`,
              type: 'expense_confirmed',
              ...(Array.isArray(expMsg.followUps) && expMsg.followUps.length > 0 ? { followUps: expMsg.followUps } : {}),
              chips: [
                { label: 'View Accounts', action: 'view_accounts' },
                { label: 'Today\'s Expenses', action: 'query_expenses_today' },
              ],
              timestamp: new Date(),
            },
          ])
          return true
        } catch (err) {
          toast.error('Failed to record expense: ' + err.message)
          return false
        }
      },
      { alreadyDone: Boolean(recordedExpenses[expKey] && recordedExpenses[expKey] !== 'superseded') },
    )
    return Boolean(result)
  }

  // Helper: Normalize date string into MM-DD for celebrations (Strictly 0 regex)
  const parseCelebrationMD = (dateInput) => {
    if (!dateInput) {
      const now = new Date()
      return String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0')
    }
    const lower = String(dateInput).toLowerCase().trim()
    if (lower.includes('today') || lower.includes('aaje')) {
      const now = new Date()
      return String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0')
    }
    if (lower.includes('tomorrow') || lower.includes('kale')) {
      const tom = new Date(Date.now() + 86400000)
      return String(tom.getMonth() + 1).padStart(2, '0') + '-' + String(tom.getDate()).padStart(2, '0')
    }
    const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
    for (let m = 0; m < monthNames.length; m++) {
      if (lower.includes(monthNames[m])) {
        const monthNum = String(m + 1).padStart(2, '0')
        const tokens = lower.split(' ')
        let dayNum = '01'
        for (const tok of tokens) {
          const digits = Array.from(tok).filter((c) => c >= '0' && c <= '9').join('')
          if (digits.length >= 1 && digits.length <= 2) {
            dayNum = String(Number(digits) || 1).padStart(2, '0')
            break
          }
        }
        return `${monthNum}-${dayNum}`
      }
    }
    const sep = ['-', '/', '.'].find((d) => lower.includes(d))
    if (sep) {
      const parts = lower.split(sep).map((p) => p.trim())
      if (parts.length >= 2) {
        if (parts[0].length === 4) {
          return `${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`
        }
        const p1 = Number(parts[0])
        const p2 = Number(parts[1])
        if (p1 > 12 && p2 <= 12) {
          return `${String(p2).padStart(2, '0')}-${String(p1).padStart(2, '0')}`
        }
        return `${String(p1).padStart(2, '0')}-${String(p2).padStart(2, '0')}`
      }
    }
    const now = new Date()
    return String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0')
  }

  // Helper: Persist celebration contact into Firestore (Phase 1 Parity)
  const executeAddCelebration = async (celebrationData, followUps = []) => {
    const { name, phone, relation, celebrationType, date, birthday, anniversary } = celebrationData || {}
    if (!name || !name.trim()) return

    const tName = name.trim()
    const lowerName = tName.toLowerCase()
    const targetMD = parseCelebrationMD(date || (celebrationType === 'birthday' ? birthday : anniversary))
    const isAnniversary = celebrationType !== 'birthday'

    const digitsOnly = Array.from(String(phone || '')).filter((ch) => ch >= '0' && ch <= '9').join('')
    let resolvedPhone = digitsOnly.slice(-10)

    try {
      const snap = await getDocs(firestoreQuery(collection(db, 'celebrations'), orderBy('name', 'asc')))
      const allCelebrations = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      const existing = allCelebrations.find((c) =>
        (c.name || '').toLowerCase().trim() === lowerName ||
        (c.name || '').toLowerCase().includes(lowerName) ||
        lowerName.includes((c.name || '').toLowerCase().trim())
      )

      if (!resolvedPhone) {
        const clientMatch = (clients || []).find((c) =>
          (c.name || '').toLowerCase().includes(lowerName) ||
          lowerName.includes((c.name || '').toLowerCase())
        )
        const rawCliPhone = clientMatch?.mobile || clientMatch?.phone || existing?.phone || ''
        resolvedPhone = Array.from(String(rawCliPhone)).filter((ch) => ch >= '0' && ch <= '9').join('').slice(-10)
      }

      const bDaySave = celebrationType === 'birthday' || celebrationType === 'both'
        ? (birthday ? parseCelebrationMD(birthday) : targetMD)
        : (existing?.birthday || null)
      const aDaySave = celebrationType === 'anniversary' || celebrationType === 'both'
        ? (anniversary ? parseCelebrationMD(anniversary) : targetMD)
        : (existing?.anniversary || null)

      const payload = {
        name: existing?.name || tName,
        phone: resolvedPhone || existing?.phone || '',
        relation: relation || existing?.relation || 'Client',
        birthday: bDaySave,
        anniversary: aDaySave,
        updatedAt: new Date(),
      }

      if (existing) {
        await updateDoc(doc(db, 'celebrations', existing.id), payload)
      } else {
        payload.createdAt = new Date()
        payload.lastSentBirthdayYear = null
        payload.lastSentAnniversaryYear = null
        await addDoc(collection(db, 'celebrations'), payload)
      }

      let greeting = isAnniversary
        ? `Dear ${tName}, wishing you a very Happy Marriage Anniversary! May your bond grow stronger and sweeter each year. Best wishes from Jignesh Pandya & Anjani Water.`
        : `Dear ${tName}, wishing you a very Happy Birthday! May you be blessed with good health, joy, and prosperity. Warm wishes from Jignesh Pandya & Anjani Water.`
      const encoded = encodeURIComponent(greeting)
      const waUrl = resolvedPhone ? `https://wa.me/91${resolvedPhone}?text=${encoded}` : `https://wa.me/?text=${encoded}`

      const chips = [
        { label: `Send WhatsApp to ${tName}`, action: `open_url:${waUrl}`, isPrimary: true },
        { label: 'View Celebrations Tab', action: 'view_celebrations' },
      ]
      if (!resolvedPhone) {
        chips.unshift({
          label: '📇 Pick from Phone Contacts',
          action: 'pick_contact_celebration',
          data: { name: tName, relation, celebrationType, date, birthday, anniversary },
        })
      }

      setMessages((prev) => [
        ...prev,
        {
          id: 'asst-' + Date.now(),
          sender: 'assistant',
          text: `🎉 **Saved to Celebrations Database!**\n• Contact: **${tName}**\n• Relation: **${payload.relation}**\n• ${isAnniversary ? 'Anniversary' : 'Birthday'}: **${targetMD}**\n${resolvedPhone ? `• Mobile: **${resolvedPhone}**` : '• Mobile: _Not specified_ (tap below to pick from contacts)'}\n\n💌 **Celebration Wish Prepared**:\n*"${greeting}"*`,
          type: 'celebration_saved',
          data: payload,
          chips,
          ...(Array.isArray(followUps) && followUps.length > 0 ? { followUps } : {}),
          timestamp: new Date(),
        },
      ])
      toast.success(`Celebration saved for ${tName}!`)
    } catch (err) {
      console.error('Failed to save celebration:', err)
      toast.error('Failed to save celebration: ' + err.message)
    }
  }

  // Helper: Update existing celebration contact (Strictly 0 regex)
  const executeUpdateCelebration = async (updateData, followUps = []) => {
    const { action, contactName, fieldToUpdate, newValue } = updateData || {}
    if (!contactName || !contactName.trim()) return

    const tName = contactName.trim().toLowerCase()
    try {
      const snap = await getDocs(firestoreQuery(collection(db, 'celebrations'), orderBy('name', 'asc')))
      const allCelebrations = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      const matched = allCelebrations.find((c) =>
        (c.name || '').toLowerCase().trim() === tName ||
        (c.name || '').toLowerCase().includes(tName) ||
        tName.includes((c.name || '').toLowerCase().trim())
      )

      if (!matched) {
        toast.error(`Contact "${contactName}" not found in Celebrations.`)
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: `⚠️ Could not find **${contactName}** in Celebrations. Would you like to add them?`,
            type: 'celebration_not_found',
            chips: [
              { label: `Add ${contactName} to Celebrations`, action: 'save_celebration_now', data: { name: contactName } },
              { label: 'View Celebrations Tab', action: 'view_celebrations' },
            ],
            timestamp: new Date(),
          },
        ])
        return
      }

      if (action === 'delete') {
        await deleteDoc(doc(db, 'celebrations', matched.id))
        toast.success(`Removed ${matched.name} from Celebrations!`, { icon: '🗑️' })
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: `🗑️ **Celebration Removed**: Deleted **${matched.name}** from the Celebrations directory.`,
            type: 'celebration_deleted',
            chips: [{ label: 'View Celebrations Tab', action: 'view_celebrations' }],
            ...(Array.isArray(followUps) && followUps.length > 0 ? { followUps } : {}),
            timestamp: new Date(),
          },
        ])
        return
      }

      const updates = { updatedAt: new Date() }
      if (fieldToUpdate === 'anniversary') {
        updates.anniversary = parseCelebrationMD(newValue)
      } else if (fieldToUpdate === 'birthday') {
        updates.birthday = parseCelebrationMD(newValue)
      } else if (fieldToUpdate === 'phone') {
        updates.phone = Array.from(String(newValue || '')).filter((ch) => ch >= '0' && ch <= '9').join('').slice(-10)
      } else if (fieldToUpdate === 'relation') {
        updates.relation = newValue || 'Client'
      }

      await updateDoc(doc(db, 'celebrations', matched.id), updates)
      toast.success(`Updated celebration for ${matched.name}!`)

      setMessages((prev) => [
        ...prev,
        {
          id: 'asst-' + Date.now(),
          sender: 'assistant',
          text: `✅ **Updated Celebrations Record for ${matched.name}**:\n• Updated Field: **${fieldToUpdate}**\n• New Value: **${updates[fieldToUpdate] || newValue}**`,
          type: 'celebration_updated',
          chips: [{ label: 'View Celebrations Tab', action: 'view_celebrations' }],
          ...(Array.isArray(followUps) && followUps.length > 0 ? { followUps } : {}),
          timestamp: new Date(),
        },
      ])
    } catch (err) {
      console.error('Failed to update celebration:', err)
      toast.error('Failed to update celebration: ' + err.message)
    }
  }

  // Helper: Add prospective lead to Firestore (Phase 2 - SN2 Only, Strictly 0 regex)
  const executeCreateLead = async (leadData, followUps = []) => {
    const { name, phone, area, businessType, notes } = leadData || {}
    if (!name || !name.trim()) return

    const tName = name.trim()
    const digitsOnly = Array.from(String(phone || '')).filter((ch) => ch >= '0' && ch <= '9').join('')
    const cleanedPhone = digitsOnly.slice(-10)

    try {
      const payload = {
        name: tName,
        mobile: cleanedPhone,
        area: area || '',
        businessType: businessType || 'Caterer',
        notes: notes || '',
        source: 'ai',
        Tag: null,
        createdAt: new Date().toISOString(),
      }

      await addDoc(collection(db, 'leads'), payload)
      toast.success(`Lead added: ${tName}!`)

      const leadGreeting = `Hello ${tName}, Greetings from Anjani Packaged Drinking Water! We supply high-quality packaged drinking water (200ml, 500ml, 1L, 2L) for caterers, events, and commercial supply across Vadodara. How can we serve you today?`
      const waUrl = cleanedPhone ? `https://wa.me/91${cleanedPhone}?text=${encodeURIComponent(leadGreeting)}` : `https://wa.me/?text=${encodeURIComponent(leadGreeting)}`

      const chips = [
        { label: `Send WhatsApp to ${tName}`, action: `open_url:${waUrl}`, isPrimary: true },
        { label: 'View Leads Tab', action: 'view_leads' },
      ]
      if (!cleanedPhone) {
        chips.unshift({
          label: '📇 Pick from Phone Contacts',
          action: 'pick_contact_lead',
          data: { name: tName, area, businessType, notes },
        })
      }

      setMessages((prev) => [
        ...prev,
        {
          id: 'asst-' + Date.now(),
          sender: 'assistant',
          text: `📋 **New Prospective Lead Added to Database!**\n• Name: **${tName}**\n${cleanedPhone ? `• Mobile: **${cleanedPhone}**` : '• Mobile: _Not specified_ (tap below to pick from contacts)'}\n${area ? `• Area / Corridor: **${area}**\n` : ''}${businessType ? `• Category: **${businessType}**\n` : ''}${notes ? `• Notes: _${notes}_\n` : ''}\nOutreach greeting ready for WhatsApp:`,
          type: 'lead_created',
          data: payload,
          chips,
          ...(Array.isArray(followUps) && followUps.length > 0 ? { followUps } : {}),
          timestamp: new Date(),
        },
      ])
    } catch (err) {
      console.error('Failed to add lead:', err)
      toast.error('Failed to add lead: ' + err.message)
    }
  }

  // Native Web Contact Picker Integration (navigator.contacts.select with fallback)
  const handleNativeContactPicker = async (targetAction = 'add_celebration', prefillData = {}) => {
    if (typeof window !== 'undefined' && 'contacts' in navigator && 'ContactsManager' in window && typeof navigator.contacts?.select === 'function') {
      try {
        const picked = await navigator.contacts.select(['name', 'tel'], { multiple: false })
        if (picked && picked.length > 0) {
          const contact = picked[0]
          const selectedName = contact.name && contact.name[0] ? contact.name[0] : (prefillData.name || '')
          const rawTel = contact.tel && contact.tel[0] ? contact.tel[0] : ''
          const cleanedPhone = Array.from(String(rawTel)).filter((ch) => ch >= '0' && ch <= '9').join('').slice(-10)

          if (targetAction === 'add_celebration') {
            await executeAddCelebration({
              ...prefillData,
              name: selectedName || prefillData.name,
              phone: cleanedPhone || prefillData.phone,
            })
          } else if (targetAction === 'create_lead') {
            await executeCreateLead({
              ...prefillData,
              name: selectedName || prefillData.name,
              phone: cleanedPhone || prefillData.phone,
            })
          }
          return
        }
      } catch (err) {
        console.warn('Contact picker cancelled or failed:', err)
      }
    }
    toast.info('Please type the 10-digit mobile number or client name directly in chat.')
  }

  const downloadCustomerStatementPdf = async (stmtData) => {
    if (!stmtData) return
    try {
      const { startDate, endDate, label } = resolveLedgerDateRange(
        stmtData.dateRange || 'current-month',
      )

      if (stmtData.targetType === 'account') {
        const accId = String(stmtData.accountId || 'counter').toLowerCase()
        const accMeta = getAccountMeta(accId)
        const [payDocs, expDocs, trDocs] = db
          ? await Promise.all([
              fetchPaginatedDocs(db, 'payments', []),
              fetchPaginatedDocs(db, 'expenses', []),
              fetchPaginatedDocs(db, 'account_transfers', []),
            ])
          : [[], [], []]
        const txns = []
        const inWin = (d) => {
          const ts = d ? (d.toDate ? d.toDate() : new Date(d.seconds ? d.seconds * 1000 : (d._seconds ? d._seconds * 1000 : d))) : null
          return ts && !Number.isNaN(ts.getTime()) && ts >= startDate && ts <= endDate ? ts : null
        }
        payDocs.forEach((p) => {
          if (p.type === 'invoice' || p.type === 'reversal') return
          const pAcc = (p.accountId || (p.method === 'upi' || p.method === 'online' ? 'bank' : 'counter')).toLowerCase()
          if (accId !== 'all' && pAcc !== accId) return
          const ts = inWin(p.date || p.paymentDate || p.createdAt)
          if (!ts) return
          const cli = (clients || []).find((c) => c.id === p.clientId)
          txns.push({
            type: 'collection',
            direction: 'in',
            amount: Math.abs(Number(p.amount) || 0),
            title: cli?.name || p.clientName || 'Collection',
            note: p.narration || p.note || 'Payment Received',
            timestamp: ts.getTime(),
            accountName: accMeta.shortLabel,
          })
        })
        expDocs.forEach((e) => {
          const eAcc = (e.accountId || 'counter').toLowerCase()
          if (accId !== 'all' && eAcc !== accId) return
          const ts = inWin(e.date || e.createdAt)
          if (!ts) return
          txns.push({
            type: 'expense',
            direction: 'out',
            amount: Math.abs(Number(e.amount) || 0),
            title: e.category || 'Expense',
            note: e.note || 'Expense',
            timestamp: ts.getTime(),
            accountName: accMeta.shortLabel,
          })
        })
        trDocs.forEach((t) => {
          const ts = inWin(t.date || t.createdAt)
          if (!ts) return
          const isOut = t.fromAccountId === accId
          const isIn = t.toAccountId === accId
          if (accId !== 'all' && !isOut && !isIn) return
          txns.push({
            type: 'transfer',
            direction: isIn ? 'in' : 'out',
            amount: Math.abs(Number(t.amount) || 0),
            title: isIn ? `From ${getAccountMeta(t.fromAccountId).shortLabel}` : `To ${getAccountMeta(t.toAccountId).shortLabel}`,
            note: t.notes || 'Cash Transfer',
            timestamp: ts.getTime(),
            accountName: accMeta.shortLabel,
          })
        })
        txns.sort((a, b) => a.timestamp - b.timestamp)
        const file = buildAccountsLedgerPdf({
          accountTitle: stmtData.clientName || accMeta.name,
          accountType: accMeta.description || 'Cash / Custody Account',
          dateRangeLabel: label || stmtData.dateRange || 'Current Month',
          accountsSummary: accountsSummary?.balances || {},
          txns,
          openingBalance: 0,
          filterTypeLabel: 'All Transactions',
        })
        await shareOrDownloadPdf(file, `Accounts Statement - ${stmtData.clientName || accMeta.name}`)
        toast.success(`Accounts statement PDF ready for ${stmtData.clientName || accMeta.name}!`, { icon: '📊' })
        return
      }

      if (stmtData.targetType === 'salary_slip') {
        const empId = stmtData.employeeId || ''
        const empObj =
          (staffList || []).find((s) => s.id === empId) ||
          stmtData.employee || {
            id: empId,
            name: stmtData.clientName,
            mobile: stmtData.clientMobile || '',
            role: stmtData.role || 'Staff',
            baseSalary: Number(stmtData.baseSalary) || 0,
          }
        const empSettlements = (salarySettlements || []).filter((sal) => sal.employeeId === empObj.id)
        const targetMonth = stmtData.month || ''
        const settlement =
          (targetMonth ? empSettlements.find((s) => s.month === targetMonth) : null) ||
          empSettlements[0] ||
          stmtData.settlement
        if (!settlement) {
          toast.error(`No salary settlement found for ${empObj.name}${targetMonth ? ` (${targetMonth})` : ''}`)
          return
        }
        const settledAdvances = (staffTransactions || []).filter(
          (tx) => tx.settledInSalaryId === settlement.id
        )
        const file = buildSalarySlipPdf({
          employee: empObj,
          settlement,
          advances: settledAdvances,
        })
        await shareOrDownloadPdf(file, `Salary Slip - ${empObj.name} (${settlement.month || ''})`)
        toast.success(`Salary slip PDF ready for ${empObj.name}!`, { icon: '🧾' })
        return
      }

      if (stmtData.targetType === 'staff') {
        const empId = stmtData.employeeId || ''
        const empObj =
          (staffList || []).find((s) => s.id === empId) ||
          stmtData.employee || {
            id: empId,
            name: stmtData.clientName,
            mobile: stmtData.clientMobile || '',
            role: stmtData.role || 'Staff',
            baseSalary: Number(stmtData.baseSalary) || 0,
          }
        const empTxns = (staffTransactions || []).filter((tx) => tx.employeeId === empObj.id)
        const empSettlements = (salarySettlements || []).filter((sal) => sal.employeeId === empObj.id)
        const file = buildStaffStatementPdf({
          employee: empObj,
          dateRangeLabel: label || stmtData.dateRange || 'Current Month',
          startDate,
          endDate,
          advances: empTxns,
          salarySettlements: empSettlements,
        })
        await shareOrDownloadPdf(file, `Staff Statement - ${stmtData.clientName}`)
        toast.success(`Staff statement PDF ready for ${stmtData.clientName}!`, { icon: '📊' })
        return
      }

      const matchedClient =
        (clients || []).find((c) => c.id === stmtData.clientId) ||
        (stmtData.clientId
          ? {
              id: stmtData.clientId,
              name: stmtData.clientName,
              outstanding: Number(stmtData.dues || 0),
            }
          : null)

      let ledgerTxns = []
      let openingBalance = 0
      let loadedFromFirestore = false

      if (matchedClient?.id && db) {
        try {
          const fetched = await fetchCustomerLedgerData({
            db,
            client: matchedClient,
            startDate,
            endDate,
          })
          ledgerTxns = fetched.inRangeTxns
          openingBalance = fetched.openingBalance
          loadedFromFirestore = true
        } catch (fetchErr) {
          console.warn('AI statement Firestore fetch failed, falling back to cached orders:', fetchErr)
        }
      }

      if (!loadedFromFirestore) {
        const nameLower = String(stmtData.clientName || '').toLowerCase()
        ledgerTxns = (orders || [])
          .filter(
            (o) =>
              (o.clientId && o.clientId === stmtData.clientId) ||
              (nameLower && (o.clientName || '').toLowerCase().includes(nameLower)),
          )
          .filter((o) => String(o.status || 'Delivered').toLowerCase() === 'delivered')
      }

      const file = buildLedgerPdf({
        clientName: stmtData.clientName,
        clientMobile: stmtData.clientMobile || '',
        clientAddress: stmtData.clientAddress || '',
        clientId: stmtData.clientId || '',
        dateRangeLabel: label || stmtData.dateRange || 'Current Month',
        txns: ledgerTxns,
        openingBalance,
        paymentSettings: aiSettings?.paymentSettings,
        filename: `statement_${String(stmtData.clientName || 'Customer').replace(/\s+/g, '_')}.pdf`,
      })
      await shareOrDownloadPdf(file, `Statement - ${stmtData.clientName}`)
      toast.success(`Ledger statement PDF ready for ${stmtData.clientName}!`, { icon: '📊' })
    } catch (err) {
      toast.error('Failed to generate statement PDF: ' + err.message)
    }
  }

  // Shared idempotent confirmation handler for both payment card CTA and confirm_latest_payment chip
  const confirmPaymentDraftMsg = async (targetMsg, { includeViewLedgerChip = false } = {}) => {
    if (!targetMsg?.data) return false
    const payKey = targetMsg.paymentId || targetMsg.id
    if (recordedPayments[payKey]) return false

    const matchedCli =
      clients?.find((c) => c.id === targetMsg.data.clientId) ||
      (targetMsg.data.clientName
        ? findMatchingClient(targetMsg.data.clientName, clients)?.client || null
        : null)
    const resolvedClientId = targetMsg.data.clientId || matchedCli?.id
    const resolvedClientName =
      targetMsg.data.clientName || matchedCli?.displayName || matchedCli?.name || 'Customer'
    const amount = Number(targetMsg.data.amount) || 0
    if (!resolvedClientId || amount <= 0) {
      toast.error('Please select customer and amount before confirming')
      return false
    }

    const res = await runIdempotentAction(
      `pay:${payKey}`,
      async () => {
        try {
          const pDate = new Date()
          const extraNote = targetMsg.data.utr ? `UPI Ref: ${targetMsg.data.utr}` : ''
          const narration = formatPaymentNarration(resolvedClientName, pDate, extraNote)
          const resolvedAccountId =
            targetMsg.data.accountId ||
            (targetMsg.data.method === 'cash' ? 'counter' : 'bank')
          const savedPay = await addPayment({
            clientId: resolvedClientId,
            clientName: resolvedClientName,
            amount,
            type: 'payment',
            method: targetMsg.data.method || 'online',
            accountId: resolvedAccountId,
            narration,
            note: extraNote || narration,
            date: pDate,
          })
          setRecordedPayments((prev) => ({
            ...prev,
            [payKey]: savedPay || targetMsg.data,
          }))
          toast.success(`Payment of ₹${amount.toLocaleString('en-IN')} recorded successfully!`)
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `✅ **Payment Recorded & Confirmed**:\n• Customer: **${resolvedClientName}**\n• Amount: **₹${amount.toLocaleString('en-IN')}**\n• Mode: **${targetMsg.data.method || 'online'}**\n• Account: **${formatAccountDisplayLabel(resolvedAccountId)}**\nLedger updated ✓`,
              type: 'payment_confirmed',
              ...(Array.isArray(targetMsg.followUps) && targetMsg.followUps.length > 0
                ? { followUps: targetMsg.followUps }
                : {}),
              ...(includeViewLedgerChip ? { chips: [{ label: 'View Ledger', action: 'view_ledger' }] } : {}),
              timestamp: new Date(),
            },
          ])
          return true
        } catch (err) {
          toast.error('Failed to record payment: ' + err.message)
          return false
        }
      },
      { alreadyDone: Boolean(recordedPayments[payKey]) },
    )
    return Boolean(res)
  }

  // Shared idempotent confirmation handler for AI Order Draft cards
  const confirmOrderDraftMsg = async (targetMsg) => {
    if (!targetMsg?.data) return false
    if (getPlacedOrderForMsg(targetMsg.id)) return false

    const res = await runIdempotentAction(
      `order:${targetMsg.id}`,
      async () => {
        try {
          const savedOrder = await addOrder({
            clientId: targetMsg.data.clientId,
            clientName: targetMsg.data.clientName,
            mobile: targetMsg.data.mobile,
            address: targetMsg.data.address || targetMsg.data.location || '',
            location: targetMsg.data.location || targetMsg.data.address || '',
            deliveryContactPerson: String(targetMsg.data.deliveryContactPerson || '').trim(),
            mapLink: targetMsg.data.mapLink || '',
            locationLat: targetMsg.data.locationLat ?? null,
            locationLng: targetMsg.data.locationLng ?? null,
            items: targetMsg.data.items,
            totalQty: targetMsg.data.totalQty,
            totalAmount: targetMsg.data.totalAmount,
            status: 'Pending',
            date: targetMsg.data.deliveryDate || targetMsg.data.date,
            deliveryDate: targetMsg.data.deliveryDate || targetMsg.data.date,
            time: normalizeTimeToHHmm(targetMsg.data.deliveryTime || targetMsg.data.time, '11:00'),
            deliveryTime: targetMsg.data.deliveryTime || targetMsg.data.time || '11:00',
          })
          const placedRecord = savedOrder || targetMsg.data
          recordPlacedOrder(targetMsg.id, placedRecord)
          setActiveChatbotFlow((prev) => (prev?.flow === 'order' ? null : prev))
          toast.success(`Order confirmed for ${targetMsg.data.clientName}!`)
          return true
        } catch (err) {
          toast.error('Failed to place order: ' + err.message)
          return false
        }
      },
      { alreadyDone: Boolean(getPlacedOrderForMsg(targetMsg.id)) },
    )
    return Boolean(res)
  }

  const handleChipClick = async (chip) => {
    // 1. If starting a flow from Main Menu
    if (chip.flow) {
      const initialStep = startChatbotFlow(chip.flow, {
        clients,
        orders,
        staffList,
        accountsSummary,
      })
      if (!initialStep) return

      setActiveChatbotFlow(initialStep)
      setMessages((prev) => [
        ...prev,
        {
          id: 'usr-' + Date.now(),
          sender: 'user',
          text: chip.label,
          timestamp: new Date(),
        },
        {
          id: 'asst-' + (Date.now() + 1),
          sender: 'assistant',
          text: initialStep.text,
          chips: initialStep.chips,
          flowState: initialStep,
          timestamp: new Date(),
        },
      ])
      return
    }

    // 2. If quick action query (Stock / Dues / Menu / Price Rate / Qty)
    if (chip.action === 'apply_rate' || chip.rate) {
      handleSend(`update price to ${chip.rate || String(chip.label).replace(/\D/g, '')}`)
      return
    }
    if (chip.action === 'apply_qty' || chip.qty) {
      handleSend(`update qty to ${chip.qty || String(chip.label).replace(/\D/g, '')}`)
      return
    }
    if (chip.action === 'remind_staff' && chip.order) {
      const firstStaff = getAvailableStaffDirectory()[0]
      handleSend(`remind ${firstStaff?.name || 'staff'} for this order`)
      return
    }
    if (chip.action === 'confirm_delete_order') {
      const { orderId, clientName } = chip.data || {}
      if (!orderId || typeof deleteOrder !== 'function') return
      try {
        await deleteOrder(orderId)
        toast.success(`Order deleted permanently (${clientName || orderId})!`, { icon: '🗑️' })
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: `🗑️ **Order Permanently Deleted**: Removed order for **${clientName || orderId}**${' '}(stock reversed if previously delivered).`,
            type: 'order_deleted',
            chips: [{ label: 'View Orders', action: 'view_orders' }],
            timestamp: new Date(),
          },
        ])
      } catch (err) {
        toast.error('Failed to delete order: ' + err.message)
      }
      return
    }
    if (chip.action === 'confirm_delete_staff') {
      const { employeeId, staffName } = chip.data || {}
      if (!employeeId || typeof deleteStaffMember !== 'function') return
      try {
        await deleteStaffMember(employeeId)
        toast.success(`Removed staff member ${staffName || employeeId}!`, { icon: '🗑️' })
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: `🗑️ **Staff Member Removed**: Deleted **${staffName || employeeId}** from the Active Staff Directory.`,
            type: 'staff_deleted',
            chips: [{ label: 'View Staff Salaries', action: 'view_staff' }],
            timestamp: new Date(),
          },
        ])
      } catch (err) {
        toast.error('Failed to remove staff member: ' + err.message)
      }
      return
    }
    if (chip.action === 'mark_delivered' && chip.order) {
      handleDeliverOrder(chip.order)
      return
    }
    if (chip.action === 'save_order_location' || chip.action === 'save_client_location') {
      const { mapLink, lat, lng, client, order } = chip.data || {}
      if (order?.id) {
        try {
          await updateOrder(order.id, {
            mapLink: mapLink || '',
            location: mapLink || order.location || '',
            locationLat: normalizeCoordinate(lat),
            locationLng: normalizeCoordinate(lng),
          })
          toast.success(`Location saved to Order #${order.id.slice(-6)}!`)
        } catch (err) {
          toast.error('Failed to save location to order: ' + err.message)
        }
      }
      if (client?.id) {
        try {
          await updateClient(client.id, {
            mapLink: mapLink || '',
            location: mapLink || client.location || '',
            locationLat: normalizeCoordinate(lat),
            locationLng: normalizeCoordinate(lng),
          })
          toast.success(`Location saved to ${client.displayName || client.name}!`)
        } catch (err) {
          toast.error('Failed to save location to client: ' + err.message)
        }
      }
      return
    }
    if (chip.action === 'apply_order_date') {
      const targetDate = chip.date || chip.data?.targetDate
      const targetOrder = chip.order || chip.data?.order
      const clientName = chip.data?.clientName || targetOrder?.clientName || targetOrder?.name
      if (targetOrder?.id && targetDate) {
        try {
          await updateOrder(targetOrder.id, {
            date: targetDate,
            deliveryDate: targetDate,
          })
          toast.success(`Order rescheduled to ${targetDate}`)
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `📅 **Order Rescheduled**: Moved **${clientName || 'Order'}** to **${targetDate}**.`,
              type: 'update_date_confirm',
              isLocal: true,
              timestamp: new Date(),
            },
          ])
        } catch (err) {
          toast.error('Failed to reschedule order: ' + err.message)
        }
      }
      return
    }
    if (chip.action === 'apply_order_time') {
      const targetTime = chip.time || chip.data?.time
      const targetOrder = chip.order || chip.data?.order
      const clientName = chip.data?.clientName || targetOrder?.clientName || targetOrder?.name
      if (targetOrder?.id && targetTime) {
        try {
          await updateOrder(targetOrder.id, {
            time: targetTime,
            deliveryTime: targetTime,
          })
          toast.success(`Delivery time set to ${targetTime}`)
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `⏰ **Delivery Time Updated**: Set to **${targetTime}** for **${clientName || 'Order'}**.`,
              type: 'update_time_confirm',
              isLocal: true,
              timestamp: new Date(),
            },
          ])
        } catch (err) {
          toast.error('Failed to update delivery time: ' + err.message)
        }
      }
      return
    }
    if (chip.action === 'view_orders') {
      if (onNavigateTab) {
        onNavigateTab('orders')
        onClose?.()
      } else {
        handleSend('orders')
      }
      return
    }
    if (chip.action === 'view_ledger') {
      if (onNavigateTab) {
        onNavigateTab('accounts')
        onClose?.()
      } else {
        handleSend('accounts')
      }
      return
    }
    if (chip.action === 'view_leads') {
      if (onNavigateTab) {
        onNavigateTab('leads')
        onClose?.()
      } else {
        handleSend('Show prospective leads')
      }
      return
    }
    if (chip.action === 'view_celebrations') {
      if (onNavigateTab) {
        onNavigateTab('celebrations')
        onClose?.()
      }
      return
    }
    if (chip.action === 'pick_contact_celebration') {
      handleNativeContactPicker('add_celebration', chip.data || {})
      return
    }
    if (chip.action === 'pick_contact_lead') {
      handleNativeContactPicker('create_lead', chip.data || {})
      return
    }
    if (chip.action === 'save_celebration_now') {
      executeAddCelebration(chip.data || {})
      return
    }
    if (chip.action === 'view_staff') {
      if (onNavigateTab) {
        onNavigateTab('staff')
        onClose?.()
      }
      return
    }
    if (chip.action === 'view_clients' || chip.action === 'view_client') {
      if (onNavigateTab) {
        onNavigateTab('clients')
        onClose?.()
      }
      return
    }
    if (chip.action === 'open_add_client_modal') {
      if (onOpenAddClient) {
        onOpenAddClient(chip.data || {})
      } else if (onNavigateTab) {
        onNavigateTab('clients')
        onClose?.()
      }
      return
    }
    if (typeof chip.action === 'string' && chip.action.startsWith('open_url:')) {
      const targetUrl = chip.action.slice('open_url:'.length)
      if (targetUrl) {
        window.open(targetUrl, '_blank')
      }
      return
    }
    if (typeof chip.action === 'string' && chip.action.startsWith('create_order:')) {
      const cli = chip.action.slice('create_order:'.length)
      handleSend(`Book order for ${cli}`)
      return
    }
    if (typeof chip.action === 'string' && chip.action.startsWith('share_invoice:')) {
      const cli = chip.action.slice('share_invoice:'.length)
      handleSend(`Send bill to ${cli}`)
      return
    }
    if (chip.action === 'download_invoice_pdf') {
      let invMsg = null
      if (Array.isArray(messages)) {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].type === 'invoice_ready' && messages[i].data) {
            invMsg = messages[i]
            break
          }
        }
      }
      if (invMsg?.data) {
        try {
          const file = buildSimpleInvoicePdfFile({
            order: invMsg.data.order || {},
            clientName: invMsg.data.clientName || 'Valued Customer',
            mobile: invMsg.data.clientMobile || '',
            paymentSettings: aiSettings?.paymentSettings,
          })
          shareOrDownloadPdf(file, `Invoice - ${invMsg.data.clientName}`)
          toast.success(`Invoice PDF ready for ${invMsg.data.clientName}!`, { icon: '📄' })
        } catch (err) {
          toast.error('Failed to generate invoice PDF: ' + err.message)
        }
      }
      return
    }
    if (chip.action === 'whatsapp_invoice') {
      let invMsg = null
      if (Array.isArray(messages)) {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].type === 'invoice_ready' && messages[i].data) {
            invMsg = messages[i]
            break
          }
        }
      }
      if (invMsg?.data) {
        const cleanPhone = normalizeIndianPhone(invMsg.data.clientMobile)
        const amountStr = Number(invMsg.data.totalAmount || invMsg.data.order?.totalAmount || 0).toLocaleString('en-IN')
        const itemsText = Array.isArray(invMsg.data.items)
          ? invMsg.data.items.map((it) => `${it.qty || 1} × ${it.sku || 'Anjani 200ml'}`).join(', ')
          : `${invMsg.data.order?.qty || 10} × ${invMsg.data.order?.sku || 'Anjani 200ml'}`
        const billMsg = `📄 *DELIVERY INVOICE - ANJANI WATER*\n*Bill To:* ${invMsg.data.clientName}\n*Date:* ${invMsg.data.order?.deliveryDate || invMsg.data.order?.date || 'Today'}\n*Items:* ${itemsText}\n*Total Amount:* ₹${amountStr}\n\n*Payment UPI:* anjaniwater@okicici\nThank you for choosing Anjani Water!`
        const targetUrl = cleanPhone
          ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(billMsg)}`
          : `https://wa.me/?text=${encodeURIComponent(billMsg)}`
        window.open(targetUrl, '_blank')
        setSentInvoices((prev) => ({ ...prev, [invMsg.id]: true }))
        toast.success(`WhatsApp invoice opened for ${invMsg.data.clientName}!`, { icon: '💬' })
      }
      return
    }
    if (chip.action === 'sms_invoice') {
      let invMsg = null
      if (Array.isArray(messages)) {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].type === 'invoice_ready' && messages[i].data) {
            invMsg = messages[i]
            break
          }
        }
      }
      if (invMsg?.data) {
        const cleanPhone = normalizeIndianPhone(invMsg.data.clientMobile)
        if (!cleanPhone) {
          toast.error('No mobile number saved for ' + invMsg.data.clientName)
          return
        }
        const amountStr = Number(invMsg.data.totalAmount || invMsg.data.order?.totalAmount || 0).toLocaleString('en-IN')
        const itemsText = Array.isArray(invMsg.data.items)
          ? invMsg.data.items.map((it) => `${it.qty || 1} × ${it.sku || 'Anjani 200ml'}`).join(', ')
          : `${invMsg.data.order?.qty || 10} × ${invMsg.data.order?.sku || 'Anjani 200ml'}`
        const smsMsg = `Anjani Water Invoice: ${invMsg.data.clientName}, Amount: Rs.${amountStr} for ${itemsText}. Pay via UPI: anjaniwater@okicici. Thank you!`
        sendBackgroundSms({ phone: cleanPhone, message: smsMsg })
          .then(() => {
            setSentInvoices((prev) => ({ ...prev, [invMsg.id]: true }))
            toast.success(`Invoice SMS sent to ${invMsg.data.clientName}!`, { icon: '📲' })
          })
          .catch((err) => toast.error('Failed to send invoice SMS: ' + err.message))
      }
      return
    }
    if (chip.action === 'download_statement_pdf') {
      let stmtMsg = null
      if (Array.isArray(messages)) {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].type === 'statement_ready' && messages[i].data) {
            stmtMsg = messages[i]
            break
          }
        }
      }
      if (stmtMsg?.data) {
        downloadCustomerStatementPdf(stmtMsg.data)
      }
      return
    }
    if (chip.action === 'whatsapp_statement') {
      let stmtMsg = null
      if (Array.isArray(messages)) {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].type === 'statement_ready' && messages[i].data) {
            stmtMsg = messages[i]
            break
          }
        }
      }
      if (stmtMsg?.data) {
        const cleanPhone = normalizeIndianPhone(stmtMsg.data.clientMobile)
        const duesStr = Number(stmtMsg.data.dues || 0).toLocaleString('en-IN')
        const stmtText =
          stmtMsg.data.targetType === 'staff'
            ? `📊 *STAFF ADVANCE & SALARY STATEMENT - ANJANI WATER*\n*Staff:* ${stmtMsg.data.clientName}\n*Period:* ${stmtMsg.data.dateRange || 'Current Month'}\n*Active Advance Balance:* ₹${duesStr}\n\nGenerated via Anjani ERP.`
            : `📊 *ACCOUNT STATEMENT - ANJANI WATER*\n*Customer:* ${stmtMsg.data.clientName}\n*Period:* ${stmtMsg.data.dateRange || 'Current Month'}\n*Current Balance Due:* ₹${duesStr}\n\n*Payment UPI:* anjaniwater@okicici\nThank you for your prompt clearance!`
        const targetUrl = cleanPhone
          ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(stmtText)}`
          : `https://wa.me/?text=${encodeURIComponent(stmtText)}`
        window.open(targetUrl, '_blank')
        toast.success(`WhatsApp statement opened for ${stmtMsg.data.clientName}!`, { icon: '💬' })
      }
      return
    }
    if (chip.action === 'whatsapp_roster') {
      let rMsg = null
      if (Array.isArray(messages)) {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].type === 'dispatch_roster' && messages[i].data) {
            rMsg = messages[i]
            break
          }
        }
      }
      if (rMsg?.data) {
        const cleanStaffPhone = normalizeIndianPhone(rMsg.data.staffPhone)
        const targetUrl = cleanStaffPhone
          ? `https://api.whatsapp.com/send?phone=${cleanStaffPhone}&text=${encodeURIComponent(rMsg.data.rosterText || '')}`
          : `https://wa.me/?text=${encodeURIComponent(rMsg.data.rosterText || '')}`
        window.open(targetUrl, '_blank')
        setSentRosters((prev) => ({ ...prev, [rMsg.id]: true }))
        toast.success('WhatsApp roster opened!', { icon: '🚚' })
      }
      return
    }
    if (chip.action === 'sms_roster') {
      let rMsg = null
      if (Array.isArray(messages)) {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].type === 'dispatch_roster' && messages[i].data) {
            rMsg = messages[i]
            break
          }
        }
      }
      if (rMsg?.data) {
        const cleanStaffPhone = normalizeIndianPhone(rMsg.data.staffPhone)
        if (!cleanStaffPhone) {
          toast.error('No mobile number saved for ' + (rMsg.data.staffName || 'driver'))
          return
        }
        sendBackgroundSms({ phone: cleanStaffPhone, message: rMsg.data.rosterText?.slice(0, 480) || '' })
          .then(() => {
            setSentRosters((prev) => ({ ...prev, [rMsg.id]: true }))
            toast.success('Roster sent via SMS to ' + (rMsg.data.staffName || 'driver') + '!', { icon: '📲' })
          })
          .catch((err) => toast.error('Failed to send SMS: ' + err.message))
      }
      return
    }
    if (chip.action === 'copy_roster') {
      let rMsg = null
      if (Array.isArray(messages)) {
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].type === 'dispatch_roster' && messages[i].data) {
            rMsg = messages[i]
            break
          }
        }
      }
      if (rMsg?.data?.rosterText && navigator?.clipboard?.writeText) {
        navigator.clipboard.writeText(rMsg.data.rosterText)
        toast.success('Roster copied to clipboard!', { icon: '📋' })
      }
      return
    }
    if (typeof chip.action === 'string' && chip.action.startsWith('open_ledger:')) {
      if (onNavigateTab) {
        onNavigateTab('clients')
        onClose?.()
      }
      return
    }
    if (chip.action === 'trigger_lead_discovery') {
      handleSend('discover new leads with AI')
      return
    }
    if (chip.action === 'confirm_latest_payment') {
      let unconfirmedDraft = null
      if (Array.isArray(messages)) {
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i]
          if (m.type === 'receive_payment' && m.data && !recordedPayments[m.paymentId || m.id]) {
            unconfirmedDraft = m
            break
          }
        }
      }
      if (unconfirmedDraft) {
        await confirmPaymentDraftMsg(unconfirmedDraft, { includeViewLedgerChip: true })
      } else {
        toast.info('No pending payment draft to confirm.')
      }
      return
    }
    if (chip.action === 'confirm_latest_expense') {
      await handleConfirmExpenseDraft()
      return
    }
    if (chip.action === 'view_accounts') {
      if (onNavigateTab) {
        onNavigateTab('accounts')
        onClose?.()
      } else {
        handleSend('accounts')
      }
      return
    }
    if (chip.action === 'query_expenses_today') {
      handleSend("Show today's expenses")
      return
    }
    if (chip.action === 'prompt_record_expense') {
      handleSend('Record expense')
      return
    }
    if (chip.action === 'manual_feedback_check') {
      handleTriggerFeedbackCheck()
      return
    }
    if (chip.action === 'open_feedback_modal') {
      setShowFeedbackModal(true)
      return
    }
    if (chip.action === 'clear_all_feedback') {
      handleClearAllFeedbacks()
      return
    }
    if (chip.action === 'query_orders') {
      const allOrders = orders || []
      const openOrders = allOrders.filter((o) => {
        const st = (o.status || '').toLowerCase()
        return st !== 'cancelled' && st !== 'delivered' && o.isCancelled !== true
      })
      setMessages((prev) => [
        ...prev,
        {
          id: 'usr-' + Date.now(),
          sender: 'user',
          text: chip.label || '📦 Orders & Deliveries',
          timestamp: new Date(),
        },
        {
          id: 'asst-' + (Date.now() + 1),
          sender: 'assistant',
          text: '',
          type: 'orders_list',
          data: { orders: openOrders, dateFilter: 'all' },
          timestamp: new Date(),
        },
      ])
      return
    }
    if (chip.action === 'query_stock') {
      const stockPayload = buildStockSummaryPayload()
      setMessages((prev) => [
        ...prev,
        {
          id: 'usr-' + Date.now(),
          sender: 'user',
          text: chip.label || '📊 Check Stock',
          timestamp: new Date(),
        },
        {
          id: 'asst-' + (Date.now() + 1),
          sender: 'assistant',
          ...stockPayload,
          timestamp: new Date(),
        },
      ])
      return
    }
    if (chip.action === 'query_dues') {
      const clientList = clients || []
      const outstandingClients = clientList
        .filter((c) => Number(c.balance || c.outstanding || 0) > 0)
        .sort((a, b) => Number(b.balance || b.outstanding || 0) - Number(a.balance || a.outstanding || 0))

      const totalDues = outstandingClients.reduce((s, c) => s + Number(c.balance || c.outstanding || 0), 0)
      const top5 = outstandingClients.slice(0, 5)
      const listLines = top5.map((c) => `• **${c.displayName || c.name}**: ₹${Number(c.balance || c.outstanding || 0).toLocaleString('en-IN')}`).join('\n')
      const duesText = `💳 **Total Outstanding Dues**: **₹${totalDues.toLocaleString('en-IN')}** across ${outstandingClients.length} clients.\n${listLines ? `\nTop Balances:\n${listLines}` : ''}`

      setMessages((prev) => [
        ...prev,
        {
          id: 'usr-' + Date.now(),
          sender: 'user',
          text: chip.label || '💳 Outstanding Dues',
          timestamp: new Date(),
        },
        {
          id: 'asst-' + (Date.now() + 1),
          sender: 'assistant',
          text: duesText,
          type: 'dues_summary',
          timestamp: new Date(),
        },
      ])
      return
    }
    if (chip.action === 'query_tasks') {
      const activeJobs = (jobs || []).filter((j) => j.stage !== 'complete' && j.status !== 'completed')
      setMessages((prev) => [
        ...prev,
        {
          id: 'usr-' + Date.now(),
          sender: 'user',
          text: chip.label || '⏰ Staff Tasks & Follow-up',
          timestamp: new Date(),
        },
        {
          id: 'asst-' + (Date.now() + 1),
          sender: 'assistant',
          text: activeJobs.length > 0
            ? `📋 Found **${activeJobs.length} active task${activeJobs.length > 1 ? 's' : ''}**:`
            : '📋 No pending staff tasks in the system right now.',
          type: 'staff_tasks_list',
          data: { tasks: activeJobs },
          timestamp: new Date(),
        },
      ])
      return
    }
    if (chip.action === 'main_menu') {
      setActiveChatbotFlow(null)
      const menu = getMainMenuMessage()
      setMessages((prev) => [
        ...prev,
        {
          id: 'asst-' + Date.now(),
          sender: 'assistant',
          text: menu.text,
          chips: menu.chips,
          isMainMenu: true,
          timestamp: new Date(),
        },
      ])
      return
    }

    // 3. If cancelling active flow
    if (chip.action === 'cancel') {
      setActiveChatbotFlow(null)
      setMessages((prev) => [
        ...prev,
        {
          id: 'usr-' + Date.now(),
          sender: 'user',
          text: '❌ Cancelled',
          timestamp: new Date(),
        },
        {
          id: 'asst-' + (Date.now() + 1),
          sender: 'assistant',
          text: '❌ Action cancelled.',
          timestamp: new Date(),
        },
      ])
      return
    }

    // 4. If confirming save
    if ((chip.action === 'save' || chip.action === 'save_and_whatsapp') && activeChatbotFlow) {
      const flowLockKey = `flow:${activeChatbotFlow.flow}:${activeChatbotFlow.step || 'confirm'}:${activeChatbotFlow.data?.clientId || activeChatbotFlow.data?.text || 'active'}`
      await runIdempotentAction(flowLockKey, async () => {
        setLoading(true)
        try {
          const flowDataWithAction = {
            ...activeChatbotFlow.data,
            ...(chip.sendSms !== undefined ? { sendSms: chip.sendSms } : {}),
          }
          const storeMethods = {
            addExpense,
            addOrder,
            addPayment,
            recordAccountTransfer,
            recordStaffAdvance,
            addStaffJob,
            sendStaffJobFollowUp,
            jobs,
          }
          const saveRes = await executeFlowSave(
            activeChatbotFlow.flow,
            flowDataWithAction,
            storeMethods
          )

          if (activeChatbotFlow.flow === FLOW_TYPES.ORDER && saveRes?.result) {
            const matchingDraft = [...(messages || [])]
              .reverse()
              .find((m) => m.type === 'order_draft' && !getPlacedOrderForMsg(m.id))
            if (matchingDraft?.id) {
              recordPlacedOrder(matchingDraft.id, saveRes.result)
            }
          }

          // If WhatsApp requested for staff task
          if (chip.action === 'save_and_whatsapp' && activeChatbotFlow.flow === FLOW_TYPES.STAFF_TASK) {
            const staffName = activeChatbotFlow.data.assignedStaffName || 'Staff'
            const staffPhone = activeChatbotFlow.data.staffPhone
            const taskMsg = buildNewTaskAssignmentMessage({
              staffName,
              taskText: activeChatbotFlow.data.text,
              dueDateStr: activeChatbotFlow.data.targetLabel || 'Today',
            })
            const waUrl = buildTaskWhatsAppUrl({
              staffPhone,
              message: taskMsg,
            })
            if (waUrl) {
              window.open(waUrl, '_blank')
            }
            if (saveRes.result?.id) {
              await recordTaskFollowUpHistory({
                taskId: saveRes.result.id,
                staffName,
                message: taskMsg,
                channel: 'whatsapp',
                followUpCount: 0,
              })
            }
          }

          setActiveChatbotFlow(null)
          setMessages((prev) => [
            ...prev,
            {
              id: 'usr-' + Date.now(),
              sender: 'user',
              text: chip.action === 'save_and_whatsapp' ? '💬 WhatsApp & Save' : '✅ Confirmed',
              timestamp: new Date(),
            },
            {
              id: 'asst-' + (Date.now() + 1),
              sender: 'assistant',
              text: saveRes.text,
              timestamp: new Date(),
            },
          ])
          toast.success(
            chip.action === 'save_and_whatsapp'
              ? 'Task saved & WhatsApp opened!'
              : 'Saved to business records!',
            { icon: '✅' }
          )
          return true
        } catch (err) {
          console.error('Flow save error:', err)
          toast.error('Failed to save: ' + err.message)
          return false
        } finally {
          setLoading(false)
        }
      })
      return
    }

    // 5. Advancing active flow with selected chip
    if (activeChatbotFlow) {
      const nextStep = advanceChatbotFlow(activeChatbotFlow, chip, {
        clients,
        orders,
        staffList,
        accountsSummary,
        jobs,
      })

      if (nextStep?.cancelled) {
        setActiveChatbotFlow(null)
        setMessages((prev) => [
          ...prev,
          {
            id: 'usr-' + Date.now(),
            sender: 'user',
            text: chip.label || 'Cancel',
            timestamp: new Date(),
          },
          {
            id: 'asst-' + (Date.now() + 1),
            sender: 'assistant',
            text: nextStep.text,
            timestamp: new Date(),
          },
        ])
        return
      }

      if (nextStep) {
        setActiveChatbotFlow(nextStep)
        setMessages((prev) => [
          ...prev,
          {
            id: 'usr-' + Date.now(),
            sender: 'user',
            text: chip.label || String(chip.value || ''),
            timestamp: new Date(),
          },
          {
            id: 'asst-' + (Date.now() + 1),
            sender: 'assistant',
            text: nextStep.text,
            chips: nextStep.chips,
            flowState: nextStep,
            timestamp: new Date(),
          },
        ])
      }
      return
    }

    if (chip.action === 'book_order') {
      const matchingDraft = [...(messages || [])]
        .reverse()
        .find((m) => m.type === 'order_draft' && !getPlacedOrderForMsg(m.id))
      const orderData = chip.data || activeChatbotFlow?.data
      if (orderData) {
        const lockKey = matchingDraft?.id ? `order:${matchingDraft.id}` : `book_order:${orderData.clientId || orderData.clientName || 'draft'}`
        await runIdempotentAction(
          lockKey,
          async () => {
            setLoading(true)
            try {
              const storeMethods = {
                addExpense,
                addOrder,
                addPayment,
                recordAccountTransfer,
                recordStaffAdvance,
                addStaffJob,
                sendStaffJobFollowUp,
                jobs,
              }
              const saveRes = await executeFlowSave('order', orderData, storeMethods)
              if (saveRes?.result && matchingDraft?.id) {
                recordPlacedOrder(matchingDraft.id, saveRes.result)
              }
              setActiveChatbotFlow(null)
              setMessages((prev) => [
                ...prev,
                {
                  id: 'usr-' + Date.now(),
                  sender: 'user',
                  text: '✅ Confirm & Book Order',
                  timestamp: new Date(),
                },
                {
                  id: 'asst-' + (Date.now() + 1),
                  sender: 'assistant',
                  text: saveRes.text,
                  chips: [{ label: 'View Orders', action: 'view_orders' }],
                  timestamp: new Date(),
                },
              ])
              toast.success('Order booked and saved!', { icon: '✅' })
              return true
            } catch (err) {
              toast.error('Failed to book order: ' + err.message)
              return false
            } finally {
              setLoading(false)
            }
          },
          { alreadyDone: Boolean(matchingDraft?.id && getPlacedOrderForMsg(matchingDraft.id)) },
        )
        return
      }
    }

    if (chip.action === 'open_order_modal') {
      const ord = chip.order || chip.data
      if (ord && onOpenOrderModal) {
        onOpenOrderModal(ord)
        return
      }
    }

    // 6. Universal fallback: send chip value, text, or label directly to AI agent
    const promptToSend = chip.value || chip.text || chip.label
    if (promptToSend) {
      handleSend(promptToSend)
    }
  }

  const handleSend = async (customPrompt = null, options = {}) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      toast.error('AI Assistant requires an active internet connection. Manual entry is available offline.')
      return
    }

    const query = (customPrompt || inputMessage).trim()
    const filePayload = selectedFile
    const extraFilePayloads = extraFiles
    const isSales = isSalesMode
    const isPayment = isPaymentMode
    const isClient = isClientMode
    const isAccounts = isAccountsMode
    const hasClientIntent =
      /\b(?:client|customer|khata)\b/i.test(query) ||
      (/\bparty\b/i.test(query) && !/\bparty\s*plot\b/i.test(query))
    const hasOrderIntent = /\b(?:order|sales?|peti|box|cases?)\b/i.test(query)
    const hasPaymentIntent = /\b(?:pay(?:ment|ing)?|jama|received?|cash|upi|gpay|bank)\b/i.test(query)
    const isExplicitCombinationPhrase =
      /\b(?:client\s*(?:\+|plus|and)\s*order|create\s*client\s*and|combination|all[- ]in[- ]one|both\s*client\s*and)\b/i.test(query)
    const isCompoundExplicit = isExplicitCombinationPhrase || (hasClientIntent && hasOrderIntent && hasPaymentIntent)
    const isOnlyPayment = isPayment && !isClient && !isSales && !isAccounts && !isCompoundExplicit

    if (!query && !filePayload) return

    // 1. If an active guided flow is running and user typed text
    if (activeChatbotFlow && !filePayload && query) {
      const lowerQ = query.toLowerCase().trim()
      const isBreakout =
        /^(hi|hello|hey|namaste|kem cho|help|menu|main menu|cancel|stop|exit|quit|what|who|how|why|check|show|orders?|stock|dues?|tasks?|report)/i.test(lowerQ) ||
        /\?$/.test(query.trim())

      if (isBreakout) {
        // User is speaking to AI / changing context: break out of flow and route directly to Gemini!
        setActiveChatbotFlow(null)
      } else {
        const nextStep = advanceChatbotFlow(activeChatbotFlow, query, {
          clients,
          orders,
          staffList,
          accountsSummary,
        })

        if (nextStep?.cancelled || nextStep?.invalidInput) {
          setActiveChatbotFlow(null)
          if (nextStep?.cancelled && /^(cancel|stop|exit|quit)$/i.test(lowerQ)) {
            setMessages((prev) => [
              ...prev,
              { id: 'usr-' + Date.now(), sender: 'user', text: query, timestamp: new Date() },
              { id: 'asst-' + (Date.now() + 1), sender: 'assistant', text: nextStep.text, timestamp: new Date() },
            ])
            setInputMessage('')
            return
          }
          // If not an explicit cancel, fall through directly to Gemini!
        } else if (nextStep) {
          setActiveChatbotFlow(nextStep)
          setMessages((prev) => [
            ...prev,
            { id: 'usr-' + Date.now(), sender: 'user', text: query, timestamp: new Date() },
            { id: 'asst-' + (Date.now() + 1), sender: 'assistant', text: nextStep.text, chips: nextStep.chips, flowState: nextStep, timestamp: new Date() },
          ])
          setInputMessage('')
          return
        }
      }
    }

    // 2. Menu command
    if (!filePayload && query) {
      const lowerQ = query.toLowerCase().trim()
      if (/^(menu|bot|main menu)$/i.test(lowerQ)) {
        setActiveChatbotFlow(null)
        const menu = getMainMenuMessage()
        setMessages((prev) => [
          ...prev,
          { id: 'usr-' + Date.now(), sender: 'user', text: query, timestamp: new Date() },
          { id: 'asst-' + (Date.now() + 1), sender: 'assistant', text: menu.text, chips: menu.chips, isMainMenu: true, timestamp: new Date() },
        ])
        setInputMessage('')
        return
      }

      // Conversational Follow-Up Verification: e.g. "Added to Celebration?", "Is it added?", "Saved to celebrations?"
      const isCelebrationVerification =
        lowerQ.includes('added to celebration') ||
        lowerQ.includes('saved to celebration') ||
        lowerQ.includes('add to celebration') ||
        lowerQ.includes('in celebration') ||
        (lowerQ.includes('celebration') && (lowerQ.includes('added') || lowerQ.includes('saved') || lowerQ.includes('record') || lowerQ.includes('check')))

      if (isCelebrationVerification) {
        let candidateName = ''
        let candidateDate = 'today'
        let candidateType = 'anniversary'
        if (Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i]
            if (m.type === 'celebration_wish' || m.type === 'celebration_saved' || (m.text && m.text.includes('Celebration Wish Prepared'))) {
              const textContent = m.text || ''
              const forIdx = textContent.indexOf('Prepared for ')
              if (forIdx !== -1) {
                const afterFor = textContent.slice(forIdx + 'Prepared for '.length)
                const endIdx = afterFor.indexOf('*') !== -1 ? afterFor.indexOf('*') : afterFor.indexOf(':')
                if (endIdx !== -1) {
                  candidateName = afterFor.slice(0, endIdx).split('*').join('').trim()
                }
              }
              if (textContent.toLowerCase().includes('anniversary')) candidateType = 'anniversary'
              if (textContent.toLowerCase().includes('birthday')) candidateType = 'birthday'
              break
            }
            if (m.sender === 'user' && (m.text && (m.text.toLowerCase().includes('anniversary') || m.text.toLowerCase().includes('birthday')))) {
              const userTxt = m.text
              const commaIdx = userTxt.indexOf(',')
              if (commaIdx !== -1) {
                candidateName = userTxt.slice(0, commaIdx).trim()
              }
              if (userTxt.toLowerCase().includes('anniversary')) candidateType = 'anniversary'
              if (userTxt.toLowerCase().includes('birthday')) candidateType = 'birthday'
              break
            }
          }
        }

        if (candidateName) {
          try {
            const snap = await getDocs(firestoreQuery(collection(db, 'celebrations'), orderBy('name', 'asc')))
            const allCelebrations = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
            const tCandidate = candidateName.toLowerCase().trim()
            const found = allCelebrations.find((c) =>
              (c.name || '').toLowerCase().trim() === tCandidate ||
              (c.name || '').toLowerCase().includes(tCandidate) ||
              tCandidate.includes((c.name || '').toLowerCase().trim())
            )

            if (found) {
              setMessages((prev) => [
                ...prev,
                { id: 'usr-' + Date.now(), sender: 'user', text: query, timestamp: new Date() },
                {
                  id: 'asst-' + (Date.now() + 1),
                  sender: 'assistant',
                  text: `✅ **Yes! ${found.name} is saved in Celebrations**:\n• Relation: **${found.relation || 'Client'}**\n${found.anniversary ? `• Anniversary: **${found.anniversary}**\n` : ''}${found.birthday ? `• Birthday: **${found.birthday}**\n` : ''}• Mobile: **${found.phone || 'Not specified'}**\nCRM record is active ✓`,
                  type: 'celebration_verified',
                  chips: [{ label: 'View Celebrations Tab', action: 'view_celebrations' }],
                  timestamp: new Date(),
                },
              ])
              setInputMessage('')
              return
            } else {
              setInputMessage('')
              await executeAddCelebration({
                name: candidateName,
                celebrationType: candidateType,
                date: candidateDate,
              })
              return
            }
          } catch (verErr) {
            console.error('Error verifying celebration:', verErr)
          }
        }
      }

      // Quick confirmation for pending payment draft (e.g. typing "confirm", "confirm payment", "record payment", "haan")
      if (/^(confirm|confirm payment|record payment|save payment|yes confirm|haan|confirm kar do|confirm karo|save kar do)$/i.test(lowerQ)) {
        let unconfirmedDraft = null
        if (Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i]
            if (m.type === 'receive_payment' && m.data && !recordedPayments[m.paymentId || m.id]) {
              unconfirmedDraft = m
              break
            }
          }
        }
        if (unconfirmedDraft) {
          const matchedCli = clients?.find((c) => c.id === unconfirmedDraft.data.clientId) || (unconfirmedDraft.data.clientName ? findMatchingClient(unconfirmedDraft.data.clientName, clients)?.client || null : null)
          const resolvedClientId = matchedCli?.id || unconfirmedDraft.data.clientId
          const resolvedName = matchedCli?.displayName || matchedCli?.name || unconfirmedDraft.data.clientName || 'Customer'
          const amount = Number(unconfirmedDraft.data.amount) || 0
          if (resolvedClientId && amount > 0) {
            setInputMessage('')
            const pDate = new Date()
            const extraNote = unconfirmedDraft.data.utr ? `UPI Ref: ${unconfirmedDraft.data.utr}` : ''
            const narration = formatPaymentNarration(resolvedName, pDate, extraNote)
            try {
              const savedPay = await addPayment({
                clientId: resolvedClientId,
                clientName: resolvedName,
                amount,
                type: 'payment',
                method: unconfirmedDraft.data.method || 'online',
                accountId:
                  unconfirmedDraft.data.accountId ||
                  (unconfirmedDraft.data.method === 'cash' ? 'counter' : 'bank'),
                narration,
                note: extraNote || narration,
                date: pDate,
              })
              const payKey = unconfirmedDraft.paymentId || unconfirmedDraft.id
              setRecordedPayments((prev) => ({
                ...prev,
                [payKey]: savedPay || unconfirmedDraft.data,
              }))
              toast.success(`Payment of ₹${amount.toLocaleString('en-IN')} recorded successfully!`)
              setMessages((prev) => [
                ...prev,
                { id: 'usr-' + Date.now(), sender: 'user', text: query, timestamp: new Date() },
                {
                  id: 'asst-' + (Date.now() + 1),
                  sender: 'assistant',
                  text: `✅ **Payment Confirmed & Recorded**:\n• Customer: **${resolvedName}**\n• Amount: **₹${amount.toLocaleString('en-IN')}**\n• Mode: **${unconfirmedDraft.data.method || 'online'}**\n• Account: **${unconfirmedDraft.data.method === 'cash' ? 'Counter Cash' : 'Bank'}**\nLedger updated ✓`,
                  type: 'payment_confirmed',
                  ...(Array.isArray(unconfirmedDraft.followUps) && unconfirmedDraft.followUps.length > 0 ? { followUps: unconfirmedDraft.followUps } : {}),
                  chips: [{ label: 'View Ledger', action: 'view_ledger' }],
                  timestamp: new Date(),
                },
              ])
              return
            } catch (err) {
              toast.error('Failed to record payment: ' + err.message)
            }
          }
        }
      }

      // Direct local download for "Download receipt" / "Save receipt" referring to latest uploaded photo or draft
      if (!filePayload && /^(?:download|save|export)\s+(?:this\s+|above\s+|the\s+|last\s+)?(?:receipt|bill|image|photo|screenshot)$/i.test(lowerQ)) {
        const latestImg = uploadedImagesRef.current[uploadedImagesRef.current.length - 1]
        if (latestImg?.base64) {
          const mime = latestImg.mimeType || 'image/jpeg'
          const fileName = latestImg.fileName || 'anjani-receipt.jpg'
          try {
            const link = document.createElement('a')
            link.href = `data:${mime};base64,${latestImg.base64}`
            link.download = fileName
            document.body.appendChild(link)
            link.click()
            document.body.removeChild(link)
          } catch (_dlErr) {
            // ignore in headless test environments
          }
          setInputMessage('')
          setMessages((prev) => [
            ...prev,
            { id: 'usr-' + Date.now(), sender: 'user', text: query, timestamp: new Date() },
            {
              id: 'asst-' + (Date.now() + 1),
              sender: 'assistant',
              text: `📥 Downloaded your uploaded receipt (**${fileName}**) ✓`,
              followUps: ['Confirm & Log Entries', 'Check today expenses'],
              timestamp: new Date(),
            },
          ])
          return
        }
      }

      // Handle "km?" or "start km 45210" on latest unconfirmed Fuel expense card
      if (!filePayload) {
        const latestFuelMsg = Array.isArray(messages)
          ? [...messages]
              .reverse()
              .find(
                (m) =>
                  m.type === 'accounts_cash' &&
                  m.data &&
                  !processedSalesBatches[m.id] &&
                  Array.isArray(m.data.entries) &&
                  m.data.entries.some((e) => e.type === 'expense' && /fuel|petrol|diesel|transport/i.test(e.category || '')),
              )
          : null

        if (latestFuelMsg) {
          if (/^(?:km\??|odometer\??|reading\??)$/i.test(lowerQ)) {
            setInputMessage('')
            setMessages((prev) => [
              ...prev,
              { id: 'usr-' + Date.now(), sender: 'user', text: query, timestamp: new Date() },
              {
                id: 'asst-' + (Date.now() + 1),
                sender: 'assistant',
                text: '⛽ Enter the **Start KM** directly inside the **Odometer KM** box on the Fuel Expense card above, or type e.g. `"KM 45210"` to attach it before confirming.',
                timestamp: new Date(),
              },
            ])
            return
          }
          const kmUpdateMatch = lowerQ.match(/^(?:start\s*km|odometer(?:\s*km)?|km)\s*[:\-=]?\s*(\d{2,7})$/i)
          if (kmUpdateMatch) {
            const parsedKm = Number(kmUpdateMatch[1])
            const fuelIdx = latestFuelMsg.data.entries.findIndex(
              (e) => e.type === 'expense' && /fuel|petrol|diesel|transport/i.test(e.category || ''),
            )
            if (fuelIdx !== -1 && Number.isFinite(parsedKm)) {
              handleUpdateAccountEntry(latestFuelMsg.id, fuelIdx, { startKm: parsedKm })
              setInputMessage('')
              setMessages((prev) => [
                ...prev,
                { id: 'usr-' + Date.now(), sender: 'user', text: query, timestamp: new Date() },
                {
                  id: 'asst-' + (Date.now() + 1),
                  sender: 'assistant',
                  text: `⛽ Updated **Odometer Start KM: ${parsedKm.toLocaleString('en-IN')}** on the Fuel Expense card above. Tap **Confirm & Log Entries** to save.`,
                  timestamp: new Date(),
                },
              ])
              return
            }
          }
        }
      }

      // Quick confirmation for pending expense draft (e.g. typing "confirm", "confirm expense", "record expense", "save expense", "haan")
      if (/^(confirm|confirm expense|record expense|save expense|yes confirm|haan|confirm kar do|confirm karo|save kar do)$/i.test(lowerQ)) {
        let unconfirmedExpenseDraft = null
        if (Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i]
            if (m.type === 'record_expense' && m.data && !recordedExpenses[m.expenseId || m.id]) {
              unconfirmedExpenseDraft = m
              break
            }
          }
        }
        if (unconfirmedExpenseDraft) {
          setInputMessage('')
          await handleConfirmExpenseDraft(unconfirmedExpenseDraft)
          return
        }
      }
    }

    const activeTargets = [
      isClient && 'Client',
      isSales && 'Order',
      isPayment && 'Payment',
    ].filter(Boolean)

    const userMessageId = 'msg-' + Date.now()
    let uploadedImageMeta = null
    if (filePayload && !filePayload.isAudio && filePayload.base64) {
      const maxExistingIdx = uploadedImagesRef.current.reduce((maxVal, img) => {
        const refId = String(img?.imageRefId || '')
        if (refId.startsWith('img-')) {
          const parsedNum = parseInt(refId.slice(4), 10)
          if (Number.isFinite(parsedNum) && parsedNum > maxVal) return parsedNum
        }
        return maxVal
      }, 0)
      const nextIdx = maxExistingIdx + 1
      const imageRefId = `img-${nextIdx}`
      const fileName = filePayload.fileName || `image-${nextIdx}.jpg`
      uploadedImageMeta = { imageRefId, fileName }
      uploadedImagesRef.current = [
        ...uploadedImagesRef.current.slice(-4),
        {
          imageRefId,
          msgId: userMessageId,
          fileName,
          base64: filePayload.base64,
          mimeType: filePayload.mimeType || 'image/jpeg',
          extractedSummary: '',
          timestamp: Date.now(),
        },
      ]
      persistUploadedImagesToSession(uploadedImagesRef.current)
    }
    const newMessages = [
      ...messages,
      {
        id: userMessageId,
        sender: 'user',
        text:
          query ||
          (filePayload
            ? filePayload.isAudio
              ? 'Uploaded voice note 🎙️'
              : activeTargets.length > 0
                ? `Uploaded photo (${activeTargets.join(' + ')}) 📄`
                : 'Uploaded document for scanning 📄'
            : ''),
        imagePreview: filePayload?.dataUrl || null,
        ...(uploadedImageMeta ? { uploadedImageMeta } : {}),
        timestamp: new Date(),
      },
    ]

    setMessages(newMessages)
    setInputMessage('')
    setSelectedFile(null)
    setExtraFiles([])
    setFilePreview(null)
    setIsSalesMode(false)
    setIsPaymentMode(false)
    setIsClientMode(false)
    setIsAccountsMode(false)

    // Instant 0-Token Fast-Path for clean Mobile-Number Order Pastes (< 5ms, no AI call)
    if (!filePayload && !isPayment && !isClient && !isAccounts && !options?.bypassLocalRouter && query) {
      const istTodayFast = getIstTodayStr()
      const nowFast = new Date()
      const istTomorrowFast = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
        new Date(nowFast.getTime() + 86400000),
      )
      const istDayAfterFast = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
        new Date(nowFast.getTime() + 2 * 86400000),
      )
      let fastMobileOrder = tryBuildFastMobileOrder({
        text: query,
        clients,
        istToday: istTodayFast,
        istTomorrow: istTomorrowFast,
        istDayAfter: istDayAfterFast,
      })
      if (!fastMobileOrder && hasMoreClients && typeof searchClientsRemote === 'function') {
        const extractedMobiles = extractIndianMobileNumbers(query)
        if (extractedMobiles.length === 1) {
          const remoteMatchedClients = await searchClientsRemote(extractedMobiles[0])
          if (Array.isArray(remoteMatchedClients) && remoteMatchedClients.length > 0) {
            fastMobileOrder = tryBuildFastMobileOrder({
              text: query,
              clients: remoteMatchedClients,
              istToday: istTodayFast,
              istTomorrow: istTomorrowFast,
              istDayAfter: istDayAfterFast,
            })
          }
        }
      }
      if (fastMobileOrder) {
        setActiveChatbotFlow(fastMobileOrder.flowState)
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: `📦 **Drafted Order for ${fastMobileOrder.draftOrder.clientName}**`,
            type: 'order_draft',
            data: fastMobileOrder.draftOrder,
            flowState: fastMobileOrder.flowState,
            followUps: fastMobileOrder.followUps,
            timestamp: new Date(),
          },
        ])
        return
      }
    }

    // Call Cloud AI Function (Multimodal OCR or free-form NLP)
    setLoading(true)
    try {
      if (auth && !auth.currentUser && typeof auth.authStateReady === 'function') {
        await auth.authStateReady().catch(() => {})
      }

      const functions = getFunctions(app, 'asia-south1')
      const askAnjaniAi = httpsCallable(functions, 'askAnjaniAi')

      const activeModes = [
        isClient && 'client',
        isSales && 'order',
        isPayment && 'payment',
      ].filter(Boolean)

      let apiMode = 'auto'
      if (filePayload && isCompoundExplicit) {
        apiMode = 'compound_action'
      } else if (activeModes.length >= 2) {
        apiMode = 'compound_action'
      } else if (isClient) {
        apiMode = 'create_client'
      } else if (isPayment) {
        apiMode = 'receive_payment'
      } else if (isSales) {
        apiMode = 'retail_sales'
      } else if (isAccounts) {
        apiMode = 'accounts_cash'
      }

      let promptText = query
      if (filePayload) {
        if (isCompoundExplicit) {
          // If query just specifies multi-action intent keywords without specific transactional details,
          // provide rich extraction guidance for the multimodal model:
          const meaningfulDetails = query
            .replace(/\b(?:client|customer|party|khata|order|sales?|peti|box|cases?|pay(?:ment|ing)?|jama|received?|cash|upi|gpay|bank|plus|\+|and|with|,)\b/gi, '')
            .replace(/[^a-zA-Z0-9]/g, ' ')
            .trim()
          if (!meaningfulDetails) {
            promptText = 'Extract client, order, and payment details from this document/receipt. Default product SKU is Anjani 200ml and default unit rate is 130 Rs per box if not explicitly specified.'
          }
        } else if (isOnlyPayment) {
          const meaningfulDetails = query
            .replace(/\b(?:pay(?:ment|ing)?|jama|received?|cash|upi|gpay|bank|receipt|screenshot)\b/gi, '')
            .replace(/[^a-zA-Z0-9]/g, ' ')
            .trim()
          if (!meaningfulDetails) {
            promptText = 'Extract payment details from this UPI screenshot or receipt for existing client only'
          }
        } else if (!promptText) {
          if (filePayload.isAudio) {
            promptText = 'Transcribe and extract orders, payments, or client details from this voice note'
          } else if (activeModes.length >= 2) {
            promptText = `Extract and process: ${activeModes.join(' plus ')}. Default product SKU is Anjani 200ml and default unit rate is 130 Rs per box if not explicitly specified.`
          } else {
            promptText = 'Scan this document or screenshot and autonomously extract its structured details (e.g. payment receipt, sales order, client contact, or expense). Default SKU Anjani 200ml @ 130 Rs.'
          }
        }
      }

      const { knownClients: payloadClients, knownClientsMode } = selectClientPayloadForAi({
        clients,
        filePayload,
        apiMode,
        promptText,
        messages,
      })

      const aiRequestPayload = {
        isVoiceMode: !!options?.isVoiceMode,
        memories: aiMemories.filter((m) => m && m.active !== false),
        knownClients: payloadClients,
        knownClientsMode,
        knownSkus: (WATER_SKUS || []).map((s) => ({
          id: s.id,
          label: s.label,
          unit: s.unit,
          piecesPerBox: s.piecesPerBox,
          ...(s.defaultRate ? { defaultRate: s.defaultRate } : {}),
        })),
        knownAccounts: (DEFAULT_ACCOUNTS || []).map((a) => ({
          id: a.id,
          name: a.name,
          shortLabel: a.shortLabel,
          type: a.type,
          description: a.description,
        })),
        knownExpenseCategories: Array.isArray(expenseCategories) ? expenseCategories : [],
        staffDirectory: (staffList || []).map((st) => ({
          id: st.id || String(st.name || '').toLowerCase().replace(/\s+/g, '_'),
          name: st.name || st.id || '',
          mobile: st.mobile || st.phone || '',
          role: st.role || 'staff',
        })),
        text: promptText,
        imageBase64: filePayload?.base64 || null,
        mimeType: filePayload?.mimeType || 'image/jpeg',
        ...(filePayload?.base64 && extraFilePayloads.length > 0
          ? {
              attachments: [filePayload, ...extraFilePayloads].map((f) => ({
                imageBase64: f.base64,
                mimeType: f.mimeType || 'image/jpeg',
                fileName: f.fileName || '',
              })),
            }
          : {}),
        mode: apiMode,
        recentUploadedImages: !filePayload?.base64
          ? uploadedImagesRef.current.slice(-3).map((img) => ({
              imageRefId: img.imageRefId,
              fileName: img.fileName,
              extractedSummary: img.extractedSummary || '',
            }))
          : [],
        conversationHistory: messages.slice(-6).map((m) => {
          let content = m.text || ''
          if (m.sender === 'user' && (m.uploadedImageMeta || m.imagePreview)) {
            const refTag = m.uploadedImageMeta
              ? `${m.uploadedImageMeta.imageRefId}: "${m.uploadedImageMeta.fileName}"`
              : 'uploaded photo'
            content = `[User attached image (${refTag})]: ${content || 'Uploaded photo'}`
          }
          if (!content && m.type === 'orders_list' && Array.isArray(m.data?.orders)) {
            content = `[Orders displayed: ${m.data.orders.map((o) => `${o.clientName || o.name || 'Order'} (${o.qty || 1} boxes ${o.sku || '200ml'}, date: ${o.date || o.deliveryDate || 'today'}, location: ${o.location || o.address || 'none'}${o.deliveryContactPerson ? `, deliveryContactPerson: ${o.deliveryContactPerson}` : ''})`).join('; ')}]`
          } else if (!content && m.type === 'order_draft' && m.data) {
            content = `[Order draft displayed: ${m.data.clientName || 'Customer'} - ${m.data.qty || 1} boxes ${m.data.sku || '200ml'}, date: ${m.data.deliveryDate || m.data.date}${m.data.deliveryContactPerson ? `, deliveryContactPerson: ${m.data.deliveryContactPerson}` : ''}]`
          } else if (!content && m.type === 'dispatch_roster' && m.data) {
            const stopsSummary = Array.isArray(m.data.orders)
              ? m.data.orders.map((o) => `${o.clientName || o.name} (${o.qty || o.totalQty || 1} bxs${o.deliveryContactPerson ? `, contact: ${o.deliveryContactPerson}` : ''})`).join('; ')
              : 'no stops'
            content = `[Dispatch roster displayed for ${m.data.staffName || 'driver'} on ${m.data.targetDate}: ${stopsSummary}]`
          } else if (!content && m.type === 'invoice_ready' && m.data) {
            content = `[Invoice card displayed: ${m.data.clientName || 'Customer'}, ₹${Number(m.data.totalAmount || 0).toLocaleString('en-IN')}]`
          } else if (!content && m.type === 'statement_ready' && m.data) {
            content = `[Statement card displayed: ${m.data.clientName || 'Customer'}, range: ${m.data.dateRange || 'Current Month'}, balance due: ₹${Number(m.data.dues || 0).toLocaleString('en-IN')}]`
          } else if (!content && m.type === 'receive_payment' && m.data) {
            content = `[Payment receipt card displayed: ${m.data.clientName || m.data.payerName || 'Unmatched'}, ₹${Number(m.data.amount || 0).toLocaleString('en-IN')}]`
          } else if (!content && m.type === 'create_client' && m.data) {
            content = `[Client card displayed: ${m.data.name || 'Customer'}]`
          } else if (!content && m.type === 'retail_sales' && Array.isArray(m.data?.sales)) {
            content = `[Sales batch displayed: ${m.data.sales.map((s) => `${s.clientName}: ${s.totalQty || 1} boxes`).join(', ')}]`
          } else if (!content && m.type === 'vendor_bill' && m.data) {
            content = `[Vendor bill displayed: ${m.data.vendorName || m.data.supplierName || 'Supplier'}, ₹${Number(m.data.totalAmount || 0).toLocaleString('en-IN')}]`
          } else if (!content && m.type === 'staff_tasks_list' && Array.isArray(m.data?.tasks)) {
            content = `[Staff tasks displayed (${m.data.tasks.length}): ${m.data.tasks.map((t) => `${t.assignedStaffName || 'Staff'}: ${t.text}`).join('; ')}]`
          } else if (m.type === 'record_expense' && m.data) {
            content = `${content ? `${content}\n` : ''}[Expense recorded: id=${m.data.id || m.expenseId || ''}, amount=${m.data.amount || 0}, category=${m.data.category || 'Miscellaneous'}, accountId=${m.data.accountId || 'counter'}, note=${m.data.note || ''}]`
          } else if (m.type === 'staff_advance_recorded' && m.data) {
            content = `${content ? `${content}\n` : ''}[Salary advance recorded: id=${m.data.id || ''}, staff=${m.data.employeeName || m.data.employeeId || ''}, amount=${m.data.amount || 0}, accountId=${m.data.sourceAccountId || 'counter'}]`
          }
          return {
            sender: m.sender,
            text: content || (m.sender === 'user' ? 'User message' : 'Assistant response'),
          }
        }),
      }

      let response
      try {
        response = await askAnjaniAi(aiRequestPayload)
      } catch (firstCallErr) {
        if (auth?.currentUser) {
          try {
            await auth.currentUser.getIdToken(true)
            response = await askAnjaniAi(aiRequestPayload)
          } catch (_retryErr) {
            throw firstCallErr
          }
        } else {
          throw firstCallErr
        }
      }

      const initialResData = response.data || {}

      // Annotate uploaded image summary in session cache for future thread references
      if (uploadedImageMeta && initialResData?.type) {
        const d = initialResData.data || {}
        const brief =
          initialResData.type === 'receive_payment'
            ? `Payment ₹${d.amount || 0}${d.payerName ? ` from ${d.payerName}` : ''}${d.notes ? ` (${d.notes})` : ''}`
            : initialResData.type === 'retail_sales'
              ? `Sales batch (${Array.isArray(d.sales) ? d.sales.length : 0} entries)`
              : initialResData.type
        uploadedImagesRef.current = uploadedImagesRef.current.map((img) =>
          img.imageRefId === uploadedImageMeta.imageRefId ? { ...img, extractedSummary: brief } : img
        )
        persistUploadedImagesToSession(uploadedImagesRef.current)
      }

      const makeFollowUpsSetter = (followUpsList) => (updater) => {
        setMessages((prev) => {
          const next = typeof updater === 'function' ? updater(prev) : updater
          if (!Array.isArray(next) || !Array.isArray(followUpsList) || followUpsList.length === 0) return next
          const prevIds = new Set((prev || []).map((m) => m.id))
          return next.map((m) =>
            m && m.sender === 'assistant' && !prevIds.has(m.id) && !m.followUps
              ? { ...m, followUps: followUpsList }
              : m
          )
        })
      }

      const parseInlineNextFollowUps = (rawText = '') => {
        const rawLines = String(rawText || '').split('\n')
        const normalizeHeading = (line) => {
          let s = String(line || '').trim()
          while (s.length > 0 && '-*•#:_ '.includes(s[0])) s = s.slice(1)
          while (s.length > 0 && '-*•#:_ '.includes(s[s.length - 1])) s = s.slice(0, -1)
          return s.toUpperCase()
        }
        const NEXT_HEADINGS = new Set([
          'NEXT',
          'DEFAULT-NEXT',
          'NEXT STEPS',
          'NEXT ACTIONS',
          'FOLLOW UPS',
          'FOLLOW-UPS',
          'FOLLOWUPS',
          'SUGGESTED NEXT STEPS',
          'WHAT WOULD YOU LIKE TO DO NEXT?',
          'WHAT WOULD YOU LIKE TO DO NEXT',
        ])
        let splitIdx = -1
        for (let i = rawLines.length - 1; i >= 0; i--) {
          if (NEXT_HEADINGS.has(normalizeHeading(rawLines[i]))) {
            splitIdx = i
            break
          }
        }
        if (splitIdx === -1) return { cleanText: String(rawText || '').trim(), extracted: [] }
        let textEndIdx = splitIdx
        while (textEndIdx > 0 && rawLines[textEndIdx - 1].trim() === '') textEndIdx--
        if (textEndIdx > 0) {
          const prev = rawLines[textEndIdx - 1].trim()
          if (prev.length >= 3 && prev.split('').every((ch) => ch === '-' || ch === '*')) {
            textEndIdx--
          }
        }
        const extracted = rawLines
          .slice(splitIdx + 1)
          .map((line) => {
            let s = line.trim()
            if (s.startsWith('- ') || s.startsWith('* ') || s.startsWith('• ')) s = s.slice(2).trim()
            if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1).trim()
            return s
          })
          .filter((s) => s.length > 0)
          .slice(0, 3)
        return { cleanText: rawLines.slice(0, textEndIdx).join('\n').trim(), extracted }
      }

      const extractCleanFollowUps = (dataObj) => {
        if (Array.isArray(dataObj?.followUps) && dataObj.followUps.length > 0) {
          return dataObj.followUps.filter((s) => typeof s === 'string' && s.trim().length > 0).slice(0, 3)
        }
        if (typeof dataObj?.text === 'string' && dataObj.text) {
          return parseInlineNextFollowUps(dataObj.text).extracted
        }
        return []
      }

      const initialFollowUps = extractCleanFollowUps(initialResData)

      const runResponseDispatch = async (resData, setMessages, activeTurnFollowUps = [], hasReinspectedPrior = false, isBatchItem = false) => {
        if (resData?.type === 'batch_actions' && Array.isArray(resData.data?.actions) && resData.data.actions.length > 0) {
          for (let idx = 0; idx < resData.data.actions.length; idx++) {
            const actionItem = resData.data.actions[idx]
            const stepFollowUps = idx === resData.data.actions.length - 1 ? activeTurnFollowUps : []
            await runResponseDispatch(actionItem, setMessages, stepFollowUps, hasReinspectedPrior, true)
            if (idx < resData.data.actions.length - 1) {
              await new Promise((resolve) => setTimeout(resolve, 2))
            }
          }
          return
        }
        const turnFollowUps = activeTurnFollowUps

      const buildReceivePaymentMsg = (payData = {}, rawPayerOverride = null, withChips = false) => {
        if (isMerchantOrSelfName(payData.payerName)) {
          payData.payerName = ''
        }
        const rawPayerName = (
          rawPayerOverride !== null
            ? rawPayerOverride
            : (payData.payerName || payData.clientName || payData.customerName || '')
        ).trim()
        const targetMobile = (payData.mobile || '').replace(/\D/g, '')
        const matched = (rawPayerName || targetMobile)
          ? findMatchingClient(rawPayerName, clients, { mobile: targetMobile })?.client || null
          : null
        const clientId = matched?.id || ''
        const clientName = matched?.displayName || matched?.name || ''
        const amount = Number(payData.amount) || 0

        const assistantText = clientId
          ? `💰 **Payment Receipt Detected: ₹${amount.toLocaleString('en-IN')}** (from **${clientName}**)\nReview transaction and tap **Confirm & Record Payment**:`
          : rawPayerName
            ? `💰 **Payment Receipt Detected: ₹${amount.toLocaleString('en-IN')}** (Payer: **${rawPayerName}** — please select matching client below)\nReview transaction and tap **Confirm & Record Payment**:`
            : `💰 **Payment Receipt Detected: ₹${amount.toLocaleString('en-IN')}**\nSelect client below and tap **Confirm & Record Payment**:`

        const resolvedMethod = ['cash', 'online', 'cheque'].includes(payData.paymentMode)
          ? payData.paymentMode
          : 'online'
        const resolvedAccountId =
          resolvePaymentCustodyAccount(
            payData.accountId || payData.receivedBy,
            `${query || ''} ${payData.notes || ''}`,
            resolvedMethod,
          ) || (resolvedMethod === 'cash' ? 'counter' : 'bank')

        return {
          id: 'asst-' + Date.now(),
          sender: 'assistant',
          text: assistantText,
          type: 'receive_payment',
          paymentId: 'pay-' + Date.now(),
          data: {
            payerName: rawPayerName,
            clientId,
            clientName,
            amount,
            method: resolvedMethod,
            accountId: resolvedAccountId,
            onlineProvider: payData.onlineProvider || 'UPI',
            utr: payData.utr || '',
            date: payData.date || getIstTodayStr(),
            notes: payData.notes || '',
            modelUsed: resData.modelUsed,
          },
          ...(withChips ? {
            chips: [
              { label: 'Confirm & Record Payment', action: 'confirm_latest_payment' },
              { label: 'View Ledger', action: 'view_ledger' },
            ],
          } : {}),
          timestamp: new Date(),
        }
      }

      if (isOnlyPayment && resData.type !== 'accounts_cash' && resData.type !== 'staff_advance') {
        let payData = {}
        if (resData.type === 'compound_action') {
          const compData = resData.data || {}
          const payRaw = compData.payment || {}
          const clientRaw = compData.client || {}
          payData = {
            ...payRaw,
            payerName: isMerchantOrSelfName(payRaw.payerName)
              ? ''
              : (payRaw.payerName || (!isMerchantOrSelfName(clientRaw.name) ? clientRaw.name : '') || ''),
            mobile: clientRaw.mobile || payRaw.mobile || '',
            amount: Number(payRaw.amount) || Number(compData.order?.totalAmount) || 0,
            paymentMode: payRaw.paymentMode || 'online',
            onlineProvider: payRaw.onlineProvider || 'UPI',
            utr: payRaw.utr || '',
            date: payRaw.date || getIstTodayStr(),
            notes: payRaw.notes || '',
          }
        } else if (resData.type === 'receive_payment') {
          payData = resData.data || {}
        } else {
          const raw = resData.data || {}
          payData = {
            payerName: raw.payerName || raw.clientName || '',
            mobile: raw.mobile || '',
            amount: Number(raw.amount) || 0,
            paymentMode: raw.paymentMode || 'online',
            onlineProvider: raw.onlineProvider || 'UPI',
            utr: raw.utr || '',
            date: raw.date || getIstTodayStr(),
            notes: raw.notes || '',
          }
        }

        setMessages((prev) => [...prev, buildReceivePaymentMsg(payData)])
        return
      }

      if (resData.type === 'compound_action') {
        const compData = resData.data || {}
        const clientRaw = compData.client || {}
        const orderRaw = compData.order || {}
        const payRaw = compData.payment || {}

        // Strictly filter out any merchant/self names (Annapurna Foods, Jignesh Pandya, Anjani Water)
        const rawClientName = isMerchantOrSelfName(clientRaw.name) ? '' : (clientRaw.name || '').trim()
        const rawPayerName = isMerchantOrSelfName(payRaw.payerName) ? '' : (payRaw.payerName || '').trim()
        const rawContact = isMerchantOrSelfName(clientRaw.contactPerson) ? '' : (clientRaw.contactPerson || '').trim()

        const targetMobile = (clientRaw.mobile || '').replace(/\D/g, '')
        const targetName = rawClientName || rawPayerName || rawContact || ''

        let matched = null
        if (targetMobile && targetMobile.length >= 10) {
          const tenDigit = targetMobile.slice(-10)
          matched = (clients || []).find((c) => {
            const m = (c.mobile || c.phone || '').replace(/\D/g, '')
            return m.endsWith(tenDigit)
          })
        }
        if (!matched && targetName) {
          const mRes = findMatchingClient(targetName, clients, { mobile: targetMobile })
          matched = mRes?.client
          if (!matched) {
            matched = (clients || []).find((c) => {
              const cn = (c.name || '').toLowerCase().trim()
              const tn = targetName.toLowerCase()
              return cn === tn || cn.includes(tn) || tn.includes(cn)
            })
          }
        }

        const clientId = matched ? matched.id : ''
        const clientName = matched
          ? matched.name
          : (targetName || (targetMobile ? `Customer (${targetMobile.slice(-4)})` : 'New Customer'))
        const isNewClient = !matched

        const rawPayAmount = Number(payRaw?.amount) || 0
        const promptLower = String(promptText || '').toLowerCase()
        const paymentKeywords = ['payment', 'paid', 'advance', 'jama', 'chuko', 'gpay', 'phonepe', 'paytm', 'upi', 'cheque', 'received']
        const hasPaymentWord = paymentKeywords.some((w) => promptLower.includes(w))
        const hasUtr = Boolean(payRaw?.utr && String(payRaw.utr).trim().length >= 6)
        const isPaymentIntent = Boolean(isOnlyPayment || activeModes.includes('receive_payment') || hasPaymentWord || hasUtr)

        const hasExplicitPayment = Boolean(payRaw && rawPayAmount > 0 && isPaymentIntent)
        const paymentAmount = hasExplicitPayment ? rawPayAmount : 0
        const orderRate = Number(orderRaw.rate) || (matched?.rate ? Number(matched.rate) : 130) || 130
        const rawOrderSku = orderRaw.sku && orderRaw.sku.trim() ? orderRaw.sku : 'Anjani 200ml'
        const orderSku = (findMatchingSku(rawOrderSku).sku || getSkuMeta(rawOrderSku)).label
        let orderQty = Number(orderRaw.qty) || (paymentAmount > 0 && orderRate > 0 ? Math.round(paymentAmount / orderRate) : 10) || 10
        let originalPieces = orderRaw.originalPieces || null
        if (!originalPieces && (orderRaw.unit === 'Piece' || orderRaw.unit === 'Bottle') && (orderSku.includes('200') || orderSku.includes('Anjani'))) {
          originalPieces = orderQty
          orderQty = orderQty % 48 === 0 ? orderQty / 48 : Number((orderQty / 48).toFixed(2))
        }
        const orderAmount = Number(orderRaw.totalAmount) || (orderQty * orderRate) || (paymentAmount > 0 ? paymentAmount : 0)

        const resolvedCompoundMapLink =
          orderRaw.mapLink ||
          clientRaw.mapLink ||
          parseGoogleMapsLocation([orderRaw.location, orderRaw.address, clientRaw.location, clientRaw.address, promptText].filter(Boolean).join(' '))?.mapLink ||
          ''

        const compoundId = 'compound-' + Date.now()

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: '', // Neat and clean: no marketing copy or redundant headers!
            type: 'compound_action',
            compoundId,
            data: {
              clientId,
              clientName,
              clientMobile: targetMobile || clientRaw.mobile || '',
              clientAlternateMobile: digitsOnly(clientRaw.alternateMobile),
              clientAddress: clientRaw.address || clientRaw.location || matched?.address || '',
              clientLocation: clientRaw.location || clientRaw.address || matched?.location || '',
              clientMapLink: clientRaw.mapLink || resolvedCompoundMapLink || matched?.mapLink || '',
              clientNotes: ensureEnglishText(clientRaw.notes || ''),
              clientContactPerson: ensureEnglishText(rawContact || matched?.contactPerson || ''),
              isNewClient,
              order: (orderRaw && (orderRaw.sku || orderRaw.qty || orderRaw.rate || orderAmount > 0)) ? {
                sku: orderSku,
                qty: orderQty,
                rate: orderRate,
                totalAmount: orderAmount,
                deliveryDate:
                  normalizeDateString(orderRaw.deliveryDate || orderRaw.date) ||
                  orderRaw.deliveryDate ||
                  orderRaw.date ||
                  normalizeDateString(promptText) ||
                  getIstTodayStr(),
                deliveryTime:
                  normalizeDeliveryTime(orderRaw.deliveryTime || orderRaw.time) ||
                  extractDeliveryTimeFromText(promptText) ||
                  '11 AM',
                location: orderRaw.location || orderRaw.address || clientRaw.address || '',
                deliveryContactPerson: String(
                  orderRaw.deliveryContactPerson ||
                  orderRaw.contactPerson ||
                  clientRaw.contactPerson ||
                  matched?.contactPerson ||
                  ''
                ).trim(),
                mapLink: resolvedCompoundMapLink,
                locationLat: parseGoogleMapsLocation([orderRaw.mapLink, clientRaw.mapLink, orderRaw.location, orderRaw.address, promptText].filter(Boolean).join(' '))?.lat ?? null,
                locationLng: parseGoogleMapsLocation([orderRaw.mapLink, clientRaw.mapLink, orderRaw.location, orderRaw.address, promptText].filter(Boolean).join(' '))?.lng ?? null,
                notes: orderRaw.notes || '',
              } : null,
              payment: hasExplicitPayment ? {
                payerName: (!isMerchantOrSelfName(payRaw.payerName) ? payRaw.payerName : '') || clientName,
                amount: paymentAmount,
                paymentMode: payRaw.paymentMode || 'online',
                onlineProvider: payRaw.onlineProvider || 'GPay',
                utr: payRaw.utr || '',
                date: payRaw.date || getIstTodayStr(),
              } : null,
              modelUsed: resData.modelUsed,
            },
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'create_client') {
        const clientData = sanitizeClientForEnglish(resData.data || {})
        const extractedMapLink =
          clientData.mapLink ||
          extractGoogleMapsUrl([clientData.location, clientData.address, promptText].filter(Boolean).join(' ')) ||
          ''
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: `👤 **New Client Detected: ${clientData.name || 'New Client'}**\nReview details below and tap **Create Client Now** to save to client master:`,
            type: 'create_client',
            clientId: 'client-' + Date.now(),
            data: {
              name: clientData.name || '',
              displayName: clientData.displayName || '',
              contactPerson: clientData.contactPerson || '',
              mobile: clientData.mobile || '',
              alternateMobile: digitsOnly(clientData.alternateMobile),
              address: clientData.address || '',
              location: clientData.location || clientData.address || '',
              mapLink: extractedMapLink,
              rate: Number(clientData.rate) || 0,
              notes: clientData.notes || '',
              isRegular: Boolean(clientData.isRegular),
              isDefaulter: Boolean(clientData.isDefaulter),
              modelUsed: resData.modelUsed,
            },
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'receive_payment') {
        const payData = resData.data || {}
        const candidatePayer = payData.payerName || payData.clientName || payData.customerName || ''
        let rawPayerName = (isMerchantOrSelfName(candidatePayer) ? '' : candidatePayer).trim()
        // Only perform contextual lookback if user prompt explicitly references previous entity
        if (!rawPayerName && Array.isArray(messages)) {
          const userPromptText = String(inputMessage || '').toLowerCase()
          const isReferential = /(?:his|her|their|same|above|this|that|ten[ua]|en[ua]|unnu|unka|inka)\b/i.test(userPromptText)
          if (isReferential) {
            for (let i = messages.length - 1; i >= 0; i--) {
              const m = messages[i]
              const nameCandidate = m.data?.clientName || m.data?.payerName || m.data?.client?.name
              if (nameCandidate) {
                rawPayerName = nameCandidate
                break
              }
            }
          }
        }
        setMessages((prev) => [...prev, buildReceivePaymentMsg(payData, rawPayerName, true)])
      } else if (resData.type === 'vendor_bill') {
        const billData = resData.data || {}
        const resolvedVendorName = billData.vendorName || billData.supplierName || 'Factory Supplier'
        const resolvedBillNumber = billData.billNumber || billData.invoiceNumber || 'N/A'
        const resolvedBillDate = billData.billDate || billData.date || getIstTodayStr()
        // Ensure every SKU item is valid, canonical, and preserves rate
        const initialItems = (billData.items || []).map((it) => {
          const skuMeta = findMatchingSku(it.sku || 'Anjani 200ml').sku || getSkuMeta(it.sku || 'Anjani 200ml')
          return {
            sku: skuMeta.label,
            qty: Number(it.qty) || 0,
            rate: Number(it.rate) || 0,
            unit: it.unit || skuMeta.unit || 'Box',
          }
        })
        const resolvedTotalAmount =
          Number(billData.totalAmount) ||
          initialItems.reduce((sum, it) => sum + (Number(it.qty) || 0) * (Number(it.rate) || 0), 0)

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: `📄 **Vendor Bill Detected from ${resolvedVendorName}**:\nI have extracted the line items below. Review the quantities and tap **Confirm & Inward** to update stock:`,
            type: 'vendor_bill',
            billId: 'bill-' + Date.now(),
            data: {
              vendorName: resolvedVendorName,
              billNumber: resolvedBillNumber,
              billDate: resolvedBillDate,
              items: initialItems,
              notes: billData.notes || '',
              totalAmount: resolvedTotalAmount,
              modelUsed: resData.modelUsed,
            },
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'retail_sales') {
        const salesData = resData.data || {}
        const rawSales = Array.isArray(salesData.sales) ? salesData.sales : []

        const enrichedSales = consolidateRetailSales(rawSales, clients, orders, aiMemories, salesData.summary)

        const batchId = 'batch-' + Date.now()
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: '',
            type: 'retail_sales',
            batchId,
            data: {
              batchId,
              sales: enrichedSales,
              modelUsed: resData.modelUsed,
              rawSummary: salesData.summary,
            },
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'accounts_cash') {
        const accountsData = resData.data || {}
        const rawEntries = (
          Array.isArray(accountsData.entries) && accountsData.entries.length > 0
            ? accountsData.entries
            : Number(accountsData.amount) > 0
              ? [{
                  type: accountsData.type || 'expense',
                  fromAccount: accountsData.fromAccount || '',
                  toAccount: accountsData.toAccount || '',
                  accountId: accountsData.accountId || (accountsData.paymentMode === 'cash' ? 'counter' : 'bank'),
                  clientName: accountsData.clientName || '',
                  category: accountsData.category || 'Miscellaneous',
                  amount: Number(accountsData.amount) || 0,
                  utr: accountsData.utr || '',
                  date: accountsData.date || '',
                  notes: accountsData.notes || '',
                }]
              : []
        ).filter((e) => e && Number(e.amount) > 0)

        const batchId = 'acct-' + Date.now()
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: '',
            type: 'accounts_cash',
            batchId,
            data: {
              batchId,
              entries: rawEntries,
              modelUsed: resData.modelUsed,
              rawSummary: accountsData.summary,
            },
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'clients_list') {
        const { searchTerm, status: statusFilter, isRegular: regularFilter, isDefaulter: defaulterFilter } = resData.data || {}
        const allClients = clients || []
        let filtered = allClients

        if (statusFilter === 'inactive') {
          filtered = filtered.filter((c) => c.active === false)
        } else if (statusFilter !== 'all') {
          filtered = filtered.filter((c) => c.active !== false)
        }

        if (regularFilter === true) {
          filtered = filtered.filter((c) => c.isRegular === true)
        }
        if (defaulterFilter === true) {
          filtered = filtered.filter((c) => c.isDefaulter === true)
        }

        if (searchTerm && String(searchTerm).trim()) {
          const term = String(searchTerm).toLowerCase().trim()
          filtered = filtered.filter((c) => {
            const display = (c.displayName || '').toLowerCase()
            const name = (c.name || '').toLowerCase()
            const contact = (c.contactPerson || '').toLowerCase()
            const phone = (c.mobile || c.phone || '').replace(/\D/g, '')
            const loc = `${c.address || ''} ${c.location || ''}`.toLowerCase()
            const notes = (c.notes || '').toLowerCase()
            return (
              display.includes(term) ||
              name.includes(term) ||
              contact.includes(term) ||
              phone.includes(term) ||
              loc.includes(term) ||
              notes.includes(term)
            )
          })
        }

        const displayClients = filtered.slice(0, 10)
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text:
              resData.text ||
              (displayClients.length > 0
                ? `👥 **Clients Directory** (${filtered.length} customer${filtered.length === 1 ? '' : 's'}${searchTerm ? ` matching "${searchTerm}"` : ''}):`
                : `👥 **Clients Directory**: No clients found${searchTerm ? ` matching "${searchTerm}"` : ''}.`),
            type: 'clients_list',
            data: {
              clients: displayClients,
              totalFound: filtered.length,
              searchTerm: searchTerm || '',
            },
            chips: [
              { label: '👥 Open Clients Tab', action: 'view_clients' },
              { label: '➕ Add New Client', action: 'open_add_client_modal' },
              { label: '💰 Outstanding Dues', value: 'outstanding dues' },
            ],
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'orders_query' || resData.type === 'orders_list') {
        const {
          dateFilter,
          targetDate,
          startDate,
          endDate,
          days,
          clientName,
          status,
        } = resData.data || {}
        const todayStr = getIstTodayStr()

        // Resolve single-day target vs multi-day range (e.g. past 60 days)
        let effectiveTargetDate = targetDate
        if (!effectiveTargetDate && !startDate && !(Number(days) > 0)) {
          const now = new Date()
          if (dateFilter === 'tomorrow') {
            const tm = new Date(now.getTime() + 24 * 60 * 60 * 1000)
            effectiveTargetDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(tm)
          } else if (dateFilter === 'today') {
            effectiveTargetDate = todayStr
          }
        }

        let resolvedStartDate = startDate || ''
        let resolvedEndDate = endDate || ''
        if (!resolvedStartDate && Number(days) > 0) {
          const startD = new Date(Date.parse(`${todayStr}T00:00:00Z`) - (Number(days) - 1) * 86400000)
          resolvedStartDate = startD.toISOString().slice(0, 10)
          resolvedEndDate = resolvedEndDate || todayStr
        } else if (resolvedStartDate && !resolvedEndDate) {
          resolvedEndDate = todayStr
        }

        const matchedCli = clientName
          ? findMatchingClient(clientName, clients)?.client || null
          : null

        // Merge in-memory orders (latest ~100) with Firestore historical orders when querying
        // historical ranges, completed deliveries, or specific clients beyond the live window
        let allOrders = [...(orders || [])]
        const needsHistoryFetch = Boolean(
          resolvedStartDate ||
          status === 'completed' ||
          dateFilter === 'all' ||
          dateFilter === 'range' ||
          matchedCli?.id,
        )
        if (needsHistoryFetch && db) {
          try {
            const orderConstraints = matchedCli?.id
              ? [where('clientId', '==', matchedCli.id)]
              : []
            const remoteOrders = await fetchPaginatedDocs(db, 'orders', orderConstraints)
            if (Array.isArray(remoteOrders) && remoteOrders.length > 0) {
              const mergedById = new Map()
              remoteOrders.forEach((ro) => {
                if (ro?.id) mergedById.set(ro.id, ro)
              })
              allOrders.forEach((lo) => {
                if (lo?.id) mergedById.set(lo.id, lo)
              })
              allOrders = Array.from(mergedById.values())
            }
          } catch (histErr) {
            console.warn('Historical orders fetch failed, using store cache:', histErr)
          }
        }

        const collapseText = (val) =>
          String(val || '')
            .toLowerCase()
            .replace(/[^a-z0-9]/g, '')

        const collapsedQueryClient = collapseText(clientName)
        const queryWords = String(clientName || '')
          .toLowerCase()
          .trim()
          .split(/\s+/)
          .filter(Boolean)

        const matchesClientOrder = (o) => {
          if (!clientName) return true
          const matchesMatchedId = Boolean(matchedCli?.id && o.clientId === matchedCli.id)
          const rawLabel = o.clientName || o.customer || o.name || ''
          const cn = rawLabel.toLowerCase()
          const collapsedCn = collapseText(rawLabel)
          const nameSubstrMatch =
            cn.includes(clientName.toLowerCase()) ||
            (collapsedQueryClient && collapsedCn.includes(collapsedQueryClient)) ||
            (queryWords.length > 1 && queryWords.every((w) => cn.includes(w)))
          return matchesMatchedId || nameSubstrMatch
        }

        const matchesStatusFilter = (o) => {
          const st = (o.status || '').toLowerCase()
          const isCancelled = st === 'cancelled' || o.isCancelled === true
          const isDelivered = st === 'delivered'
          if (status === 'open') return !isCancelled && !isDelivered
          if (status === 'completed') return isDelivered
          if (status === 'all') return true
          return !isCancelled && !isDelivered
        }

        const clientAndStatusMatched = allOrders.filter(
          (o) => matchesClientOrder(o) && matchesStatusFilter(o),
        )

        const filtered = clientAndStatusMatched
          .filter((o) => {
            if (resolvedStartDate) {
              const od = getEffectiveOrderDate(o)
              if (!od) return false
              const odDate = od.slice(0, 10)
              return odDate >= resolvedStartDate && (!resolvedEndDate || odDate <= resolvedEndDate)
            }
            if (effectiveTargetDate) {
              const od = getEffectiveOrderDate(o)
              return od.startsWith(effectiveTargetDate)
            }
            if (dateFilter === 'tomorrow' || dateFilter === 'today') {
              return false // Strict date match required: never leak all open orders!
            }
            return true
          })
          .sort((a, b) =>
            resolvedStartDate || status === 'completed'
              ? getEffectiveOrderDate(b).localeCompare(getEffectiveOrderDate(a))
              : 0,
          )

        const totalBoxes = filtered.reduce((sum, o) => sum + getOrderBoxes(o), 0)
        const totalValue = filtered.reduce((sum, o) => sum + getOrderTotalAmount(o), 0)

        const skuTotals = {}
        filtered.forEach((o) => {
          if (Array.isArray(o.items) && o.items.length > 0) {
            o.items.forEach((it) => {
              const q = Number(it.qty) || 0
              if (q > 0) {
                const k = it.sku || 'Anjani 200ml'
                skuTotals[k] = (skuTotals[k] || 0) + q
              }
            })
          } else {
            const q = getOrderBoxes(o)
            if (q > 0) {
              const k = o.sku || 'Anjani 200ml'
              skuTotals[k] = (skuTotals[k] || 0) + q
            }
          }
        })

        const periodText = Number(days) > 0
          ? `Past ${days} Days (${resolvedStartDate} to ${resolvedEndDate})`
          : resolvedStartDate
            ? `${resolvedStartDate} to ${resolvedEndDate}`
            : dateFilter === 'tomorrow'
              ? "Tomorrow's"
              : dateFilter === 'today'
                ? "Today's"
                : ''

        if (filtered.length > 0) {
          const isRangeOrCompletedSummary = Boolean(
            status === 'completed' || resolvedStartDate || Number(days) > 0,
          )
          const skuLines = Object.entries(skuTotals)
            .map(([skuName, q]) => `${q.toLocaleString('en-IN')} × ${skuName}`)
            .join(', ')
          const summaryText = isRangeOrCompletedSummary
            ? `📦 **${matchedCli?.name || clientName || 'Orders'} — ${status === 'completed' ? 'Delivered' : 'Order'} Summary**${periodText ? ` (${periodText})` : ''}\n• Orders: **${filtered.length}**\n• Total Boxes/Qty: **${totalBoxes.toLocaleString('en-IN')}**${skuLines ? ` (${skuLines})` : ''}\n• Total Value: **₹${totalValue.toLocaleString('en-IN')}**`
            : resData.text || ''

          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: summaryText,
              type: 'orders_list',
              data: {
                orders: filtered,
                dateFilter,
                targetDate: effectiveTargetDate,
                startDate: resolvedStartDate,
                endDate: resolvedEndDate,
                totalBoxes,
                totalValue,
              },
              timestamp: new Date(),
            },
          ])
        } else {
          const displayTargetName = matchedCli?.name || clientName || 'Orders'
          const shortTargetName = (matchedCli?.name || clientName || '').split(/\s+-\s+/)[0].trim()
          const isRangeOrCompleted = Boolean(
            status === 'completed' || resolvedStartDate || Number(days) > 0 || clientName,
          )

          let contextualNotes = ''
          let contextualFollowUps = null
          if (isRangeOrCompleted && (clientName || matchedCli)) {
            const [curYr, curMo] = todayStr.split('-').map(Number)
            const prevStartD = new Date(Date.UTC(curYr, curMo - 2, 1))
            const prevEndD = new Date(Date.UTC(curYr, curMo - 1, 0))
            const prevStartStr = prevStartD.toISOString().slice(0, 10)
            const prevEndStr = prevEndD.toISOString().slice(0, 10)
            const prevMonthLabel = prevStartD.toLocaleDateString('en-IN', {
              month: 'short',
              year: 'numeric',
              timeZone: 'UTC',
            })

            const prevMonthOrders = clientAndStatusMatched.filter((o) => {
              const od = getEffectiveOrderDate(o).slice(0, 10)
              return od >= prevStartStr && od <= prevEndStr
            })
            const sortedHistory = [...clientAndStatusMatched].sort((a, b) =>
              getEffectiveOrderDate(b).localeCompare(getEffectiveOrderDate(a)),
            )

            if (prevMonthOrders.length > 0) {
              const prevBoxes = prevMonthOrders.reduce((s, o) => s + getOrderBoxes(o), 0)
              const prevVal = prevMonthOrders.reduce((s, o) => s + getOrderTotalAmount(o), 0)
              contextualNotes = `\n• **Last Month (${prevMonthLabel})**: **${prevMonthOrders.length}** ${status === 'completed' ? 'delivered ' : ''}order${prevMonthOrders.length === 1 ? '' : 's'} · **${prevBoxes.toLocaleString('en-IN')} boxes** · **₹${prevVal.toLocaleString('en-IN')}**`
              contextualFollowUps = [
                `Last month ${shortTargetName}`.trim().slice(0, 32),
                `Past 60 days ${shortTargetName}`.trim().slice(0, 32),
                `Statement for ${shortTargetName}`.trim().slice(0, 32),
              ]
            } else if (sortedHistory.length > 0) {
              const latestOrd = sortedHistory[0]
              const latestDate = getEffectiveOrderDate(latestOrd).slice(0, 10) || '-'
              const latestBoxes = getOrderBoxes(latestOrd)
              contextualNotes = `\n• **Latest ${status === 'completed' ? 'Delivery' : 'Order'}**: ${latestDate} (**${latestBoxes.toLocaleString('en-IN')} boxes**)`
              contextualFollowUps = [
                `Past 60 days ${shortTargetName}`.trim().slice(0, 32),
                `Statement for ${shortTargetName}`.trim().slice(0, 32),
              ]
            }
          }

          const emptyMsg = isRangeOrCompleted
            ? `📦 **${displayTargetName}** — **0 ${status === 'completed' ? 'delivered boxes' : 'matching orders'}**${periodText ? ` in **${periodText}**` : ''}.${contextualNotes}`
            : `📦 **${periodText} Orders**: No delivery orders scheduled for ${periodText ? periodText.toLowerCase() : 'this date'}.`

          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: emptyMsg,
              type: 'orders_list',
              data: { orders: [], dateFilter, targetDate: effectiveTargetDate },
              ...(contextualFollowUps
                ? { followUps: contextualFollowUps }
                : {
                    chips: [
                      { label: "📦 Today's Orders", value: 'today orders' },
                      { label: "📦 Tomorrow's Orders", value: 'tomorrow orders' },
                      { label: '📦 All Open Orders', value: 'all open orders' },
                    ],
                  }),
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'location_update') {
        const { clientName, targetDate, mapLink, locationText, address, location } = resData.data || {}
        const effectiveLoc = mapLink || extractGoogleMapsUrl(locationText || '') || locationText || address || location || ''
        const isMapUrl = /https?:\/\/(?:maps\.|goo\.gl\/maps|maps\.app\.goo\.gl)/i.test(effectiveLoc)
        
        let targetClient = clientName ? findMatchingClient(clientName, clients)?.client : null
        let targetOrder = null

        const activeOrders = (orders || []).filter((o) => {
          const st = (o.status || '').toLowerCase()
          return st !== 'cancelled' && st !== 'delivered' && o.isCancelled !== true
        })

        if (targetClient || clientName) {
          const normName = (targetClient?.displayName || targetClient?.name || clientName || '').toLowerCase()
          const clientOrders = activeOrders.filter((o) => {
            const idMatch = targetClient?.id && o.clientId === targetClient.id
            const nameMatch = (o.clientName || o.name || '').toLowerCase().includes(normName)
            return idMatch || nameMatch
          })

          if (clientOrders.length > 0) {
            if (targetDate) {
              targetOrder = clientOrders.find((o) => getEffectiveOrderDate(o).startsWith(targetDate))
            }
            if (!targetOrder) {
              clientOrders.sort((a, b) => getEffectiveOrderDate(a).localeCompare(getEffectiveOrderDate(b)))
              targetOrder = clientOrders[0]
            }
          }
        }

        // Fallback to recent message context if client was omitted
        if (!targetOrder && Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i]
            if (m.type === 'orders_list' && Array.isArray(m.data?.orders) && m.data.orders.length > 0) {
              targetOrder = m.data.orders[0]
              break
            }
            if (m.data?.order) {
              targetOrder = m.data.order
              break
            }
          }
        }

        let savedTarget = ''
        if (targetOrder?.id && effectiveLoc) {
          try {
            const orderPatch = isMapUrl
              ? { mapLink: effectiveLoc, location: effectiveLoc }
              : { address: effectiveLoc, location: effectiveLoc, deliveryAddress: effectiveLoc }
            await updateOrder(targetOrder.id, orderPatch)
            savedTarget = `Order #${targetOrder.id.slice(-6)}`
          } catch (e) {
            console.error('Failed to update order location:', e)
          }
        }

        if (targetClient?.id && effectiveLoc) {
          try {
            const clientPatch = isMapUrl
              ? { mapLink: effectiveLoc, location: effectiveLoc }
              : { address: effectiveLoc, location: effectiveLoc }
            await updateClient(targetClient.id, clientPatch)
            if (!savedTarget) savedTarget = targetClient.displayName || targetClient.name
          } catch (e) {
            console.error('Failed to update client location:', e)
          }
        }

        toast.success(savedTarget ? `Location saved to ${savedTarget}!` : 'Location saved!')
        const displayName = targetClient?.displayName || targetClient?.name || targetOrder?.clientName || clientName || 'Order'

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: isMapUrl
              ? `📍 **Location Saved for ${displayName}**${targetOrder ? ` (Order #${targetOrder.id?.slice(-6)})` : ''}:\n• [Open Map Location](${effectiveLoc})`
              : `📍 **Delivery Address Updated for ${displayName}**${targetOrder ? ` (Order #${targetOrder.id?.slice(-6)})` : ''}:\n• **${effectiveLoc}** ✓`,
            type: 'location_update',
            data: { mapLink: isMapUrl ? effectiveLoc : null, address: effectiveLoc, client: targetClient, order: targetOrder },
            chips: [
              { label: `Saved to ${displayName} ✓`, action: 'view_orders' },
              { label: 'View Orders', action: 'view_orders' },
            ],
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'update_price') {
        const { clientName, rate, sku } = resData.data || {}
        let targetClient = clientName ? findMatchingClient(clientName, clients)?.client || null : null
        if (!targetClient && !clientName && Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const prevName = messages[i]?.data?.clientName || messages[i]?.data?.client?.name
            if (prevName) {
              targetClient = findMatchingClient(prevName, clients)?.client || null
              if (targetClient) break
            }
          }
        }

        const newRate = Number(rate) || 0
        const resolvedSku = sku ? getSkuMeta(sku).label : 'Anjani 200ml'
        if (targetClient && newRate > 0) {
          try {
            const ratePatch = {
              skuRates: {
                ...(targetClient.skuRates || {}),
                [resolvedSku]: newRate,
              },
            }
            if (!sku || resolvedSku === 'Anjani 200ml') {
              ratePatch.rate = newRate
            }
            await updateClient(targetClient.id, ratePatch)
            const clientTitle = targetClient.displayName || targetClient.name
            toast.success(`Rate for ${clientTitle} (${resolvedSku}) updated to ₹${newRate}!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `💰 **Rate Updated for ${clientTitle}**\n• Agreed Rate: **₹${newRate}** per box (${resolvedSku})\n• Client master profile has been updated.`,
                type: 'update_price',
                data: { clientId: targetClient.id, clientName: clientTitle, rate: newRate, sku: resolvedSku },
                chips: [
                  { label: `Rate ₹${newRate} Saved ✓`, action: 'view_clients' },
                  { label: 'View Orders', action: 'view_orders' },
                ],
                timestamp: new Date(),
              },
            ])
          } catch (err) {
            console.error('Failed to update client price:', err)
            toast.error('Failed to update client price')
          }
        } else if (clientName && newRate > 0) {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `Could not find client **${clientName}** to update rate to **₹${newRate}**. Please check the client name or view clients:`,
              type: 'update_price',
              data: { rate: newRate },
              chips: [{ label: '👥 View Clients', action: 'view_clients' }],
              timestamp: new Date(),
            },
          ])
        } else if (newRate > 0) {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `💰 **Price Update: ₹${newRate}**\nPlease specify which customer's rate to update (e.g. *"Update Maruti Caterers rate to ₹${newRate}"*).`,
              type: 'update_price',
              data: { rate: newRate },
              timestamp: new Date(),
            },
          ])
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `💰 **Update Price**: Please specify the new rate and customer (e.g., *"Update price to 140 for Maruti Caterers"*).`,
              type: 'update_price',
              data: {},
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'edit_client') {
        const { clientName, fieldToUpdate, newValue, active } = resData.data || {}
        let targetClient = clientName ? findMatchingClient(clientName, clients)?.client || null : null
        if (!targetClient && !clientName && Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const prevName = messages[i]?.data?.clientName || messages[i]?.data?.client?.name
            if (prevName) {
              targetClient = findMatchingClient(prevName, clients)?.client || null
              if (targetClient) break
            }
          }
        }

        if (targetClient) {
          const clientTitle = targetClient.displayName || targetClient.name
          try {
            const toBoolFlag = (val) => {
              if (typeof val === 'boolean') return val
              const s = String(val ?? '').toLowerCase().trim()
              return !(s === 'false' || s === '0' || s === 'no' || s === 'remove' || s === 'off')
            }
            const fieldMap = {
              inactive: 'active',
              active: 'active',
              name: 'name',
              displayname: 'displayName',
              display_name: 'displayName',
              alias: 'displayName',
              rate: 'rate',
              price: 'rate',
              mobile: 'mobile',
              phone: 'mobile',
              address: 'address',
              location: 'location',
              maplink: 'mapLink',
              map_link: 'mapLink',
              contactperson: 'contactPerson',
              contact_person: 'contactPerson',
              notes: 'notes',
              isregular: 'isRegular',
              is_regular: 'isRegular',
              regular: 'isRegular',
              isdefaulter: 'isDefaulter',
              is_defaulter: 'isDefaulter',
              defaulter: 'isDefaulter',
            }

            const incomingUpdates = { ...(resData.data?.updates || {}) }
            const f = String(fieldToUpdate || '').toLowerCase().trim()
            const isExplicitStatusTarget = f === 'active' || f === 'inactive'
            if (active !== undefined && isExplicitStatusTarget) {
              incomingUpdates.active = active
            }
            if (f) {
              const mappedKey = fieldMap[f] || fieldToUpdate
              if (f === 'inactive') {
                incomingUpdates.active = false
              } else if (f === 'active') {
                incomingUpdates.active = newValue !== undefined && newValue !== '' ? toBoolFlag(newValue) : true
              } else if (mappedKey === 'isRegular' || mappedKey === 'isDefaulter') {
                incomingUpdates[mappedKey] = newValue !== undefined && newValue !== '' ? toBoolFlag(newValue) : true
              } else if (newValue !== undefined && newValue !== '') {
                incomingUpdates[mappedKey] = newValue
              }
            }

            const patch = {}
            const appliedClientChanges = []

            if (incomingUpdates.active !== undefined && (isExplicitStatusTarget || !f)) {
              patch.active = Boolean(incomingUpdates.active)
              appliedClientChanges.push(patch.active ? `Status: **Active**` : `Status: **Inactive**`)
            }
            if (incomingUpdates.name !== undefined) {
              const cleanName = ensureEnglishText(String(incomingUpdates.name || '').trim())
              if (cleanName) {
                patch.name = cleanName
                if (incomingUpdates.displayName === undefined && (!targetClient.displayName || targetClient.displayName === targetClient.name)) {
                  patch.displayName = cleanName
                }
                appliedClientChanges.push(`🏢 Name: **${cleanName}**`)
              }
            }
            if (incomingUpdates.displayName !== undefined) {
              const cleanDisplay = ensureEnglishText(String(incomingUpdates.displayName || '').trim())
              if (cleanDisplay) {
                patch.displayName = cleanDisplay
                appliedClientChanges.push(`🏷️ Display Name: **${cleanDisplay}**`)
              }
            }
            if (incomingUpdates.mobile !== undefined) {
              const cleanMobile = String(incomingUpdates.mobile || '').replace(/\D/g, '')
              if (cleanMobile) {
                patch.mobile = cleanMobile
                appliedClientChanges.push(`📱 Mobile: **${cleanMobile}**`)
              }
            }
            if (incomingUpdates.address !== undefined || incomingUpdates.location !== undefined) {
              const addr = String(incomingUpdates.address || incomingUpdates.location || '').trim()
              if (addr) {
                patch.address = addr
                patch.location = addr
                appliedClientChanges.push(`📍 Address: **${addr}**`)
              }
            }
            if (incomingUpdates.mapLink !== undefined) {
              const link = String(incomingUpdates.mapLink || '').trim()
              if (link) {
                patch.mapLink = link
                appliedClientChanges.push(`🗺️ Map Link updated`)
              }
            }
            if (incomingUpdates.contactPerson !== undefined) {
              const cp = String(incomingUpdates.contactPerson || '').trim()
              if (cp) {
                patch.contactPerson = cp
                appliedClientChanges.push(`👤 Contact Person: **${cp}**`)
              }
            }
            if (incomingUpdates.rate !== undefined) {
              const numRate = Number(incomingUpdates.rate) || 0
              if (numRate > 0) {
                patch.rate = numRate
                appliedClientChanges.push(`💰 Rate: **₹${numRate}/box**`)
              }
            }
            if (incomingUpdates.notes !== undefined) {
              patch.notes = String(incomingUpdates.notes || '').trim()
              appliedClientChanges.push(`📝 Notes: **${patch.notes}**`)
            }
            if (incomingUpdates.isRegular !== undefined) {
              patch.isRegular = Boolean(incomingUpdates.isRegular)
              appliedClientChanges.push(patch.isRegular ? `⭐ Regular Client: **Yes**` : `Regular Client: **Removed**`)
            }
            if (incomingUpdates.isDefaulter !== undefined) {
              patch.isDefaulter = Boolean(incomingUpdates.isDefaulter)
              appliedClientChanges.push(patch.isDefaulter ? `⚠️ Defaulter Status: **Flagged**` : `✅ Defaulter Status: **Cleared**`)
            }

            if (appliedClientChanges.length > 0) {
              await updateClient(targetClient.id, patch)
              toast.success(`Client ${clientTitle} updated!`)

              const singleText =
                appliedClientChanges.length === 1 && patch.active === false
                  ? `👤 Client **${clientTitle}** has been marked as **Inactive** ✓`
                  : appliedClientChanges.length === 1 && patch.active === true
                  ? `👤 Client **${clientTitle}** has been marked as **Active** ✓`
                  : appliedClientChanges.length === 1 && patch.mobile
                  ? `📱 Updated mobile for **${clientTitle}** to **${patch.mobile}** ✓`
                  : appliedClientChanges.length === 1 && patch.address
                  ? `📍 Updated address for **${clientTitle}** to **${patch.address}** ✓`
                  : appliedClientChanges.length === 1 && patch.contactPerson
                  ? `👤 Updated contact person for **${clientTitle}** to **${patch.contactPerson}** ✓`
                  : appliedClientChanges.length === 1 && patch.rate
                  ? `💰 Updated rate for **${clientTitle}** to **₹${patch.rate}/box** ✓`
                  : appliedClientChanges.length === 1 && patch.name
                  ? `🏢 Renamed client **${clientTitle}** to **${patch.name}** ✓`
                  : `👤 **Updated Client Profile for ${clientTitle}**:\n${appliedClientChanges.map((c) => `• ${c}`).join('\n')} ✓`

              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: singleText,
                  type: 'edit_client',
                  data: { clientId: targetClient.id, ...patch },
                  chips: [{ label: 'View Clients', action: 'view_clients' }],
                  timestamp: new Date(),
                },
              ])
            } else {
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `Client **${clientTitle}** found. What detail would you like to edit? (e.g. phone, address, rate, regular/defaulter flag, or mark inactive)`,
                  type: 'edit_client',
                  chips: [
                    { label: 'Mark Inactive', value: `mark ${clientTitle} inactive` },
                    { label: 'Update Phone', value: `update phone of ${clientTitle}` },
                  ],
                  timestamp: new Date(),
                },
              ])
            }
          } catch (err) {
            console.error('Failed to update client profile:', err)
            toast.error('Failed to update client')
          }
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `Could not find client **${clientName || 'specified'}**. Please check the client name or tap below:`,
              type: 'edit_client',
              chips: [{ label: '👥 View Clients', action: 'view_clients' }],
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'cancel_payment') {
        const { clientName, amount, paymentId } = resData.data || {}
        let targetClient = clientName ? findMatchingClient(clientName, clients)?.client || null : null
        const targetAmount = Number(amount) || 0

        // Contextual lookback if targetClient is missing
        if (!targetClient && Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i]
            const nameCandidate = m.data?.clientName || m.data?.payerName || m.data?.client?.name
            if (nameCandidate) {
              targetClient = findMatchingClient(nameCandidate, clients)?.client || null
              if (targetClient) break
            }
          }
        }

        // Check if there is an unconfirmed payment draft in chat
        let unconfirmedDraft = null
        if (Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i]
            if (m.type === 'receive_payment' && m.data && !recordedPayments[m.paymentId || m.id]) {
              unconfirmedDraft = m
              break
            }
          }
        }

        if (unconfirmedDraft) {
          const clientTitle = targetClient?.displayName || targetClient?.name || unconfirmedDraft.data.clientName || 'Customer'
          const draftAmt = Number(unconfirmedDraft.data.amount || targetAmount || 0)
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `❌ **Payment Draft Cancelled**:\n• Customer: **${clientTitle}**\n• Draft Amount: **₹${draftAmt.toLocaleString('en-IN')}**\nNo payment was recorded to ledger.`,
              type: 'cancel_payment',
              chips: [{ label: 'View Ledger', action: 'view_ledger' }],
              timestamp: new Date(),
            },
          ])
          toast.success(`Payment draft for ${clientTitle} cancelled!`)
          return
        }

        try {
          let foundPayment = null
          if (paymentId) {
            foundPayment = { id: paymentId, amount: targetAmount }
          } else if (targetClient) {
            const q = firestoreQuery(
              collection(db, 'payments'),
              where('clientId', '==', targetClient.id),
              orderBy('createdAt', 'desc'),
              limit(10)
            )
            const snap = await getDocs(q)
            if (!snap.empty) {
              if (targetAmount > 0) {
                const matchDoc = snap.docs.find((d) => Number(d.data().amount) === targetAmount)
                if (matchDoc) foundPayment = { id: matchDoc.id, ...matchDoc.data() }
              }
              if (!foundPayment) {
                foundPayment = { id: snap.docs[0].id, ...snap.docs[0].data() }
              }
            }
          }

          if (foundPayment) {
            await deletePayment(foundPayment.id)
            const clientTitle = targetClient?.displayName || targetClient?.name || clientName || 'Customer'
            const cancelledAmt = foundPayment.amount || targetAmount
            toast.success(`Payment of ₹${cancelledAmt} cancelled!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `🗑️ **Payment Cancelled**:\n• Customer: **${clientTitle}**\n• Amount: **₹${Number(cancelledAmt).toLocaleString('en-IN')}**\n• Ledger & outstanding balance have been reversed ✓`,
                type: 'cancel_payment',
                data: { paymentId: foundPayment.id, clientName: clientTitle, amount: cancelledAmt },
                chips: [{ label: 'View Ledger', action: 'view_ledger' }],
                timestamp: new Date(),
              },
            ])
          } else {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `No matching payment record found for **${clientName || targetClient?.name || 'customer'}**${targetAmount > 0 ? ` of ₹${targetAmount}` : ''} to cancel.`,
                type: 'cancel_payment',
                chips: [{ label: 'View Payments', action: 'view_ledger' }],
                timestamp: new Date(),
              },
            ])
          }
        } catch (err) {
          console.error('Failed to cancel payment:', err)
          toast.error('Failed to cancel payment')
        }
      } else if (resData.type === 'edit_payment') {
        const {
          clientName,
          oldAmount,
          newAmount,
          amount,
          paymentMode,
          accountId,
          receivedBy,
          paymentId,
          changes,
        } = resData.data || {}
        let targetClient = clientName ? findMatchingClient(clientName, clients)?.client || null : null
        let targetNew = Number(newAmount) || Number(amount) || 0
        const targetOld = Number(oldAmount) || 0

        // Extract amount from changes if targetNew is 0 (e.g. "Edit to 2" -> 2)
        if (targetNew <= 0 && changes) {
          const numMatch = String(changes).match(/(?:to|as|amount|rs|₹)?\s*(\d+(?:\.\d+)?)/i)
          if (numMatch) targetNew = parseFloat(numMatch[1])
        }

        const requestedAccountId = resolvePaymentCustodyAccount(
          accountId || receivedBy,
          `${changes || ''} ${query || ''}`,
          paymentMode || '',
        )

        // Contextual lookback if targetClient is missing
        if (!targetClient && Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i]
            const nameCandidate = m.data?.clientName || m.data?.payerName || m.data?.client?.name
            if (nameCandidate) {
              targetClient = findMatchingClient(nameCandidate, clients)?.client || null
              if (targetClient) break
            }
          }
        }

        // STEP 1: Check for an unconfirmed payment draft card in recent chat messages
        let unconfirmedDraft = null
        if (Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i]
            if (m.type === 'receive_payment' && m.data && !recordedPayments[m.paymentId || m.id]) {
              unconfirmedDraft = m
              break
            }
          }
        }

        const resolvedDraftAmount = targetNew > 0 ? targetNew : Number(unconfirmedDraft?.data?.amount) || 0
        if (unconfirmedDraft && resolvedDraftAmount > 0) {
          const finalClientName = targetClient?.displayName || targetClient?.name || unconfirmedDraft.data.clientName || 'Customer'
          const finalClientId = targetClient?.id || unconfirmedDraft.data.clientId || ''
          const finalMethod = (paymentMode && ['cash', 'online', 'cheque'].includes(paymentMode))
            ? paymentMode
            : requestedAccountId && requestedAccountId !== 'bank'
              ? 'cash'
              : unconfirmedDraft.data.method || 'online'
          const finalAccountId =
            requestedAccountId ||
            (paymentMode === 'online' ? 'bank' : paymentMode === 'cash' ? 'counter' : unconfirmedDraft.data.accountId) ||
            (finalMethod === 'cash' ? 'counter' : 'bank')

          // Render updated draft card
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `💰 **Payment Receipt Detected: ₹${resolvedDraftAmount.toLocaleString('en-IN')}** (${formatAccountDisplayLabel(finalAccountId)})\nReview transaction and tap **Confirm & Record Payment**:`,
              type: 'receive_payment',
              paymentId: 'pay-' + Date.now(),
              data: {
                ...unconfirmedDraft.data,
                amount: resolvedDraftAmount,
                clientName: finalClientName,
                clientId: finalClientId,
                method: finalMethod,
                accountId: finalAccountId,
              },
              chips: [
                { label: 'Confirm & Record Payment', action: 'confirm_latest_payment' },
                { label: 'View Ledger', action: 'view_ledger' },
              ],
              timestamp: new Date(),
            },
          ])
          toast.success(`Payment draft updated (₹${resolvedDraftAmount.toLocaleString('en-IN')} • ${formatAccountDisplayLabel(finalAccountId)})!`)
          return
        }

        // STEP 2: If no unconfirmed draft in chat, search Firestore for an existing recorded payment
        try {
          let foundPayment = null
          if (paymentId) {
            foundPayment = { id: paymentId, amount: targetOld }
          } else if (targetClient) {
            const q = firestoreQuery(
              collection(db, 'payments'),
              where('clientId', '==', targetClient.id),
              orderBy('createdAt', 'desc'),
              limit(10)
            )
            const snap = await getDocs(q)
            if (!snap.empty) {
              const matchAmt = targetOld > 0 ? targetOld : targetNew
              if (matchAmt > 0) {
                const matchDoc = snap.docs.find((d) => Number(d.data().amount) === matchAmt)
                if (matchDoc) foundPayment = { id: matchDoc.id, ...matchDoc.data() }
              }
              if (!foundPayment) {
                foundPayment = { id: snap.docs[0].id, ...snap.docs[0].data() }
              }
            }
          }

          const finalRecordedAmount = targetNew > 0 ? targetNew : Number(foundPayment?.amount) || 0
          if (foundPayment && finalRecordedAmount > 0 && (targetNew > 0 || requestedAccountId || paymentMode)) {
            const clientTitle = targetClient?.displayName || targetClient?.name || clientName || 'Customer'
            const prevMethod = foundPayment.method || 'online'
            const nextMethod = (paymentMode && ['cash', 'online', 'cheque'].includes(paymentMode))
              ? paymentMode
              : requestedAccountId && requestedAccountId !== 'bank'
                ? 'cash'
                : prevMethod
            const prevAccountId =
              foundPayment.accountId || (prevMethod === 'cash' ? 'counter' : 'bank')
            const nextAccountId =
              requestedAccountId ||
              (paymentMode === 'online' ? 'bank' : paymentMode === 'cash' ? 'counter' : prevAccountId)

            const editNote = requestedAccountId && requestedAccountId !== prevAccountId
              ? `Custody updated to ${formatAccountDisplayLabel(nextAccountId)}`
              : `Edited from ₹${foundPayment.amount || targetOld} to ₹${finalRecordedAmount}`

            if (typeof updatePaymentAccountEntry === 'function') {
              await updatePaymentAccountEntry(foundPayment.id, {
                amount: finalRecordedAmount,
                accountId: nextAccountId,
                note: editNote,
              })
              if (nextMethod !== prevMethod) {
                await updateDoc(doc(db, 'payments', foundPayment.id), {
                  method: nextMethod,
                  updatedAt: serverTimestamp(),
                })
              }
            } else {
              await deletePayment(foundPayment.id)
              await addPayment({
                clientId: targetClient?.id || foundPayment.clientId,
                clientName: clientTitle,
                amount: finalRecordedAmount,
                method: nextMethod,
                accountId: nextAccountId,
                date: getIstTodayStr(),
                notes: editNote,
              })
            }

            const prevAmtNum = Number(foundPayment.amount || targetOld || finalRecordedAmount)
            const changeLines = [`• Customer: **${clientTitle}**`]
            if (prevAmtNum !== finalRecordedAmount) {
              changeLines.push(`• Previous Amount: **₹${prevAmtNum.toLocaleString('en-IN')}**`)
              changeLines.push(`• New Amount: **₹${finalRecordedAmount.toLocaleString('en-IN')}**`)
            } else {
              changeLines.push(`• Amount: **₹${finalRecordedAmount.toLocaleString('en-IN')}**`)
            }
            if (prevAccountId !== nextAccountId || requestedAccountId) {
              changeLines.push(
                `• Custody / Account: **${formatAccountDisplayLabel(prevAccountId)}** ➔ **${formatAccountDisplayLabel(nextAccountId)}**`,
              )
            }
            changeLines.push('• Ledger & customer balance updated ✓')

            toast.success(`Payment updated (${formatAccountDisplayLabel(nextAccountId)})!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `✏️ **Payment Updated**:\n${changeLines.join('\n')}`,
                type: 'edit_payment',
                data: {
                  clientId: targetClient?.id,
                  newAmount: finalRecordedAmount,
                  accountId: nextAccountId,
                },
                chips: [{ label: 'View Ledger', action: 'view_ledger' }],
                timestamp: new Date(),
              },
            ])
            return
          }

          // STEP 3: Fallback if neither found
          const clientTitle = targetClient?.displayName || targetClient?.name || clientName || 'Customer'
          if (targetClient && targetNew > 0) {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `No prior payment found for **${clientTitle}** to edit. Would you like to record a new payment of **₹${targetNew.toLocaleString('en-IN')}**?`,
                type: 'receive_payment',
                paymentId: 'pay-' + Date.now(),
                data: {
                  clientName: clientTitle,
                  clientId: targetClient.id,
                  amount: targetNew,
                  method: paymentMode || 'online',
                  accountId: paymentMode === 'cash' ? 'counter' : 'bank',
                },
                chips: [
                  { label: 'Confirm & Record Payment', action: 'confirm_latest_payment' },
                  { label: 'View Ledger', action: 'view_ledger' },
                ],
                timestamp: new Date(),
              },
            ])
          } else {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `Please specify the corrected payment amount and customer (e.g. *"Change Maruti payment from 1500 to 2000"*).`,
                type: 'edit_payment',
                timestamp: new Date(),
              },
            ])
          }
        } catch (err) {
          console.error('Failed to edit payment:', err)
          toast.error('Failed to edit payment')
        }
      } else if (resData.type === 'record_expense') {
        const {
          amount,
          category,
          note,
          accountId,
          date,
          paymentMode,
          isRecurring,
          frequency,
          nextOccurrenceDate,
          startKm,
          endKm,
        } = resData.data || {}
        const numAmount = Number(amount) || 0
        if (numAmount > 0) {
          try {
            const effAcc = accountId || (paymentMode === 'online' ? 'bank' : 'counter')
            const acctMeta = getAccountMeta(effAcc)
            const acctLabel = acctMeta?.shortLabel || acctMeta?.name || (effAcc === 'counter' ? 'Counter Cash' : effAcc === 'bank' ? 'Bank Account' : effAcc)
            if (isRecurring) {
              const recPayload = {
                amount: numAmount,
                category: category || 'Miscellaneous',
                note: note ? String(note).trim() : '',
                frequency: frequency || 'monthly',
                nextOccurrenceDate: nextOccurrenceDate || date || getIstTodayStr(),
                accountId: effAcc,
                status: 'active',
                createdAt: serverTimestamp(),
              }
              const recRef = await addDoc(collection(db, 'recurringExpenses'), recPayload)
              toast.success(`Recurring expense template of ₹${numAmount} saved!`)
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `🔁 **Recurring Expense Added: ₹${numAmount.toLocaleString('en-IN')} (${recPayload.frequency})**\n• Category: **${recPayload.category}**\n• Account: **${acctLabel}**\n• Next Due: **${recPayload.nextOccurrenceDate}**${recPayload.note ? `\n• Note: *${recPayload.note}*` : ''}`,
                  type: 'record_expense',
                  data: { id: recRef?.id || 'rec-' + Date.now(), ...recPayload },
                  chips: [{ label: 'View Expenses', action: 'view_expenses' }],
                  timestamp: new Date(),
                },
              ])
              return
            }
            let expDate = new Date()
            if (date && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
              const [y, m, d] = date.trim().split('-').map(Number)
              const now = new Date()
              if (!(y === now.getFullYear() && m === (now.getMonth() + 1) && d === now.getDate())) {
                expDate = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds())
              }
            }
            const parsedStartKm = startKm !== undefined ? Number(startKm) : undefined
            const parsedEndKm = endKm !== undefined ? Number(endKm) : undefined
            const totalKm =
              Number.isFinite(parsedStartKm) && Number.isFinite(parsedEndKm) && parsedEndKm >= parsedStartKm
                ? parsedEndKm - parsedStartKm
                : undefined
            const expPayload = {
              amount: numAmount,
              category: category || 'Miscellaneous',
              note: note ? String(note).trim() : '',
              accountId: effAcc,
              date: expDate,
              ...(Number.isFinite(parsedStartKm) ? { startKm: parsedStartKm } : {}),
              ...(Number.isFinite(parsedEndKm) ? { endKm: parsedEndKm } : {}),
              ...(Number.isFinite(totalKm) ? { totalKm } : {}),
            }
            const savedExp = await addExpense(expPayload)
            const expId = savedExp?.id || 'exp-' + Date.now()
            setRecordedExpenses((prev) => ({
              ...prev,
              [expId]: savedExp || expPayload,
              latest: { id: expId, ...expPayload },
            }))
            toast.success(`Expense of ₹${numAmount} recorded successfully!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `💸 **Expense Recorded: ₹${numAmount.toLocaleString('en-IN')}**\n• Category: **${expPayload.category}**\n• Details: **${expPayload.note || 'Operational expense'}**\n• Paid from: **${acctLabel}**${Number.isFinite(totalKm) ? `\n• Distance: **${totalKm} km** (${parsedStartKm} → ${parsedEndKm})` : ''}\nAccount balance updated ✓`,
                type: 'record_expense',
                expenseId: expId,
                data: { id: expId, ...expPayload },
                chips: [
                  { label: 'View Accounts', action: 'view_accounts' },
                  { label: "Today's Expenses", action: 'query_expenses_today' },
                ],
                timestamp: new Date(),
              },
            ])
          } catch (err) {
            toast.error('Failed to record expense: ' + err.message)
          }
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: 'Please specify the expense amount (e.g. *"Record expense of 500 Rs for Loader"*).',
              type: 'record_expense',
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'edit_expense') {
        const { amount, newAmount, oldAmount, category, accountId, note, date, expenseId, isRecurring, changes } = resData.data || {}
        let targetNew = Number(newAmount) || Number(amount) || 0
        const targetOld = Number(oldAmount) || 0

        if (targetNew <= 0 && changes) {
          const numMatch = String(changes).match(/(?:to|as|amount|rs|₹)?\s*(\d+(?:\.\d+)?)/i)
          if (numMatch) targetNew = parseFloat(numMatch[1])
        }

        if (isRecurring) {
          try {
            const recSnap = await getDocs(firestoreQuery(collection(db, 'recurringExpenses'), limit(30)))
            const matchedRec = recSnap.docs.find((d) => {
              const rd = d.data() || {}
              if (expenseId && d.id === expenseId) return true
              const catMatch = category && String(rd.category || '').toLowerCase().includes(category.toLowerCase())
              const amtMatch = targetOld > 0 && Number(rd.amount) === targetOld
              return catMatch || amtMatch
            })
            if (matchedRec) {
              const rd = matchedRec.data() || {}
              const recPatch = {
                ...(targetNew > 0 ? { amount: targetNew } : {}),
                ...(category ? { category } : {}),
                ...(accountId ? { accountId } : {}),
                ...(note ? { note } : {}),
                ...(date ? { nextOccurrenceDate: date } : {}),
              }
              await updateDoc(doc(db, 'recurringExpenses', matchedRec.id), recPatch)
              toast.success('Recurring expense template updated!')
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `✏️ **Recurring Expense Updated**:\n• Category: **${recPatch.category || rd.category || 'Recurring'}**\n• Amount: **₹${Number(recPatch.amount || rd.amount || 0).toLocaleString('en-IN')}** ✓`,
                  type: 'record_expense',
                  chips: [{ label: 'View Expenses', action: 'view_expenses' }],
                  timestamp: new Date(),
                },
              ])
              return
            }
          } catch (recErr) {
            toast.error('Failed to update recurring expense: ' + recErr.message)
            return
          }
        }

        let targetExpenseRecord = null
        if (expenseId) {
          targetExpenseRecord = { id: expenseId, amount: targetOld }
        } else if (recordedExpenses.latest) {
          targetExpenseRecord = recordedExpenses.latest
        } else if (Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i]
            if (m.type === 'record_expense' && m.data?.id) {
              targetExpenseRecord = m.data
              break
            }
          }
        }

        try {
          let foundExpense = null
          if (targetExpenseRecord?.id && !String(targetExpenseRecord.id).startsWith('exp-')) {
            foundExpense = targetExpenseRecord
          } else {
            const q = firestoreQuery(
              collection(db, 'expenses'),
              orderBy('createdAt', 'desc'),
              limit(10)
            )
            const snap = await getDocs(q)
            if (!snap.empty) {
              if (targetOld > 0) {
                const matchDoc = snap.docs.find((d) => Number(d.data().amount) === targetOld)
                if (matchDoc) foundExpense = { id: matchDoc.id, ...matchDoc.data() }
              }
              if (!foundExpense && category) {
                const matchCat = snap.docs.find((d) => (d.data().category || '').toLowerCase().includes(category.toLowerCase()))
                if (matchCat) foundExpense = { id: matchCat.id, ...matchCat.data() }
              }
              if (!foundExpense) {
                foundExpense = { id: snap.docs[0].id, ...snap.docs[0].data() }
              }
            }
          }

          if (foundExpense && (targetNew > 0 || category || accountId || note || date)) {
            const resolvedAmount = targetNew > 0 ? targetNew : Number(foundExpense.amount || targetOld || 0)
            if (resolvedAmount > 0) {
              const effCat = category || foundExpense.category || 'Miscellaneous'
              const effAcc = accountId || foundExpense.accountId || 'counter'
              const effNote = note || foundExpense.note || effCat
              let effDate = foundExpense.date || new Date()
              if (date && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
                const [y, m, d] = date.trim().split('-').map(Number)
                effDate = new Date(y, m - 1, d, 12, 0, 0)
              }
              await updateAccountExpense(foundExpense.id, {
                amount: resolvedAmount,
                category: effCat,
                accountId: effAcc,
                note: effNote,
                date: effDate,
              })

              const acctMeta = getAccountMeta(effAcc)
              const acctLabel = acctMeta?.shortLabel || acctMeta?.name || effAcc
              const prevAmt = Number(foundExpense.amount || targetOld || resolvedAmount)
              const amtChanged = prevAmt !== resolvedAmount
              toast.success(amtChanged ? `Expense updated to ₹${resolvedAmount}!` : `Expense updated (${effCat} • ${acctLabel})!`)
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `✏️ **Expense Updated**:\n• Category: **${effCat}**\n${amtChanged ? `• Previous Amount: **₹${prevAmt.toLocaleString('en-IN')}**\n• New Amount: **₹${resolvedAmount.toLocaleString('en-IN')}**` : `• Amount: **₹${resolvedAmount.toLocaleString('en-IN')}**`}\n• Done By / Account: **${acctLabel}**${note ? `\n• Note: *${effNote}*` : ''}\n• Account balance synchronized ✓`,
                  type: 'edit_expense',
                  data: { expenseId: foundExpense.id, newAmount: resolvedAmount, category: effCat, accountId: effAcc },
                  chips: [
                    { label: 'View Accounts', action: 'view_accounts' },
                    { label: "Today's Expenses", action: 'query_expenses_today' },
                  ],
                  timestamp: new Date(),
                },
              ])
              return
            }
          }

          if (targetNew > 0) {
            let expDate = new Date()
            if (date && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
              const [y, m, d] = date.trim().split('-').map(Number)
              const now = new Date()
              if (!(y === now.getFullYear() && m === (now.getMonth() + 1) && d === now.getDate())) {
                expDate = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds())
              }
            }
            const effAcc = accountId || 'counter'
            const effCat = category || 'Miscellaneous'
            const effNote = note || effCat
            const savedExp = await addExpense({
              amount: targetNew,
              category: effCat,
              accountId: effAcc,
              note: effNote,
              date: expDate,
            })
            const acctMeta = getAccountMeta(effAcc)
            const acctLabel = acctMeta?.shortLabel || acctMeta?.name || effAcc
            toast.success(`Expense of ₹${targetNew} recorded!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `💸 **Expense Recorded: ₹${targetNew.toLocaleString('en-IN')}**\n• Category: **${effCat}**\n• Account: **${acctLabel}**\n• Note: *${effNote}*\nAccount balance updated ✓`,
                type: 'record_expense',
                data: savedExp,
                chips: [{ label: 'View Accounts', action: 'view_accounts' }],
                timestamp: new Date(),
              },
            ])
          } else {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: 'Please specify the corrected expense amount (e.g. *"Change petrol expense to 600"*).',
                type: 'edit_expense',
                timestamp: new Date(),
              },
            ])
          }
        } catch (err) {
          console.error('Failed to edit expense:', err)
          toast.error('Failed to edit expense: ' + err.message)
        }
      } else if (resData.type === 'cancel_expense') {
        const { amount, category, accountId, expenseId, isRecurring } = resData.data || {}
        const targetAmount = Number(amount) || 0

        if (isRecurring) {
          try {
            const recSnap = await getDocs(firestoreQuery(collection(db, 'recurringExpenses'), limit(30)))
            const matchedRec = recSnap.docs.find((d) => {
              const rd = d.data() || {}
              if (expenseId && d.id === expenseId) return true
              const catMatch = category && String(rd.category || '').toLowerCase().includes(category.toLowerCase())
              const amtMatch = targetAmount > 0 && Number(rd.amount) === targetAmount
              return catMatch || amtMatch
            })
            if (matchedRec) {
              const rd = matchedRec.data() || {}
              await deleteDoc(doc(db, 'recurringExpenses', matchedRec.id))
              toast.success(`Recurring expense template deleted!`)
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `🗑️ **Recurring Expense Deleted**:\n• Category: **${rd.category || 'Recurring Expense'}**\n• Amount: **₹${Number(rd.amount || 0).toLocaleString('en-IN')}**`,
                  type: 'cancel_expense',
                  chips: [{ label: 'View Expenses', action: 'view_expenses' }],
                  timestamp: new Date(),
                },
              ])
              return
            }
          } catch (recErr) {
            toast.error('Failed to delete recurring expense: ' + recErr.message)
            return
          }
        }

        let targetExpenseRecord = null
        if (expenseId) {
          targetExpenseRecord = { id: expenseId, amount: targetAmount }
        } else if (recordedExpenses.latest) {
          targetExpenseRecord = recordedExpenses.latest
        } else if (Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i]
            if (m.type === 'record_expense' && m.data?.id) {
              targetExpenseRecord = m.data
              break
            }
          }
        }

        try {
          let foundExpense = null
          if (targetExpenseRecord?.id && !String(targetExpenseRecord.id).startsWith('exp-')) {
            foundExpense = targetExpenseRecord
          } else {
            const q = firestoreQuery(
              collection(db, 'expenses'),
              orderBy('createdAt', 'desc'),
              limit(10)
            )
            const snap = await getDocs(q)
            if (!snap.empty) {
              if (targetAmount > 0) {
                const matchDoc = snap.docs.find((d) => Number(d.data().amount) === targetAmount)
                if (matchDoc) foundExpense = { id: matchDoc.id, ...matchDoc.data() }
              }
              if (!foundExpense && category) {
                const matchCat = snap.docs.find((d) => (d.data().category || '').toLowerCase().includes(category.toLowerCase()))
                if (matchCat) foundExpense = { id: matchCat.id, ...matchCat.data() }
              }
              if (!foundExpense) {
                foundExpense = { id: snap.docs[0].id, ...snap.docs[0].data() }
              }
            }
          }

          if (foundExpense) {
            await deleteAccountExpense(foundExpense.id)
            const cancelledAmt = foundExpense.amount || targetAmount
            const cancelledCat = foundExpense.category || category || 'Expense'
            const accMeta = getAccountMeta(foundExpense.accountId || accountId || 'counter')
            const accLabel = accMeta?.shortLabel || accMeta?.name || 'Counter Cash'
            toast.success(`Expense of ₹${cancelledAmt} deleted and refunded!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `🗑️ **Expense Deleted**:\n• Category: **${cancelledCat}**\n• Amount: **₹${Number(cancelledAmt).toLocaleString('en-IN')}**\n• Refunded to: **${accLabel}**\nAccount balance credited back ✓`,
                type: 'cancel_expense',
                data: { expenseId: foundExpense.id, amount: cancelledAmt },
                chips: [{ label: 'View Accounts', action: 'view_accounts' }],
                timestamp: new Date(),
              },
            ])
          } else {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `No matching expense record found${targetAmount > 0 ? ` of ₹${targetAmount}` : ''}${category ? ` for ${category}` : ''} to cancel.`,
                type: 'cancel_expense',
                chips: [{ label: 'View Accounts', action: 'view_accounts' }],
                timestamp: new Date(),
              },
            ])
          }
        } catch (err) {
          console.error('Failed to cancel expense:', err)
          toast.error('Failed to cancel expense: ' + err.message)
        }
      } else if (resData.type === 'query_expenses') {
        const { dateFilter, targetDate, startDate, endDate, category, accountId, viewCategories } = resData.data || {}
        try {
          if (viewCategories) {
            let categories = []
            try {
              const cfgSnap = await getDocs(firestoreQuery(collection(db, 'config')))
              const catDoc = cfgSnap.docs.find((d) => d.id === 'expenseCategories')
              if (catDoc && Array.isArray(catDoc.data()?.categories)) {
                categories = catDoc.data().categories
              }
            } catch {
              // fallback to defaults
            }
            if (categories.length === 0) {
              categories = ['Salary', 'Rent', 'Electricity', 'Fuel / Transport', 'Maintenance', 'Raw Material', 'Packaging', 'Miscellaneous']
            }
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `🏷️ **Expense Categories (${categories.length})**:\n${categories.map((c, i) => `${i + 1}. **${c}**`).join('\n')}`,
                type: 'records_view',
                data: {
                  title: 'Expense Categories',
                  subtitle: `${categories.length} configured categories`,
                  metrics: [{ label: 'Total Categories', value: String(categories.length), tone: 'info' }],
                  rows: categories.map((c, idx) => ({ badge: `#${idx + 1}`, title: String(c), tone: 'info' })),
                },
                chips: [{ label: "Today's Expenses", action: 'query_expenses_today' }],
                timestamp: new Date(),
              },
            ])
            return
          }
          const q = firestoreQuery(
            collection(db, 'expenses'),
            orderBy('date', 'desc'),
            limit(500)
          )
          const snap = await getDocs(q)
          const allExpenses = snap.docs.map((d) => ({ id: d.id, ...d.data() }))

          const formatLocalYmd = (d) =>
            `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

          const now = new Date()
          const todayStr = formatLocalYmd(now)
          const yesterdayObj = new Date(now)
          yesterdayObj.setDate(yesterdayObj.getDate() - 1)
          const yesterdayStr = formatLocalYmd(yesterdayObj)
          const weekAgoObj = new Date(now)
          weekAgoObj.setDate(weekAgoObj.getDate() - 6)
          const weekStartStr = formatLocalYmd(weekAgoObj)
          const lastMonthObj = new Date(now.getFullYear(), now.getMonth() - 1, 1)
          const lastMonthPrefix = `${lastMonthObj.getFullYear()}-${String(lastMonthObj.getMonth() + 1).padStart(2, '0')}`

          const toDateStr = (dateVal) => {
            if (!dateVal) return ''
            if (typeof dateVal === 'string') {
              const trimmed = dateVal.trim()
              if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10)
              const parsed = new Date(trimmed)
              return Number.isNaN(parsed.getTime()) ? trimmed.slice(0, 10) : formatLocalYmd(parsed)
            }
            const d = dateVal.toDate
              ? dateVal.toDate()
              : dateVal.seconds
                ? new Date(dateVal.seconds * 1000)
                : new Date(dateVal)
            return Number.isNaN(d.getTime()) ? '' : formatLocalYmd(d)
          }

          let filtered = allExpenses
          let filterLabel = 'Recent'
          const normFilter = String(dateFilter || '').toLowerCase().trim()

          if (normFilter === 'today') {
            filtered = allExpenses.filter((e) => toDateStr(e.date) === todayStr)
            filterLabel = 'Today'
          } else if (normFilter === 'yesterday') {
            filtered = allExpenses.filter((e) => toDateStr(e.date) === yesterdayStr)
            filterLabel = 'Yesterday'
          } else if (normFilter === 'this_week' || normFilter === 'week') {
            filtered = allExpenses.filter((e) => {
              const ds = toDateStr(e.date)
              return ds >= weekStartStr && ds <= todayStr
            })
            filterLabel = 'This Week'
          } else if (normFilter === 'this_month' || normFilter === 'month') {
            const monthPrefix = todayStr.slice(0, 7)
            filtered = allExpenses.filter((e) => toDateStr(e.date).startsWith(monthPrefix))
            filterLabel = 'This Month'
          } else if (normFilter === 'last_month') {
            filtered = allExpenses.filter((e) => toDateStr(e.date).startsWith(lastMonthPrefix))
            filterLabel = 'Last Month'
          } else if (normFilter === 'all') {
            filtered = allExpenses
            filterLabel = 'All Time'
          } else if (startDate) {
            const effEnd = endDate || todayStr
            filtered = allExpenses.filter((e) => {
              const ds = toDateStr(e.date)
              return ds >= startDate && ds <= effEnd
            })
            filterLabel = `${startDate} to ${effEnd}`
          } else if (targetDate) {
            filtered = allExpenses.filter((e) => toDateStr(e.date) === targetDate)
            filterLabel = targetDate
          } else {
            filtered = allExpenses.filter((e) => toDateStr(e.date) === todayStr)
            filterLabel = 'Today'
          }

          if (category) {
            const catLower = String(category).toLowerCase().trim()
            filtered = filtered.filter((e) => {
              const expCat = (e.category || '').toLowerCase()
              return expCat.includes(catLower) || (expCat && catLower.includes(expCat))
            })
          }

          const acctLower = accountId ? String(accountId).toLowerCase().trim() : ''
          const acctMeta = acctLower ? getAccountMeta(acctLower) : null
          const acctLabel = acctMeta?.name || acctMeta?.shortLabel || accountId || ''
          if (acctLower) {
            const acctNameLower = String(acctLabel).toLowerCase().trim()
            filtered = filtered.filter((e) => {
              const expAcct = String(e.accountId || '').toLowerCase().trim()
              const expNote = `${e.note || ''} ${e.narration || ''}`.toLowerCase()
              return expAcct === acctLower || (acctNameLower && expNote.includes(acctNameLower))
            })
          }

          const totalAmount = filtered.reduce((sum, e) => sum + (Number(e.amount) || 0), 0)
          const categoryTotals = {}
          filtered.forEach((e) => {
            const cat = e.category || 'Miscellaneous'
            categoryTotals[cat] = (categoryTotals[cat] || 0) + (Number(e.amount) || 0)
          })

          const categoryLines = Object.entries(categoryTotals)
            .sort((a, b) => b[1] - a[1])
            .map(([cat, amt]) => `• **${cat}**: ₹${amt.toLocaleString('en-IN')}`)
            .join('\n')

          const scopeSuffix = `${acctLabel ? ` for ${acctLabel}` : ''}${category ? ` (${category})` : ''}`
          const summaryText = filtered.length > 0
            ? `📊 **Expense Summary (${filterLabel}${scopeSuffix})**:\n• **Total Spent**: **₹${totalAmount.toLocaleString('en-IN')}** across ${filtered.length} ${filtered.length === 1 ? 'entry' : 'entries'}\n\n**Category Breakdown**:\n${categoryLines}`
            : `📊 No expenses recorded for **${filterLabel}**${acctLabel ? ` for **${acctLabel}**` : ''}${category ? ` in category ${category}` : ''}.`

          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: summaryText,
              type: 'expenses_summary',
              data: {
                total: totalAmount,
                count: filtered.length,
                breakdown: categoryTotals,
                expenses: filtered.slice(0, 5),
              },
              chips: [
                { label: 'View Accounts', action: 'view_accounts' },
                { label: 'Record New Expense', action: 'prompt_record_expense' },
              ],
              timestamp: new Date(),
            },
          ])
        } catch (err) {
          console.error('Failed to query expenses:', err)
          toast.error('Failed to query expenses')
        }
      } else if (resData.type === 'record_transfer') {
        const { action, accountId, targetBalance, fromAccountId, toAccountId, amount, notes, date } = resData.data || {}
        if (action === 'adjust_balance' && typeof updateAccountBalanceDirect === 'function') {
          const effAcc = accountId || toAccountId || fromAccountId || 'counter'
          const newBal = Number(targetBalance !== undefined ? targetBalance : amount)
          if (!Number.isFinite(newBal)) {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: 'Please specify the target account balance amount (e.g. *"Adjust Counter Cash balance to 15000"*).',
                type: 'cash_handover',
                timestamp: new Date(),
              },
            ])
            return
          }
          try {
            await updateAccountBalanceDirect(effAcc, newBal)
            const accMeta = getAccountMeta(effAcc)
            const accLabel = accMeta?.shortLabel || accMeta?.name || effAcc
            toast.success(`${accLabel} balance updated to ₹${newBal.toLocaleString('en-IN')}!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `⚖️ **Account Balance Adjusted**\n• Account: **${accLabel}**\n• New Balance: **₹${newBal.toLocaleString('en-IN')}** ✓`,
                type: 'cash_handover',
                chips: [{ label: 'View Accounts', action: 'view_accounts' }],
                timestamp: new Date(),
              },
            ])
            return
          } catch (err) {
            toast.error('Failed to adjust account balance: ' + err.message)
            return
          }
        }
        const numAmount = Number(amount) || 0
        if (numAmount > 0) {
          try {
            const fromAcc = fromAccountId || (getAvailableStaffDirectory()[0]?.id || 'counter')
            const toAcc = toAccountId || 'counter'
            let transferDate = new Date()
            if (date && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
              const [y, m, d] = date.trim().split('-').map(Number)
              const now = new Date()
              if (!(y === now.getFullYear() && m === (now.getMonth() + 1) && d === now.getDate())) {
                transferDate = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds())
              }
            }
            await recordAccountTransfer({
              fromAccountId: fromAcc,
              toAccountId: toAcc,
              amount: numAmount,
              notes: notes || 'Cash Handover',
              date: transferDate,
            })
            const fromMeta = getAccountMeta(fromAcc)
            const toMeta = getAccountMeta(toAcc)
            const fromName = fromMeta?.shortLabel || fromMeta?.name || fromAcc
            const toName = toMeta?.shortLabel || toMeta?.name || toAcc
            toast.success(`Handover of ₹${numAmount.toLocaleString('en-IN')} from ${fromName} to ${toName} recorded!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `🤝 **Cash Handover Recorded: ₹${numAmount.toLocaleString('en-IN')}**\n• From: **${fromName}**\n• To: **${toName}**\n• Narration: *${notes || 'Route cash handover'}*\nAccount balances synchronized ✓`,
                type: 'cash_handover',
                chips: [{ label: 'View Accounts', action: 'view_ledger' }],
                timestamp: new Date(),
              },
            ])
          } catch (err) {
            toast.error('Failed to record cash handover: ' + err.message)
          }
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: 'Please specify the handover amount (e.g. *"Nilesh handed over 5000 cash to counter"*).',
              type: 'cash_handover',
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'add_stock') {
        const { sku, qty, narration } = resData.data || {}
        const parsedQty = Number(qty) || 0
        if (parsedQty > 0) {
          try {
            const targetSku = sku || 'Anjani 200ml'
            await addStockBatch(
              [{ sku: targetSku, qty: parsedQty, rate: 0 }],
              narration || 'Stock Inward'
            )
            toast.success(`Inwarded ${parsedQty} boxes of ${targetSku}!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `📥 **Stock Inward Recorded**:\n• Product: **${targetSku}**\n• Quantity Inwarded: **${parsedQty} boxes**\n• Narration: *${narration || 'Stock Inward'}*\nLive warehouse stock updated ✓`,
                type: 'stock_inward',
                chips: [{ label: 'Check Stock', action: 'query_stock' }],
                timestamp: new Date(),
              },
            ])
          } catch (err) {
            toast.error('Failed to record stock inward: ' + err.message)
          }
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: 'Please specify the quantity of boxes inwarded (e.g. *"Add stock 200 boxes of Anjani 200ml from factory"*).',
              type: 'stock_inward',
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'cancel_stock_entry') {
        const { entryId, sku, qty, reason } = resData.data || {}
        const targetQty = Number(qty) || 0
        const targetSkuLower = String(sku || '').toLowerCase().trim()
        const entriesList = Array.isArray(stockEntries) ? [...stockEntries] : []
        let targetEntry = entryId ? entriesList.find((e) => e.id === entryId) : null
        if (!targetEntry) {
          targetEntry = entriesList.find((e) => {
            const eQty = Math.abs(Number(e.qty || e.boxes || e.quantity) || 0)
            const eSku = String(e.sku || e.product || 'Anjani 200ml').toLowerCase()
            const skuMatch = !targetSkuLower || eSku.includes(targetSkuLower) || targetSkuLower.includes(eSku)
            const qtyMatch = !targetQty || eQty === targetQty
            return skuMatch && qtyMatch
          })
        }
        if (targetEntry && typeof deleteStockEntry === 'function') {
          try {
            await deleteStockEntry(targetEntry.id)
            const removedQty = Math.abs(Number(targetEntry.qty || targetEntry.boxes || targetEntry.quantity) || targetQty)
            const removedSku = targetEntry.sku || targetEntry.product || sku || 'Stock'
            toast.success(`Stock entry deleted (${removedQty} ${removedSku})!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `🗑️ **Stock Entry Reversed**:\n• Product: **${removedSku}**\n• Quantity Removed: **${removedQty} boxes**\n• Reason: *${reason || 'User requested undo'}*\nLive warehouse stock restored ✓`,
                type: 'stock_inward',
                chips: [{ label: 'Check Stock', action: 'query_stock' }],
                timestamp: new Date(),
              },
            ])
          } catch (err) {
            toast.error('Failed to delete stock entry: ' + err.message)
          }
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: 'Could not find a matching recent stock entry to undo. Please verify in the Stock ledger.',
              chips: [{ label: 'Check Stock', action: 'query_stock' }],
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'query_leads') {
        const { area } = resData.data || {}
        let leadList = leads || []
        if (area) {
          const norm = area.toLowerCase().trim()
          leadList = leadList.filter((l) => (l.area || '').toLowerCase().includes(norm) || (l.name || '').toLowerCase().includes(norm))
        }
        const displayLeads = leadList.slice(0, 8)
        const leadSummary = displayLeads.length > 0
          ? displayLeads.map((l, i) => `${i + 1}. **${l.name || 'Business'}** (${l.area || 'Vadodara'}) - 📞 ${l.mobile || 'N/A'}${l.business_type ? ` [${l.business_type}]` : ''}`).join('\n')
          : 'No prospective leads found matching that criteria.'

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: `🎯 **Prospective B2B Leads (${leadList.length} total)**:\n${leadSummary}\n\nTap below to explore leads or discover new ones:`,
            type: 'leads_summary',
            chips: [
              { label: 'View Leads Tab', action: 'view_leads' },
              { label: 'Discover New Leads', action: 'trigger_lead_discovery' },
            ],
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'discover_leads') {
        try {
          const fns = getFunctions(app, 'asia-south1')
          const triggerFn = httpsCallable(fns, 'triggerBaileyLeadDiscovery')
          const corridorFocus = resData.data?.corridor || 'Vadodara'
          const categoryFocus = Array.isArray(resData.data?.categories)
            ? resData.data.categories.filter(Boolean)
            : []
          toast.loading('Running AI Lead Discovery Radar...', { id: 'lead-scan' })
          const result = await triggerFn({
            corridor: corridorFocus,
            ...(categoryFocus.length > 0 ? { categories: categoryFocus } : {}),
          })
          toast.dismiss('lead-scan')
          const count = result.data?.addedCount ?? 0
          toast.success(`Discovered ${count} new leads!`)
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text:
                `✨ **AI Lead Discovery Complete!**\n` +
                `• Newly added prospects: **${count}**\n` +
                `• Focus: **${categoryFocus.length > 0 ? categoryFocus.join(', ') : 'Caterers & Banquet Halls'}** (${corridorFocus})\n` +
                `• Deduplication applied against existing clients ✓`,
              type: 'leads_discovery',
              chips: [{ label: 'View Leads Tab', action: 'view_leads' }],
              timestamp: new Date(),
            },
          ])
        } catch (err) {
          toast.dismiss('lead-scan')
          toast.error('Lead discovery failed: ' + err.message)
        }
      } else if (resData.type === 'record_stock_damage') {
        const { sku, qty, reason } = resData.data || {}
        const parsedQty = Number(qty) || 0
        if (parsedQty > 0) {
          try {
            const targetSku = sku || 'Anjani 200ml'
            const damageReason = reason || 'Damage / Leakage'
            await addStockBatch(
              [{ sku: targetSku, qty: -parsedQty, rate: 0 }],
              `Damage / Leakage: ${damageReason}`
            )
            toast.success(`Recorded damage: -${parsedQty} boxes of ${targetSku}`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `💔 **Stock Damage / Leakage Recorded**:\n• Product: **${targetSku}**\n• Quantity Written Off: **-${parsedQty} boxes**\n• Reason: *${damageReason}*\nLive inventory deducted ✓`,
                type: 'stock_damage',
                chips: [{ label: 'Check Stock', action: 'query_stock' }],
                timestamp: new Date(),
              },
            ])
          } catch (err) {
            toast.error('Failed to record damage: ' + err.message)
          }
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: 'Please specify the quantity of damaged boxes (e.g. *"5 boxes 200ml damaged in transit"*).',
              type: 'stock_damage',
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'cancel_transfer') {
        const { amount, fromAccountId, reason } = resData.data || {}
        const numAmount = Number(amount) || 0
        try {
          const q = firestoreQuery(
            collection(db, 'account_transfers'),
            orderBy('date', 'desc'),
            limit(20)
          )
          const snap = await getDocs(q)
          let targetDoc = null
          for (const d of snap.docs) {
            const row = d.data()
            const rowAmt = Number(row.amount) || 0
            if (numAmount > 0 && Math.abs(rowAmt - numAmount) < 1) {
              if (!fromAccountId || row.fromAccountId === fromAccountId) {
                targetDoc = { id: d.id, ...row }
                break
              }
            } else if (numAmount === 0) {
              if (!fromAccountId || row.fromAccountId === fromAccountId) {
                targetDoc = { id: d.id, ...row }
                break
              }
            }
          }
          if (targetDoc && deleteAccountTransfer) {
            await deleteAccountTransfer(targetDoc.id)
            const amtStr = Number(targetDoc.amount || numAmount).toLocaleString('en-IN')
            toast.success(`Transfer of ₹${amtStr} cancelled and reversed!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `↩️ **Cash Handover Cancelled & Reversed**:\n• Amount Refunded: **₹${amtStr}**\n• Sender: **${targetDoc.fromAccountId || 'Staff'}** (credited back)\n• Receiver: **${targetDoc.toAccountId || 'Counter'}** (debited back)\n• Reason: *${reason || 'User requested reversal'}*\nAccount balances restored ✓`,
                type: 'transfer_cancelled',
                chips: [{ label: 'View Accounts', action: 'view_ledger' }],
                timestamp: new Date(),
              },
            ])
          } else {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `Could not find a recent cash transfer matching ₹${numAmount.toLocaleString('en-IN')}. Please verify the amount in Accounts.`,
                type: 'transfer_cancelled',
                timestamp: new Date(),
              },
            ])
          }
        } catch (err) {
          toast.error('Failed to cancel transfer: ' + err.message)
        }
      } else if (resData.type === 'edit_transfer') {
        const { transferId, amount, oldAmount, fromAccountId, toAccountId, notes, date } = resData.data || {}
        const newAmt = Number(amount) || 0
        const oldAmt = Number(oldAmount) || 0
        try {
          let targetDoc = transferId ? { id: transferId } : null
          if (!targetDoc) {
            const q = firestoreQuery(
              collection(db, 'account_transfers'),
              orderBy('date', 'desc'),
              limit(20)
            )
            const snap = await getDocs(q)
            for (const d of snap.docs) {
              const row = d.data()
              const rowAmt = Number(row.amount) || 0
              const fromOk = !fromAccountId || row.fromAccountId === fromAccountId
              const toOk = !toAccountId || row.toAccountId === toAccountId
              if (oldAmt > 0 && Math.abs(rowAmt - oldAmt) < 1 && fromOk && toOk) {
                targetDoc = { id: d.id, ...row }
                break
              }
              if (oldAmt === 0 && fromOk && toOk) {
                targetDoc = { id: d.id, ...row }
                break
              }
            }
          }
          if (targetDoc && typeof updateAccountTransfer === 'function' && (newAmt > 0 || targetDoc.amount > 0)) {
            const finalAmt = newAmt > 0 ? newAmt : Number(targetDoc.amount)
            const finalFrom = fromAccountId || targetDoc.fromAccountId || 'counter'
            const finalTo = toAccountId || targetDoc.toAccountId || 'bank'
            await updateAccountTransfer(targetDoc.id, {
              amount: finalAmt,
              fromAccountId: finalFrom,
              toAccountId: finalTo,
              notes: notes || targetDoc.notes || '',
              ...(date ? { date } : {}),
            })
            toast.success(`Transfer updated to ₹${finalAmt.toLocaleString('en-IN')}!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `✏️ **Cash Transfer Updated**:\n• Amount: **₹${finalAmt.toLocaleString('en-IN')}**\n• From: **${finalFrom}** → To: **${finalTo}**\nAccount balances recalculated ✓`,
                type: 'cash_handover',
                chips: [{ label: 'View Accounts', action: 'view_ledger' }],
                timestamp: new Date(),
              },
            ])
          } else {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: 'Could not find a matching transfer record to update. Please check Accounts.',
                chips: [{ label: 'View Accounts', action: 'view_ledger' }],
                timestamp: new Date(),
              },
            ])
          }
        } catch (err) {
          toast.error('Failed to update transfer: ' + err.message)
        }
      } else if (resData.type === 'convert_lead') {
        const { leadName, rate, mobile, address, notes } = resData.data || {}
        try {
          const targetName = (leadName || '').trim()
          const matchedLead = (leads || []).find((l) => {
            const lName = (l.name || '').toLowerCase()
            const tName = targetName.toLowerCase()
            return lName.includes(tName) || tName.includes(lName)
          })
          const finalName = targetName || matchedLead?.name || 'New Client'
          const finalPhone = mobile || matchedLead?.mobile || matchedLead?.phone || ''
          const finalAddr = address || matchedLead?.address || matchedLead?.area || ''
          const boxRate = Number(rate) || 130

          await addClient({
            name: finalName,
            mobile: finalPhone,
            address: finalAddr,
            rate: boxRate,
            notes: notes || 'Converted from Lead',
          })
          if (matchedLead?.id && updateLead) {
            await updateLead(matchedLead.id, {
              Tag: 'FOLLOWUP_DONE',
              tag: 'FOLLOWUP_DONE',
              status: 'converted',
            })
          }
          toast.success(`🎉 '${finalName}' converted to Active Client!`)
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `🎉 **Lead Converted to Customer Client!**\n• Client: **${finalName}**\n• Agreed Rate: **₹${boxRate}/box**\n• Phone: **${finalPhone || 'N/A'}**\n• Location/Address: **${finalAddr || 'Vadodara'}**\nClient profile active and ready for orders ✓`,
              type: 'lead_converted',
              chips: [
                { label: `Book Order for ${finalName}`, action: `create_order:${finalName}` },
                { label: 'View Clients', action: 'view_clients' },
              ],
              timestamp: new Date(),
            },
          ])
        } catch (err) {
          toast.error('Failed to convert lead: ' + err.message)
        }
      } else if (resData.type === 'update_lead') {
        const { action, leadName, status, phone, area, notes, customMessage } = resData.data || {}
        const qName = String(leadName || '').toLowerCase().trim()
        const matchedLead = (leads || []).find((l) => {
          const ln = String(l.name || l.businessName || l.title || '').toLowerCase()
          return qName && (ln.includes(qName) || qName.includes(ln))
        })
        if (!matchedLead) {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `Could not find a lead matching **"${leadName || 'unknown'}"**.`,
              chips: [{ label: 'View Leads', action: 'view_leads' }],
              timestamp: new Date(),
            },
          ])
          return
        }
        try {
          if ((action === 'whatsapp' || action === 'sms')) {
            const leadMobile = getLeadPhone(matchedLead) || (phone ? normalizeIndianPhone(phone) : '')
            const clean10 = digitsOnly(leadMobile).slice(-10)
            if (clean10.length < 10) {
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `⚠️ **No mobile number on lead "${matchedLead.name || leadName}"**. Please share the 10-digit number to send ${action.toUpperCase()}.`,
                  chips: [{ label: 'View Leads', action: 'view_leads' }],
                  timestamp: new Date(),
                },
              ])
              return
            }
            const msgBody = customMessage?.trim()
              ? customMessage.trim()
              : action === 'sms'
                ? buildInitialSmsMessage()
                : buildLeadWhatsAppMessage(matchedLead)
            if (action === 'sms') {
              await sendBackgroundSms({ phone: clean10, message: msgBody })
              if (typeof updateLead === 'function') {
                await updateLead(matchedLead.id, { Tag: 'SMS_SENT', tag: 'SMS_SENT' })
              }
              toast.success(`SMS sent to lead ${matchedLead.name || leadName}!`)
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `📩 **Lead SMS Sent**: **${matchedLead.name || leadName}** (\`${clean10}\`)`,
                  chips: [{ label: 'View Leads', action: 'view_leads' }],
                  timestamp: new Date(),
                },
              ])
            } else {
              const waUrl = `https://wa.me/91${clean10}?text=${encodeURIComponent(msgBody)}`
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `💬 **Lead WhatsApp Ready: ${matchedLead.name || leadName}** (\`+91 ${clean10}\`)`,
                  chips: [
                    { label: '💬 Open WhatsApp', url: waUrl },
                    { label: 'View Leads', action: 'view_leads' },
                  ],
                  timestamp: new Date(),
                },
              ])
            }
            return
          }
          if (action === 'delete' && typeof deleteLead === 'function') {
            await deleteLead(matchedLead.id)
            toast.success(`Lead ${matchedLead.name || leadName} removed!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `🗑️ **Lead Removed**: **${matchedLead.name || leadName}** has been deleted from leads.`,
                chips: [{ label: 'View Leads', action: 'view_leads' }],
                timestamp: new Date(),
              },
            ])
          } else if (typeof updateLead === 'function') {
            const patch = {}
            if (status) {
              patch.status = status
              patch.tag = status
            }
            if (phone) patch.phone = String(phone).replace(/\D/g, '').slice(-10)
            if (area) patch.area = area
            if (notes) patch.notes = notes
            await updateLead(matchedLead.id, patch)
            toast.success(`Updated lead ${matchedLead.name || leadName}!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `✅ **Lead Updated: ${matchedLead.name || leadName}**${status ? `\n• Status: **${status}**` : ''}${phone ? `\n• Phone: **${patch.phone}**` : ''}${notes ? `\n• Notes: *${notes}*` : ''}`,
                chips: [{ label: 'View Leads', action: 'view_leads' }],
                timestamp: new Date(),
              },
            ])
          }
        } catch (err) {
          toast.error('Failed to update lead: ' + err.message)
        }
      } else if (resData.type === 'query_celebrations') {
        const { period = 'today', contactName = '' } = resData.data || {}
        try {
          const snap = await getDocs(
            firestoreQuery(collection(db, 'celebrations'), orderBy('name', 'asc'))
          )
          const all = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
          let targetContact = String(contactName || '').trim()
          if (!targetContact && String(query || '').toLowerCase().includes('added') && Array.isArray(messages)) {
            for (let i = messages.length - 1; i >= 0; i--) {
              const cand = messages[i]?.data?.contactName || messages[i]?.data?.clientName || messages[i]?.data?.name || ''
              if (cand) {
                targetContact = String(cand).trim()
                break
              }
            }
          }
          if (targetContact) {
            const qLow = targetContact.toLowerCase()
            const matched = all.filter((c) => (c.name || '').toLowerCase().includes(qLow) || qLow.includes((c.name || '').toLowerCase()))
            const msgText = matched.length > 0
              ? `✅ **Yes, saved in Celebrations (${matched.length})**:\n` + matched.map((c) => `• **${c.name}**${c.birthday ? ` • 🎂 ${c.birthday}` : ''}${c.anniversary ? ` • 💑 ${c.anniversary}` : ''}`).join('\n')
              : `No celebration entry found matching **"${targetContact}"**.`
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: msgText,
                type: 'celebrations_query',
                chips: [{ label: 'View Celebrations Tab', action: 'view_celebrations' }],
                timestamp: new Date(),
              },
            ])
            return
          }

          const now = new Date()
          const curMonth = String(now.getMonth() + 1).padStart(2, '0')
          const curMD = `${curMonth}-${String(now.getDate()).padStart(2, '0')}`
          const upcomingMds = new Set()
          for (let d = 0; d <= 14; d++) {
            const dt = new Date(now.getTime() + d * 86400000)
            upcomingMds.add(`${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`)
          }

          const matchesList = []
          for (const c of all) {
            const b = c.birthday ? (c.birthday.length === 5 ? c.birthday : c.birthday.slice(5)) : ''
            const a = c.anniversary ? (c.anniversary.length === 5 ? c.anniversary : c.anniversary.slice(5)) : ''
            const hitB = period === 'month' ? b.startsWith(`${curMonth}-`) : period === 'upcoming' ? upcomingMds.has(b) : b === curMD
            const hitA = period === 'month' ? a.startsWith(`${curMonth}-`) : period === 'upcoming' ? upcomingMds.has(a) : a === curMD
            if (hitB && hitA) {
              matchesList.push(`${c.name} (🎂 ${b} & 💑 ${a})`)
            } else if (hitB) {
              matchesList.push(`${c.name} (🎂 Birthday: ${b})`)
            } else if (hitA) {
              matchesList.push(`${c.name} (💑 Anniversary: ${a})`)
            }
          }

          const periodLabel = period === 'month' ? 'This Month' : period === 'upcoming' ? 'Next 14 Days' : 'Today'
          const celebrationText = matchesList.length > 0
            ? (period === 'today'
                ? `🎉 **Celebrations Today (${matchesList.length})**:\n`
                : `🎉 **Celebrations (${periodLabel} • ${matchesList.length})**:\n`) +
              matchesList.map((t, i) => `${i + 1}. **${t}**`).join('\n')
            : `🎂 No birthdays or anniversaries scheduled for ${periodLabel.toLowerCase()}.`

          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: celebrationText,
              type: 'celebrations_query',
              chips: [{ label: 'View Celebrations Tab', action: 'view_celebrations' }],
              timestamp: new Date(),
            },
          ])
        } catch (err) {
          toast.error('Failed to query celebrations: ' + err.message)
        }
      } else if (resData.type === 'send_celebration_wish') {
        const { contactName, type, customMessage } = resData.data || {}
        try {
          const snap = await getDocs(
            firestoreQuery(collection(db, 'celebrations'), orderBy('name', 'asc'))
          )
          const all = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
          let effectiveName = String(contactName || '').trim()
          if (!effectiveName) {
            const now = new Date()
            const curMD = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
            const todayHit = all.find((c) => {
              const b = c.birthday ? c.birthday.slice(-5) : ''
              const a = c.anniversary ? c.anniversary.slice(-5) : ''
              return type === 'anniversary' ? a === curMD : (b === curMD || a === curMD)
            })
            if (todayHit?.name) {
              effectiveName = todayHit.name
            } else {
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `Which customer or contact should I prepare the **${type || 'celebration'}** wish for?`,
                  chips: [{ label: 'View Celebrations Tab', action: 'view_celebrations' }],
                  timestamp: new Date(),
                },
              ])
              return
            }
          }
          const tName = effectiveName.toLowerCase().trim()
          const matched = tName
            ? (
                all.find((c) => (c.name || '').toLowerCase().includes(tName)) ||
                (clients || []).find((c) => (c.name || '').toLowerCase().includes(tName))
              )
            : null
          const nameToUse = matched?.name || effectiveName || 'Friend'
          const rawPhoneToUse = matched?.phone || matched?.mobile || ''
          const cleanPhone = String(rawPhoneToUse || '')
            .split('')
            .filter((ch) => ch >= '0' && ch <= '9')
            .join('')
            .slice(-10)

          let greeting = customMessage
          if (!greeting) {
            if (type === 'anniversary') {
              greeting = `Dear ${nameToUse}, wishing you a very Happy Marriage Anniversary! May your bond grow stronger and sweeter each year. Best wishes from Jignesh Pandya & Anjani Water.`
            } else if (type === 'festival') {
              greeting = `Dear ${nameToUse}, wishing you and your family a very happy and joyous festival! Warm wishes from Jignesh Pandya & Anjani Packaged Drinking Water.`
            } else {
              greeting = `Dear ${nameToUse}, wishing you a very Happy Birthday! May you be blessed with good health, joy, and prosperity. Warm wishes from Jignesh Pandya & Anjani Water.`
            }
          }

          const encoded = encodeURIComponent(greeting)
          const waUrl = cleanPhone ? `https://wa.me/91${cleanPhone}?text=${encoded}` : `https://wa.me/?text=${encoded}`

          if (tName && !all.find((c) => (c.name || '').toLowerCase().trim() === tName)) {
            const now = new Date()
            const curMD = String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0')
            try {
              await addDoc(collection(db, 'celebrations'), {
                name: nameToUse,
                phone: cleanPhone || '',
                relation: 'Client',
                anniversary: type === 'anniversary' ? curMD : null,
                birthday: type === 'birthday' ? curMD : null,
                createdAt: new Date(),
                updatedAt: new Date(),
                lastSentBirthdayYear: type === 'birthday' ? now.getFullYear() : null,
                lastSentAnniversaryYear: type === 'anniversary' ? now.getFullYear() : null,
              })
            } catch (_persistErr) {
              console.warn('Auto-persist celebration failed:', _persistErr)
            }
          }

          const wishChips = [
            { label: `Send WhatsApp to ${nameToUse}`, action: `open_url:${waUrl}`, isPrimary: true },
            { label: 'View Celebrations', action: 'view_celebrations' },
          ]
          if (!cleanPhone) {
            wishChips.unshift({
              label: '📇 Pick from Phone Contacts',
              action: 'pick_contact_celebration',
              data: { name: nameToUse, relation: matched?.relation || 'Client', celebrationType: type || 'birthday' },
            })
          }

          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `💌 **Celebration Wish Prepared for ${nameToUse}**:\n*"${greeting}"*\n\nTap below to send directly via WhatsApp:`,
              type: 'celebration_wish',
              chips: wishChips,
              timestamp: new Date(),
            },
          ])
        } catch (err) {
          toast.error('Failed to prepare celebration greeting: ' + err.message)
        }
      } else if (resData.type === 'add_celebration') {
        await executeAddCelebration(resData.data, turnFollowUps)
      } else if (resData.type === 'update_celebration') {
        await executeUpdateCelebration(resData.data, turnFollowUps)
      } else if (resData.type === 'create_lead') {
        await executeCreateLead(resData.data, turnFollowUps)
      } else if (resData.type === 'generate_invoice') {
        const { clientName, phone } = resData.data || {}
        const clientMatch = findMatchingClient(clientName, clients)
        const client = clientMatch?.client || clientMatch
        const nameToUse = client?.name || client?.displayName || clientName || 'Customer'
        const rawPhone = phone || client?.mobile || client?.phone || ''
        const resolvedPhone = rawPhone ? String(rawPhone).replace(/\D/g, '').slice(-10) : ''
        const clientOrders = (orders || []).filter((o) =>
          (o.clientName || o.name || '').toLowerCase().includes(nameToUse.toLowerCase())
        )
        const latestOrder = clientOrders[0] || null
        const orderData = latestOrder || {
          id: 'inv-' + Date.now().toString().slice(-6),
          orderId: 'INV-' + Date.now().toString().slice(-4),
          clientName: nameToUse,
          clientId: client?.id || '',
          date: getIstTodayStr(),
          deliveryDate: getIstTodayStr(),
          qty: 10,
          sku: 'Anjani 200ml',
          rate: Number(client?.agreedRate || client?.rate || 130),
          totalAmount: (Number(client?.agreedRate || client?.rate || 130)) * 10,
          items: [{ sku: 'Anjani 200ml', qty: 10, rate: Number(client?.agreedRate || client?.rate || 130) }],
          address: client?.address || '',
          location: client?.location || '',
          mobile: resolvedPhone,
        }
        const total = Number(orderData.totalAmount || 0)
        const items = orderData.items || [{ sku: 'Anjani 200ml', qty: orderData.qty || 10, rate: 130 }]

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: '',
            type: 'invoice_ready',
            data: {
              order: orderData,
              clientName: nameToUse,
              clientMobile: resolvedPhone,
              totalAmount: total,
              items,
            },
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'generate_statement') {
        const { clientName, targetType, month, dateRange, phone } = resData.data || {}
        const lowerQuery = String(query || '').toLowerCase()
        const wantsSalarySlip =
          targetType === 'salary_slip' ||
          /\b(?:salary\s*slip|pay\s*slip|payslip)\b/i.test(lowerQuery)
        if (wantsSalarySlip) {
          const matchedStaff = resolveStaffMemberFromText(clientName || query)
          if (matchedStaff) {
            const empSettlements = (salarySettlements || []).filter((sal) => sal.employeeId === matchedStaff.id)
            const matchedSal = (month ? empSettlements.find((s) => s.month === month) : null) || empSettlements[0] || null
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: '',
                type: 'statement_ready',
                data: {
                  targetType: 'salary_slip',
                  employeeId: matchedStaff.id,
                  employee: matchedStaff,
                  settlement: matchedSal,
                  month: matchedSal?.month || month || getIstTodayStr().slice(0, 7),
                  clientName: matchedStaff.name || matchedStaff.id,
                  clientId: matchedStaff.id,
                  clientMobile: digitsOnly(phone || matchedStaff.mobile || '').slice(-10),
                  dues: Number(matchedSal?.netPaid || 0),
                  dateRange: matchedSal?.month || month || 'Latest Month',
                },
                timestamp: new Date(),
              },
            ])
            return
          }
        }
        const wantsAccountStatement =
          targetType === 'account' ||
          /\b(?:counter|bank|custody|passbook|accounts?\s*statement|accounts?\s*ledger)\b/i.test(lowerQuery)
        if (wantsAccountStatement && targetType !== 'staff') {
          const resolvedAccId =
            resolvePaymentCustodyAccount('', `${clientName || ''} ${lowerQuery}`, '') ||
            (lowerQuery.includes('bank') || lowerQuery.includes('upi') ? 'bank' : 'counter')
          const accMeta = getAccountMeta(resolvedAccId)
          const bal = Number(accountsSummary?.balances?.[resolvedAccId] || 0)
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: '',
              type: 'statement_ready',
              data: {
                targetType: 'account',
                accountId: resolvedAccId,
                clientName: accMeta.name,
                clientId: resolvedAccId,
                clientMobile: '',
                dues: bal,
                dateRange: dateRange || 'Current Month',
              },
              timestamp: new Date(),
            },
          ])
          return
        }
        const wantsStaffStatement =
          targetType === 'staff' ||
          lowerQuery.includes('staff statement') ||
          lowerQuery.includes('salary statement') ||
          lowerQuery.includes('advance statement')
        const matchedStaff = wantsStaffStatement ? resolveStaffMemberFromText(clientName || query) : null
        const clientMatch = matchedStaff ? null : findMatchingClient(clientName, clients)
        const client = clientMatch?.client || clientMatch

        if (matchedStaff) {
          const empPhoneRaw = phone || matchedStaff.mobile || ''
          const empPhoneDigits = Array.from(String(empPhoneRaw || '')).filter((c) => c >= '0' && c <= '9').join('').slice(-10)
          const activeAdv = (staffTransactions || [])
            .filter((tx) => tx.employeeId === matchedStaff.id && (!tx.status || tx.status === 'active'))
            .reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0)

          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: '',
              type: 'statement_ready',
              data: {
                targetType: 'staff',
                employeeId: matchedStaff.id,
                employee: matchedStaff,
                clientName: matchedStaff.name || matchedStaff.id,
                clientId: matchedStaff.id,
                clientMobile: empPhoneDigits,
                role: matchedStaff.role || 'Staff',
                baseSalary: Number(matchedStaff.baseSalary) || 0,
                dues: activeAdv,
                dateRange: dateRange || 'Current Month',
              },
              timestamp: new Date(),
            },
          ])
          return
        }

        const nameToUse = client?.name || client?.displayName || clientName || 'Customer'
        const rawPhone = phone || client?.mobile || client?.phone || ''
        const resolvedPhone = Array.from(String(rawPhone || '')).filter((c) => c >= '0' && c <= '9').join('').slice(-10)
        const dues = Number(client?.outstanding || 0)

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: '',
            type: 'statement_ready',
            data: {
              targetType: 'client',
              clientName: nameToUse,
              clientId: client?.id || '',
              clientMobile: resolvedPhone,
              clientAddress: client?.address || '',
              dues,
              dateRange: dateRange || 'Current Month',
            },
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'navigate_ui') {
        const { target = 'orders', clientName = '', accountId = '' } = resData.data || {}
        const matchedClient = clientName ? findMatchingClient(clientName, clients)?.client || null : null
        const modalTargets = new Set([
          'new_order_modal',
          'new_client_modal',
          'new_payment_modal',
          'new_expense_modal',
          'customer_ledger_modal',
          'accounts_ledger_modal',
          'stock_report_modal',
        ])
        let openedLabel = target
        if (modalTargets.has(target)) {
          if (target === 'new_order_modal' && onOpenOrderModal) {
            onOpenOrderModal(matchedClient ? { clientId: matchedClient.id, clientName: matchedClient.name } : {})
            openedLabel = 'New Order form'
          } else if (target === 'new_client_modal' && onOpenAddClient) {
            onOpenAddClient()
            openedLabel = 'Add Client form'
          } else if (target === 'new_payment_modal' && onOpenPaymentModal) {
            onOpenPaymentModal(matchedClient || {})
            openedLabel = 'Record Payment form'
          } else if (onOpenModal) {
            onOpenModal(target, { client: matchedClient, accountId })
            openedLabel = target.replace(/_/g, ' ')
          }
        } else if (onNavigateTab) {
          onNavigateTab(target)
          openedLabel = `${target.charAt(0).toUpperCase()}${target.slice(1)} screen`
        }
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: `🧭 Opened **${openedLabel}**.`,
            type: 'ui_navigation',
            data: { target, clientName: matchedClient?.name || clientName, accountId },
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'send_roster') {
        const { targetDate, staffName } = resData.data || {}
        const nowIst = new Date()
        const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(nowIst)
        const tomorrowStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
          new Date(nowIst.getTime() + 86400000),
        )
        const effectiveDate =
          targetDate === 'tomorrow'
            ? tomorrowStr
            : targetDate === 'today' || !targetDate
              ? todayStr
              : targetDate

        const activeOrders = (orders || []).filter((o) => {
          const s = (o.status || '').toLowerCase()
          if (s === 'cancelled' || s === 'delivered' || o.isCancelled === true) return false
          const oDate = getEffectiveOrderDate(o)
          return oDate === effectiveDate || (!oDate && effectiveDate === todayStr)
        })

        const {
          rosterText,
          totalBoxes,
          grandTotalAmount,
          orderedOrders,
        } = buildDispatchRosterPlan(activeOrders, {
          headerTitle: 'DELIVERY DISPATCH PLAN',
          dateLabel: effectiveDate,
          includeDeliveryContact: true,
        })

        // Dynamically resolve staff from staffList
        const qStaff = (staffName || '').toLowerCase().trim()
        const matchedStaff = qStaff && qStaff !== 'all'
          ? (staffList || []).find((s) => (s.name || '').toLowerCase().includes(qStaff) || (s.id || '').toLowerCase().includes(qStaff))
          : null
        const staffPhone = resData.data?.phone
          ? String(resData.data.phone).replace(/\D/g, '').slice(-10)
          : (matchedStaff?.mobile ? String(matchedStaff.mobile).replace(/\D/g, '').slice(-10) : '')
        const finalStaffName = matchedStaff?.name || (qStaff && qStaff !== 'all' ? staffName : '')

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: '',
            type: 'dispatch_roster',
            data: {
              targetDate: effectiveDate,
              orders: orderedOrders,
              totalBoxes,
              totalAmount: grandTotalAmount,
              staffName: finalStaffName,
              staffPhone,
              rosterText,
            },
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'query_staff_balance') {
        const { staffName } = resData.data || {}
        const availableStaff =
          staffList && staffList.length > 0
            ? staffList
            : (DEFAULT_ACCOUNTS || []).filter((a) => a.type === 'custody').map((a) => ({ id: a.id, name: a.name || a.shortLabel || a.id }))
        const findStaffByQuery = (raw) => {
          const q = String(raw || '').toLowerCase().trim()
          if (!q || q === 'all') return null
          return availableStaff.find((s) => {
            const sid = String(s.id || '').toLowerCase()
            const sname = String(s.name || '').toLowerCase()
            return sid === q || sname === q || sname.includes(q) || q.includes(sid)
          })
        }
        const matchedSingleStaff = staffName && staffName.toLowerCase() !== 'all' ? findStaffByQuery(staffName) : null
        const staffEntriesToCheck =
          staffName && staffName.toLowerCase() !== 'all'
            ? matchedSingleStaff
              ? [matchedSingleStaff]
              : [{ id: staffName.toLowerCase(), name: staffName }]
            : availableStaff
        const lines = []
        for (const staffObj of staffEntriesToCheck) {
          const sId = staffObj.id
          const custody = Number(accountsSummary?.[sId] || 0)
          const allEmpAdvs = (staffTransactions || []).filter((tx) => tx.employeeId === sId)
          const activeAdvs = allEmpAdvs.filter((tx) => tx.status === 'active' || !tx.status)
          const settledAdvs = allEmpAdvs.filter((tx) => tx.status === 'settled')
          const totalAdv = activeAdvs.reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0)
          const totalSettledAdv = settledAdvs.reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0)
          const empSettlements = (salarySettlements || []).filter((sal) => sal.employeeId === sId)
          const latestSal = empSettlements[0]
          const sLabel = staffObj.name || sId

          const advDetails = activeAdvs.slice(0, 5).map((tx) => {
            const rawD = tx.date?.toDate ? tx.date.toDate() : (tx.date ? new Date(tx.date) : null)
            const dLabel = rawD && !Number.isNaN(rawD.getTime()) ? rawD.toLocaleDateString('en-IN') : ''
            const srcLabel = getAccountMeta(tx.sourceAccountId || 'counter').shortLabel
            return `    - ₹${(Number(tx.amount) || 0).toLocaleString('en-IN')}${dLabel ? ` (${dLabel})` : ''} • ${srcLabel}${tx.note ? ` — ${tx.note}` : ''}`
          })

          const empLines = [
            `👤 **${sLabel}**${Number(staffObj.baseSalary) > 0 ? ` (Base: ₹${Number(staffObj.baseSalary).toLocaleString('en-IN')}/mo)` : ''}:`,
            `  • Route Cash Custody: **₹${custody.toLocaleString('en-IN')}**`,
            `  • Active Salary Advance (Pending): **₹${totalAdv.toLocaleString('en-IN')}**${activeAdvs.length > 0 ? ` (${activeAdvs.length} record${activeAdvs.length === 1 ? '' : 's'})` : ''}`,
            ...advDetails,
            ...(settledAdvs.length > 0 ? [`  • Settled Advances: **₹${totalSettledAdv.toLocaleString('en-IN')}** (${settledAdvs.length})`] : []),
            ...(latestSal ? [`  • Last Settled Salary: **${latestSal.month}** — Net ₹${Number(latestSal.netPaid || 0).toLocaleString('en-IN')}`] : []),
          ]
          lines.push(empLines.join('\n'))
        }

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: `💼 **Staff Driver Balances & Advances**:\n\n${lines.join('\n\n')}\n\n*Route cash is collected customer money; advance is salary drawn.*`,
            type: 'staff_balance_query',
            chips: [
              { label: 'View Staff Salaries', action: 'view_staff' },
              { label: 'View Accounts', action: 'view_ledger' },
            ],
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'staff_advance') {
        const advData = resData.data || {}
        const availableStaff = getAvailableStaffDirectory()
        const advDigits = String(advData.mobile || '').replace(/\D/g, '').slice(-10)
        const matchedStaff =
          resolveStaffMemberFromText(advData.staffName) ||
          resolveStaffMemberFromText(query) ||
          resolveStaffMemberFromText(advData.payeeName) ||
          (advDigits.length === 10
            ? availableStaff.find((s) => String(s.mobile || '').replace(/\D/g, '').slice(-10) === advDigits) || null
            : null) ||
          (availableStaff.length === 1 ? availableStaff[0] : null)
        const amt = Number(advData.amount) || 0
        const srcAcc = advData.sourceAccountId || 'bank'
        const utrSuffix = advData.utr ? ` (UTR: ${advData.utr})` : ''
        const noteText = String(advData.notes || (advData.payeeName ? `Salary advance paid to ${advData.payeeName}` : 'Salary advance') || '').trim()
        const finalNote = noteText.includes('UTR') || !utrSuffix ? noteText : `${noteText}${utrSuffix}`

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: matchedStaff
              ? `💼 **Salary Advance Detected: ₹${amt.toLocaleString('en-IN')}** for **${matchedStaff.name || matchedStaff.id}**\nReview details below and tap **Confirm & Record Advance**:`
              : `💼 **Salary Advance Detected: ₹${amt.toLocaleString('en-IN')}**\nSelect employee below and tap **Confirm & Record Advance**:`,
            type: 'staff_advance',
            data: {
              employeeId: matchedStaff?.id || '',
              staffName: matchedStaff?.name || advData.staffName || '',
              payeeName: advData.payeeName || '',
              mobile: advData.mobile || matchedStaff?.mobile || '',
              amount: amt,
              sourceAccountId: srcAcc,
              date: advData.date || getIstTodayStr(),
              utr: advData.utr || '',
              note: finalNote,
              modelUsed: resData.modelUsed,
            },
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'record_staff_advance') {
        const advData = resData.data || {}
        const availableStaff =
          staffList && staffList.length > 0
            ? staffList
            : (DEFAULT_ACCOUNTS || []).filter((a) => a.type === 'custody').map((a) => ({ id: a.id, name: a.name || a.shortLabel || a.id }))

        const recentExpenseFromHistory = (() => {
          if (advData.linkedExpenseId) {
            const matchInMsgs = [...(messages || [])]
              .reverse()
              .find((m) => m.type === 'record_expense' && (m.data?.id === advData.linkedExpenseId || m.expenseId === advData.linkedExpenseId))
            if (matchInMsgs?.data) return matchInMsgs.data
            if (recordedExpenses?.latest?.id === advData.linkedExpenseId) return recordedExpenses.latest
          }
          const isFollowUpLink = /\b(?:as well|also|too|salary advance|move|convert|instead|that expense|this expense)\b/i.test(query || '')
          if (isFollowUpLink) {
            if (recordedExpenses?.latest) return recordedExpenses.latest
            const lastExpMsg = [...(messages || [])].reverse().find((m) => m.type === 'record_expense' && m.data?.amount)
            if (lastExpMsg?.data) return lastExpMsg.data
          }
          return null
        })()

        const inferStaffFromText = (txt) => {
          const lower = String(txt || '').toLowerCase()
          if (!lower) return null
          return availableStaff.find((s) => {
            const sid = String(s.id || '').toLowerCase()
            const sname = String(s.name || '').toLowerCase()
            const firstToken = sname.split(/\s+/)[0]
            return (sid && lower.includes(sid)) || (sname && lower.includes(sname)) || (firstToken && firstToken.length >= 3 && lower.includes(firstToken))
          }) || null
        }

        const matchedStaff =
          inferStaffFromText(advData.staffName) ||
          inferStaffFromText(recentExpenseFromHistory?.note) ||
          inferStaffFromText(query) ||
          (availableStaff.length === 1 ? availableStaff[0] : null)

        const finalAmount = Number(advData.amount) || Number(recentExpenseFromHistory?.amount) || 0

        if (!matchedStaff) {
          const staffNamesList = availableStaff.map((s) => s.name || s.id).filter(Boolean).join(', ')
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: staffNamesList
                ? `Which staff member is this salary advance for? Active staff: **${staffNamesList}**.`
                : 'Please specify the staff member name for this salary advance.',
              timestamp: new Date(),
            },
          ])
          return
        }

        if (!finalAmount || finalAmount <= 0) {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `Please specify the salary advance amount for **${matchedStaff.name || matchedStaff.id}** (e.g. *"5000 ${matchedStaff.name || matchedStaff.id} Advance"*).`,
              timestamp: new Date(),
            },
          ])
          return
        }

        const linkedExpId = advData.linkedExpenseId || recentExpenseFromHistory?.id || ''
        const alreadyLinked =
          linkedExpId &&
          (messages || []).some((m) => m.type === 'staff_advance_recorded' && m.data?.linkedExpenseId === linkedExpId)

        if (alreadyLinked) {
          toast.success(`Salary advance for ${matchedStaff.name || matchedStaff.id} is already recorded.`, { icon: '✅' })
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `✅ Salary advance of **₹${finalAmount.toLocaleString('en-IN')}** for **${matchedStaff.name || matchedStaff.id}** was already linked and recorded.`,
              chips: [
                { label: 'View Staff Salaries', action: 'view_staff' },
                { label: 'View Accounts', action: 'view_ledger' },
              ],
              timestamp: new Date(),
            },
          ])
          return
        }

        try {
          let advDate = new Date()
          if (advData.date && typeof advData.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(advData.date.trim())) {
            const [y, m, d] = advData.date.trim().split('-').map(Number)
            const now = new Date()
            if (!(y === now.getFullYear() && m === (now.getMonth() + 1) && d === now.getDate())) {
              advDate = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds())
            }
          }

          const sourceAccId = advData.sourceAccountId || recentExpenseFromHistory?.accountId || 'counter'
          const finalNote = String(advData.note || recentExpenseFromHistory?.note || `Salary advance to ${matchedStaff.name || matchedStaff.id}`).trim()
          const shouldReclassify = Boolean(advData.reclassifyExpense) && Boolean(linkedExpId) && typeof deleteAccountExpense === 'function'
          const shouldSkipAccountDebit = Boolean(linkedExpId) && !shouldReclassify

          if (shouldReclassify) {
            await deleteAccountExpense(linkedExpId)
          }

          const savedAdv = await recordStaffAdvance({
            employeeId: matchedStaff.id,
            employeeName: matchedStaff.name || matchedStaff.id,
            amount: finalAmount,
            sourceAccountId: sourceAccId,
            date: advDate,
            note: finalNote,
            ...(shouldSkipAccountDebit ? { linkedExpenseId: linkedExpId, skipAccountDebit: true } : {}),
          })

          const acctMeta = getAccountMeta(sourceAccId)
          const acctLabel = acctMeta?.shortLabel || acctMeta?.name || (sourceAccId === 'counter' ? 'Counter Cash' : sourceAccId === 'bank' ? 'Bank / UPI' : sourceAccId)
          const existingActiveAdvance = (staffTransactions || [])
            .filter((tx) => tx.employeeId === matchedStaff.id && (tx.status === 'active' || !tx.status))
            .reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0)
          const newTotalAdvance = existingActiveAdvance + finalAmount

          toast.success(`Salary advance of ₹${finalAmount.toLocaleString('en-IN')} recorded for ${matchedStaff.name || matchedStaff.id}!`, { icon: '✅' })
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text:
                `✅ **Salary Advance Recorded: ₹${finalAmount.toLocaleString('en-IN')}**\n` +
                `• Staff: **${matchedStaff.name || matchedStaff.id}**\n` +
                `• Paid From: **${acctLabel}**${shouldSkipAccountDebit ? ' *(linked to prior expense — no double debit)*' : shouldReclassify ? ' *(prior expense moved cleanly)*' : ''}\n` +
                `• Active Salary Advance: **₹${newTotalAdvance.toLocaleString('en-IN')}**`,
              type: 'staff_advance_recorded',
              data: {
                id: savedAdv?.id || 'adv-' + Date.now(),
                employeeId: matchedStaff.id,
                employeeName: matchedStaff.name || matchedStaff.id,
                amount: finalAmount,
                sourceAccountId: sourceAccId,
                note: finalNote,
                ...(linkedExpId ? { linkedExpenseId: linkedExpId } : {}),
              },
              chips: [
                { label: 'View Staff Salaries', action: 'view_staff' },
                { label: 'View Accounts', action: 'view_ledger' },
              ],
              modelUsed: resData.modelUsed,
              timestamp: new Date(),
            },
          ])
        } catch (err) {
          toast.error('Failed to record salary advance: ' + err.message)
        }
      } else if (resData.type === 'edit_staff_advance') {
        const editData = resData.data || {}
        const matchedStaff = resolveStaffMemberFromText(editData.staffName || query)
        if (!matchedStaff) {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: 'Please specify which staff member’s salary advance record you want to edit.',
              chips: [{ label: 'View Staff Salaries', action: 'view_staff' }],
              timestamp: new Date(),
            },
          ])
          return
        }
        const activeTxs = (staffTransactions || []).filter(
          (tx) => tx.employeeId === matchedStaff.id && (!tx.status || tx.status === 'active') && (tx.type === 'advance' || !tx.type)
        )
        const matchAmt = Number(editData.oldAmount) || 0
        const targetTx =
          (editData.transactionId && activeTxs.find((tx) => tx.id === editData.transactionId)) ||
          (matchAmt > 0 ? activeTxs.find((tx) => Math.abs((Number(tx.amount) || 0) - matchAmt) < 1) : null) ||
          activeTxs[0]
        if (!targetTx || typeof updateStaffTransaction !== 'function') {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `No matching active salary advance record found for **${matchedStaff.name || matchedStaff.id}** to edit.`,
              chips: [{ label: 'View Staff Salaries', action: 'view_staff' }],
              timestamp: new Date(),
            },
          ])
          return
        }
        try {
          const patch = {}
          if (editData.amount !== undefined && Number(editData.amount) > 0) patch.amount = Number(editData.amount)
          if (editData.sourceAccountId) patch.sourceAccountId = editData.sourceAccountId
          if (editData.note !== undefined) patch.note = editData.note
          if (editData.date) patch.date = editData.date
          const updated = await updateStaffTransaction(targetTx.id, patch)
          const finalAmt = Number(updated?.amount ?? patch.amount ?? targetTx.amount) || 0
          const finalAcc = getAccountMeta(updated?.sourceAccountId || patch.sourceAccountId || targetTx.sourceAccountId || 'counter').shortLabel
          toast.success(`Updated salary advance for ${matchedStaff.name || matchedStaff.id}!`, { icon: '✏️' })
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `✏️ **Salary Advance Updated: ${matchedStaff.name || matchedStaff.id}**\n• Amount: **₹${finalAmt.toLocaleString('en-IN')}**\n• Paid From: **${finalAcc}**${updated?.note ? `\n• Note: *${updated.note}*` : ''}`,
              chips: [
                { label: 'View Staff Salaries', action: 'view_staff' },
                { label: 'View Accounts', action: 'view_ledger' },
              ],
              timestamp: new Date(),
            },
          ])
        } catch (err) {
          toast.error('Failed to update salary advance: ' + err.message)
        }
      } else if (resData.type === 'cancel_staff_advance') {
        const { staffName, amount, transactionId, reason } = resData.data || {}
        const matchedStaff = resolveStaffMemberFromText(staffName || query)
        const targetAmt = Number(amount) || 0
        const activeTxs = (staffTransactions || []).filter(
          (tx) => (!tx.status || tx.status === 'active') && (tx.type === 'advance' || !tx.type)
        )
        const targetTx =
          (transactionId && activeTxs.find((tx) => tx.id === transactionId)) ||
          activeTxs.find((tx) => {
            const staffOk = !matchedStaff || tx.employeeId === matchedStaff.id
            const amtOk = !targetAmt || Math.abs((Number(tx.amount) || 0) - targetAmt) < 1
            return staffOk && amtOk
          })
        if (targetTx && typeof deleteStaffTransaction === 'function') {
          try {
            await deleteStaffTransaction(targetTx.id)
            const amtNum = Number(targetTx.amount) || targetAmt
            const sName = matchedStaff?.name || targetTx.employeeName || targetTx.employeeId || 'Staff'
            toast.success(`Voided ₹${amtNum.toLocaleString('en-IN')} salary advance for ${sName}!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `↩️ **Salary Advance Cancelled & Refunded**:\n• Staff: **${sName}**\n• Amount Voided: **₹${amtNum.toLocaleString('en-IN')}**\n• Reason: *${reason || 'User requested cancellation'}*\nAdvance balance & payout account updated ✓`,
                chips: [
                  { label: 'View Staff Salaries', action: 'view_staff' },
                  { label: 'View Accounts', action: 'view_ledger' },
                ],
                timestamp: new Date(),
              },
            ])
          } catch (err) {
            toast.error('Failed to cancel salary advance: ' + err.message)
          }
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: 'Could not find a matching active salary advance to void. Please check Staff Salaries.',
              chips: [{ label: 'View Staff Salaries', action: 'view_staff' }],
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'settle_staff_salary') {
        const sData = resData.data || {}
        const matchedStaff = resolveStaffMemberFromText(sData.staffName || query)
        if (!matchedStaff) {
          const dirNames = getAvailableStaffDirectory().map((s) => s.name || s.id).filter(Boolean).join(', ')
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: dirNames
                ? `Which staff member's salary do you want to calculate or settle? Active staff: **${dirNames}**.`
                : 'Please specify the staff member name for salary settlement.',
              timestamp: new Date(),
            },
          ])
          return
        }
        const salAction = sData.action || 'settle'
        if (salAction === 'edit_settlement' && typeof updateSalarySettlement === 'function') {
          const empSettlements = (salarySettlements || []).filter((sal) => sal.employeeId === matchedStaff.id)
          const targetSal =
            (sData.settlementId ? empSettlements.find((s) => s.id === sData.settlementId) : null) ||
            (sData.month ? empSettlements.find((s) => s.month === sData.month) : null) ||
            empSettlements[0]
          if (!targetSal) {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `No salary settlement record found for **${matchedStaff.name || matchedStaff.id}**${sData.month ? ` (${sData.month})` : ''} to edit.`,
                chips: [{ label: 'View Staff Salaries', action: 'view_staff' }],
                timestamp: new Date(),
              },
            ])
            return
          }
          try {
            const patch = {}
            if (sData.baseSalary !== undefined && sData.baseSalary > 0) patch.baseSalary = Number(sData.baseSalary)
            if (sData.incentives !== undefined) patch.incentives = Number(sData.incentives)
            if (sData.overtime !== undefined) patch.overtime = Number(sData.overtime)
            if (sData.advancesDeducted !== undefined) patch.advancesDeducted = Number(sData.advancesDeducted)
            if (sData.otherDeductions !== undefined) patch.otherDeductions = Number(sData.otherDeductions)
            if (sData.sourceAccountId) patch.payoutAccountId = sData.sourceAccountId
            if (sData.note !== undefined) patch.note = sData.note
            const updatedSal = await updateSalarySettlement(targetSal.id, patch)
            toast.success(`Updated salary settlement for ${matchedStaff.name || matchedStaff.id} (${updatedSal.month || targetSal.month})!`, { icon: '✏️' })
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text:
                  `✏️ **Salary Settlement Updated: ${matchedStaff.name || matchedStaff.id} (${updatedSal.month || targetSal.month})**\n` +
                  `• Gross Earnings: **₹${Number(updatedSal.grossEarnings || 0).toLocaleString('en-IN')}**\n` +
                  `• Advances Deducted: **₹${Number(updatedSal.advancesDeducted || 0).toLocaleString('en-IN')}**\n` +
                  `• Net Paid (${updatedSal.payoutAccountId || targetSal.payoutAccountId || 'counter'}): **₹${Number(updatedSal.netPaid || 0).toLocaleString('en-IN')}**`,
                chips: [
                  { label: '🧾 Salary Slip', value: `Generate salary slip for ${matchedStaff.name || matchedStaff.id} for ${updatedSal.month || targetSal.month}` },
                  { label: 'View Staff Salaries', action: 'view_staff' },
                ],
                timestamp: new Date(),
              },
            ])
            return
          } catch (err) {
            toast.error('Failed to update salary settlement: ' + err.message)
            return
          }
        }
        if (salAction === 'delete_settlement' && typeof deleteSalarySettlement === 'function') {
          const empSettlements = (salarySettlements || []).filter((sal) => sal.employeeId === matchedStaff.id)
          const targetSal =
            (sData.settlementId ? empSettlements.find((s) => s.id === sData.settlementId) : null) ||
            (sData.month ? empSettlements.find((s) => s.month === sData.month) : null) ||
            empSettlements[0]
          if (!targetSal) {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `No salary settlement record found for **${matchedStaff.name || matchedStaff.id}**${sData.month ? ` (${sData.month})` : ''}.`,
                chips: [{ label: 'View Staff Salaries', action: 'view_staff' }],
                timestamp: new Date(),
              },
            ])
            return
          }
          try {
            await deleteSalarySettlement(targetSal.id, matchedStaff.id)
            toast.success(`Settlement for ${matchedStaff.name || matchedStaff.id} (${targetSal.month}) deleted and advances restored!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `🗑️ **Salary Settlement Reversed: ${matchedStaff.name || matchedStaff.id} (${targetSal.month})**\n• Refunded: **₹${Number(targetSal.netPaid || 0).toLocaleString('en-IN')}** to **${targetSal.payoutAccountId || 'counter'}**\n• Deducted advances restored to Active ✓`,
                chips: [{ label: 'View Staff Salaries', action: 'view_staff' }],
                timestamp: new Date(),
              },
            ])
            return
          } catch (err) {
            toast.error('Failed to delete settlement: ' + err.message)
            return
          }
        }
        if (salAction === 'restore_excess_advance' && typeof restoreExcessAdvance === 'function') {
          const restoreAmt = Number(sData.restoreAmount) || 0
          if (restoreAmt <= 0) {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `Please specify the excess advance amount in INR to restore for **${matchedStaff.name || matchedStaff.id}**.`,
                timestamp: new Date(),
              },
            ])
            return
          }
          try {
            await restoreExcessAdvance({
              employeeId: matchedStaff.id,
              employeeName: matchedStaff.name || matchedStaff.id,
              amount: restoreAmt,
              note: sData.note || `Restored carry-forward advance balance (${sData.month || ''})`,
            })
            toast.success(`₹${restoreAmt.toLocaleString('en-IN')} active advance restored for ${matchedStaff.name || matchedStaff.id}!`)
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `♻️ **Excess Advance Restored: ${matchedStaff.name || matchedStaff.id}**\n• Restored Active Advance: **₹${restoreAmt.toLocaleString('en-IN')}** ✓`,
                chips: [{ label: 'View Staff Salaries', action: 'view_staff' }],
                timestamp: new Date(),
              },
            ])
            return
          } catch (err) {
            toast.error('Failed to restore excess advance: ' + err.message)
            return
          }
        }
        const month = sData.month || getIstTodayStr().slice(0, 7)
        const baseSalary = Number(sData.baseSalary) || Number(matchedStaff.baseSalary) || 0
        const incentives = Number(sData.incentives) || 0
        const overtime = Number(sData.overtime) || 0
        const otherDeductions = Number(sData.otherDeductions) || 0
        const sourceAccountId = sData.sourceAccountId || 'counter'
        const activeAdvs = (staffTransactions || []).filter(
          (tx) => tx.employeeId === matchedStaff.id && (!tx.status || tx.status === 'active')
        )
        const activeAdvTotal = activeAdvs.reduce((sum, tx) => sum + (Number(tx.amount) || 0), 0)
        const grossEarnings = baseSalary + incentives + overtime
        const advancesDeducted = Math.min(activeAdvTotal, Math.max(0, grossEarnings - otherDeductions))
        const netPayable = Math.max(0, grossEarnings - advancesDeducted - otherDeductions)

        if (sData.confirmSettlement && baseSalary > 0 && typeof settleStaffSalary === 'function') {
          try {
            await settleStaffSalary({
              employeeId: matchedStaff.id,
              employeeName: matchedStaff.name || matchedStaff.id,
              month,
              baseSalary,
              incentives,
              overtime,
              advancesDeducted,
              otherDeductions,
              payoutAccountId: sourceAccountId,
              payoutDate: new Date(),
              note: sData.note || '',
              activeAdvanceIds: activeAdvs.map((a) => a.id),
              activeAdvances: activeAdvs,
            })
            toast.success(`Salary settled for ${matchedStaff.name || matchedStaff.id} (${month})!`, { icon: '✅' })
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text:
                  `✅ **Salary Settled: ${matchedStaff.name || matchedStaff.id} (${month})**\n` +
                  `• Gross Earnings: **₹${grossEarnings.toLocaleString('en-IN')}**\n` +
                  `• Advances Deducted: **₹${advancesDeducted.toLocaleString('en-IN')}**\n` +
                  `• Net Paid (${sourceAccountId}): **₹${netPayable.toLocaleString('en-IN')}**`,
                chips: [
                  { label: '🧾 Salary Slip', value: `Generate salary slip for ${matchedStaff.name || matchedStaff.id} for ${month}` },
                  { label: 'View Staff Salaries', action: 'view_staff' },
                  { label: 'View Accounts', action: 'view_ledger' },
                ],
                timestamp: new Date(),
              },
            ])
          } catch (err) {
            toast.error('Failed to settle salary: ' + err.message)
          }
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text:
                `💼 **Salary Breakdown Preview: ${matchedStaff.name || matchedStaff.id} (${month})**\n` +
                `• Base Salary: **₹${baseSalary.toLocaleString('en-IN')}**${incentives ? ` + Incentives ₹${incentives.toLocaleString('en-IN')}` : ''}${overtime ? ` + OT ₹${overtime.toLocaleString('en-IN')}` : ''}\n` +
                `• Active Advances Deductible: **₹${advancesDeducted.toLocaleString('en-IN')}** (of ₹${activeAdvTotal.toLocaleString('en-IN')} active)\n` +
                `• Net Payable: **₹${netPayable.toLocaleString('en-IN')}**${baseSalary <= 0 ? '\n*Provide monthly base salary amount to confirm settlement.*' : ''}`,
              chips: [
                ...(baseSalary > 0
                  ? [{
                      label: `✅ Confirm Settle ₹${netPayable.toLocaleString('en-IN')}`,
                      value: `Confirm settle ${matchedStaff.name || matchedStaff.id} salary for ${month} base ${baseSalary} from ${sourceAccountId}`,
                    }]
                  : []),
                { label: 'View Staff Salaries', action: 'view_staff' },
              ],
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'update_date' || resData.type === 'update_time' || resData.type === 'edit_order' || resData.type === 'order_edit') {
        const normalizeClientKey = (val) => String(val || '').toLowerCase().replace(/[^a-z0-9]/g, '')

        const clientKeysMatch = (a, b) => {
          const ka = normalizeClientKey(a)
          const kb = normalizeClientKey(b)
          return Boolean(ka && kb && (ka.includes(kb) || kb.includes(ka)))
        }

        const isDraftMsgUnplaced = (msgId) =>
          Boolean(msgId) &&
          !getPlacedOrderForMsg(msgId) &&
          !completedActionsRef.current.has(`order:${msgId}`) &&
          !inFlightActionsRef.current.has(`order:${msgId}`)

        const findActiveUnplacedOrderDraft = (targetClientName = '', matchHints = {}) => {
          const hintDate = String(matchHints?.targetDate || '').trim()
          const hintQty = Number(matchHints?.qty) || 0
          const hintLocation = String(matchHints?.location || '').trim().toLowerCase()

          const buildCandidate = (m) => {
            if (m.type === 'order_draft' && m.data && isDraftMsgUnplaced(m.id)) {
              if (!targetClientName || !m.data.clientName || clientKeysMatch(m.data.clientName, targetClientName)) {
                return { kind: 'order_draft', msgId: m.id, draft: m.data, fromFlowState: m.flowState || null }
              }
            }
            if (
              m.type === 'retail_sales' &&
              m.data &&
              !processedSalesBatches[m.id] &&
              !completedActionsRef.current.has(`sales:${m.id}`) &&
              !inFlightActionsRef.current.has(`sales:${m.id}`) &&
              Array.isArray(m.data.sales) &&
              m.data.sales.length > 0
            ) {
              if (targetClientName) {
                const matchedIdx = m.data.sales.findIndex((s) =>
                  clientKeysMatch(s.clientName || s.name, targetClientName)
                )
                if (matchedIdx >= 0) {
                  return {
                    kind: 'retail_sales',
                    msgId: m.id,
                    draft: m.data.sales[matchedIdx],
                    batch: m.data,
                    saleIndex: matchedIdx,
                  }
                }
              } else {
                return {
                  kind: 'retail_sales',
                  msgId: m.id,
                  draft: m.data.sales[0],
                  batch: m.data,
                  saleIndex: m.data.sales.length === 1 ? 0 : -1,
                }
              }
            }
            if (m.flowState?.flow === 'order' && m.flowState.data && isDraftMsgUnplaced(m.id)) {
              if (!targetClientName || !m.flowState.data.clientName || clientKeysMatch(m.flowState.data.clientName, targetClientName)) {
                return { kind: 'order_draft', msgId: m.id, draft: m.flowState.data, fromFlowState: m.flowState }
              }
            }
            return null
          }

          if (Array.isArray(messages)) {
            if (hintDate || hintQty || hintLocation) {
              for (let i = messages.length - 1; i >= 0; i--) {
                const candidate = buildCandidate(messages[i])
                if (!candidate) continue
                const d = candidate.draft || {}
                const dDate = String(d.deliveryDate || d.date || '').trim()
                const dQty = Number(d.totalQty || d.qty || d.items?.[0]?.qty || 0)
                const dLoc = String(d.address || d.location || '').trim().toLowerCase()
                const dateOk = !hintDate || dDate === hintDate
                const qtyOk = !hintQty || dQty === hintQty
                const locOk = !hintLocation || (dLoc && (dLoc.includes(hintLocation) || hintLocation.includes(dLoc)))
                if (dateOk && qtyOk && locOk) {
                  return candidate
                }
              }
            }
            for (let i = messages.length - 1; i >= 0; i--) {
              const candidate = buildCandidate(messages[i])
              if (candidate) return candidate
            }
          }
          if (activeChatbotFlow?.flow === 'order' && activeChatbotFlow.data) {
            if (!targetClientName || !activeChatbotFlow.data.clientName || clientKeysMatch(activeChatbotFlow.data.clientName, targetClientName)) {
              return { kind: 'order_draft', msgId: null, draft: activeChatbotFlow.data, fromFlowState: activeChatbotFlow }
            }
          }
          return null
        }

        const buildPatchedRetailSalesBatch = (draftRef, patch = {}) => {
          const batch = draftRef.batch || { sales: [] }
          const sales = Array.isArray(batch.sales) ? batch.sales : []
          const targetIdx = draftRef.saleIndex >= 0 ? draftRef.saleIndex : 0
          const hasPatch = patch && Object.keys(patch).length > 0
          if (!hasPatch) return batch
          const updatedSales = sales.map((s, idx) => {
            if (idx !== targetIdx) return s
            const nextSale = { ...s }
            if (patch.deliveryDate || patch.date) {
              const dVal = String(patch.deliveryDate || patch.date)
              nextSale.deliveryDate = dVal
              nextSale.date = dVal
            }
            if (patch.deliveryTime || patch.time) {
              nextSale.deliveryTime = String(patch.deliveryTime || patch.time)
              nextSale.time = String(patch.time || patch.deliveryTime)
            }
            if (patch.address || patch.location) {
              const locVal = String(patch.address || patch.location)
              nextSale.address = locVal
              nextSale.location = locVal
            }
            if (patch.mapLink !== undefined) nextSale.mapLink = String(patch.mapLink)
            if (patch.deliveryContactPerson !== undefined) {
              nextSale.deliveryContactPerson = String(patch.deliveryContactPerson || '').trim()
            }
            if (patch.qty !== undefined || patch.rate !== undefined || patch.sku) {
              const baseItems =
                Array.isArray(s.items) && s.items.length > 0
                  ? [...s.items]
                  : [{ sku: 'Anjani 200ml', qty: Number(s.totalQty || s.qty || 1), rate: 130, unit: 'Box' }]
              const first = { ...baseItems[0] }
              if (patch.sku) first.sku = String(patch.sku)
              if (patch.qty !== undefined) first.qty = Number(patch.qty) || first.qty
              if (patch.rate !== undefined) {
                first.rate = Number(patch.rate) || first.rate
                first.isExplicitRate = true
              }
              baseItems[0] = first
              nextSale.items = baseItems
              nextSale.totalQty = baseItems.reduce((sum, it) => sum + Number(it.qty || 0), 0)
              nextSale.totalAmount = baseItems.reduce(
                (sum, it) => sum + Number(it.qty || 0) * Number(it.rate || 0),
                0
              )
            }
            return nextSale
          })
          return { ...batch, sales: updatedSales }
        }

        const applyDraftUpdateInPlace = (draftRef, patch, summaryLines = []) => {
          if (draftRef.kind === 'retail_sales') {
            const nextBatch = buildPatchedRetailSalesBatch(draftRef, patch)
            const targetIdx = draftRef.saleIndex >= 0 ? draftRef.saleIndex : 0
            const updatedSale = nextBatch.sales?.[targetIdx] || draftRef.draft || {}
            const summaryBody =
              summaryLines.length > 0
                ? summaryLines.join('\n')
                : `• Updated details for **${updatedSale.clientName || 'Customer'}**`
            setMessages((prev) => {
              const next = prev.map((m) =>
                draftRef.msgId && m.id === draftRef.msgId ? { ...m, data: nextBatch } : m
              )
              return [
                ...next,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `✅ **Draft Updated for ${updatedSale.clientName || 'Customer'}**\n${summaryBody}\n\nTap **Confirm** on the card above or say **"Confirm order now"** when ready.`,
                  type: 'draft_updated',
                  data: { draftMsgId: draftRef.msgId || null },
                  timestamp: new Date(),
                },
              ]
            })
            return
          }
          const activeDraft = draftRef.draft || {}
          const currentQty = Number(
            patch.qty !== undefined
              ? patch.qty
              : activeDraft.qty ||
                activeDraft.totalQty ||
                activeDraft.items?.[0]?.qty ||
                30
          )
          const currentRate = Number(
            patch.rate !== undefined
              ? patch.rate
              : activeDraft.rate ||
                activeDraft.items?.[0]?.rate ||
                130
          )
          const rawCurrentSku =
            patch.sku ||
            activeDraft.sku ||
            activeDraft.items?.[0]?.sku ||
            'Anjani 200ml'
          const currentSku = (findMatchingSku(rawCurrentSku).sku || getSkuMeta(rawCurrentSku)).label
          const totalAmount = currentQty * currentRate
          const updatedDraft = {
            ...activeDraft,
            ...patch,
            qty: currentQty,
            totalQty: currentQty,
            rate: currentRate,
            sku: currentSku,
            totalAmount,
            items: [{ sku: currentSku, qty: currentQty, rate: currentRate }],
          }
          const updatedFlowState = {
            ...(draftRef.fromFlowState || {}),
            flow: 'order',
            step: 'confirm',
            isConfirmation: true,
            data: {
              ...(draftRef.fromFlowState?.data || {}),
              clientId: updatedDraft.clientId,
              clientName: updatedDraft.clientName,
              sku: currentSku,
              qty: currentQty,
              rate: currentRate,
              date: updatedDraft.deliveryDate || updatedDraft.date,
              deliveryDate: updatedDraft.deliveryDate || updatedDraft.date,
              time: updatedDraft.time || updatedDraft.deliveryTime || '11 AM',
              deliveryTime: updatedDraft.deliveryTime || updatedDraft.time || '11 AM',
              address: updatedDraft.address || updatedDraft.location || 'Vadodara',
              location: updatedDraft.location || updatedDraft.address || 'Vadodara',
              deliveryContactPerson: updatedDraft.deliveryContactPerson || '',
              mapLink: updatedDraft.mapLink || '',
              locationLat: updatedDraft.locationLat ?? null,
              locationLng: updatedDraft.locationLng ?? null,
              mobile: updatedDraft.mobile || '',
              items: updatedDraft.items,
            },
          }
          setActiveChatbotFlow((prev) =>
            prev?.flow === 'order' ? { ...prev, data: updatedFlowState.data } : updatedFlowState
          )
          const summaryBody =
            summaryLines.length > 0
              ? summaryLines.join('\n')
              : `• Product: ${currentQty} × ${currentSku}`
          setMessages((prev) => {
            const next = prev.map((m) => {
              if (draftRef.msgId && m.id === draftRef.msgId) {
                return {
                  ...m,
                  ...(m.type === 'order_draft' ? { data: updatedDraft } : {}),
                  ...(m.flowState ? { flowState: updatedFlowState } : {}),
                }
              }
              return m
            })
            return [
              ...next,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `📦 **Confirm Order Booking — Draft Updated for ${updatedDraft.clientName || 'Customer'}**\n${summaryBody}\n• **Rate**: ₹${currentRate} / unit\n\nTap **Confirm Order Now** or **Open Form** on the updated card above.`,
                type: 'order_draft_updated',
                data: { draftMsgId: draftRef.msgId || null },
                timestamp: new Date(),
              },
            ]
          })
        }

        const resolveTargetSavedOrder = (targetClientName, { includeInactive = false } = {}) => {
          const candidateOrders = includeInactive
            ? (orders || [])
            : (orders || []).filter((o) => {
                const st = (o.status || '').toLowerCase()
                return st !== 'cancelled' && st !== 'delivered' && o.isCancelled !== true
              })
          // If an active unconfirmed draft matches this client (or latest turn is a draft / draft update), keep working on that draft
          const recentDraftRef = findActiveUnplacedOrderDraft(targetClientName)
          const latestMsg = Array.isArray(messages) && messages.length > 0 ? messages[messages.length - 1] : null
          const isExplicitDraftClientMatch = Boolean(
            targetClientName &&
              recentDraftRef &&
              clientKeysMatch(recentDraftRef.draft?.clientName || recentDraftRef.draft?.name, targetClientName)
          )
          const isRecentDraftContext = Boolean(
            recentDraftRef &&
              latestMsg &&
              (latestMsg.id === recentDraftRef.msgId ||
                latestMsg.data?.draftMsgId === recentDraftRef.msgId ||
                latestMsg.type === 'order_draft' ||
                latestMsg.type === 'order_draft_updated' ||
                latestMsg.type === 'draft_updated' ||
                /Draft Updated|Tap \*\*Confirm/i.test(String(latestMsg.text || '')))
          )
          if (!includeInactive && recentDraftRef && (isExplicitDraftClientMatch || isRecentDraftContext)) {
            const draftName = recentDraftRef.draft?.clientName || recentDraftRef.draft?.name || ''
            if (!targetClientName || !draftName || clientKeysMatch(draftName, targetClientName)) {
              return null
            }
          }
          let found = null
          if (targetClientName) {
            const normName = targetClientName.toLowerCase().trim()
            found = candidateOrders.find((o) => {
              const directName = String(o.clientName || o.name || '').toLowerCase()
              if (directName && directName.includes(normName)) return true
              if (o.clientId) {
                const linked = (clients || []).find((c) => c.id === o.clientId)
                const linkedName = String(linked?.displayName || linked?.name || '').toLowerCase()
                if (linkedName && linkedName.includes(normName)) return true
              }
              return false
            })
          }
          if (!found && Array.isArray(messages)) {
            for (let i = messages.length - 1; i >= 0; i--) {
              const m = messages[i]
              if (m.type === 'orders_list' && Array.isArray(m.data?.orders) && m.data.orders.length > 0) {
                found = m.data.orders[0]
                break
              }
              if (m.data?.order && m.data.order.id) {
                found = m.data.order
                break
              }
            }
          }
          if (!found && resData.data?.order?.id) {
            found = resData.data.order
          }
          return found
        }

        if (resData.type === 'update_date') {
          const { clientName, targetDate, targetDateLabel } = resData.data || {}
          const targetOrder = resolveTargetSavedOrder(clientName)
          const draftRef = !targetOrder ? findActiveUnplacedOrderDraft(clientName) : null
          if (draftRef && targetDate) {
            applyDraftUpdateInPlace(
              draftRef,
              { date: targetDate, deliveryDate: targetDate },
              [`• 📅 Date: **${targetDateLabel || targetDate}**`]
            )
            return
          }

          if (targetOrder?.id && targetDate) {
            try {
              await updateOrder(targetOrder.id, {
                date: targetDate,
                deliveryDate: targetDate,
              })
              toast.success(`Rescheduled to ${targetDateLabel || targetDate}!`)
            } catch (e) {
              console.error('Failed to update order date:', e)
            }
          }

          const name = targetOrder?.clientName || targetOrder?.name || clientName || 'Customer'
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `📅 Rescheduled delivery for **${name}** to **${targetDateLabel || targetDate}** ✓`,
              type: 'update_date',
              data: { order: targetOrder, targetDate, targetDateLabel },
              chips: [
                { label: `Rescheduled to ${targetDateLabel || targetDate} ✓`, action: 'view_orders' },
                { label: 'View Orders', action: 'view_orders' },
              ],
              timestamp: new Date(),
            },
          ])
          return
        }

        if (resData.type === 'update_time') {
          const { clientName, time } = resData.data || {}
          const targetOrder = resolveTargetSavedOrder(clientName)
          const draftRef = !targetOrder ? findActiveUnplacedOrderDraft(clientName) : null
          if (draftRef && time) {
            const normTime = normalizeTimeToHHmm(time, time)
            applyDraftUpdateInPlace(
              draftRef,
              { time: normTime, deliveryTime: String(time).trim() },
              [`• ⏰ Time: **${String(time).trim()}**`]
            )
            return
          }

          if (targetOrder?.id && time) {
            try {
              await updateOrder(targetOrder.id, {
                time: normalizeTimeToHHmm(time, time),
                deliveryTime: time,
              })
              toast.success(`Delivery time updated to ${time}!`)
            } catch (e) {
              console.error('Failed to update order time:', e)
            }
          }

          const name = targetOrder?.clientName || targetOrder?.name || clientName || 'Customer'
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `⏰ Updated delivery time for **${name}** to **${time}** ✓`,
              type: 'update_time',
              data: { order: targetOrder, time },
              chips: [
                { label: `Time ${time} ✓`, action: 'view_orders' },
                { label: 'View Orders', action: 'view_orders' },
              ],
              timestamp: new Date(),
            },
          ])
          return
        }

        // edit_order / order_edit
        const { clientName, changes, fieldToUpdate, newValue, targetDate: editTargetDate } = resData.data || {}
        const isDeleteIntent =
          Boolean(resData.data?.deletePermanent) ||
          String(fieldToUpdate || '').toLowerCase().trim() === 'delete'
        const targetOrder = resolveTargetSavedOrder(clientName, { includeInactive: isDeleteIntent })
        const draftMatchHints = {
          targetDate: editTargetDate || '',
          qty: resData.data?.updates?.qty || 0,
          location: resData.data?.updates?.location || resData.data?.updates?.address || '',
        }
        const draftRef = !targetOrder ? findActiveUnplacedOrderDraft(clientName, draftMatchHints) : null

        if (!targetOrder && draftRef) {
          const activeOrderDraft = draftRef.draft
          const incoming = { ...(resData.data?.updates || {}) }
          if (fieldToUpdate && newValue !== undefined && String(newValue).trim() !== '') {
            const f = String(fieldToUpdate).toLowerCase().trim()
            if (['quantity', 'qty', 'boxes'].includes(f)) incoming.qty = newValue
            else if (['price', 'rate'].includes(f)) incoming.rate = newValue
            else if (['date', 'deliverydate'].includes(f)) incoming.deliveryDate = newValue
            else if (['time', 'deliverytime'].includes(f)) incoming.deliveryTime = newValue
            else if (['location', 'address', 'venue', 'plot', 'place'].includes(f)) incoming.location = newValue
            else if (['maplink', 'map_link', 'googlemap', 'map'].includes(f)) incoming.mapLink = newValue
            else if (['deliverycontactperson', 'deliverycontact', 'contactperson', 'contact'].includes(f)) incoming.deliveryContactPerson = newValue
            else if (['sku', 'product', 'item'].includes(f)) incoming.sku = newValue
            else if (f === 'confirm' || (f === 'status' && String(newValue).toLowerCase() === 'confirmed')) incoming.status = 'Confirmed'
            else if (f === 'cancel' || (f === 'status' && String(newValue).toLowerCase() === 'cancelled')) incoming.status = 'cancelled'
            else incoming[fieldToUpdate] = newValue
          }

          if (changes) {
            const ch = String(changes).toLowerCase().trim()
            if (ch.includes('cancel order') || ch.includes('discard draft') || ch.includes('delete draft')) {
              incoming.status = 'cancelled'
            }
            if (ch.includes('confirm order') || ch.includes('place order now')) {
              incoming.status = 'Confirmed'
            }
          }

          if (incoming.status === 'cancelled') {
            if (draftRef.kind === 'retail_sales' && draftRef.msgId) {
              setProcessedSalesBatches((prev) => ({ ...prev, [draftRef.msgId]: true }))
            }
            setActiveChatbotFlow(null)
            setMessages((prev) => [
              ...prev,
              {
                id: nextMsgId('asst'),
                sender: 'assistant',
                text: `❌ Order draft for **${activeOrderDraft.clientName || 'Customer'}** has been cancelled.`,
                timestamp: new Date(),
              },
            ])
            return
          }

          const patch = {}
          const summaryLines = []
          if (incoming.deliveryDate || incoming.date) {
            const dVal = incoming.deliveryDate || incoming.date
            patch.date = dVal
            patch.deliveryDate = dVal
            summaryLines.push(`• 📅 Date: **${dVal}**`)
          }
          if (incoming.deliveryTime || incoming.time) {
            const rawT = String(incoming.deliveryTime || incoming.time).trim()
            patch.time = normalizeTimeToHHmm(rawT, rawT)
            patch.deliveryTime = rawT
            summaryLines.push(`• ⏰ Time: **${rawT}**`)
          }
          if (incoming.qty) {
            patch.qty = Number(incoming.qty)
            summaryLines.push(`• 📦 Quantity: **${patch.qty} boxes**`)
          }
          if (incoming.rate) {
            patch.rate = Number(incoming.rate)
            summaryLines.push(`• 💰 Rate: **₹${patch.rate}/box**`)
          }
          if (incoming.location || incoming.address) {
            const locVal = incoming.location || incoming.address
            patch.address = locVal
            patch.location = locVal
            summaryLines.push(`• 📍 Delivery: **${locVal}**`)
          }
          if (incoming.mapLink) {
            patch.mapLink = String(incoming.mapLink).trim()
            summaryLines.push(`• 🗺️ Map Link updated`)
          }
          if (incoming.deliveryContactPerson !== undefined) {
            patch.deliveryContactPerson = String(incoming.deliveryContactPerson || '').trim()
            summaryLines.push(`• 👤 Delivery Contact: **${patch.deliveryContactPerson || 'Cleared'}**`)
          }
          if (incoming.sku) {
            const skuMeta = findMatchingSku(incoming.sku).sku || getSkuMeta(incoming.sku)
            patch.sku = skuMeta.label
            summaryLines.push(`• 💧 SKU: **${patch.sku}**`)
          }

          if (incoming.status === 'Confirmed') {
            if (draftRef.kind === 'retail_sales') {
              const nextBatch = buildPatchedRetailSalesBatch(draftRef, patch)
              if (draftRef.msgId && Object.keys(patch).length > 0) {
                setMessages((prev) =>
                  prev.map((m) => (m.id === draftRef.msgId ? { ...m, data: nextBatch } : m))
                )
              }
              const confirmedOk = await handleConfirmRetailSales(draftRef.msgId, nextBatch)
              if (confirmedOk) {
                const salesRows = Array.isArray(nextBatch.sales) ? nextBatch.sales : []
                const targetIdx = draftRef.saleIndex >= 0 ? draftRef.saleIndex : 0
                const primarySale = salesRows[targetIdx] || activeOrderDraft
                const totalQty = salesRows.reduce((sum, s) => sum + Number(s.totalQty || s.qty || 0), 0)
                const totalAmount = salesRows.reduce((sum, s) => sum + Number(s.totalAmount || 0), 0)
                const confirmText =
                  salesRows.length <= 1
                    ? `✅ **Order Confirmed for ${primarySale?.clientName || clientName || 'Customer'}!**\n• Quantity: **${totalQty} boxes**\n• Total: **₹${totalAmount.toLocaleString('en-IN')}**\n\nEditable anytime in the **Orders** tab.`
                    : `✅ **Confirmed ${salesRows.length} Orders!**\n• Total Quantity: **${totalQty} boxes**\n• Total: **₹${totalAmount.toLocaleString('en-IN')}**`
                setMessages((prev) => [
                  ...prev,
                  {
                    id: nextMsgId('asst'),
                    sender: 'assistant',
                    text: confirmText,
                    chips: [{ label: 'View Orders', action: 'view_orders' }],
                    timestamp: new Date(),
                  },
                ])
              }
              return
            }

            const confirmSingleOrderDraftRef = async (refItem, extraPatch = {}, withFollowUps = false) => {
              const itemDraft = refItem.draft || {}
              const hasItemPatch =
                extraPatch.qty !== undefined ||
                extraPatch.rate !== undefined ||
                Boolean(extraPatch.sku)
              const hasMultiItems = Array.isArray(itemDraft.items) && itemDraft.items.length > 0 && !hasItemPatch
              const currentQty = Number(extraPatch.qty ?? itemDraft.qty ?? itemDraft.totalQty ?? itemDraft.items?.[0]?.qty ?? 30)
              const currentRate = Number(extraPatch.rate ?? itemDraft.rate ?? itemDraft.items?.[0]?.rate ?? 130)
              const rawCurrentSku = extraPatch.sku || itemDraft.sku || itemDraft.items?.[0]?.sku || 'Anjani 200ml'
              const currentSku = (findMatchingSku(rawCurrentSku).sku || getSkuMeta(rawCurrentSku)).label
              const updatedDraft = {
                ...itemDraft,
                ...extraPatch,
                qty: hasMultiItems ? Number(itemDraft.totalQty || itemDraft.qty || currentQty) : currentQty,
                totalQty: hasMultiItems ? Number(itemDraft.totalQty || itemDraft.qty || currentQty) : currentQty,
                rate: currentRate,
                sku: currentSku,
                totalAmount: hasMultiItems
                  ? Number(itemDraft.totalAmount) || itemDraft.items.reduce((s, it) => s + (Number(it.qty) || 0) * (Number(it.rate) || 0), 0)
                  : currentQty * currentRate,
                items: hasMultiItems ? itemDraft.items : [{ sku: currentSku, qty: currentQty, rate: currentRate }],
              }
              const draftLockKey = refItem.msgId
                ? `order:${refItem.msgId}`
                : `order:flow:${itemDraft.clientId || itemDraft.clientName || Date.now()}`
              let savedResult = null
              const didSave = await runIdempotentAction(
                draftLockKey,
                async () => {
                  const saveRes = await executeFlowSave('order', updatedDraft, {
                    addOrder,
                    addPayment,
                    addExpense,
                    recordAccountTransfer,
                    recordStaffAdvance,
                    addStaffJob,
                    sendStaffJobFollowUp,
                    jobs,
                  })
                  if (!saveRes?.result) return false
                  savedResult = saveRes
                  if (refItem.msgId) {
                    recordPlacedOrder(refItem.msgId, saveRes.result)
                  }
                  return true
                },
                { alreadyDone: Boolean(refItem.msgId && getPlacedOrderForMsg(refItem.msgId)) },
              )
              if (didSave && savedResult) {
                setMessages((prev) => [
                  ...prev,
                  {
                    id: nextMsgId('asst'),
                    sender: 'assistant',
                    text: savedResult.text,
                    chips: [{ label: 'View Orders', action: 'view_orders' }],
                    ...(withFollowUps && turnFollowUps.length > 0 ? { followUps: turnFollowUps } : {}),
                    timestamp: new Date(),
                  },
                ])
                return true
              }
              return false
            }

            const wantsConfirmAllDrafts =
              !isBatchItem && Boolean(resData.data?.confirmAll)

            const draftsToConfirm = [draftRef]
            if (wantsConfirmAllDrafts && Array.isArray(messages)) {
              const seenIds = new Set(draftRef.msgId ? [draftRef.msgId] : [])
              for (let i = messages.length - 1; i >= 0; i--) {
                const m = messages[i]
                if (!m || seenIds.has(m.id)) continue
                if (m.type === 'order_draft' && m.data && isDraftMsgUnplaced(m.id)) {
                  if (!clientName || !m.data.clientName || clientKeysMatch(m.data.clientName, clientName)) {
                    seenIds.add(m.id)
                    draftsToConfirm.unshift({ kind: 'order_draft', msgId: m.id, draft: m.data, fromFlowState: m.flowState || null })
                  }
                }
              }
            }

            let confirmedCount = 0
            for (let dIdx = 0; dIdx < draftsToConfirm.length; dIdx++) {
              const refItem = draftsToConfirm[dIdx]
              const isLast = dIdx === draftsToConfirm.length - 1
              const ok = await confirmSingleOrderDraftRef(refItem, dIdx === draftsToConfirm.length - 1 ? patch : {}, isLast)
              if (ok) confirmedCount++
            }
            setActiveChatbotFlow(null)
            if (confirmedCount > 0) {
              toast.success(
                confirmedCount > 1 ? `${confirmedCount} orders booked and saved!` : 'Order booked and saved!',
                { icon: '✅' },
              )
            }
            return
          }

          applyDraftUpdateInPlace(draftRef, patch, summaryLines)
          return
        }

        if (targetOrder) {
          const name = targetOrder.clientName || targetOrder.name || clientName || 'Customer'
          const currentQty = targetOrder.qty || targetOrder.totalQty || 0
          const currentDate = targetOrder.deliveryDate || targetOrder.date || 'Today'
          const currentTime = targetOrder.deliveryTime || targetOrder.time || '11 AM'
          const currentLoc = targetOrder.address || targetOrder.location || 'Vadodara'

          const wantsPermanentDelete =
            Boolean(resData.data?.deletePermanent) ||
            String(fieldToUpdate || '').toLowerCase().trim() === 'delete'
          if (wantsPermanentDelete) {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `⚠️ **Confirm Permanent Order Deletion**\n• Customer: **${name}**\n• Quantity: **${currentQty} boxes** • Date: **${currentDate}**\n\nTap below to permanently delete this order record (stock will reverse automatically if already delivered):`,
                type: 'order_delete_confirm',
                chips: [
                  {
                    label: '🗑️ Confirm Delete Order',
                    action: 'confirm_delete_order',
                    data: { orderId: targetOrder.id, clientName: name },
                    isPrimary: true,
                  },
                  { label: '❌ Cancel Order Status Only', value: `cancel order for ${name}` },
                  { label: 'View Orders', action: 'view_orders' },
                ],
                timestamp: new Date(),
              },
            ])
            return
          }

          const patch = {}
          const appliedChanges = []

          // 1. Gather all incoming modifications into a normalized updates map
          const incoming = { ...(resData.data?.updates || {}) }

          if (fieldToUpdate && newValue !== undefined && String(newValue).trim() !== '') {
            const f = String(fieldToUpdate).toLowerCase().trim()
            if (['quantity', 'qty', 'boxes'].includes(f)) incoming.qty = newValue
            else if (['price', 'rate'].includes(f)) incoming.rate = newValue
            else if (['date', 'deliverydate'].includes(f)) incoming.deliveryDate = newValue
            else if (['time', 'deliverytime'].includes(f)) incoming.deliveryTime = newValue
            else if (['location', 'address', 'venue', 'plot', 'place'].includes(f)) incoming.location = newValue
            else if (['maplink', 'map_link', 'googlemap', 'map'].includes(f)) incoming.mapLink = newValue
            else if (['deliverycontactperson', 'deliverycontact', 'contactperson', 'contact'].includes(f)) incoming.deliveryContactPerson = newValue
            else if (['sku', 'product', 'item'].includes(f)) incoming.sku = newValue
            else if (['paymentmode', 'payment'].includes(f)) incoming.paymentMode = newValue
            else if (['notes', 'note', 'instructions'].includes(f)) incoming.notes = newValue
            else if (f === 'confirm' || (f === 'status' && String(newValue).toLowerCase() === 'confirmed')) incoming.status = 'Confirmed'
            else if (f === 'deliver' || (f === 'status' && String(newValue).toLowerCase() === 'delivered')) incoming.status = 'Delivered'
            else if (f === 'cancel' || (f === 'status' && String(newValue).toLowerCase() === 'cancelled')) incoming.status = 'cancelled'
            else incoming[fieldToUpdate] = newValue
          }

          // 2. Fallback check on changes text for status or location if not captured
          if (changes) {
            const ch = String(changes).trim()
            if (!incoming.status) {
              if (/(?:cancel|cancelled|cancel order)/i.test(ch)) incoming.status = 'cancelled'
              else if (/(?:confirm|confirmed|pakku|manjoor)/i.test(ch)) incoming.status = 'Confirmed'
              else if (/(?:deliver|delivered|mark delivered)/i.test(ch)) incoming.status = 'Delivered'
            }
            if (!incoming.location && /(?:location|address|venue|party plot|plot)/i.test(ch)) {
              const cleanedLoc = ch.replace(/^(?:change|update|set)?\s*(?:location|address|venue)\s*(?:to|as)?\s*/i, '').trim()
              if (cleanedLoc) incoming.location = cleanedLoc
            }
          }

          // 3. Normalize into the Firestore patch & build summary bullet points
          if (incoming.qty !== undefined) {
            const numQty = parseInt(incoming.qty, 10)
            if (numQty > 0) {
              patch.qty = numQty
              patch.totalQty = numQty
              const effectiveRate = incoming.rate !== undefined ? parseFloat(incoming.rate) : (targetOrder.rate || 130)
              patch.totalAmount = numQty * effectiveRate
              appliedChanges.push(`📦 Quantity: **${numQty} boxes**`)
            }
          }

          if (incoming.rate !== undefined) {
            const numRate = parseFloat(incoming.rate)
            if (numRate > 0) {
              patch.rate = numRate
              const effectiveQty = patch.qty !== undefined ? patch.qty : (targetOrder.qty || targetOrder.totalQty || 1)
              patch.totalAmount = effectiveQty * numRate
              appliedChanges.push(`💰 Price: **₹${numRate}/box**`)
            }
          }

          if (incoming.deliveryDate || incoming.date) {
            const d = String(incoming.deliveryDate || incoming.date).trim()
            if (d) {
              patch.date = d
              patch.deliveryDate = d
              appliedChanges.push(`📅 Date: **${d}**`)
            }
          }

          if (incoming.deliveryTime || incoming.time) {
            const t = String(incoming.deliveryTime || incoming.time).trim()
            if (t) {
              patch.time = normalizeTimeToHHmm(t, t)
              patch.deliveryTime = t
              appliedChanges.push(`⏰ Time: **${t}**`)
            }
          }

          if (incoming.location || incoming.address) {
            const loc = String(incoming.location || incoming.address).trim()
            if (loc) {
              patch.location = loc
              patch.address = loc
              patch.deliveryAddress = loc
              appliedChanges.push(`📍 Location: **${loc}**`)
            }
          }

          if (incoming.mapLink) {
            const mLink = String(incoming.mapLink).trim()
            if (mLink) {
              patch.mapLink = mLink
              appliedChanges.push(`🗺️ Google Map Location updated`)
            }
          }

          if (incoming.sku) {
            const rawS = String(incoming.sku).trim()
            if (rawS) {
              const canonicalS = (findMatchingSku(rawS).sku || getSkuMeta(rawS)).label
              patch.sku = canonicalS
              appliedChanges.push(`🏷️ Product: **${canonicalS}**`)
            }
          }

          if (incoming.paymentMode) {
            const pm = String(incoming.paymentMode).trim()
            if (pm) {
              patch.paymentMode = pm
              appliedChanges.push(`💳 Payment Mode: **${pm}**`)
            }
          }

          if (incoming.notes) {
            const n = String(incoming.notes).trim()
            if (n) {
              patch.notes = n
              appliedChanges.push(`📝 Notes: **${n}**`)
            }
          }

          if (incoming.deliveryContactPerson !== undefined) {
            const dc = String(incoming.deliveryContactPerson || '').trim()
            patch.deliveryContactPerson = dc
            appliedChanges.push(dc ? `👤 Delivery Contact: **${dc}**` : '👤 Delivery Contact cleared')
          }

          if (incoming.status) {
            const st = String(incoming.status).trim()
            patch.status = st
            if (st.toLowerCase() === 'cancelled') {
              patch.isCancelled = true
              appliedChanges.push(`❌ Status: **Cancelled**`)
            } else if (st.toLowerCase() === 'confirmed') {
              appliedChanges.push(`✅ Status: **Confirmed**`)
            } else if (st.toLowerCase() === 'delivered') {
              appliedChanges.push(`🚚 Status: **Delivered**`)
            } else {
              appliedChanges.push(`Status: **${st}**`)
            }
          }

          // Handle any other arbitrary fields passed
          for (const [k, v] of Object.entries(incoming)) {
            if (!(k in patch) && !['qty', 'quantity', 'boxes', 'rate', 'price', 'deliveryDate', 'date', 'deliveryTime', 'time', 'location', 'address', 'venue', 'sku', 'paymentMode', 'notes', 'status'].includes(k)) {
              patch[k] = v
              appliedChanges.push(`${k}: **${v}**`)
            }
          }

          // 4. If ANY changes were requested, apply atomically to Firestore!
          if (appliedChanges.length > 0) {
            try {
              await updateOrder(targetOrder.id, patch)
              toast.success(`Order for ${name} updated!`)
            } catch (e) {
              console.error('Failed to update order:', e)
              toast.error('Failed to update order: ' + (e.message || 'Error'))
            }

            const headerText =
              patch.status?.toLowerCase() === 'cancelled'
                ? `❌ Order for **${name}** has been cancelled ✓`
                : patch.status?.toLowerCase() === 'confirmed' && appliedChanges.length === 1
                ? `✅ Order for **${name}** has been **Confirmed** ✓`
                : appliedChanges.length === 1 && patch.date
                ? `📅 Rescheduled order for **${name}** to **${patch.date}** ✓`
                : appliedChanges.length === 1 && patch.time
                ? `⏰ Updated delivery time for **${name}** to **${patch.time}** ✓`
                : appliedChanges.length === 1 && patch.qty
                ? `📦 Updated quantity for **${name}** to **${patch.qty} boxes** ✓`
                : appliedChanges.length === 1 && patch.rate
                ? `💰 Updated price for **${name}**'s order to **₹${patch.rate}/box** (Total: ₹${(targetOrder.qty || 1) * patch.rate}) ✓`
                : appliedChanges.length === 1 && patch.location
                ? `📍 Updated delivery location for **${name}**'s order to **${patch.location}** ✓`
                : `✅ **Updated Order for ${name}** (Order #${(targetOrder.orderId || targetOrder.id || '').slice(-6)}):\n${appliedChanges.map((c) => `• ${c}`).join('\n')} ✓`

            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: headerText,
                type: 'order_edit',
                data: { order: { ...targetOrder, ...patch }, patch },
                chips: [
                  { label: 'View Orders', action: 'view_orders' },
                  { label: '✏️ Full Edit', action: 'open_order_modal', data: { ...targetOrder, ...patch } },
                ],
                timestamp: new Date(),
              },
            ])
            return
          }

          // General order edit card with 1-tap quick actions
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `I found **${name}**'s active order:\n• **${currentQty} boxes** (${targetOrder.sku || 'Anjani 200ml'})\n• Date: **${currentDate}** at **${currentTime}**\n• Location: ${currentLoc}\n\nWhat would you like to update?`,
              type: 'order_edit',
              data: { order: targetOrder },
              chips: [
                { label: '✏️ Full Edit', action: 'open_order_modal', data: targetOrder },
                { label: '📅 Reschedule to Tomorrow', value: `update date of ${name} to tomorrow` },
                { label: '⏰ Change to 4 PM', value: `update time of ${name} to 4 PM` },
                { label: '❌ Cancel Order', value: `cancel order for ${name}` },
              ],
              timestamp: new Date(),
            },
          ])
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `No open active order found for **${clientName || 'this customer'}**. Would you like to view all orders or book a new one?`,
              type: 'order_edit',
              chips: [
                { label: '📦 Orders & Deliveries', action: 'query_orders' },
                { label: `📦 Book Order for ${clientName || 'Customer'}`, value: `${clientName || 'Customer'} 30 box tomorrow 11 AM` },
              ],
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'mark_orders_delivered') {
        const { clientNames = [], targetDate, sequential } = resData.data || {}
        const namesToProcess = Array.isArray(clientNames) ? clientNames : (clientNames ? [clientNames] : [])
        const skippedDetails = []

        const istToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
        const effectiveDate = targetDate || istToday

        const isOpenOnEffectiveDate = (o) => {
          const st = (o.status || '').toLowerCase()
          const isOpen = st !== 'cancelled' && st !== 'delivered' && o.isCancelled !== true
          return isOpen && getEffectiveOrderDate(o).startsWith(effectiveDate)
        }

        const openOnDateOrders = (orders || []).filter(isOpenOnEffectiveDate)

        // Check if an interactive one-by-one sequence is already active
        const prevSequentialMsg = [...(messages || [])]
          .reverse()
          .find((m) => m.sender === 'assistant' && m.type === 'mark_orders_delivered' && m.data?.isSequential)

        const candidateOrders = []
        const seenIds = new Set()

        if (namesToProcess.length > 0) {
          for (const cName of namesToProcess) {
            const norm = (cName || '').toLowerCase().trim()
            const clientMatches = openOnDateOrders.filter((o) =>
              (o.clientName || o.name || '').toLowerCase().includes(norm),
            )
            if (clientMatches.length > 0) {
              for (const match of clientMatches) {
                if (!seenIds.has(match.id)) {
                  seenIds.add(match.id)
                  candidateOrders.push(match)
                }
              }
            } else {
              const otherOpenOrders = (orders || []).filter((o) => {
                const st = (o.status || '').toLowerCase()
                const isOpen = st !== 'cancelled' && st !== 'delivered' && o.isCancelled !== true
                const oName = (o.clientName || o.name || '').toLowerCase()
                return isOpen && oName.includes(norm)
              })
              if (otherOpenOrders.length > 0) {
                const dates = [...new Set(otherOpenOrders.map((o) => getEffectiveOrderDate(o) || 'other date'))].join(', ')
                skippedDetails.push(`**${cName}** has open order for **${dates}**, but none for **${effectiveDate}**`)
              } else {
                skippedDetails.push(`No open pending orders found for **${cName}**`)
              }
            }
          }
        } else if (sequential) {
          // Resolve remaining queue from active sequence or most recent shown orders_list
          const prevQueueIds = Array.isArray(prevSequentialMsg?.data?.remainingOrderIds)
            ? prevSequentialMsg.data.remainingOrderIds
            : []
          const recentListMsg = [...(messages || [])]
            .reverse()
            .find((m) => m.type === 'orders_list' && Array.isArray(m.data?.orders) && m.data.orders.length > 0)
          const preferredIds =
            prevQueueIds.length > 0
              ? prevQueueIds
              : (recentListMsg?.data?.orders || []).map((o) => o.id).filter(Boolean)

          if (preferredIds.length > 0) {
            for (const id of preferredIds) {
              const match = openOnDateOrders.find((o) => o.id === id)
              if (match && !seenIds.has(match.id)) {
                seenIds.add(match.id)
                candidateOrders.push(match)
              }
            }
          }
          if (candidateOrders.length === 0) {
            openOnDateOrders.forEach((o) => {
              if (!seenIds.has(o.id)) {
                seenIds.add(o.id)
                candidateOrders.push(o)
              }
            })
          }
        }

        const isSingleTargetInActiveSequence =
          Boolean(prevSequentialMsg) &&
          candidateOrders.length === 1 &&
          (prevSequentialMsg.data?.remainingOrderIds || []).includes(candidateOrders[0].id)

        const isStepByStep = Boolean(sequential) || isSingleTargetInActiveSequence

        if (candidateOrders.length > 0) {
          const ordersToMarkNow = isStepByStep ? [candidateOrders[0]] : candidateOrders
          const markedClients = []
          const markedIds = new Set()

          for (const match of ordersToMarkNow) {
            try {
              await updateOrder(match.id, {
                status: 'Delivered',
                deliveredAt: new Date().toISOString(),
              })
              markedIds.add(match.id)
              markedClients.push(match.clientName || match.name || 'Customer')
            } catch (err) {
              console.error('Failed to mark order as delivered:', err)
            }
          }

          const distinctMarked = [...new Set(markedClients)]
          if (distinctMarked.length > 0) {
            toast.success(`Marked ${distinctMarked.join(' & ')} as Delivered!`)

            // Determine remaining open orders for content-aware next step
            const remainingPool =
              candidateOrders.length > 1 && isStepByStep
                ? candidateOrders.slice(1)
                : isSingleTargetInActiveSequence
                  ? (prevSequentialMsg.data?.remainingOrderIds || [])
                      .filter((id) => !markedIds.has(id))
                      .map((id) => openOnDateOrders.find((o) => o.id === id))
                      .filter(Boolean)
                  : openOnDateOrders.filter((o) => !markedIds.has(o.id))

            const firstMarked = ordersToMarkNow[0]
            const firstName = distinctMarked[0]
            const firstQty = firstMarked.totalQty || firstMarked.qty || firstMarked.items?.[0]?.qty || 0
            const firstSku = firstMarked.sku || firstMarked.items?.[0]?.sku || 'boxes'

            let replyText = ''
            let contextualFollowUps = []

            if (isStepByStep) {
              if (remainingPool.length > 0) {
                const nextOrd = remainingPool[0]
                const nextName = nextOrd.clientName || nextOrd.name || 'Next Customer'
                const nextQty = nextOrd.totalQty || nextOrd.qty || nextOrd.items?.[0]?.qty || 0
                const nextSku = nextOrd.sku || nextOrd.items?.[0]?.sku || 'boxes'
                const nextTime = nextOrd.deliveryTime || nextOrd.time ? ` • ${nextOrd.deliveryTime || nextOrd.time}` : ''
                replyText = `✅ Marked **${firstName}** (${firstQty} ${firstSku}) for **${effectiveDate}** as **Delivered**! 🚚💨\n\n⏭️ **Next (${remainingPool.length} remaining):** **${nextName}** (${nextQty} ${nextSku}${nextTime})\nWould you like me to mark **${nextName}** delivered next?`
                contextualFollowUps = [
                  `Mark ${nextName} delivered`,
                  ...(remainingPool.length > 1 ? [`Mark remaining ${remainingPool.length} delivered`] : []),
                  `Record payment from ${firstName}`,
                ].slice(0, 3)
              } else {
                replyText = `✅ Marked **${firstName}** (${firstQty} ${firstSku}) for **${effectiveDate}** as **Delivered**! 🚚💨\n🎉 All deliveries for **${effectiveDate}** are completed.`
                contextualFollowUps = [
                  `Record payment from ${firstName}`,
                  `Check ${firstName} dues`,
                  'Check stock',
                ]
              }
            } else {
              replyText = `✅ Marked today's (${effectiveDate}) order${distinctMarked.length > 1 ? 's' : ''} for **${distinctMarked.join('** and **')}** as **Delivered**! 🚚💨`
              if (skippedDetails.length > 0) {
                replyText += `\n\n⚠️ ${skippedDetails.join('\n⚠️ ')}`
              }
              contextualFollowUps =
                remainingPool.length > 0
                  ? [
                      `Mark ${remainingPool[0].clientName || remainingPool[0].name} delivered`,
                      `Record payment from ${firstName}`,
                      'Check stock',
                    ]
                  : [
                      `Record payment from ${firstName}`,
                      `Check ${firstName} dues`,
                      'Check stock',
                    ]
            }

            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: replyText,
                type: 'mark_orders_delivered',
                followUps: contextualFollowUps,
                data: {
                  isSequential: isStepByStep && remainingPool.length > 0,
                  markedIds: [...markedIds],
                  remainingOrderIds: remainingPool.map((o) => o.id),
                  targetDate: effectiveDate,
                },
                timestamp: new Date(),
              },
            ])
          }
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text:
                namesToProcess.length > 0
                  ? `Could not find open pending orders for **${namesToProcess.join(', ')}** for today (${effectiveDate}).\n\n${skippedDetails.map((d) => `ℹ️ ${d}`).join('\n')}`
                  : `No open pending deliveries found for **${effectiveDate}**.`,
              type: 'mark_orders_delivered',
              followUps: ['Open orders for today?', 'Check stock'],
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'order_create' || resData.type === 'order_draft') {
        const draftData = { ...(resData.data || {}) }
        const draftMobile = draftData.mobile || draftData.clientMobile || ''
        let clientMatch = (draftData.clientName || draftMobile)
          ? findMatchingClient(draftData.clientName || '', clients, draftMobile ? { mobile: draftMobile } : {})?.client
          : null
        if (!filePayload && clientMatch && query) {
          const surnameConflictName = detectSurnameOnlySubstitution(
            query,
            clientMatch.displayName || clientMatch.name
          )
          if (surnameConflictName) {
            clientMatch = null
            draftData.clientName = surnameConflictName
          }
        }
        const rawClient = (draftData.clientName || '').toLowerCase().trim()
        const isPlaceholderClient = !rawClient || rawClient === 'customer' || rawClient === 'client'

        const hasExplicitItems =
          (Array.isArray(draftData.items) && draftData.items.some((it) => Number(it.qty) > 0)) ||
          Number(draftData.qty) > 0

        // If no explicit customer or zero items, do not generate a dummy placeholder card
        if ((isPlaceholderClient && !clientMatch) || !hasExplicitItems) {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text:
                resData.text ||
                'Sure! Please specify the customer name and quantity (e.g. "Kamleshbhai 30 box tomorrow 11 AM").',
              timestamp: new Date(),
            },
          ])
          return
        }

        const mapInputText = [draftData.mapLink, draftData.location, draftData.address, query].filter(Boolean).join(' ')
        const parsedOrderMap = parseGoogleMapsLocation(mapInputText)
        const resolvedMapLink = draftData.mapLink || parsedOrderMap?.mapLink || ''
        const resolvedOrderLocation = draftData.location || draftData.address || resolvedMapLink || clientMatch?.address || ''
        const resolvedOrderAddress = draftData.address || draftData.location || resolvedMapLink || clientMatch?.address || ''

        const istTodayFallback = getIstTodayStr()
        const fallbackSkuMeta = findMatchingSku(draftData.sku || 'Anjani 200ml').sku || getSkuMeta(draftData.sku || 'Anjani 200ml')
        const resolveClientItemRate = (skuLabel, explicitRate, isExplicitFlag) => {
          if (isExplicitFlag !== false && Number(explicitRate) > 0) return Number(explicitRate)
          if (draftData.isExplicitRate !== false && isExplicitFlag !== false && Number(draftData.rate) > 0) return Number(draftData.rate)
          if (clientMatch?.skuRates && Number(clientMatch.skuRates[skuLabel]) > 0) {
            return Number(clientMatch.skuRates[skuLabel])
          }
          if (Number(clientMatch?.agreedRate || clientMatch?.rate) > 0) {
            return Number(clientMatch.agreedRate || clientMatch.rate)
          }
          return Number(getSkuMeta(skuLabel)?.defaultRate) || 130
        }
        const rawItems =
          Array.isArray(draftData.items) && draftData.items.length > 0
            ? draftData.items
            : [{ sku: fallbackSkuMeta.label, qty: Number(draftData.qty) || 10, rate: draftData.rate, isExplicitRate: draftData.isExplicitRate }]
        const normalizedOrderItems = rawItems.map((it) => {
          const meta = findMatchingSku(it.sku || draftData.sku || 'Anjani 200ml').sku || getSkuMeta(it.sku || draftData.sku || 'Anjani 200ml')
          const qtyVal = Number(it.qty) || Number(draftData.qty) || 10
          const rateVal = resolveClientItemRate(meta.label, it.rate, it.isExplicitRate)
          return {
            ...it,
            sku: meta.label,
            qty: qtyVal,
            rate: rateVal,
            unit: it.unit || meta.unit || 'Box',
            amount: qtyVal * rateVal,
          }
        })
        const primarySkuLabel = normalizedOrderItems[0]?.sku || fallbackSkuMeta.label
        const totalOrderQty = normalizedOrderItems.reduce((s, it) => s + Number(it.qty || 0), 0)
        const primaryOrderRate = Number(normalizedOrderItems[0]?.rate) || resolveClientItemRate(primarySkuLabel, draftData.rate, draftData.isExplicitRate)
        const totalOrderAmt = normalizedOrderItems.reduce(
          (s, it) => s + (Number(it.qty || 0) * Number(it.rate || primaryOrderRate)),
          0,
        )

        const resolvedOrderTime = normalizeDeliveryTime(draftData.deliveryTime || draftData.time)
        const draftOrder = {
          clientId: clientMatch?.id || '',
          clientName: clientMatch?.displayName || clientMatch?.name || draftData.clientName || 'Customer',
          mobile: clientMatch?.mobile || draftData.mobile || '',
          date: draftData.deliveryDate || draftData.date || istTodayFallback,
          deliveryDate: draftData.deliveryDate || draftData.date || istTodayFallback,
          time: resolvedOrderTime,
          deliveryTime: resolvedOrderTime,
          location: resolvedOrderLocation,
          address: resolvedOrderAddress,
          deliveryContactPerson: String(
            draftData.deliveryContactPerson ||
            draftData.deliveryContact ||
            draftData.contactPerson ||
            clientMatch?.contactPerson ||
            ''
          ).trim(),
          mapLink: resolvedMapLink,
          locationLat: parsedOrderMap?.lat ?? null,
          locationLng: parsedOrderMap?.lng ?? null,
          sku: primarySkuLabel,
          qty: totalOrderQty,
          items: normalizedOrderItems,
          rate: primaryOrderRate,
          totalQty: totalOrderQty,
          totalAmount: totalOrderAmt,
        }

        const orderFlowState = {
          flow: 'order',
          step: 'confirm',
          data: {
            clientId: draftOrder.clientId,
            clientName: draftOrder.clientName,
            sku: draftOrder.items?.[0]?.sku || draftOrder.sku || 'Anjani 200ml',
            qty: Number(draftOrder.totalQty || draftOrder.qty || draftOrder.items?.[0]?.qty || 30),
            rate: Number(draftOrder.rate || draftOrder.items?.[0]?.rate || 130),
            date: draftOrder.deliveryDate || draftOrder.date,
            deliveryDate: draftOrder.deliveryDate || draftOrder.date,
            time: draftOrder.time,
            deliveryTime: draftOrder.deliveryTime,
            address: draftOrder.address || draftOrder.location || 'Vadodara',
            location: draftOrder.location || draftOrder.address || 'Vadodara',
            deliveryContactPerson: draftOrder.deliveryContactPerson || '',
            mapLink: draftOrder.mapLink || '',
            locationLat: draftOrder.locationLat ?? null,
            locationLng: draftOrder.locationLng ?? null,
            mobile: draftOrder.mobile || '',
            items: draftOrder.items,
          },
          isConfirmation: true,
        }
        setActiveChatbotFlow(orderFlowState)

        setMessages((prev) => [
          ...prev,
          {
            id: nextMsgId('asst'),
            sender: 'assistant',
            text: resData.text || `📦 **Drafted Order for ${draftOrder.clientName}**`,
            type: 'order_draft',
            data: draftOrder,
            flowState: orderFlowState,
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'client_message') {
        const clientMsgData = resData.data || {}
        const rawRecipients = Array.isArray(clientMsgData.recipients) && clientMsgData.recipients.length > 0
          ? clientMsgData.recipients
          : [{ name: clientMsgData.clientName || 'Customer', phone: clientMsgData.phone || clientMsgData.clientPhone || clientMsgData.mobile }]

        const resolvePhoneAndClient = (rName, rPhone) => {
          let resolvedPhone = rPhone ? String(rPhone).replace(/\D/g, '').slice(-10) : ''
          const qName = (rName || '').toLowerCase().trim()

          let matchedCli = null
          let matchedLead = null
          let matchedStaff = null

          if (qName) {
            // 1. Match client
            matchedCli = (clients || []).find((c) => {
              const cn = (c.name || '').toLowerCase().trim()
              const cdn = (c.displayName || '').toLowerCase().trim()
              return (cn && (cn.includes(qName) || qName.includes(cn))) ||
                     (cdn && (cdn.includes(qName) || qName.includes(cdn)))
            })

            // 2. Match prospective lead
            matchedLead = !matchedCli
              ? (leads || []).find((l) => {
                  const ln = (l.name || l.businessName || l.title || '').toLowerCase().trim()
                  return ln && (ln.includes(qName) || qName.includes(ln))
                })
              : null

            // 3. Match staff
            matchedStaff = !matchedCli && !matchedLead
              ? (staffList || []).find((s) => {
                  const sn = (s.name || '').toLowerCase().trim()
                  const sid = (s.id || '').toLowerCase().trim()
                  return (sn && (sn.includes(qName) || qName.includes(sn))) ||
                         (sid && (sid.includes(qName) || qName.includes(sid)))
                })
              : null
          }

          if (!resolvedPhone) {
            if (matchedCli?.mobile || matchedCli?.phone) {
              resolvedPhone = String(matchedCli.mobile || matchedCli.phone).replace(/\D/g, '').slice(-10)
            } else if (matchedLead?.phone || matchedLead?.mobile) {
              resolvedPhone = String(matchedLead.phone || matchedLead.mobile).replace(/\D/g, '').slice(-10)
            } else if (matchedStaff?.mobile || matchedStaff?.phone) {
              resolvedPhone = String(matchedStaff.mobile || matchedStaff.phone).replace(/\D/g, '').slice(-10)
            }
          }

          // 4. Fallback: Search recent chat messages for phone numbers associated with this recipient or leads summary
          if (!resolvedPhone && messages?.length) {
            for (let i = messages.length - 1; i >= 0; i--) {
              const mText = messages[i]?.text || ''
              if (mText && (mText.includes(rName) || /leads/i.test(mText))) {
                const escapedName = (rName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                const nameRegex = new RegExp(`(?:${escapedName})[^\n]*?(?:📞|phone|mobile|tel)?[:\\s-]*([6-9]\\d{9})`, 'i')
                const match = mText.match(nameRegex)
                if (match?.[1]) {
                  resolvedPhone = match[1]
                  break
                }
                const anyPhone = mText.match(/(?:📞|phone|mobile)[:\s-]*([6-9]\d{9})/i)
                if (anyPhone?.[1]) {
                  resolvedPhone = anyPhone[1]
                  break
                }
              }
            }
          }

          const finalName = matchedCli?.name || matchedLead?.name || matchedStaff?.name || rName
          const clientId = matchedCli?.id || null
          return { finalName, clientId, resolvedPhone }
        }

        const draftMsg = clientMsgData.message || resData.text || `Hi, regarding your Anjani Water order: please confirm your delivery status.`

        const newCards = rawRecipients.map((rec, idx) => {
          const { finalName, clientId, resolvedPhone } = resolvePhoneAndClient(rec.name, rec.phone)
          return {
            id: 'asst-' + (Date.now() + idx),
            sender: 'assistant',
            text: '',
            type: 'client_message_draft',
            data: {
              clientName: finalName,
              clientId,
              clientPhone: resolvedPhone,
              message: draftMsg,
              channel: clientMsgData.channel || 'auto',
            },
            timestamp: new Date(),
          }
        })

        setMessages((prev) => [...prev, ...newCards])
      } else if (resData.type === 'staff_reminder' || resData.type === 'staff_task') {
        const reminderData = resData.data || {}
        const dir = getAvailableStaffDirectory()
        const matchedStaff = resolveStaffMemberFromText(reminderData.staffName || query) || dir[0] || null
        const assignedStaff = matchedStaff || {
          id: String(reminderData.staffName || 'staff').toLowerCase().replace(/\s+/g, '_'),
          name: reminderData.staffName || 'Staff',
          mobile: '',
        }
        const taskText = reminderData.message || reminderData.taskText || resData.text || 'Staff follow-up task'
        const todayStr = getIstTodayStr()
        const staffPhone = assignedStaff.mobile || (staffList || []).find((s) => s.id === assignedStaff.id)?.mobile || ''

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: '',
            type: 'staff_task_draft',
            data: {
              text: taskText,
              assignedTo: assignedStaff.id,
              assignedStaffName: assignedStaff.name,
              staffPhone,
              dueDate: reminderData.dueDate || todayStr,
              targetLabel: reminderData.targetLabel || 'Today',
              isFollowUp: false,
              daytimeCheck: true,
            },
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'update_staff_task') {
        const { action, staffName, taskText, taskId, stage, newText, newDueDate, assignedTo } = resData.data || {}
        const targetAction = action || 'stage'
        const targetStage = stage || 'complete'
        const matchedStaff = resolveStaffMemberFromText(staffName || query)
        const keywords = String(taskText || '').toLowerCase().trim()
        const activeJobs = (jobs || []).filter((j) => j.stage !== 'complete' && j.stage !== 'archived')
        const targetJob =
          (taskId && (jobs || []).find((j) => j.id === taskId)) ||
          activeJobs.find((j) => {
            const staffOk = !matchedStaff || j.assignedTo === matchedStaff.id
            const textOk = !keywords || String(j.text || '').toLowerCase().includes(keywords)
            return staffOk && textOk
          }) ||
          (jobs || []).find((j) => {
            const staffOk = !matchedStaff || j.assignedTo === matchedStaff.id
            const textOk = !keywords || String(j.text || '').toLowerCase().includes(keywords)
            return j.stage !== 'archived' && staffOk && textOk
          })
        if (targetJob) {
          try {
            if (targetAction === 'archive') {
              await updateDoc(doc(db, 'Jobs', targetJob.id), {
                stage: 'archived',
                updatedAt: serverTimestamp(),
              })
              toast.success('Staff task archived!', { icon: '🗄️' })
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `🗄️ **Staff Task Archived**:\n• Staff: **${targetJob.assignedStaffName || matchedStaff?.name || 'Staff'}**\n• Task: *${targetJob.text}*`,
                  chips: [{ label: 'Staff Tasks', action: 'query_tasks' }],
                  timestamp: new Date(),
                },
              ])
            } else if (targetAction === 'edit') {
              const editPatch = { updatedAt: serverTimestamp() }
              const summaryParts = []
              if (newText && String(newText).trim()) {
                editPatch.text = String(newText).trim()
                summaryParts.push(`• Task: **${editPatch.text}**`)
              }
              if (newDueDate && String(newDueDate).trim()) {
                const parsedDue = new Date(String(newDueDate).trim())
                if (!Number.isNaN(parsedDue.getTime())) {
                  editPatch.dueDate = Timestamp.fromDate(parsedDue)
                  summaryParts.push(`• Due Date: **${String(newDueDate).trim()}**`)
                }
              }
              if (assignedTo && String(assignedTo).trim()) {
                const reassigned = resolveStaffMemberFromText(assignedTo)
                if (reassigned) {
                  editPatch.assignedTo = reassigned.id
                  editPatch.assignedStaffName = reassigned.name || reassigned.id
                  if (reassigned.mobile) editPatch.staffPhone = reassigned.mobile
                  summaryParts.push(`• Reassigned To: **${editPatch.assignedStaffName}**`)
                }
              }
              await updateDoc(doc(db, 'Jobs', targetJob.id), editPatch)
              toast.success('Staff task updated!', { icon: '✏️' })
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `✏️ **Staff Task Updated**:\n${summaryParts.length > 0 ? summaryParts.join('\n') : `• Task: *${targetJob.text}*`}`,
                  chips: [{ label: 'Staff Tasks', action: 'query_tasks' }],
                  timestamp: new Date(),
                },
              ])
            } else if (typeof updateStaffJobStage === 'function') {
              await updateStaffJobStage(targetJob.id, targetStage)
              toast.success(`Task marked ${targetStage}!`, { icon: '✅' })
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `✅ **Staff Task Updated (${targetStage})**:\n• Staff: **${targetJob.assignedStaffName || matchedStaff?.name || 'Staff'}**\n• Task: *${targetJob.text}*`,
                  chips: [{ label: 'Staff Tasks', action: 'query_tasks' }],
                  timestamp: new Date(),
                },
              ])
            }
          } catch (err) {
            toast.error('Failed to update task: ' + err.message)
          }
        } else {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: 'Could not find a matching active staff task to update.',
              chips: [{ label: 'Staff Tasks', action: 'query_tasks' }],
              timestamp: new Date(),
            },
          ])
        }
      } else if (resData.type === 'manage_staff') {
        const { action, staffName, mobile, role, baseSalary, active } = resData.data || {}
        const dir = getAvailableStaffDirectory()

        if (action === 'list') {
          const listText =
            dir.length > 0
              ? `👥 **Active Staff Directory (${dir.length})**:\n\n` +
                dir
                  .map(
                    (s, idx) =>
                      `${idx + 1}. **${s.name || s.id}** (${s.role || 'Staff'})${s.mobile ? ` • 📞 ${s.mobile}` : ''}${s.baseSalary ? ` • Salary: ₹${Number(s.baseSalary).toLocaleString('en-IN')}` : ''}${s.active === false ? ' [Inactive]' : ''}`,
                  )
                  .join('\n')
              : '👥 No staff members configured in the directory.'
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: listText,
              chips: [{ label: 'View Staff & Salaries', action: 'view_staff' }],
              timestamp: new Date(),
            },
          ])
          return
        }

        if (action === 'add') {
          const cleanName = String(staffName || '').trim()
          if (!cleanName) {
            toast.error('Staff name is required to add a staff member.')
            return
          }
          try {
            const cleanMob = Array.from(String(mobile || '')).filter((c) => c >= '0' && c <= '9').join('').slice(-10)
            const created = await addStaffMember({
              name: cleanName,
              mobile: cleanMob,
              role: role || 'Delivery Staff & Driver',
              baseSalary: Number(baseSalary) || 15000,
              active: active !== false,
            })
            toast.success(`Added staff member ${created.name}!`, { icon: '✅' })
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text:
                  `✅ **Staff Member Added**: **${created.name}**\n` +
                  `• Role: **${created.role}**\n` +
                  `${created.mobile ? `• Mobile: **${created.mobile}**\n` : ''}` +
                  `• Base Salary: **₹${Number(created.baseSalary || 0).toLocaleString('en-IN')}**`,
                chips: [{ label: 'View Staff & Salaries', action: 'view_staff' }],
                timestamp: new Date(),
              },
            ])
          } catch (err) {
            toast.error('Failed to add staff member: ' + err.message)
          }
          return
        }

        const matchedStaff = resolveStaffMemberFromText(staffName || query)
        if (!matchedStaff) {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `Could not find a staff member matching **"${staffName || 'unknown'}"**.`,
              chips: [{ label: 'View Staff & Salaries', action: 'view_staff' }],
              timestamp: new Date(),
            },
          ])
          return
        }

        if (action === 'delete') {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `⚠️ **Confirm Staff Removal**\nAre you sure you want to delete **${matchedStaff.name || matchedStaff.id}** from the Active Staff Directory?`,
              chips: [
                {
                  label: '🗑️ Confirm Remove Staff',
                  action: 'confirm_delete_staff',
                  data: { employeeId: matchedStaff.id, staffName: matchedStaff.name || matchedStaff.id },
                  isPrimary: true,
                },
                { label: 'View Staff & Salaries', action: 'view_staff' },
              ],
              timestamp: new Date(),
            },
          ])
          return
        }

        try {
          const patch = {}
          const summaryParts = []
          if (mobile !== undefined && String(mobile).trim()) {
            patch.mobile = Array.from(String(mobile)).filter((c) => c >= '0' && c <= '9').join('').slice(-10)
            summaryParts.push(`• Mobile: **${patch.mobile}**`)
          }
          if (role !== undefined && String(role).trim()) {
            patch.role = String(role).trim()
            summaryParts.push(`• Role: **${patch.role}**`)
          }
          if (baseSalary !== undefined && Number(baseSalary) > 0) {
            patch.baseSalary = Number(baseSalary)
            summaryParts.push(`• Base Salary: **₹${patch.baseSalary.toLocaleString('en-IN')}**`)
          }
          if (action === 'deactivate' || active === false) {
            patch.active = false
            summaryParts.push('• Status: **Inactive**')
          } else if (active === true) {
            patch.active = true
            summaryParts.push('• Status: **Active**')
          }
          await updateStaffProfile(matchedStaff.id, patch)
          toast.success(`Updated profile for ${matchedStaff.name || matchedStaff.id}!`, { icon: '✅' })
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `✅ **Staff Profile Updated: ${matchedStaff.name || matchedStaff.id}**\n${summaryParts.join('\n') || '• Profile saved.'}`,
              chips: [{ label: 'View Staff & Salaries', action: 'view_staff' }],
              timestamp: new Date(),
            },
          ])
        } catch (err) {
          toast.error('Failed to update staff profile: ' + err.message)
        }
      } else if (resData.type === 'manage_ai_memory') {
        const { action, rule, category, memoryId } = resData.data || {}
        if (action === 'list') {
          const activeList = (aiMemories || []).filter((m) => m.active !== false)
          const textBody =
            activeList.length > 0
              ? `🧠 **Active AI Business Rules (${activeList.length})**:\n\n` +
                activeList.map((m, idx) => `${idx + 1}. **${m.rule}** *(${m.category || 'general_rule'})*`).join('\n')
              : '🧠 No custom AI business rules are saved yet.'
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: textBody,
              timestamp: new Date(),
            },
          ])
        } else if (action === 'delete') {
          const qRule = String(rule || '').toLowerCase().trim()
          const targetMem =
            (memoryId && (aiMemories || []).find((m) => m.id === memoryId)) ||
            (aiMemories || []).find((m) => qRule && String(m.rule || '').toLowerCase().includes(qRule))
          if (targetMem && typeof deleteAiMemory === 'function') {
            try {
              await deleteAiMemory(targetMem.id)
              toast.success('AI rule removed!', { icon: '🗑️' })
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: `🗑️ **AI Rule Forgotten**: *"${targetMem.rule}"*`,
                  timestamp: new Date(),
                },
              ])
            } catch (err) {
              toast.error('Failed to delete AI rule: ' + err.message)
            }
          } else {
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `Could not find a matching saved rule for **"${rule || memoryId || 'that rule'}"**.`,
                timestamp: new Date(),
              },
            ])
          }
        } else if (rule && typeof addAiMemory === 'function') {
          try {
            await addAiMemory({
              rule: String(rule).trim(),
              category: category || 'general_rule',
              source: 'chat_instruction',
            })
            toast.success('Business rule saved to AI memory!', { icon: '🧠' })
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: `🧠 **Saved Business Rule**:\n• *"${String(rule).trim()}"*`,
                timestamp: new Date(),
              },
            ])
          } catch (err) {
            toast.error('Failed to save AI rule: ' + err.message)
          }
        }
      } else if (resData.type === 'accounts_query') {
        const { staffName } = resData.data || {}
        const summary = accountsSummary || {}
        const custodyEntries = getCustodyAccountEntries(summary)
        const counterBal = Number(summary.counter || 0)
        const bankBal = Number(summary.bank || 0)
        const totalStaffCash = custodyEntries.reduce((sum, entry) => sum + entry.balance, 0)

        let acctText = ''
        const staffNameLower = String(staffName || '').toLowerCase().trim()
        const matchedCustody = staffNameLower
          ? custodyEntries.find(
              (entry) =>
                entry.id.toLowerCase() === staffNameLower ||
                entry.label.toLowerCase().includes(staffNameLower) ||
                staffNameLower.includes(entry.id.toLowerCase()),
            )
          : null

        if (matchedCustody) {
          acctText = `💼 **Cash with ${matchedCustody.label}**: **₹${matchedCustody.balance.toLocaleString('en-IN')}**\n${matchedCustody.label} currently has ₹${matchedCustody.balance.toLocaleString('en-IN')} in delivery cash custody.`
        } else {
          const staffLines = custodyEntries
            .map((entry) => `• **${entry.label}**: ₹${entry.balance.toLocaleString('en-IN')}`)
            .join('\n')
          acctText = `💼 **Staff Cash Custody & Account Balances**:\n${staffLines ? `${staffLines}\n` : ''}• **Total with Delivery Staff**: ₹${totalStaffCash.toLocaleString('en-IN')}\n• **Counter Cash**: ₹${counterBal.toLocaleString('en-IN')}\n• **Bank / UPI**: ₹${bankBal.toLocaleString('en-IN')}`
        }

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: acctText,
            type: 'accounts_summary',
            data: { balances: summary, custodyEntries, totalStaffCash },
            chips: [
              { label: '🤝 Cash Handover', value: 'record cash handover' },
              { label: '💸 Record Expense', value: 'record expense' },
              { label: '💳 Outstanding Dues', action: 'query_dues' },
            ],
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'stock_query') {
        const { sku, movementType, limit: queryLimit, reconcile, statementMonth, exportPdf } = resData.data || {}
        let didReconcile = false
        if (reconcile && typeof recalculateStockTotal === 'function') {
          try {
            await recalculateStockTotal()
            didReconcile = true
            toast.success('Stock totals reconciled from ledger!', { icon: '♻️' })
          } catch (reconcileErr) {
            toast.error('Failed to reconcile stock: ' + reconcileErr.message)
          }
        }
        let pdfNote = ''
        if ((exportPdf || statementMonth) && typeof buildTabularReportPdf === 'function') {
          try {
            const monthStr = statementMonth || getIstTodayStr().slice(0, 7)
            const [y, m] = monthStr.split('-').map(Number)
            const startMs = new Date(y, m - 1, 1).getTime()
            const endMs = new Date(y, m, 0, 23, 59, 59, 999).getTime()
            const allEntries = Array.isArray(stockEntries) ? stockEntries : []
            let openingBalance = 0
            const monthlyTxns = []
            allEntries.forEach((entry) => {
              const t = entry.date?.toDate ? entry.date.toDate().getTime() : (entry.createdAt?.toDate ? entry.createdAt.toDate().getTime() : new Date(entry.date || entry.createdAt || 0).getTime())
              const qVal = Number(entry.qty || entry.boxes || entry.quantity) || 0
              if (t < startMs) openingBalance += qVal
              else if (t >= startMs && t <= endMs) monthlyTxns.push({ ...entry, _t: t, _q: qVal })
            })
            monthlyTxns.sort((a, b) => a._t - b._t)
            let running = openingBalance
            const pdfRows = [['-', 'OPENING BALANCE', '-', '-', openingBalance.toLocaleString('en-IN')]]
            monthlyTxns.forEach((d) => {
              running += d._q
              pdfRows.push([
                new Date(d._t).toLocaleDateString('en-IN'),
                d.narration || d.note || '-',
                d._q < 0 ? Math.abs(d._q).toLocaleString('en-IN') : '-',
                d._q > 0 ? d._q.toLocaleString('en-IN') : '-',
                running.toLocaleString('en-IN'),
              ])
            })
            pdfRows.push(['-', 'CLOSING BALANCE', '-', '-', running.toLocaleString('en-IN')])
            const file = buildTabularReportPdf({
              title: 'Stock Statement',
              columns: ['Date', 'Description', 'Debit', 'Credit', 'Balance'],
              rows: pdfRows,
              metadata: [`Period: ${monthStr}`],
              columnWidths: [0.18, 0.42, 0.12, 0.12, 0.16],
              filename: `stock_statement_${monthStr}.pdf`,
            })
            await shareOrDownloadPdf(file, `Stock Statement (${monthStr})`)
            pdfNote = `📄 **Stock Statement PDF generated** (${monthStr})\n\n`
          } catch (pdfErr) {
            console.warn('Stock statement PDF generation warning:', pdfErr)
          }
        }
        const stockPayload = buildStockSummaryPayload({
          skuFilter: sku || 'all',
          movementType: movementType || '',
          limitCount: Number(queryLimit) || 0,
        })
        if (didReconcile || pdfNote) {
          stockPayload.text = `${didReconcile ? '♻️ **Stock Reconciled from Ledger**\n\n' : ''}${pdfNote}${stockPayload.text || ''}`
        }

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            ...stockPayload,
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'dues_query') {
        const { clientName, includeOrdersBreakdown } = resData.data || {}
        const clientList = clients || []
        const outstandingClients = clientList
          .filter((c) => Number(c.balance || c.outstanding || 0) > 0)
          .sort((a, b) => Number(b.balance || b.outstanding || 0) - Number(a.balance || a.outstanding || 0))

        // Infer recent customer if follow-up query omitted clientName
        let effectiveClientName = clientName || ''
        if (!effectiveClientName && Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i]
            const candidate =
              m.data?.clientName ||
              m.data?.orders?.[0]?.clientName ||
              m.data?.orders?.[0]?.name ||
              ''
            if (candidate) {
              effectiveClientName = candidate
              break
            }
            if (m.type === 'dues_summary' && m.text) {
              const foundCli = clientList.find((c) => {
                const dn = String(c.displayName || '').toLowerCase().trim()
                const nm = String(c.name || '').toLowerCase().trim()
                const tLower = m.text.toLowerCase()
                return (dn && tLower.includes(dn)) || (nm && tLower.includes(nm))
              })
              if (foundCli) {
                effectiveClientName = foundCli.displayName || foundCli.name
                break
              }
            }
          }
        }

        const qLower = String(query || '').toLowerCase()
        const wantsBreakdown =
          Boolean(includeOrdersBreakdown) ||
          qLower.includes('box') ||
          qLower.includes('related to outstanding') ||
          qLower.includes('unpaid') ||
          qLower.includes('bill')

        const totalDues = outstandingClients.reduce((s, c) => s + Number(c.balance || c.outstanding || 0), 0)
        let duesText = ''
        let altDueChips = []
        if (effectiveClientName) {
          const matchedCandidates = findMatchingClients(effectiveClientName, clientList)
          const matched =
            matchedCandidates[0] ||
            findMatchingClient(effectiveClientName, clientList)?.client ||
            clientList.find((c) => (c.displayName || c.name || '').toLowerCase().includes(effectiveClientName.toLowerCase()))
          if (matchedCandidates.length > 1) {
            altDueChips = matchedCandidates.slice(1, 3).map((alt) => {
              const altName = alt.displayName || alt.name
              return { label: `💳 ${altName}`, value: `${altName} outstanding` }
            })
          }
          const bal = Number(matched?.balance || matched?.outstanding || 0)
          if (!matched) {
            duesText = `💳 No customer found matching "${effectiveClientName}".`
          } else {
            const clientLabel = matched.displayName || matched.name
            duesText = `💳 **Outstanding Balance for ${clientLabel}**: **₹${bal.toLocaleString('en-IN')}**`

            if (wantsBreakdown && bal > 0) {
              const deliveredForClient = (orders || [])
                .filter((o) => {
                  const st = String(o.status || '').toLowerCase()
                  if (st !== 'delivered') return false
                  if (o.clientId && matched.id && o.clientId === matched.id) return true
                  const oName = String(o.clientName || o.name || '').toLowerCase()
                  return oName && (oName.includes(clientLabel.toLowerCase()) || clientLabel.toLowerCase().includes(oName))
                })
                .sort((a, b) => String(b.deliveryDate || b.date || '').localeCompare(String(a.deliveryDate || a.date || '')))

              let remainingDue = bal
              let totalUnpaidBoxes = 0
              const breakdownLines = []

              for (const ord of deliveredForClient) {
                if (remainingDue <= 0) break
                const ordQty = getOrderBoxes(ord)
                const ordAmt = getOrderTotalAmount(ord)
                if (ordAmt <= 0 && ordQty <= 0) continue
                const dStr = ord.deliveryDate || ord.date || ''
                if (ordAmt <= remainingDue) {
                  remainingDue -= ordAmt
                  totalUnpaidBoxes += ordQty
                  breakdownLines.push(`• **${dStr || 'Order'}**: **${ordQty} boxes** (₹${ordAmt.toLocaleString('en-IN')} unpaid)`)
                } else {
                  const approxBoxes = ordAmt > 0 ? Math.round((remainingDue / ordAmt) * ordQty) : 0
                  totalUnpaidBoxes += approxBoxes
                  breakdownLines.push(
                    `• **${dStr || 'Order'}**: ~**${approxBoxes} of ${ordQty} boxes** (₹${remainingDue.toLocaleString('en-IN')} balance of ₹${ordAmt.toLocaleString('en-IN')})`,
                  )
                  remainingDue = 0
                }
              }

              if (breakdownLines.length > 0) {
                duesText +=
                  `\n\n📦 **Estimated Unpaid Bill Boxes (FIFO against ₹${bal.toLocaleString('en-IN')})**: **~${totalUnpaidBoxes.toLocaleString('en-IN')} boxes** across **${breakdownLines.length} recent delivered bill${breakdownLines.length > 1 ? 's' : ''}**:\n` +
                  breakdownLines.slice(0, 6).join('\n')
              }
            }
          }
        } else {
          const top5 = outstandingClients.slice(0, 5)
          const listLines = top5.map((c) => `• **${c.displayName || c.name}**: ₹${Number(c.balance || c.outstanding || 0).toLocaleString('en-IN')}`).join('\n')
          duesText = `💳 **Total Outstanding Dues**: **₹${totalDues.toLocaleString('en-IN')}** across ${outstandingClients.length} clients.\n${listLines ? `\nTop Balances:\n${listLines}` : ''}`
        }

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: duesText,
            type: 'dues_summary',
            chips: [
              ...altDueChips,
              { label: '💳 Record Payment', value: 'record payment' },
              { label: '📄 Client Statement', value: 'generate statement' },
              { label: "📦 Today's Orders", action: 'query_orders' },
            ],
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'records_view') {
        const viewData = resData.data || {}
        const clientList = clients || []
        const matched =
          (viewData.clientId && clientList.find((c) => c.id === viewData.clientId)) ||
          (viewData.clientName ? findMatchingClient(viewData.clientName, clientList)?.client : null)
        const resolvedPhone = digitsOnly(
          viewData.clientMobile || matched?.mobile || matched?.phone || '',
        ).slice(-10)
        const resolvedDue =
          viewData.currentDue !== undefined
            ? Number(viewData.currentDue)
            : matched
              ? Number(matched.balance ?? matched.outstanding ?? 0)
              : undefined

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: resData.text || '',
            type: 'records_view',
            data: {
              ...viewData,
              clientId: viewData.clientId || matched?.id || '',
              clientName: viewData.clientName || matched?.displayName || matched?.name || '',
              clientMobile: resolvedPhone,
              clientAddress: matched?.address || '',
              currentDue: resolvedDue,
              metrics: Array.isArray(viewData.metrics) ? viewData.metrics : [],
              rows: Array.isArray(viewData.rows) ? viewData.rows : [],
            },
            followUps: resData.followUps,
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'transactions_query') {
        const {
          clientName,
          limitCount = 5,
          dateRange = 'all',
          startDate,
          endDate,
          txType = 'all',
        } = resData.data || {}
        const clientList = clients || []
        const requestedLimit = Math.min(25, Math.max(1, Number(limitCount) || 5))

        const matchedCandidates = clientName ? findMatchingClients(clientName, clientList) : []
        const primaryClient = matchedCandidates[0] || null

        if (clientName && !primaryClient) {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: `📒 No customer found matching "${clientName}".`,
              type: 'transactions_list',
              data: { clientName, transactions: [], dues: 0 },
              timestamp: new Date(),
            },
          ])
          return
        }

        const effectivePreset = startDate ? 'custom' : (dateRange || 'all')
        const { startDate: rangeStart, endDate: rangeEnd, label: rangeLabel } = resolveLedgerDateRange(
          effectivePreset,
          startDate,
          endDate || startDate,
        )

        const targetLedgerClient = primaryClient || {
          id: 'all',
          name: 'All Clients',
          mobile: '',
          address: '',
          outstanding: clientList.reduce((s, c) => s + Number(c.balance || c.outstanding || 0), 0),
        }

        let ledgerTxns = []
        if (db) {
          try {
            const fetched = await fetchCustomerLedgerData({
              db,
              client: targetLedgerClient,
              startDate: rangeStart,
              endDate: rangeEnd,
            })
            ledgerTxns = fetched.inRangeTxns || []
          } catch (err) {
            console.warn('AI transactions_query ledger fetch failed:', err)
          }
        }

        const normalizedTxType = String(txType || 'all').toLowerCase()
        const filteredTxns = ledgerTxns.filter((tx) => {
          if (normalizedTxType === 'all') return true
          if (normalizedTxType === 'payment') return tx.type === 'payment'
          if (normalizedTxType === 'invoice') return tx.type === 'invoice'
          if (normalizedTxType === 'reversal') return tx.type === 'reversal' || tx.type === 'adjustment'
          return true
        })

        filteredTxns.sort((a, b) => {
          const ta = (getTxDate(a) || new Date(0)).getTime()
          const tb = (getTxDate(b) || new Date(0)).getTime()
          return tb - ta
        })

        const slicedTxns = filteredTxns.slice(0, requestedLimit).map((tx) => {
          const d = getTxDate(tx)
          const delta = getLedgerTxDelta(tx)
          const absAmt = Math.abs(delta || Number(tx.amount || 0))
          const fallbackClient = clientList.find((c) => c.id === tx.clientId)
          return {
            id: tx.id,
            type: tx.type || 'payment',
            delta,
            amount: absAmt,
            method: tx.method || tx.mode || 'SYSTEM',
            dateStr: d
              ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
              : (tx.date || '-'),
            narration: tx.narration || tx.note || (tx.orderId ? `Order #${tx.orderId}` : 'Payment'),
            clientName: tx.clientName || fallbackClient?.displayName || fallbackClient?.name || '',
          }
        })

        const resolvedName = primaryClient?.displayName || primaryClient?.name || 'All Clients'
        const resolvedPhone = digitsOnly(primaryClient?.mobile || primaryClient?.phone || '').slice(-10)
        const currentDue = Number(primaryClient?.balance ?? primaryClient?.outstanding ?? 0)
        const altFollowUps = matchedCandidates.slice(1, 3).map((alt) => `Last ${requestedLimit} txns ${alt.displayName || alt.name}`)

        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: slicedTxns.length > 0
              ? ''
              : `📒 **${resolvedName}** — **0 transactions found** (${rangeLabel}).`,
            type: 'transactions_list',
            data: {
              clientId: primaryClient?.id || 'all',
              clientName: resolvedName,
              clientMobile: resolvedPhone,
              clientAddress: primaryClient?.address || '',
              dues: currentDue,
              dateRange: rangeLabel,
              limitCount: requestedLimit,
              totalMatched: filteredTxns.length,
              transactions: slicedTxns,
            },
            followUps: altFollowUps.length > 0 ? altFollowUps : resData.followUps,
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'tasks_query') {
        const { staffName } = resData.data || {}
        const activeJobs = (jobs || []).filter((j) => j.stage !== 'complete' && j.status !== 'completed')
        const filtered = staffName && staffName !== 'all'
          ? activeJobs.filter((j) => (j.assignedTo || '').toLowerCase().includes(staffName.toLowerCase()))
          : activeJobs

        const firstActiveStaff = getAvailableStaffDirectory().find((s) => s.active !== false)
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: filtered.length > 0
              ? `📋 Found **${filtered.length} active task${filtered.length > 1 ? 's' : ''}**:`
              : '📋 No pending staff tasks in the system right now.',
            type: 'staff_tasks_list',
            data: { tasks: filtered },
            chips: [
              {
                label: '📋 Assign Errand',
                value: firstActiveStaff ? `assign task to ${firstActiveStaff.name || firstActiveStaff.id}` : 'assign staff task',
              },
              { label: "📦 Today's Orders", action: 'query_orders' },
            ],
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'inspect_prior_image') {
        const { imageRefId, targetIntent, instructions } = resData.data || {}
        const normalizedRefId = String(imageRefId || '').trim().toLowerCase()
        const wantsSpecificOldOrdinal = /\b(?:first|1st|earlier|second|2nd|third|3rd|previous\s+one)\b/i.test(query || '')
        const uploadedList = uploadedImagesRef.current || []
        const priorImg =
          uploadedList.find((img) => String(img.imageRefId || '').trim().toLowerCase() === normalizedRefId) ||
          (uploadedList.length === 1
            ? uploadedList[0]
            : uploadedList.length > 1 && !wantsSpecificOldOrdinal
              ? uploadedList[uploadedList.length - 1]
              : null)
        if (!priorImg || hasReinspectedPrior) {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text:
                uploadedList.length > 1
                  ? 'Please specify which uploaded photo you want me to use (or share the image again).'
                  : 'I could not find a user-uploaded photo in this chat yet—please upload/attach the image first.',
              timestamp: new Date(),
            },
          ])
          return
        }
        const isOrderTarget = targetIntent === 'create_order' || targetIntent === 'retail_sales'
        const mappedMode =
          isOrderTarget
            ? 'retail_sales'
            : targetIntent && targetIntent !== 'general'
              ? targetIntent
              : 'auto'
        const reinspectResp = await askAnjaniAi({
          ...aiRequestPayload,
          text: `${query}${instructions ? `. ${instructions}` : ''}`,
          imageBase64: priorImg.base64,
          mimeType: priorImg.mimeType,
          mode: mappedMode,
          ...(isOrderTarget ? { forceIntent: 'order' } : {}),
          recentUploadedImages: [],
        })
        const reinspectData = reinspectResp?.data || {}
        const reinspectFollowUps = extractCleanFollowUps(reinspectData)
        await runResponseDispatch(reinspectData, makeFollowUpsSetter(reinspectFollowUps), reinspectFollowUps, true)
      } else if (resData.type === 'submit_ai_feedback') {
        const fbData = resData.data || {}
        const actionType = String(fbData.actionType || 'open_form').toLowerCase()
        const feedbackMsg = String(fbData.message || '').trim()
        const feedbackCategory = String(fbData.category || 'general')
        const feedbackRating = Number(fbData.rating) > 0 ? Number(fbData.rating) : 3

        if (actionType === 'check_feedback') {
          await handleTriggerFeedbackCheck()
          return
        }

        if (actionType === 'log_feedback' && feedbackMsg && typeof addAiFeedback === 'function') {
          const recentChat = (messages || []).slice(-6).map((m) => ({
            sender: m.sender,
            text: String(m.text || '').slice(0, 500),
            type: m.type || null,
            timestamp: m.timestamp instanceof Date ? m.timestamp.toISOString() : m.timestamp || null,
          }))
          await addAiFeedback({
            type: feedbackCategory,
            rating: feedbackRating,
            message: feedbackMsg,
            recentChat,
            sessionRef: 'conversation://2fe98da8-c236-4285-8f51-3bc6624c743b',
            url: typeof window !== 'undefined' ? window.location.href : '',
            status: 'pending_review',
            submittedAt: new Date().toISOString(),
          })
          toast.success('AI feedback logged to queue!', { icon: '📝' })
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text:
                resData.text ||
                `📝 **AI Feedback Recorded**\n\n"${feedbackMsg}"\n\nSaved to Firebase for review and improvement.`,
              type: 'feedback_status',
              chips: [
                { label: 'Submit Feedback', action: 'open_feedback_modal' },
                { label: 'Check Queue', action: 'manual_feedback_check' },
              ],
              modelUsed: resData.modelUsed,
              timestamp: new Date(),
            },
          ])
          return
        }

        if (feedbackMsg) {
          setFeedbackText(feedbackMsg)
        }
        setShowFeedbackModal(true)
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text:
              resData.text ||
              '📝 **Submit AI Feedback**\n\nI have opened the feedback form for you — share your comment or screenshot so we can review and improve this response.',
            type: 'feedback_status',
            chips: [
              { label: 'Submit Feedback', action: 'open_feedback_modal' },
              { label: 'Check Queue', action: 'manual_feedback_check' },
            ],
            modelUsed: resData.modelUsed,
            timestamp: new Date(),
          },
        ])
      } else if (resData.type === 'update_draft') {
        const draftReq = resData.data || {}
        const reqType = String(draftReq.draftType || 'any')
        const targetIdx = typeof draftReq.targetIndex === 'number' ? draftReq.targetIndex : -1
        const updates = draftReq.updates && typeof draftReq.updates === 'object' ? draftReq.updates : {}
        const cleanUpdates = Object.fromEntries(
          Object.entries(updates).filter(([, v]) => v !== undefined && v !== null && v !== '')
        )

        let targetDraftMsg = null
        if (Array.isArray(messages)) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i]
            if (!isUnconfirmedDraftMsg(m)) continue
            if (reqType !== 'any' && m.type !== reqType) continue
            targetDraftMsg = m
            break
          }
        }

        if (!targetDraftMsg) {
          setMessages((prev) => [
            ...prev,
            {
              id: 'asst-' + Date.now(),
              sender: 'assistant',
              text: '⚠️ No active unconfirmed draft card was found to update. If you already saved it, please ask to edit the saved order or client.',
              modelUsed: resData.modelUsed,
              timestamp: new Date(),
            },
          ])
        } else {
          const nextNameRaw = cleanUpdates.clientName || cleanUpdates.name
          const nextName = nextNameRaw ? ensureEnglishText(String(nextNameRaw).trim()) : ''
          const wantsConfirm =
            String(cleanUpdates.status || '').toLowerCase() === 'confirmed' ||
            cleanUpdates.confirm === true
          let updatedRetailBatch = null
          if (targetDraftMsg.type === 'retail_sales' && Array.isArray(targetDraftMsg.data?.sales)) {
            const updatedSales = targetDraftMsg.data.sales.map((s, idx) => {
              if (targetIdx >= 0 && idx !== targetIdx) return s
              const nextSale = { ...s }
              if (nextName) {
                nextSale.clientName = nextName
                const matched = findMatchingClient(nextName, clients)
                if (matched?.id) {
                  nextSale.clientId = matched.id
                  nextSale.isMatched = true
                } else {
                  nextSale.clientId = null
                  nextSale.isMatched = false
                }
              }
              if (cleanUpdates.mobile) nextSale.mobile = String(cleanUpdates.mobile)
              if (cleanUpdates.address || cleanUpdates.location) {
                const nextAddr = ensureEnglishText(String(cleanUpdates.address || cleanUpdates.location))
                nextSale.address = nextAddr
                nextSale.location = nextAddr
              }
              if (cleanUpdates.deliveryContactPerson) {
                nextSale.deliveryContactPerson = ensureEnglishText(String(cleanUpdates.deliveryContactPerson))
              }
              if (cleanUpdates.paymentMode) nextSale.paymentMode = String(cleanUpdates.paymentMode).toLowerCase()
              if (cleanUpdates.deliveryDate) {
                nextSale.deliveryDate = String(cleanUpdates.deliveryDate)
                nextSale.date = String(cleanUpdates.deliveryDate)
              }
              if (cleanUpdates.deliveryTime) {
                const normSaleTime = normalizeDeliveryTime(String(cleanUpdates.deliveryTime))
                nextSale.deliveryTime = normSaleTime
                nextSale.time = normSaleTime
              }
              if (cleanUpdates.notes) nextSale.notes = ensureEnglishText(String(cleanUpdates.notes))
              if (cleanUpdates.mapLink) nextSale.mapLink = String(cleanUpdates.mapLink)
              if (cleanUpdates.qty !== undefined || cleanUpdates.rate !== undefined || cleanUpdates.sku) {
                const baseItems = Array.isArray(s.items) && s.items.length > 0 ? [...s.items] : [{ sku: 'Anjani 200ml', qty: s.totalQty || 1, rate: 130, unit: 'Box' }]
                const first = { ...baseItems[0] }
                if (cleanUpdates.sku) first.sku = (findMatchingSku(cleanUpdates.sku).sku || getSkuMeta(cleanUpdates.sku)).label
                if (cleanUpdates.qty !== undefined) first.qty = Number(cleanUpdates.qty) || first.qty
                if (cleanUpdates.rate !== undefined) {
                  first.rate = Number(cleanUpdates.rate) || first.rate
                  first.isExplicitRate = true
                }
                baseItems[0] = first
                nextSale.items = baseItems
                nextSale.totalQty = baseItems.reduce((sum, it) => sum + Number(it.qty || 0), 0)
                nextSale.totalAmount = baseItems.reduce((sum, it) => sum + (Number(it.qty || 0) * Number(it.rate || 0)), 0)
              }
              return nextSale
            })
            updatedRetailBatch = { ...targetDraftMsg.data, sales: updatedSales }
          }
          let updatedOrderDraftMsg = null
          let nextOrderFlowStateForDraft = null
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== targetDraftMsg.id || !m.data) return m
              if (m.type === 'retail_sales' && updatedRetailBatch) {
                return { ...m, data: updatedRetailBatch }
              }
              if (m.type === 'accounts_cash' && Array.isArray(m.data.entries)) {
                const updatedEntries = m.data.entries.map((e, idx) => {
                  if (targetIdx >= 0 && idx !== targetIdx) return e
                  return {
                    ...e,
                    ...(nextName ? { clientName: nextName } : {}),
                    ...(cleanUpdates.amount !== undefined ? { amount: Number(cleanUpdates.amount) || e.amount } : {}),
                    ...(cleanUpdates.category ? { category: String(cleanUpdates.category) } : {}),
                    ...(cleanUpdates.accountId ? { accountId: String(cleanUpdates.accountId) } : {}),
                    ...(cleanUpdates.notes ? { notes: ensureEnglishText(String(cleanUpdates.notes)) } : {}),
                  }
                })
                return { ...m, data: { ...m.data, entries: updatedEntries } }
              }
              const nextData = { ...m.data }
              if (m.type === 'staff_advance') {
                const staffHint = cleanUpdates.staffName || nextName
                if (staffHint) {
                  const matchedSt = resolveStaffMemberFromText(String(staffHint))
                  nextData.staffName = matchedSt?.name || ensureEnglishText(String(staffHint))
                  if (matchedSt?.id) nextData.employeeId = matchedSt.id
                }
                if (cleanUpdates.payeeName) nextData.payeeName = ensureEnglishText(String(cleanUpdates.payeeName))
                if (cleanUpdates.sourceAccountId || cleanUpdates.accountId) {
                  nextData.sourceAccountId = String(cleanUpdates.sourceAccountId || cleanUpdates.accountId)
                }
                if (cleanUpdates.date) nextData.date = String(cleanUpdates.date)
                if (cleanUpdates.utr) nextData.utr = String(cleanUpdates.utr)
                if (cleanUpdates.amount !== undefined) nextData.amount = Number(cleanUpdates.amount) || nextData.amount
                if (cleanUpdates.notes) nextData.note = ensureEnglishText(String(cleanUpdates.notes))
                if (cleanUpdates.mobile) nextData.mobile = String(cleanUpdates.mobile)
                return { ...m, data: nextData }
              }
              let matchedDraftClient = null
              if (nextName) {
                if (m.type === 'create_client') nextData.name = nextName
                else if (m.type === 'receive_payment') {
                  nextData.payerName = nextName
                  const matched = findMatchingClient(nextName, clients)
                  if (matched?.id) {
                    nextData.clientId = matched.id
                    nextData.clientName = matched.name
                  }
                } else {
                  nextData.clientName = nextName
                  matchedDraftClient = findMatchingClient(nextName, clients)?.client || null
                  if (matchedDraftClient?.id) {
                    nextData.clientId = matchedDraftClient.id
                    nextData.clientName = matchedDraftClient.displayName || matchedDraftClient.name
                    if (!cleanUpdates.mobile && matchedDraftClient.mobile) nextData.mobile = matchedDraftClient.mobile
                  }
                }
              } else if (m.type === 'order_draft') {
                matchedDraftClient = (nextData.clientId && (clients || []).find((c) => c.id === nextData.clientId)) ||
                  (nextData.clientName ? findMatchingClient(nextData.clientName, clients)?.client : null)
              }
              if (cleanUpdates.mobile) nextData.mobile = String(cleanUpdates.mobile)
              if (cleanUpdates.address || cleanUpdates.location) {
                const nextAddr = ensureEnglishText(String(cleanUpdates.address || cleanUpdates.location))
                nextData.address = nextAddr
                if (m.type === 'order_draft' || m.type === 'create_client') nextData.location = nextAddr
              }
              if (cleanUpdates.deliveryContactPerson) {
                nextData.deliveryContactPerson = ensureEnglishText(String(cleanUpdates.deliveryContactPerson))
              }
              if (cleanUpdates.paymentMode) nextData.paymentMode = String(cleanUpdates.paymentMode).toLowerCase()
              if (cleanUpdates.date && m.type === 'receive_payment') nextData.date = String(cleanUpdates.date)
              if (cleanUpdates.utr && m.type === 'receive_payment') nextData.utr = String(cleanUpdates.utr)
              if (cleanUpdates.accountId && m.type === 'receive_payment') nextData.accountId = String(cleanUpdates.accountId)
              if (cleanUpdates.deliveryDate) {
                nextData.deliveryDate = String(cleanUpdates.deliveryDate)
                nextData.date = String(cleanUpdates.deliveryDate)
              }
              if (cleanUpdates.deliveryTime) {
                const normOrderTime = normalizeDeliveryTime(String(cleanUpdates.deliveryTime))
                nextData.deliveryTime = normOrderTime
                nextData.time = normOrderTime
              }
              if (m.type === 'order_draft' && (cleanUpdates.qty !== undefined || cleanUpdates.rate !== undefined || cleanUpdates.sku || matchedDraftClient)) {
                const baseItems = Array.isArray(nextData.items) && nextData.items.length > 0
                  ? [...nextData.items]
                  : [{ sku: nextData.sku || 'Anjani 200ml', qty: Number(nextData.qty) || 1, rate: Number(nextData.rate) || 130 }]
                const first = { ...baseItems[0] }
                if (cleanUpdates.sku) first.sku = (findMatchingSku(cleanUpdates.sku).sku || getSkuMeta(cleanUpdates.sku)).label
                if (cleanUpdates.qty !== undefined) first.qty = Number(cleanUpdates.qty) || first.qty
                if (cleanUpdates.rate !== undefined) {
                  first.rate = Number(cleanUpdates.rate) || first.rate
                  first.isExplicitRate = true
                } else if ((cleanUpdates.sku || nextName) && first.isExplicitRate !== true && matchedDraftClient) {
                  const masterSkuRate = Number(matchedDraftClient.skuRates?.[first.sku] ?? matchedDraftClient.rate ?? 0)
                  if (masterSkuRate > 0) first.rate = masterSkuRate
                }
                first.amount = (Number(first.qty) || 0) * (Number(first.rate) || 0)
                baseItems[0] = first
                nextData.items = baseItems
                nextData.sku = first.sku
                nextData.qty = baseItems.reduce((sum, it) => sum + Number(it.qty || 0), 0)
                nextData.totalQty = nextData.qty
                nextData.rate = Number(first.rate) || nextData.rate
                nextData.totalAmount = baseItems.reduce((sum, it) => sum + (Number(it.qty || 0) * Number(it.rate || 0)), 0)
              } else {
                if (cleanUpdates.qty !== undefined) nextData.qty = Number(cleanUpdates.qty) || nextData.qty
                if (cleanUpdates.rate !== undefined) nextData.rate = Number(cleanUpdates.rate) || nextData.rate
              }
              if (cleanUpdates.amount !== undefined) nextData.amount = Number(cleanUpdates.amount) || nextData.amount
              if (cleanUpdates.notes) nextData.notes = ensureEnglishText(String(cleanUpdates.notes))
              if (cleanUpdates.mapLink) nextData.mapLink = String(cleanUpdates.mapLink)
              if (m.type === 'order_draft') {
                const syncedFlowState = {
                  ...(m.flowState || { flow: 'order', step: 'confirm', isConfirmation: true }),
                  data: {
                    ...(m.flowState?.data || {}),
                    clientId: nextData.clientId,
                    clientName: nextData.clientName,
                    sku: nextData.sku,
                    qty: nextData.totalQty || nextData.qty,
                    rate: nextData.rate,
                    date: nextData.deliveryDate || nextData.date,
                    deliveryDate: nextData.deliveryDate || nextData.date,
                    time: nextData.time || nextData.deliveryTime || '11 AM',
                    deliveryTime: nextData.deliveryTime || nextData.time || '11 AM',
                    address: nextData.address || nextData.location || 'Vadodara',
                    location: nextData.location || nextData.address || 'Vadodara',
                    deliveryContactPerson: nextData.deliveryContactPerson || '',
                    mapLink: nextData.mapLink || '',
                    mobile: nextData.mobile || '',
                    items: nextData.items,
                  },
                }
                nextOrderFlowStateForDraft = syncedFlowState
                updatedOrderDraftMsg = { ...m, data: nextData, flowState: syncedFlowState }
                return updatedOrderDraftMsg
              }
              return { ...m, data: nextData }
            })
          )
          if (nextOrderFlowStateForDraft) {
            setActiveChatbotFlow((prev) =>
              prev?.flow === 'order' ? { ...prev, data: nextOrderFlowStateForDraft.data } : prev
            )
          }
          if (wantsConfirm && updatedRetailBatch) {
            const confirmedOk = await handleConfirmRetailSales(targetDraftMsg.id, updatedRetailBatch)
            if (confirmedOk) {
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: resData.text || `✅ **Order Confirmed!** Created confirmed order(s) in the **Orders** tab.`,
                  chips: [{ label: 'View Orders', action: 'view_orders' }],
                  modelUsed: resData.modelUsed,
                  timestamp: new Date(),
                },
              ])
            }
          } else if (wantsConfirm && updatedOrderDraftMsg) {
            const confirmedOk = await confirmOrderDraftMsg(updatedOrderDraftMsg)
            if (confirmedOk) {
              setMessages((prev) => [
                ...prev,
                {
                  id: 'asst-' + Date.now(),
                  sender: 'assistant',
                  text: resData.text || `✅ **Order Confirmed!** Created confirmed order in the **Orders** tab.`,
                  chips: [{ label: 'View Orders', action: 'view_orders' }],
                  modelUsed: resData.modelUsed,
                  timestamp: new Date(),
                },
              ])
            }
          } else {
            const changedSummary = Object.entries(cleanUpdates)
              .map(([k, v]) => `**${k}** → **${v}**`)
              .join(', ')
            setMessages((prev) => [
              ...prev,
              {
                id: 'asst-' + Date.now(),
                sender: 'assistant',
                text: resData.text || `✅ **Draft Updated**\n\nUpdated ${changedSummary || 'details'} on your draft card above. Tap **Confirm** when ready.`,
                type: 'draft_updated',
                data: { draftMsgId: targetDraftMsg.id },
                modelUsed: resData.modelUsed,
                timestamp: new Date(),
              },
            ])
          }
        }
      } else if (resData.type === 'chat_reply') {
        const isPureGreeting = !query || /^(?:hi|hello|hey|namaste|kem cho|su che|good (?:morning|afternoon|evening))[\s!?.]*$/i.test(String(query).trim())
        const fallbackChatText = isPureGreeting
          ? 'Hello! I am Anjani AI, your operations assistant. How can I assist you today?'
          : 'Could you clarify the exact customer, staff member, amount, or action you would like me to perform?'
        const parsedInline = parseInlineNextFollowUps(resData.text || '')
        const cleanReplyText = parsedInline.cleanText || resData.text || fallbackChatText
        const inlineFollowUps = turnFollowUps.length > 0 ? turnFollowUps : parsedInline.extracted
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text: cleanReplyText,
            ...(inlineFollowUps.length > 0 ? { followUps: inlineFollowUps } : {}),
            modelUsed: resData.modelUsed,
            timestamp: new Date(),
          },
        ])
      } else {
        const reason = resData.data?.reason ? String(resData.data.reason).trim() : ''
        const problemStatement =
          [
            resData.data?.problemStatement || (query ? `User Query: ${query}` : 'Unsupported AI request'),
            reason ? `Reason: ${reason}` : '',
          ]
            .filter(Boolean)
            .join('\n')
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(problemStatement).catch(() => {})
        }
        setFeedbackType('general')
        setFeedbackText(problemStatement)
        setFeedbackSnippet(resData.text || reason || query || '')
        setShowFeedbackModal(true)
        setMessages((prev) => [
          ...prev,
          {
            id: 'asst-' + Date.now(),
            sender: 'assistant',
            text:
              resData.text ||
              `⚠️ **Beyond Current Capabilities**\n\n${reason ? `**Reason:** ${reason}\n\n` : ''}This is beyond my current capabilities. I have copied the problem statement to your clipboard and opened the feedback form so you can submit it.`,
            type: 'feedback_status',
            chips: [
              { label: 'Submit Feedback', action: 'open_feedback_modal' },
              { label: 'Check Queue', action: 'manual_feedback_check' },
            ],
            modelUsed: resData.modelUsed,
            timestamp: new Date(),
          },
        ])
      }
      }
      await runResponseDispatch(initialResData, makeFollowUpsSetter(initialFollowUps), initialFollowUps, false)
    } catch (err) {
      console.error('AI error:', err)
      const cleanErrMsg = err.message || 'Please check your connection and try again.'
      setMessages((prev) => [
        ...prev,
        {
          id: 'asst-' + Date.now(),
          sender: 'assistant',
          text: `⚠️ **AI request failed**: ${cleanErrMsg}`,
          isError: true,
          timestamp: new Date(),
        },
      ])
    } finally {
      setLoading(false)
    }
  }

  // Adjust quantity in a bill card
  const handleUpdateBillQty = (msgId, skuLabel, delta) => {
    setMessages((prev) =>
      prev.map((msg) => {
        if (msg.id !== msgId || msg.type !== 'vendor_bill') return msg
        const updatedItems = msg.data.items.map((it) => {
          if (it.sku === skuLabel) {
            const nextQty = Math.max(0, it.qty + delta)
            return { ...it, qty: nextQty }
          }
          return it
        })
        return { ...msg, data: { ...msg.data, items: updatedItems } }
      })
    )
  }

  // Confirm stock inward from bill card
  const handleConfirmBillInward = async (msgId, billData) => {
    const validItems = (billData.items || []).filter((it) => Number(it.qty) > 0)
    if (validItems.length === 0) {
      toast.error('No items with quantity > 0 to inward.')
      return
    }

    await runIdempotentAction(
      `bill:${msgId}`,
      async () => {
        try {
          const defaultNote = `Vendor Bill ${billData.billNumber !== 'N/A' ? billData.billNumber : ''} (${billData.vendorName})`.trim()
          const entries = validItems.map((it) => ({
            sku: it.sku,
            qty: Number(it.qty),
            rate: Number(it.rate) || 0,
            narration: `${defaultNote} - ${it.sku}`,
          }))

          await addStockBatch(entries, defaultNote)
          setInwardedBills((prev) => ({ ...prev, [msgId]: true }))
          toast.success(
            `Added ${entries.reduce((s, e) => s + e.qty, 0)} units across ${entries.length} SKUs to stock!`
          )
          return true
        } catch (e) {
          toast.error('Failed to add stock: ' + e.message)
          return false
        }
      },
      { alreadyDone: Boolean(inwardedBills[msgId]) },
    )
  }

  // Record a vendor bill purchase total as an expense entry
  const handleLogVendorBillExpense = async (msgId, billData) => {
    const amount = Number(billData?.totalAmount) || 0
    if (amount <= 0 || typeof addExpense !== 'function') {
      toast.error('No bill amount available to record expense.')
      return
    }
    await runIdempotentAction(
      `bill_exp:${msgId}`,
      async () => {
        try {
          const billLabel = billData.billNumber && billData.billNumber !== 'N/A' ? ` #${billData.billNumber}` : ''
          await addExpense({
            amount,
            category: 'Stock Purchase',
            accountId: 'counter',
            paymentMode: 'cash',
            date: billData.billDate || getIstTodayStr(),
            note: `Vendor Bill${billLabel} - ${billData.vendorName || 'Supplier'}`.trim(),
          })
          setLoggedBillExpenses((prev) => ({ ...prev, [msgId]: true }))
          toast.success(`Logged ₹${amount.toLocaleString('en-IN')} Stock Purchase expense!`, { icon: '💸' })
          return true
        } catch (e) {
          toast.error('Failed to log bill expense: ' + e.message)
          return false
        }
      },
      { alreadyDone: Boolean(loggedBillExpenses[msgId]) },
    )
  }

  // Mark order delivered directly from chat card
  const handleDeliverOrder = async (order) => {
    try {
      await updateOrder(order.id, { status: 'Delivered' })
      toast.success(`Order #${order.orderId || order.id} marked Delivered!`)
    } catch (e) {
      toast.error('Failed to update order: ' + e.message)
    }
  }

  // Adjust quantity for a sale item in a retail sales batch by item index
  const handleUpdateRetailSaleQty = (msgId, saleIdx, itemIdx, delta) => {
    setMessages((prev) =>
      prev.map((msg) => {
        if (msg.id !== msgId || msg.type !== 'retail_sales') return msg
        const updatedSales = msg.data.sales.map((sale, sIdx) => {
          if (sIdx !== saleIdx) return sale
          const updatedItems = sale.items.map((it, iIdx) => {
            if (iIdx === itemIdx) {
              const nextQty = Math.max(0, (Number(it.qty) || 0) + delta)
              return { ...it, qty: nextQty, amount: nextQty * (it.rate || 0) }
            }
            return it
          })
          const nextTotal = updatedItems.reduce((s, it) => s + it.qty * (it.rate || 0), 0)
          return { ...sale, items: updatedItems, totalAmount: nextTotal }
        })
        return { ...msg, data: { ...msg.data, sales: updatedSales } }
      })
    )
  }

  // Adjust unit rate for a sale item in a retail sales batch by item index
  const handleUpdateRetailSaleRate = (msgId, saleIdx, itemIdx, newRate) => {
    const rateVal = Math.max(0, Number(newRate) || 0)
    setMessages((prev) =>
      prev.map((msg) => {
        if (msg.id !== msgId || msg.type !== 'retail_sales') return msg
        const updatedSales = msg.data.sales.map((sale, sIdx) => {
          if (saleIdx !== null && sIdx !== saleIdx) return sale
          const updatedItems = sale.items.map((it, iIdx) => {
            if (itemIdx !== null && iIdx !== itemIdx) return it
            const nextAmount = (Number(it.qty) || 0) * rateVal
            return { ...it, rate: rateVal, amount: nextAmount }
          })
          const nextTotal = updatedItems.reduce((s, it) => s + (Number(it.qty) || 0) * (it.rate || 0), 0)
          return { ...sale, items: updatedItems, totalAmount: nextTotal }
        })
        return { ...msg, data: { ...msg.data, sales: updatedSales } }
      })
    )
  }

  // Toggle payment mode (cash, online, credit) for a sale
  const handleTogglePaymentMode = (msgId, saleIdx, mode) => {
    setMessages((prev) =>
      prev.map((msg) => {
        if (msg.id !== msgId || msg.type !== 'retail_sales') return msg
        const updatedSales = msg.data.sales.map((sale, sIdx) => {
          if (sIdx !== saleIdx) return sale
          return { ...sale, paymentMode: mode }
        })
        return { ...msg, data: { ...msg.data, sales: updatedSales } }
      })
    )
  }

  // Remove a sale entry from a retail sales batch
  const handleDeleteRetailSale = (msgId, saleIdx) => {
    setMessages((prev) =>
      prev.map((msg) => {
        if (msg.id !== msgId || msg.type !== 'retail_sales') return msg
        const updatedSales = msg.data.sales.filter((_, sIdx) => sIdx !== saleIdx)
        return { ...msg, data: { ...msg.data, sales: updatedSales } }
      })
    )
  }

  // Confirm and create all delivered sales from a retail sales batch
  const handleConfirmRetailSales = async (msgId, salesBatch) => {
    const validSales = (salesBatch.sales || []).filter(
      (s) => (s.items || []).some((it) => Number(it.qty) > 0)
    )
    if (validSales.length === 0) {
      toast.error('No sales with quantity > 0 to create.')
      return
    }

    return await runIdempotentAction(
      `sales:${msgId}`,
      async () => {
        try {
          setLoading(true)
          const res = await createBatchSales(validSales)
          setProcessedSalesBatches((prev) => ({ ...prev, [msgId]: true }))
          toast.success(
            `Created ${res.createdOrdersCount} confirmed orders (editable in Orders tab)!`
          )
          return true
        } catch (e) {
          console.error('Failed to create batch sales:', e)
          toast.error('Failed to create sales: ' + e.message)
          return false
        } finally {
          setLoading(false)
        }
      },
      { alreadyDone: Boolean(processedSalesBatches[msgId]) },
    )
  }

  // Confirm and log staff cash & accounts entries batch
  const handleConfirmAccountEntries = async (msgId, accountsData) => {
    const entries = (accountsData.entries || []).filter((e) => Number(e.amount) > 0)
    if (entries.length === 0) {
      toast.error('No valid account entries to record.')
      return
    }

    await runIdempotentAction(
      `accounts:${msgId}`,
      async () => {
        try {
          setLoading(true)
          const res = await createBatchAccountEntries(entries)
          setProcessedSalesBatches((prev) => ({ ...prev, [msgId]: true }))
          toast.success(`Recorded ${res.successCount} account & cash entries!`)
          return true
        } catch (e) {
          console.error('Failed to log accounts entries:', e)
          toast.error('Failed to record entries: ' + e.message)
          return false
        } finally {
          setLoading(false)
        }
      },
      { alreadyDone: Boolean(processedSalesBatches[msgId]) },
    )
  }

  // Update a specific account entry field in batch
  const handleUpdateAccountEntry = (msgId, entryIdx, patch) => {
    setMessages((prev) =>
      prev.map((msg) => {
        if (msg.id !== msgId || msg.type !== 'accounts_cash') return msg
        const updatedEntries = msg.data.entries.map((entry, idx) =>
          idx === entryIdx ? { ...entry, ...patch } : entry
        )
        return { ...msg, data: { ...msg.data, entries: updatedEntries } }
      })
    )
  }

  // Delete a specific account entry from batch
  const handleDeleteAccountEntry = (msgId, entryIdx) => {
    setMessages((prev) =>
      prev.map((msg) => {
        if (msg.id !== msgId || msg.type !== 'accounts_cash') return msg
        const updatedEntries = msg.data.entries.filter((_, eIdx) => eIdx !== entryIdx)
        return { ...msg, data: { ...msg.data, entries: updatedEntries } }
      })
    )
  }

  // 1-Tap Role Switch: Convert misclassified Payment Receipt into an Expense Card (+ optional continuous-learning rule)
  const handleConvertPaymentToExpenseCard = async (targetMsg, { rememberRule = false } = {}) => {
    if (!targetMsg || targetMsg.type !== 'receive_payment' || !targetMsg.data) return
    const d = targetMsg.data
    const payee = String(d.payerName || d.payeeName || d.clientName || '').trim()
    const amount = Number(d.amount) || 0
    const accountId =
      d.method === 'cash'
        ? d.accountId && d.accountId !== 'bank'
          ? d.accountId
          : 'counter'
        : 'bank'
    const liveCategories = Array.isArray(expenseCategories) ? expenseCategories : []
    const searchNorm = `${payee} ${d.notes || ''}`.toLowerCase()
    const matchedCategory =
      liveCategories.find((cat) => {
        const words = String(cat || '')
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 4)
        return words.some((w) => searchNorm.includes(w))
      }) || 'Miscellaneous'

    const expenseNotes = payee
      ? (d.notes && String(d.notes).toLowerCase().includes(payee.toLowerCase())
          ? d.notes
          : `Paid to ${payee}${d.notes ? ` (${d.notes})` : ''}`)
      : d.notes || ''
    const batchId = `acct-${Date.now()}`

    setMessages((prev) =>
      prev.map((m) =>
        m.id === targetMsg.id
          ? {
              ...m,
              type: 'accounts_cash',
              batchId,
              data: {
                batchId,
                entries: [
                  {
                    type: 'expense',
                    accountId,
                    category: matchedCategory,
                    amount,
                    utr: d.utr || '',
                    date: d.date || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()),
                    notes: expenseNotes,
                  },
                ],
                modelUsed: d.modelUsed || targetMsg.modelUsed,
              },
            }
          : m,
      ),
    )

    if (rememberRule && payee && typeof addAiMemory === 'function') {
      try {
        await addAiMemory({
          rule: `Always mark "${payee}" payments as ${matchedCategory} expense (not customer receipt)`,
          category: 'error_correction',
          source: 'ui_correction',
          metadata: { payeeName: payee, expenseCategory: matchedCategory },
          structured: {
            type: 'expense_payee_rule',
            actionType: 'expense',
            payeeName: payee,
            expenseCategory: matchedCategory,
          },
        })
        toast.success(`Switched to Expense Card & learned rule for ${payee}`)
      } catch (err) {
        console.warn('Failed to persist payee expense rule:', err)
        toast.success('Switched to Expense Card')
      }
    } else {
      toast.success('Switched to Expense Card')
    }
  }

  // Quick WhatsApp share for order
  const handleShareOrderWhatsApp = (order) => {
    const phone = order.mobile || order.phone || ''
    const clean = phone.replace(/\D/g, '')
    const targetPhone = clean.length === 10 ? '91' + clean : clean
    const contactSuffix = order.deliveryContactPerson ? `, Contact: ${order.deliveryContactPerson}` : ''
    const msg = `Anjani Water Delivery Update for Order #${order.orderId || order.id}: Scheduled for ${order.time || 'today'}${contactSuffix}. Address: ${order.address || order.location || ''}`
    window.open(`https://wa.me/${targetPhone}?text=${encodeURIComponent(msg)}`, '_blank')
  }

  if (!isOpen) return null

  return (
    <div
      className={
        isPage
          ? 'w-full h-full flex flex-col bg-white overflow-hidden relative'
          : 'fixed inset-0 z-[1200] flex justify-end bg-black/50 backdrop-blur-xs transition-opacity animate-in fade-in'
      }
    >
      <div
        role="presentation"
        className={
          isPage
            ? 'w-full h-full flex flex-col bg-white overflow-hidden'
            : 'w-full max-w-lg bg-white h-full shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-right'
        }
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-[#131921] text-white px-3 py-2 flex items-center justify-between border-b border-gray-800 shrink-0">
          <div className="flex items-center gap-1.5">
            {!isPage && (
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                aria-label="Back to parent page"
                title="Back"
              >
                <ArrowLeft className="w-5 h-5 text-gray-300 hover:text-white" />
              </button>
            )}
            <div className="w-6 h-6 rounded-md bg-[#ff9900]/20 flex items-center justify-center text-[#ff9900]">
              <Sparkles className="w-3.5 h-3.5" />
            </div>
            <h2 className="font-bold text-sm text-white">Anjani</h2>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setShowFeedbackModal((prev) => {
                  if (prev) handleClearFeedbackImage()
                  return !prev
                })
              }}
              className={`px-2 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                showFeedbackModal
                  ? 'bg-[#ff9900] text-gray-950 shadow-sm'
                  : 'text-gray-300 hover:text-white hover:bg-white/10'
              }`}
              title="Submit Feedback"
              aria-label="AI Feedback"
            >
              <MessageSquarePlus className="w-4 h-4 text-[#ff9900]" />
              <span className="hidden sm:inline font-black text-[11px]">Feedback</span>
            </button>

            {/* Small button beside feedback button to trigger on-demand */}
            <button
              type="button"
              onClick={handleTriggerFeedbackCheck}
              disabled={isCheckingFeedback}
              className={`px-2 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer border shadow-2xs ${
                isCheckingFeedback
                  ? 'bg-amber-500 text-gray-950 border-amber-600 animate-pulse'
                  : 'bg-white/10 hover:bg-[#ff9900] text-[#ff9900] hover:text-gray-950 border-[#ff9900]/40 hover:border-[#ff9900]'
              }`}
              title="Trigger Feedback Corrections On-Demand (Run AI Now)"
              aria-label="Trigger Feedback Review Manually"
            >
              <Zap className={`w-3.5 h-3.5 ${isCheckingFeedback ? 'animate-spin' : 'fill-current'}`} />
              <span className="font-extrabold text-[10px] tracking-tight">Run AI</span>
            </button>

            {/* Tiny Thumbs Down Button in Header for Latest AI Output */}
            <button
              type="button"
              onClick={handleReportLatestBadOutput}
              disabled={!lastAssistantMessage || isReportingBadOutput}
              className={`px-1.5 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer border shadow-2xs ${
                lastAssistantMessage && reportedBadOutputs[lastAssistantMessage?.id || lastAssistantMessage?.timestamp]
                  ? 'bg-red-500/20 text-red-400 border-red-500/40'
                  : 'bg-white/5 hover:bg-red-500/20 text-gray-300 hover:text-red-400 border-transparent hover:border-red-500/30 disabled:opacity-40 disabled:cursor-not-allowed'
              }`}
              title={
                lastAssistantMessage
                  ? 'Quick Thumbs Down: Record latest AI output as Bad Output to Firebase'
                  : 'Thumbs Down: No AI output to report yet'
              }
              aria-label="Report Latest Bad Output"
            >
              <ThumbsDown className="w-3.5 h-3.5 text-red-400" />
              <span className="hidden sm:inline font-extrabold text-[10px]">
                {lastAssistantMessage && reportedBadOutputs[lastAssistantMessage?.id || lastAssistantMessage?.timestamp]
                  ? 'Reported'
                  : 'Bad Output'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMessages([])
                uploadedImagesRef.current = []
                persistUploadedImagesToSession([])
              }}
              className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
              title="Clear chat"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
              aria-label="Close AI chat"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Single Streamlined AI Feedback Card */}
        {showFeedbackModal && (
          <div className="border-b border-blue-200 bg-blue-50/70 p-3 text-xs space-y-3 shrink-0 animate-in fade-in">
            {/* Header with Title and Close */}
            <div className="flex items-center justify-between border-b border-blue-200/80 pb-2">
              <div className="flex items-center gap-1.5">
                <MessageSquarePlus className="w-4 h-4 text-blue-700 shrink-0" />
                <span className="font-black text-gray-900 text-xs">Submit AI Feedback</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  handleClearFeedbackImage()
                  setShowFeedbackModal(false)
                }}
                className="p-1 text-gray-400 hover:text-gray-700 rounded cursor-pointer"
                title="Close Feedback"
              >
                <X size={14} />
              </button>
            </div>

            {/* Submit Feedback Form */}
            <form onSubmit={handleSubmitFeedback} className="space-y-2.5">
              {feedbackSnippet && (
                <div className="p-2 bg-white rounded-lg border border-blue-100 text-[11px] text-gray-600">
                  <span className="font-bold text-gray-700 block text-[10px] uppercase tracking-wide">Referenced Context:</span>
                  <span className="line-clamp-2 italic">{feedbackSnippet}</span>
                </div>
              )}

              {/* Feedback Comment Textarea */}
              <div>
                <textarea
                  rows={3}
                  value={feedbackText}
                  onChange={(e) => setFeedbackText(e.target.value)}
                  onPaste={handleFeedbackPaste}
                  placeholder="Enter your feedback or improvement request (or paste screenshot directly)..."
                  className="w-full p-2 bg-white border border-blue-200 rounded-lg text-xs text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              {/* Screenshot / Image Attachment Preview or File Picker */}
              {feedbackImage ? (
                <div className="flex items-center gap-2.5 p-2 bg-white rounded-lg border border-blue-200 shadow-2xs">
                  <img
                    src={feedbackImage.dataUrl}
                    alt="Feedback attachment"
                    className="w-12 h-12 object-cover rounded-md border border-gray-200 shrink-0"
                  />
                  <div className="flex-1 min-w-0 text-left">
                    <p className="text-xs font-semibold text-gray-800 truncate">
                      {feedbackImage.fileName || 'Attached Screenshot'}
                    </p>
                    <p className="text-[10px] text-gray-500">
                      {feedbackImage.sizeKb ? `${feedbackImage.sizeKb} KB` : 'Image attached'}
                    </p>
                    <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 font-semibold">
                      <Check size={11} /> Screenshot attached
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleClearFeedbackImage}
                    className="p-1.5 text-gray-400 hover:text-red-600 rounded-md hover:bg-red-50 transition-colors cursor-pointer shrink-0"
                    title="Remove screenshot"
                  >
                    <X size={15} />
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between">
                  <input
                    ref={feedbackFileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={handleFeedbackFileSelect}
                  />
                  <button
                    type="button"
                    onClick={() => feedbackFileInputRef.current?.click()}
                    className="px-2.5 py-1 bg-white hover:bg-blue-50 border border-blue-200 text-blue-700 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
                    title="Attach screenshot or photo from gallery or camera"
                  >
                    <Camera size={13} className="text-blue-600" />
                    <span>Attach Screenshot</span>
                  </button>
                  <span className="text-[10px] text-gray-500 italic">
                    or paste screenshot (Ctrl+V)
                  </span>
                </div>
              )}

              {/* Submit & Manual Trigger buttons */}
              <div className="flex items-center justify-between pt-1">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleTriggerFeedbackCheck}
                    disabled={isCheckingFeedback}
                    className="px-2.5 py-1 bg-[#ff9900] hover:bg-orange-500 text-gray-950 rounded-lg text-xs font-bold shadow-xs cursor-pointer flex items-center gap-1 disabled:opacity-50"
                    title="Trigger AI to process feedback queue immediately"
                  >
                    <Zap size={12} className={isCheckingFeedback ? 'animate-spin' : 'fill-current'} />
                    <span>Run AI Now</span>
                  </button>
                  <button
                    type="button"
                    aria-label="Clear all feedback records from Firebase"
                    onClick={handleClearAllFeedbacks}
                    className="px-2 py-1 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 rounded-lg text-xs font-bold cursor-pointer flex items-center gap-1 transition-colors"
                    title="Clear all feedback records from Firebase to start fresh"
                  >
                    <Trash2 size={12} />
                    <span className="hidden sm:inline">Clear Queue</span>
                  </button>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      handleClearFeedbackImage()
                      setShowFeedbackModal(false)
                    }}
                    className="px-3 py-1 rounded-lg text-xs font-bold text-gray-600 hover:bg-gray-100 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    aria-label="Send Feedback"
                    disabled={isSubmittingFeedback || (!feedbackText.trim() && !feedbackImage)}
                    className="px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-xs cursor-pointer disabled:opacity-50 flex items-center gap-1"
                  >
                    {isSubmittingFeedback ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
                    <span>Send Feedback</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}

        {/* Message Thread */}
        <div ref={messagesContainerRef} className="flex-1 p-4 overflow-y-auto space-y-4 bg-gray-50/50">
          {messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center flex-1 h-full min-h-[300px] text-center p-4 text-gray-400 select-none">
              <h3 className="text-xl font-semibold tracking-wide text-gray-400">
                Anjani AI
              </h3>
            </div>
          ) : (
            messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex gap-2.5 ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              {msg.sender === 'assistant' && (
                <div className="w-7 h-7 rounded-full bg-[#131921] text-[#ff9900] flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
                  <Bot className="w-4 h-4" />
                </div>
              )}

              <div
                className={`max-w-[85%] rounded-2xl p-3 text-sm shadow-xs ${
                  msg.sender === 'user'
                    ? 'bg-[#ff9900] text-gray-950 rounded-tr-xs font-medium'
                    : 'bg-white border border-gray-200 text-gray-800 rounded-tl-xs'
                }`}
              >
                {/* Image preview in user bubble */}
                {msg.imagePreview && (
                  <div className="mb-2 rounded-lg overflow-hidden border border-black/10">
                    <img
                      src={msg.imagePreview}
                      alt="Uploaded bill"
                      className="max-h-48 w-full object-cover"
                    />
                  </div>
                )}

                {/* Plain Text Message */}
                {Boolean(msg.text) && (
                  <div className="whitespace-pre-wrap leading-relaxed text-xs sm:text-sm">
                    {msg.text}
                  </div>
                )}

                {/* Action Buttons & Links (never duplicate self-contained card actions or static chips alongside AI To-Do-Next followUps) */}
                {(() => {
                  const visibleChips = getVisibleMessageChips(msg, lastAssistantMessage)
                  return visibleChips.length > 0 ? (
                    <div className={`${msg.text ? 'mt-2.5 pt-2 border-t border-gray-100' : ''} flex flex-wrap gap-1.5 items-center`}>
                      {visibleChips.map((chip, cIdx) => (
                        <button
                          key={chip.id || cIdx}
                          type="button"
                          disabled={loading}
                          onClick={() => handleChipClick(chip)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer shadow-2xs active:scale-95 text-left flex items-center gap-1 ${
                            chip.isPrimary
                              ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600 font-black shadow-xs'
                              : chip.isDestructive
                                ? 'bg-red-50 hover:bg-red-100 text-red-600 border-red-200'
                                : chip.color
                                  ? chip.color
                                  : 'bg-gray-50 hover:bg-orange-50 text-gray-800 hover:text-black border-gray-200 hover:border-orange-300'
                          }`}
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>
                  ) : null
                })()}


                {/* 1. Interactive Order Draft Card */}
                {msg.type === 'order_draft' && msg.data && (
                  <div
                    className="mt-3 bg-white border border-gray-300 rounded-xl p-3.5 space-y-3 text-xs text-gray-800 shadow-sm transition-all"
                  >
                    <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-7 h-7 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center font-bold shrink-0">
                          <ClipboardList className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="font-bold text-gray-900 text-sm">Order Card</p>
                          <p className="text-[11px] text-gray-500 truncate">For {msg.data.clientName || 'Customer'}</p>
                          {(msg.data.deliveryDate || msg.data.date) && (
                            <p className="text-[11px] text-gray-600 flex items-center gap-1 mt-0.5 font-medium truncate">
                              <span>📅</span> {msg.data.deliveryDate || msg.data.date} {msg.data.deliveryTime || msg.data.time ? `• ⏰ ${msg.data.deliveryTime || msg.data.time}` : ''}
                            </p>
                          )}
                          {(msg.data.address || msg.data.location) && (
                            <p className="text-[11px] text-gray-600 flex items-center gap-1 mt-0.5 font-medium truncate">
                              <span>📍</span> {msg.data.address || msg.data.location}
                            </p>
                          )}
                          {msg.data.deliveryContactPerson && (
                            <p className="text-[11px] text-gray-600 flex items-center gap-1 mt-0.5 font-medium truncate">
                              <span>👤</span> Contact: {msg.data.deliveryContactPerson}
                            </p>
                          )}
                        </div>
                      </div>
                      {getPlacedOrderForMsg(msg.id) ? (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-green-100 text-green-700 flex items-center gap-1 shrink-0">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Placed
                        </span>
                      ) : null}
                    </div>

                    <div className="space-y-1.5">
                      {msg.data.items?.map((it, idx) => (
                        <div key={idx} className="flex items-center justify-between p-2 bg-gray-50 rounded-lg">
                          <span className="font-semibold text-gray-900">
                            {it.qty} {it.unit || 'Box'} × {it.sku}
                          </span>
                          <span className="font-bold text-gray-900">
                            ₹{((Number(it.qty) || 0) * (Number(it.rate) || 0)).toLocaleString('en-IN')}
                          </span>
                        </div>
                      ))}
                      <div className="flex justify-between font-bold text-gray-900 px-1 pt-1">
                        <span>Total ({msg.data.totalQty} units):</span>
                        <span className="text-amz-orange font-black">
                          ₹{Number(msg.data.totalAmount || 0).toLocaleString('en-IN')}
                        </span>
                      </div>
                    </div>

                    <div
                      role="presentation"
                      className="flex items-center gap-2 pt-1"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={Boolean(getPlacedOrderForMsg(msg.id) || inFlightActions[`order:${msg.id}`])}
                        onClick={async (e) => {
                          e.stopPropagation()
                          await confirmOrderDraftMsg(msg)
                        }}
                        className="flex-1 py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer shadow-xs text-xs"
                      >
                        <Check className="w-3.5 h-3.5" />
                        {getPlacedOrderForMsg(msg.id)
                          ? 'Order Placed ✓'
                          : inFlightActions[`order:${msg.id}`]
                            ? 'Placing Order...'
                            : 'Confirm Order Now'}
                      </button>

                      {onOpenOrderModal && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            const saved = getPlacedOrderForMsg(msg.id)
                            onOpenOrderModal(
                              saved && typeof saved === 'object'
                                ? saved
                                : { ...msg.data, _aiDraftMsgId: msg.id }
                            )
                          }}
                          className="py-2 px-3 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg font-semibold transition-colors text-xs cursor-pointer flex items-center gap-1"
                        >
                          {getPlacedOrderForMsg(msg.id) ? (
                            <>
                              <ExternalLink className="w-3.5 h-3.5 text-blue-600" />
                              <span>Open Record</span>
                            </>
                          ) : (
                            'Open Form'
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* 2. Interactive Payment Receipt Card */}
                {msg.type === 'receive_payment' && msg.data && (
                  <div
                    className="mt-3 bg-white border border-gray-300 rounded-xl p-3.5 space-y-3 text-xs text-gray-800 shadow-sm transition-all"
                  >
                    <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-7 h-7 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center font-bold shrink-0">
                          <IndianRupee className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="font-bold text-gray-900 text-sm">Payment Receipt</p>
                          <p className="text-[11px] text-gray-500 truncate">{msg.data.onlineProvider || 'UPI / Cash Payment'}</p>
                        </div>
                      </div>
                      {recordedPayments[msg.paymentId || msg.id] ? (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-green-100 text-green-700 flex items-center gap-1 shrink-0">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Recorded
                        </span>
                      ) : null}
                    </div>

                    <div
                      role="presentation"
                      className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <div>
                        <label htmlFor={`pay-client-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Customer / Client</label>
                        <select
                          id={`pay-client-${msg.id}`}
                          value={msg.data.clientId || ''}
                          disabled={recordedPayments[msg.paymentId || msg.id]}
                          onChange={(e) => {
                            const id = e.target.value
                            const c = clients.find((item) => item.id === id)
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id
                                  ? {
                                      ...m,
                                      data: {
                                        ...m.data,
                                        clientId: id,
                                        clientName: c?.name || m.data.clientName,
                                      },
                                    }
                                  : m,
                              ),
                            )
                          }}
                          className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg font-semibold text-gray-900 focus:bg-white focus:ring-1 focus:ring-emerald-500 outline-none"
                        >
                          <option value="">{msg.data.payerName ? `-- Select Client -- (${msg.data.payerName})` : '-- Select Client --'}</option>
                          {clients.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} {c.outstanding ? `(Due: ₹${Number(c.outstanding).toLocaleString('en-IN')})` : ''}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor={`pay-amt-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Amount Received (₹)</label>
                        <input
                          id={`pay-amt-${msg.id}`}
                          type="number"
                          value={msg.data.amount || ''}
                          disabled={recordedPayments[msg.paymentId || msg.id]}
                          onChange={(e) => {
                            const val = Number(e.target.value) || 0
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id ? { ...m, data: { ...m.data, amount: val } } : m,
                              ),
                            )
                          }}
                          className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg font-bold text-emerald-700 text-sm focus:bg-white focus:ring-1 focus:ring-emerald-500 outline-none"
                        />
                      </div>

                      <div>
                        <label htmlFor={`pay-mode-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Payment Mode</label>
                        <select
                          id={`pay-mode-${msg.id}`}
                          value={msg.data.method || 'online'}
                          disabled={recordedPayments[msg.paymentId || msg.id]}
                          onChange={(e) => {
                            const val = e.target.value
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id
                                  ? {
                                      ...m,
                                      data: {
                                        ...m.data,
                                        method: val,
                                        accountId:
                                          val === 'cash'
                                            ? (m.data.accountId && m.data.accountId !== 'bank' ? m.data.accountId : 'counter')
                                            : 'bank',
                                      },
                                    }
                                  : m,
                              ),
                            )
                          }}
                          className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg font-semibold text-gray-800 focus:bg-white outline-none"
                        >
                          <option value="online">Online / UPI</option>
                          <option value="cash">Cash</option>
                          <option value="cheque">Cheque</option>
                        </select>
                      </div>

                      <div>
                        <label htmlFor={`pay-acct-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Received By / Account</label>
                        <select
                          id={`pay-acct-${msg.id}`}
                          aria-label="Received By / Account"
                          value={msg.data.accountId || (msg.data.method === 'cash' ? 'counter' : 'bank')}
                          disabled={recordedPayments[msg.paymentId || msg.id]}
                          onChange={(e) => {
                            const accVal = e.target.value
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id
                                  ? {
                                      ...m,
                                      data: {
                                        ...m.data,
                                        accountId: accVal,
                                        method: accVal === 'bank' ? (m.data.method === 'cheque' ? 'cheque' : 'online') : 'cash',
                                      },
                                    }
                                  : m,
                              ),
                            )
                          }}
                          className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg font-semibold text-gray-800 focus:bg-white outline-none"
                        >
                          <option value="bank">Bank / UPI</option>
                          <option value="counter">Counter Cash</option>
                          {getCustodyAccountEntries().map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.label} (Staff Custody)
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-2">
                        <label htmlFor={`pay-utr-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Reference / UTR</label>
                        <input
                          id={`pay-utr-${msg.id}`}
                          type="text"
                          value={msg.data.utr ? `UTR: ${msg.data.utr}` : msg.data.date || ''}
                          disabled={recordedPayments[msg.paymentId || msg.id]}
                          onChange={(e) => {
                            const val = e.target.value
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id ? { ...m, data: { ...m.data, utr: val } } : m,
                              ),
                            )
                          }}
                          className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-700 focus:bg-white outline-none"
                          placeholder="UTR / Transaction ID"
                        />
                      </div>
                    </div>

                    <div
                      role="presentation"
                      className="flex items-center gap-2 pt-1"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={
                          Boolean(
                            recordedPayments[msg.paymentId || msg.id] ||
                            inFlightActions[`pay:${msg.paymentId || msg.id}`],
                          ) ||
                          !msg.data.clientId ||
                          Number(msg.data.amount) <= 0
                        }
                        onClick={async () => {
                          await confirmPaymentDraftMsg(msg)
                        }}
                        className="flex-1 py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer shadow-xs text-xs"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {recordedPayments[msg.paymentId || msg.id]
                          ? 'Payment Recorded ✓'
                          : inFlightActions[`pay:${msg.paymentId || msg.id}`]
                            ? 'Recording Payment...'
                            : 'Confirm & Record Payment'}
                      </button>

                      {onOpenPaymentModal && (
                        <button
                          type="button"
                          onClick={() => {
                            const saved = recordedPayments[msg.paymentId || msg.id]
                            onOpenPaymentModal(saved && typeof saved === 'object' ? saved : msg.data)
                          }}
                          className="py-2 px-3 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg font-semibold transition-colors text-xs cursor-pointer flex items-center gap-1"
                        >
                          {recordedPayments[msg.paymentId || msg.id] ? (
                            <>
                              <ExternalLink className="w-3.5 h-3.5 text-emerald-700" />
                              <span>Open Record</span>
                            </>
                          ) : (
                            'Open Form'
                          )}
                        </button>
                      )}
                    </div>

                    {!recordedPayments[msg.paymentId || msg.id] && (
                      <div
                        role="presentation"
                        className="flex items-center justify-between gap-2 pt-1.5 border-t border-gray-100 text-[11px]"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <span className="text-gray-400 font-medium">Not a client receipt?</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleConvertPaymentToExpenseCard(msg, { rememberRule: false })}
                            className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold border border-rose-200 transition-colors cursor-pointer"
                          >
                            Switch to Expense
                          </button>
                          {Boolean(msg.data?.payerName) && typeof addAiMemory === 'function' && (
                            <button
                              type="button"
                              onClick={() => handleConvertPaymentToExpenseCard(msg, { rememberRule: true })}
                              className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 font-bold border border-amber-200 transition-colors cursor-pointer"
                              title="Convert to Expense Card and remember this payee for future scans"
                            >
                              Expense &amp; Remember
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 2.2. Interactive Salary Advance Card (from Vision UPI / Receipt scan) */}
                {msg.type === 'staff_advance' && msg.data && (() => {
                  const isAdvDone = Boolean(recordedAdvances[msg.id])
                  const staffDir = getAvailableStaffDirectory()
                  return (
                    <div className="mt-3 bg-white border border-amber-200 rounded-xl p-3.5 space-y-3 text-xs text-gray-800 shadow-sm transition-all">
                      <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-7 h-7 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center font-bold shrink-0">
                            <IndianRupee className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <p className="font-bold text-gray-900 text-sm">Staff Salary Advance</p>
                            <p className="text-[11px] text-gray-500 truncate">
                              {msg.data.payeeName ? `Paid to: ${msg.data.payeeName}` : 'Staff Advance Receipt'}
                            </p>
                          </div>
                        </div>
                        {isAdvDone ? (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-green-100 text-green-700 flex items-center gap-1 shrink-0">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Recorded
                          </span>
                        ) : null}
                      </div>

                      <div
                        role="presentation"
                        className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <div>
                          <label htmlFor={`adv-emp-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Employee</label>
                          <select
                            id={`adv-emp-${msg.id}`}
                            aria-label="Employee"
                            value={msg.data.employeeId || ''}
                            disabled={isAdvDone}
                            onChange={(e) => {
                              const empId = e.target.value
                              const emp = staffDir.find((s) => s.id === empId)
                              setMessages((prev) =>
                                prev.map((m) =>
                                  m.id === msg.id
                                    ? {
                                        ...m,
                                        data: {
                                          ...m.data,
                                          employeeId: empId,
                                          staffName: emp?.name || empId,
                                        },
                                      }
                                    : m,
                                ),
                              )
                            }}
                            className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg font-semibold text-gray-900 focus:bg-white focus:ring-1 focus:ring-amber-500 outline-none"
                          >
                            <option value="">-- Select Employee --</option>
                            {staffDir.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name || s.id}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label htmlFor={`adv-amt-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Advance Amount (₹)</label>
                          <input
                            id={`adv-amt-${msg.id}`}
                            type="number"
                            aria-label="Advance Amount"
                            value={msg.data.amount || ''}
                            disabled={isAdvDone}
                            onChange={(e) => {
                              const val = Number(e.target.value) || 0
                              setMessages((prev) =>
                                prev.map((m) =>
                                  m.id === msg.id ? { ...m, data: { ...m.data, amount: val } } : m,
                                ),
                              )
                            }}
                            className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg font-bold text-gray-900 focus:bg-white outline-none"
                          />
                        </div>

                        <div>
                          <label htmlFor={`adv-acct-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Paid From Account</label>
                          <select
                            id={`adv-acct-${msg.id}`}
                            aria-label="Paid From Account"
                            value={msg.data.sourceAccountId || 'bank'}
                            disabled={isAdvDone}
                            onChange={(e) => {
                              const val = e.target.value
                              setMessages((prev) =>
                                prev.map((m) =>
                                  m.id === msg.id ? { ...m, data: { ...m.data, sourceAccountId: val } } : m,
                                ),
                              )
                            }}
                            className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg font-semibold text-gray-900 focus:bg-white outline-none"
                          >
                            <option value="bank">Bank / UPI</option>
                            <option value="counter">Counter Cash</option>
                            {staffDir.map((s) => (
                              <option key={s.id} value={s.id}>
                                Custody: {s.name || s.id}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label htmlFor={`adv-date-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Date</label>
                          <input
                            id={`adv-date-${msg.id}`}
                            type="date"
                            aria-label="Advance Date"
                            value={msg.data.date || getIstTodayStr()}
                            disabled={isAdvDone}
                            onChange={(e) => {
                              const val = e.target.value
                              setMessages((prev) =>
                                prev.map((m) =>
                                  m.id === msg.id ? { ...m, data: { ...m.data, date: val } } : m,
                                ),
                              )
                            }}
                            className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-700 focus:bg-white outline-none"
                          />
                        </div>

                        <div className="sm:col-span-2">
                          <label htmlFor={`adv-note-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Note / UTR</label>
                          <input
                            id={`adv-note-${msg.id}`}
                            type="text"
                            aria-label="Advance Note"
                            value={msg.data.note || ''}
                            disabled={isAdvDone}
                            onChange={(e) => {
                              const val = e.target.value
                              setMessages((prev) =>
                                prev.map((m) =>
                                  m.id === msg.id ? { ...m, data: { ...m.data, note: val } } : m,
                                ),
                              )
                            }}
                            className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-700 focus:bg-white outline-none"
                          />
                        </div>
                      </div>

                      <div
                      role="presentation"
                      className="flex items-center gap-2 pt-1"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                        <button
                          type="button"
                          disabled={
                            isAdvDone ||
                            Boolean(inFlightActions[`adv:${msg.id}`]) ||
                            !msg.data.employeeId ||
                            Number(msg.data.amount) <= 0
                          }
                          onClick={async () => {
                            await runIdempotentAction(
                              `adv:${msg.id}`,
                              async () => {
                                try {
                                  const emp = staffDir.find((s) => s.id === msg.data.employeeId)
                                  let advDate = new Date()
                                  if (msg.data.date && /^\d{4}-\d{2}-\d{2}$/.test(msg.data.date.trim())) {
                                    const [y, mo, d] = msg.data.date.trim().split('-').map(Number)
                                    const now = new Date()
                                    if (!(y === now.getFullYear() && mo === now.getMonth() + 1 && d === now.getDate())) {
                                      advDate = new Date(y, mo - 1, d, now.getHours(), now.getMinutes(), now.getSeconds())
                                    }
                                  }
                                  const saved = await recordStaffAdvance({
                                    employeeId: msg.data.employeeId,
                                    employeeName: emp?.name || msg.data.staffName || msg.data.employeeId,
                                    amount: Number(msg.data.amount),
                                    sourceAccountId: msg.data.sourceAccountId || 'bank',
                                    date: advDate,
                                    note: msg.data.note || 'Salary advance',
                                  })
                                  setRecordedAdvances((prev) => ({ ...prev, [msg.id]: saved?.id || true }))
                                  toast.success(
                                    `Salary advance of ₹${Number(msg.data.amount).toLocaleString('en-IN')} recorded for ${emp?.name || msg.data.employeeId}!`,
                                    { icon: '✅' },
                                  )
                                  return true
                                } catch (err) {
                                  toast.error('Failed to record salary advance: ' + err.message)
                                  return false
                                }
                              },
                              { alreadyDone: isAdvDone },
                            )
                          }}
                          className="flex-1 py-2 px-3 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer shadow-xs text-xs"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {isAdvDone
                            ? 'Advance Recorded ✓'
                            : inFlightActions[`adv:${msg.id}`]
                              ? 'Recording Advance...'
                              : 'Confirm & Record Advance'}
                        </button>
                      </div>
                    </div>
                  )
                })()}

                {/* 2.5. Neat & Clean Compound Action Card (Client + Order + Payment) */}
                {msg.type === 'compound_action' && msg.data && (
                  <div className="mt-2.5 bg-white border border-gray-200 rounded-xl p-3 space-y-2 text-xs text-gray-800 shadow-xs">
                    {/* Clean compact summary rows */}
                    <div className="space-y-1.5 divide-y divide-gray-100">
                      {/* Client row */}
                      {msg.data.clientName && (
                        <div
                          className="flex items-center justify-between gap-2 pt-1 first:pt-0 p-1"
                        >
                          <span className="text-gray-500 flex items-center gap-1.5 font-medium shrink-0">
                            <User className="w-3.5 h-3.5 text-blue-600" /> Client
                          </span>
                          <span className="font-bold text-gray-900 text-right">
                            {msg.data.clientName}
                            {msg.data.clientMobile ? (
                              <span className="text-gray-500 font-normal text-[11px] ml-1">
                                ({msg.data.clientMobile})
                              </span>
                            ) : null}
                            {msg.data.isNewClient ? (
                              <span className="ml-1.5 text-[10px] text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.2 rounded font-semibold">
                                New
                              </span>
                            ) : (
                              <span className="ml-1.5 text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.2 rounded font-semibold">
                                Existing
                              </span>
                            )}
                            {msg.data.clientAlternateMobile ? (
                              <span className="text-gray-500 font-normal text-[11px] ml-1">
                                / {msg.data.clientAlternateMobile}
                              </span>
                            ) : null}
                            {msg.data.clientAddress ? (
                              <span className="block text-[10px] text-gray-500 font-normal truncate max-w-[200px]">
                                📍 {msg.data.clientAddress}
                              </span>
                            ) : null}
                            {msg.data.clientMapLink ? (
                              <a
                                href={msg.data.clientMapLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-block text-[10px] text-emerald-700 font-semibold hover:underline"
                              >
                                📍 Map Link
                              </a>
                            ) : null}
                            {msg.data.clientNotes ? (
                              <span className="block text-[10px] text-gray-500 font-normal truncate max-w-[220px]">
                                📝 {msg.data.clientNotes}
                              </span>
                            ) : null}
                          </span>
                        </div>
                      )}

                      {/* Order row */}
                      {msg.data.order && (
                        <div
                          className="flex flex-col gap-1 pt-1.5 p-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-gray-500 flex items-center gap-1.5 font-medium shrink-0">
                              <Package className="w-3.5 h-3.5 text-emerald-600" /> Order
                            </span>
                            <span className="font-bold text-gray-900 text-right">
                              {msg.data.order.qty} × {msg.data.order.sku || 'Anjani 200ml'}
                              <span className="text-gray-500 font-normal text-[11px] ml-1">
                                @ ₹{msg.data.order.rate || 130} = ₹{Number(msg.data.order.totalAmount || (msg.data.order.qty * (msg.data.order.rate || 130))).toLocaleString('en-IN')}
                              </span>
                            </span>
                          </div>
                          {(msg.data.order.deliveryDate || msg.data.order.deliveryTime || msg.data.order.location || msg.data.order.deliveryContactPerson || msg.data.order.mapLink) ? (
                            <div className="flex flex-wrap items-center justify-end gap-x-2 text-[10px] text-gray-500">
                              {msg.data.order.deliveryDate ? (
                                <span>📅 {msg.data.order.deliveryDate}</span>
                              ) : null}
                              {msg.data.order.deliveryTime ? (
                                <span>🕒 {msg.data.order.deliveryTime}</span>
                              ) : null}
                              {msg.data.order.location ? (
                                <span className="truncate max-w-[180px]">📍 {msg.data.order.location}</span>
                              ) : null}
                              {msg.data.order.deliveryContactPerson ? (
                                <span className="truncate max-w-[160px]">👤 {msg.data.order.deliveryContactPerson}</span>
                              ) : null}
                              {msg.data.order.mapLink ? (
                                <a
                                  href={msg.data.order.mapLink}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-emerald-700 font-semibold hover:underline"
                                >
                                  🗺️ Map
                                </a>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      )}

                      {/* Payment row */}
                      {msg.data.payment && (
                        <div
                          className="flex items-center justify-between gap-2 pt-1.5 p-1"
                        >
                          <span className="text-gray-500 flex items-center gap-1.5 font-medium shrink-0">
                            <IndianRupee className="w-3.5 h-3.5 text-emerald-600" /> Payment
                          </span>
                          <span className="font-black text-emerald-700 text-right">
                            ₹{Number(msg.data.payment.amount || 0).toLocaleString('en-IN')}
                            <span className="text-gray-500 font-normal text-[11px] ml-1">
                              ({msg.data.payment.onlineProvider || 'UPI'})
                            </span>
                            {msg.data.payment.utr && (
                              <span className="text-[10px] text-gray-400 block font-mono font-normal">
                                Ref: {msg.data.payment.utr}
                              </span>
                            )}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Action buttons (Confirm & Save or Post-Save Open Record) */}
                    <div className="pt-1 border-t border-gray-100">
                      {executedCompounds[msg.compoundId || msg.id] ? (
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-2">
                            <div className="flex-1 py-2 px-3 rounded-lg font-bold text-xs flex items-center justify-center gap-1.5 bg-emerald-50 text-emerald-700 border border-emerald-300 cursor-default">
                              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                              <span>Saved Cleanly ✓</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                const saved = executedCompounds[msg.compoundId || msg.id]
                                if (saved && typeof saved === 'object' && saved.order && onOpenOrderModal) {
                                  onOpenOrderModal(saved.order)
                                } else if (saved && typeof saved === 'object' && saved.payment && onOpenPaymentModal) {
                                  onOpenPaymentModal(saved.payment)
                                } else if (saved && typeof saved === 'object' && saved.client && onOpenEditClient) {
                                  onOpenEditClient(saved.client)
                                } else if (msg.data?.order && onOpenOrderModal) {
                                  onOpenOrderModal(msg.data.order)
                                } else if (onNavigateTab) {
                                  onNavigateTab('orders')
                                }
                              }}
                              className="py-2 px-3 rounded-lg font-bold text-xs flex items-center justify-center gap-1.5 bg-gray-900 hover:bg-black text-white shadow-xs transition-colors cursor-pointer shrink-0 active:scale-95"
                              title="Open saved record"
                            >
                              <ExternalLink className="w-3.5 h-3.5 text-[#ff9900]" />
                              <span>Open Record</span>
                            </button>
                          </div>

                          {/* Quick direct links if both Order and Payment exist */}
                          {msg.data?.order && msg.data?.payment && (
                            <div className="flex items-center justify-end gap-2 text-[11px] text-gray-500 pt-0.5">
                              <button
                                type="button"
                                onClick={() => {
                                  const saved = executedCompounds[msg.compoundId || msg.id]
                                  if (saved?.order && onOpenOrderModal) {
                                    onOpenOrderModal(saved.order)
                                  } else if (onNavigateTab) {
                                    onNavigateTab('orders')
                                  }
                                }}
                                className="text-blue-600 hover:underline font-medium flex items-center gap-0.5 cursor-pointer"
                              >
                                View Order ↗
                              </button>
                              <span>•</span>
                              <button
                                type="button"
                                onClick={() => {
                                  const saved = executedCompounds[msg.compoundId || msg.id]
                                  if (saved?.payment && onOpenPaymentModal) {
                                    onOpenPaymentModal(saved.payment)
                                  } else if (onNavigateTab) {
                                    onNavigateTab('payments')
                                  }
                                }}
                                className="text-emerald-700 hover:underline font-medium flex items-center gap-0.5 cursor-pointer"
                              >
                                View Payment ↗
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={
                            Boolean(
                              executedCompounds[msg.compoundId || msg.id] ||
                              executingCompoundId === (msg.compoundId || msg.id) ||
                              inFlightActions[`compound:${msg.compoundId || msg.id}`],
                            )
                          }
                          onClick={async () => {
                            const d = msg.data || {}
                            const cId = msg.compoundId || msg.id
                            await runIdempotentAction(
                              `compound:${cId}`,
                              async () => {
                                setExecutingCompoundId(cId)
                                try {
                                  let finalClientId = d.clientId
                                  let finalClientName = d.clientName
                                  let createdClientObj = null

                                  // 1. Create client if new
                                  if (d.isNewClient && !finalClientId && d.clientName) {
                                    finalClientId = await addClient({
                                      name: d.clientName,
                                      ...(d.clientContactPerson ? { contactPerson: d.clientContactPerson } : {}),
                                      mobile: d.clientMobile || '',
                                      ...(d.clientAlternateMobile ? { alternateMobile: d.clientAlternateMobile } : {}),
                                      address: d.clientAddress || '',
                                      location: d.clientLocation || d.clientAddress || '',
                                      mapLink: d.clientMapLink || d.order?.mapLink || '',
                                      locationLat: d.order?.locationLat ?? null,
                                      locationLng: d.order?.locationLng ?? null,
                                      rate: Number(d.order?.rate) || 130,
                                      notes: d.clientNotes || (d.payment?.onlineProvider ? `Created via ${d.payment.onlineProvider} transaction` : 'Created via order request'),
                                    })
                                    createdClientObj = {
                                      id: finalClientId,
                                      name: d.clientName,
                                      ...(d.clientContactPerson ? { contactPerson: d.clientContactPerson } : {}),
                                      mobile: d.clientMobile || '',
                                      ...(d.clientAlternateMobile ? { alternateMobile: d.clientAlternateMobile } : {}),
                                      address: d.clientAddress || '',
                                      location: d.clientLocation || d.clientAddress || '',
                                      mapLink: d.clientMapLink || d.order?.mapLink || '',
                                      notes: d.clientNotes || '',
                                      rate: Number(d.order?.rate) || 130,
                                    }
                                  } else if (finalClientId) {
                                    createdClientObj = clients.find((c) => c.id === finalClientId) || {
                                      id: finalClientId,
                                      name: finalClientName,
                                    }
                                  } else if (d.clientName) {
                                    const matchedExisting = findMatchingClient(d.clientName, clients, { mobile: d.clientMobile })?.client || null
                                    if (matchedExisting) {
                                      finalClientId = matchedExisting.id
                                      finalClientName = matchedExisting.name
                                      createdClientObj = matchedExisting
                                    }
                                  }

                                  // 2. Add Order if order present
                                  let createdOrderObj = null
                                  if (d.order) {
                                    const now = new Date()
                                    const fallbackDate = getIstTodayStr()
                                    const fallbackTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`

                                    const orderDate = d.order.deliveryDate || d.order.date || fallbackDate
                                    const rawOrderTime = d.order.deliveryTime || d.order.time || fallbackTime
                                    const orderTime = normalizeTimeToHHmm(rawOrderTime, fallbackTime)

                                    const qty = Number(d.order.qty) || 1
                                    const rate = Number(d.order.rate) || 130
                                    const skuMeta = findMatchingSku(d.order.sku || 'Anjani 200ml').sku || getSkuMeta(d.order.sku || 'Anjani 200ml')
                                    const sku = skuMeta.label
                                    const totalAmount = Number(d.order.totalAmount) || qty * rate

                                    const orderPayload = {
                                      clientId: finalClientId || '',
                                      clientName: finalClientName || 'Customer',
                                      mobile: d.clientMobile || '',
                                      items: [
                                        {
                                          sku,
                                          qty,
                                          rate,
                                          amount: totalAmount,
                                          unit: skuMeta.unit || 'Box',
                                        },
                                      ],
                                      totalQty: qty,
                                      totalAmount,
                                      qty,
                                      rate,
                                      sku,
                                      address: d.order.location || d.order.address || d.clientAddress || '',
                                      location: d.order.location || d.order.address || d.clientAddress || '',
                                      deliveryContactPerson: String(d.order.deliveryContactPerson || '').trim(),
                                      mapLink: d.order.mapLink || '',
                                      locationLat: d.order.locationLat ?? null,
                                      locationLng: d.order.locationLng ?? null,
                                      notes: d.order.notes || '',
                                      status: 'Pending',
                                      date: orderDate,
                                      time: orderTime,
                                      deliveryDate: orderDate,
                                      deliveryTime: d.order.deliveryTime || d.order.time || orderTime,
                                    }

                                    const res = await addOrder(orderPayload)
                                    createdOrderObj = res || { ...orderPayload }
                                  }

                                  // 3. Add Payment if payment present
                                  let createdPaymentObj = null
                                  if (d.payment && Number(d.payment.amount) > 0) {
                                    const paymentAmount = Number(d.payment.amount)
                                    const pDate = new Date()
                                    const extraNote = d.payment.utr ? `UPI Ref: ${d.payment.utr}` : ''
                                    const narration = formatPaymentNarration(finalClientName, pDate, extraNote)
                                    const payMethod = ['cash', 'online', 'cheque'].includes(d.payment.paymentMode)
                                      ? d.payment.paymentMode
                                      : 'online'
                                    const payPayload = {
                                      clientId: finalClientId || '',
                                      clientName: finalClientName || 'Customer',
                                      amount: paymentAmount,
                                      type: 'payment',
                                      method: payMethod,
                                      accountId: payMethod === 'cash' ? 'counter' : 'bank',
                                      narration,
                                      note: extraNote || narration,
                                      date: pDate,
                                    }
                                    const res = await addPayment(payPayload)
                                    createdPaymentObj = res || { ...payPayload }
                                  }

                                  setExecutedCompounds((prev) => ({
                                    ...prev,
                                    [cId]: {
                                      order: createdOrderObj,
                                      payment: createdPaymentObj,
                                      client: createdClientObj,
                                    },
                                  }))
                                  toast.success('Saved successfully!')
                                  return true
                                } catch (err) {
                                  console.error('Compound execution failed:', err)
                                  toast.error('Failed to save: ' + err.message)
                                  return false
                                } finally {
                                  setExecutingCompoundId(null)
                                }
                              },
                              { alreadyDone: Boolean(executedCompounds[cId]) },
                            )
                          }}
                          className="w-full py-2 px-3 rounded-lg font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs active:scale-[0.99] disabled:opacity-50"
                        >
                          {executingCompoundId === (msg.compoundId || msg.id) ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>Saving...</span>
                            </>
                          ) : (
                            <span>
                              {msg.data?.order && !msg.data?.payment
                                ? 'Confirm & Save Order'
                                : msg.data?.payment && !msg.data?.order
                                ? 'Confirm & Save Payment'
                                : 'Confirm & Save'}
                            </span>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* 3. Interactive Client Creation Card */}
                {msg.type === 'create_client' && msg.data && (
                  <div className="mt-3 bg-white border border-gray-300 rounded-xl p-3.5 space-y-3 text-xs text-gray-800 shadow-sm">
                    <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                      <div className="flex items-center gap-2">
                        <div className="w-7 h-7 rounded-lg bg-orange-100 text-amz-orange flex items-center justify-center font-bold">
                          <UserPlus className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="font-bold text-gray-900 text-sm">New Client Setup</p>
                          <p className="text-[11px] text-gray-500">From visiting card / text details</p>
                        </div>
                      </div>
                      {createdClients[msg.clientId || msg.id] ? (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-green-100 text-green-700 flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Added
                        </span>
                      ) : null}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      <div>
                        <label htmlFor={`client-name-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Client / Store Name</label>
                        <input
                          id={`client-name-${msg.id}`}
                          type="text"
                          value={msg.data.name}
                          disabled={createdClients[msg.clientId || msg.id]}
                          onChange={(e) => {
                            const val = e.target.value
                            const clean = ensureEnglishText(val)
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id ? { ...m, data: { ...m.data, name: clean } } : m,
                              ),
                            )
                          }}
                          onBlur={() => {
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id
                                  ? { ...m, data: { ...m.data, name: ensureEnglishText(m.data.name) } }
                                  : m,
                              ),
                            )
                          }}
                          className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg font-semibold text-gray-900 focus:bg-white focus:ring-1 focus:ring-amz-orange outline-none"
                        />
                      </div>

                      <div>
                        <label htmlFor={`client-mobile-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Mobile Number</label>
                        <input
                          id={`client-mobile-${msg.id}`}
                          type="tel"
                          maxLength={10}
                          value={msg.data.mobile}
                          disabled={createdClients[msg.clientId || msg.id]}
                          onChange={(e) => {
                            const val = e.target.value.replace(/\D/g, '')
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id ? { ...m, data: { ...m.data, mobile: val } } : m,
                              ),
                            )
                          }}
                          className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg font-semibold text-gray-900 focus:bg-white focus:ring-1 focus:ring-amz-orange outline-none"
                          placeholder="10-digit mobile"
                        />
                      </div>

                      <div>
                        <label htmlFor={`client-alt-mobile-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Alternate Mobile</label>
                        <input
                          id={`client-alt-mobile-${msg.id}`}
                          type="tel"
                          maxLength={10}
                          value={msg.data.alternateMobile || ''}
                          disabled={createdClients[msg.clientId || msg.id]}
                          onChange={(e) => {
                            const val = digitsOnly(e.target.value)
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id ? { ...m, data: { ...m.data, alternateMobile: val } } : m,
                              ),
                            )
                          }}
                          className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg font-semibold text-gray-900 focus:bg-white focus:ring-1 focus:ring-amz-orange outline-none"
                          placeholder="Alternate 10-digit mobile"
                        />
                      </div>

                      <div>
                        <label htmlFor={`client-addr-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Delivery Address</label>
                        <input
                          id={`client-addr-${msg.id}`}
                          type="text"
                          value={msg.data.address}
                          disabled={createdClients[msg.clientId || msg.id]}
                          onChange={(e) => {
                            const val = e.target.value
                            const clean = ensureEnglishText(val)
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id ? { ...m, data: { ...m.data, address: clean } } : m,
                              ),
                            )
                          }}
                          onBlur={() => {
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id
                                  ? { ...m, data: { ...m.data, address: ensureEnglishText(m.data.address) } }
                                  : m,
                              ),
                            )
                          }}
                          className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-800 focus:bg-white focus:ring-1 focus:ring-amz-orange outline-none"
                          placeholder="Street, area, city"
                        />
                      </div>

                      <div>
                        <label htmlFor={`client-rate-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Rate (₹ / 200ml Box)</label>
                        <input
                          id={`client-rate-${msg.id}`}
                          type="number"
                          value={msg.data.rate || ''}
                          disabled={createdClients[msg.clientId || msg.id]}
                          onChange={(e) => {
                            const val = e.target.value
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id
                                  ? { ...m, data: { ...m.data, rate: Number(val) || 0 } }
                                  : m,
                              ),
                            )
                          }}
                          className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg font-semibold text-gray-900 focus:bg-white focus:ring-1 focus:ring-amz-orange outline-none"
                          placeholder="e.g. 65"
                        />
                      </div>

                      <div>
                        <label htmlFor={`client-map-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Google Maps Link</label>
                        <input
                          id={`client-map-${msg.id}`}
                          type="url"
                          value={msg.data.mapLink || ''}
                          disabled={createdClients[msg.clientId || msg.id]}
                          onChange={(e) => {
                            const val = e.target.value
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id ? { ...m, data: { ...m.data, mapLink: val } } : m,
                              ),
                            )
                          }}
                          className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-800 focus:bg-white focus:ring-1 focus:ring-amz-orange outline-none"
                          placeholder="https://maps.app.goo.gl/..."
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label htmlFor={`client-notes-${msg.id}`} className="text-[10px] uppercase font-bold text-gray-500">Notes</label>
                        <input
                          id={`client-notes-${msg.id}`}
                          type="text"
                          value={msg.data.notes || ''}
                          disabled={createdClients[msg.clientId || msg.id]}
                          onChange={(e) => {
                            const val = ensureEnglishText(e.target.value)
                            setMessages((prev) =>
                              prev.map((m) =>
                                m.id === msg.id ? { ...m, data: { ...m.data, notes: val } } : m,
                              ),
                            )
                          }}
                          className="w-full mt-0.5 p-2 bg-gray-50 border border-gray-200 rounded-lg text-gray-800 focus:bg-white focus:ring-1 focus:ring-amz-orange outline-none"
                          placeholder="Payment terms or delivery notes"
                        />
                      </div>
                    </div>

                    <div
                      role="presentation"
                      className="flex items-center gap-2 pt-1"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={
                          Boolean(
                            createdClients[msg.clientId || msg.id] ||
                            inFlightActions[`client:${msg.clientId || msg.id}`],
                          ) || !msg.data.name
                        }
                        onClick={async () => {
                          const cKey = msg.clientId || msg.id
                          await runIdempotentAction(
                            `client:${cKey}`,
                            async () => {
                              try {
                                const sanitized = sanitizeClientForEnglish(msg.data)
                                const parsedMap = parseGoogleMapsLocation([sanitized.mapLink, sanitized.location, sanitized.address].filter(Boolean).join(' '))
                                const resolvedMapLink = String(sanitized.mapLink || parsedMap?.mapLink || '').trim()
                                const createdId = await addClient({
                                  name: sanitized.name,
                                  ...(sanitized.displayName ? { displayName: sanitized.displayName } : {}),
                                  ...(sanitized.contactPerson ? { contactPerson: sanitized.contactPerson } : {}),
                                  mobile: sanitized.mobile,
                                  ...(sanitized.alternateMobile ? { alternateMobile: digitsOnly(sanitized.alternateMobile) } : {}),
                                  address: sanitized.address,
                                  location: sanitized.location || sanitized.address,
                                  ...(resolvedMapLink ? { mapLink: resolvedMapLink } : {}),
                                  ...(parsedMap?.lat !== null && parsedMap?.lat !== undefined ? { locationLat: parsedMap.lat } : {}),
                                  ...(parsedMap?.lng !== null && parsedMap?.lng !== undefined ? { locationLng: parsedMap.lng } : {}),
                                  rate: Number(sanitized.rate) || 0,
                                  ...(sanitized.notes ? { notes: sanitized.notes } : {}),
                                  isRegular: Boolean(msg.data.isRegular),
                                  isDefaulter: Boolean(msg.data.isDefaulter),
                                })
                                const clientRecord = {
                                  id: createdId,
                                  ...sanitized,
                                  ...(resolvedMapLink ? { mapLink: resolvedMapLink } : {}),
                                }
                                setCreatedClients((prev) => ({
                                  ...prev,
                                  [cKey]: clientRecord,
                                }))
                                toast.success(`Client "${sanitized.name}" created successfully!`)
                                return true
                              } catch (err) {
                                toast.error('Failed to create client: ' + err.message)
                                return false
                              }
                            },
                            { alreadyDone: Boolean(createdClients[cKey]) },
                          )
                        }}
                        className="flex-1 py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer shadow-xs text-xs"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        {createdClients[msg.clientId || msg.id]
                          ? 'Client Created ✓'
                          : inFlightActions[`client:${msg.clientId || msg.id}`]
                            ? 'Creating...'
                            : 'Create Client Now'}
                      </button>

                      {(onOpenAddClient || onOpenEditClient) && (
                        <button
                          type="button"
                          onClick={() => {
                            const saved = createdClients[msg.clientId || msg.id]
                            const sanitized = sanitizeClientForEnglish(msg.data)
                            if (saved && onOpenEditClient) {
                              onOpenEditClient(typeof saved === 'object' ? saved : sanitized)
                            } else if (onOpenAddClient) {
                              onOpenAddClient(sanitized)
                            }
                          }}
                          className="py-2 px-3 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg font-semibold transition-colors text-xs cursor-pointer flex items-center gap-1"
                        >
                          {createdClients[msg.clientId || msg.id] ? (
                            <>
                              <ExternalLink className="w-3.5 h-3.5 text-blue-600" />
                              <span>Open Record</span>
                            </>
                          ) : (
                            'Open Form'
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* 4. Interactive Vendor Bill Card */}
                {msg.type === 'vendor_bill' && msg.data && (
                  <div className="mt-3 bg-gray-50 border border-gray-300 rounded-xl p-3 space-y-2.5 text-xs text-gray-800">
                    <div className="flex items-center justify-between border-b border-gray-200 pb-2">
                      <div>
                        <p className="font-bold text-gray-900 text-sm">{msg.data.vendorName}</p>
                        <p className="text-[11px] text-gray-500">
                          Bill #{msg.data.billNumber} • {msg.data.billDate}
                          {Number(msg.data.totalAmount) > 0
                            ? ` • ₹${Number(msg.data.totalAmount).toLocaleString('en-IN')}`
                            : ''}
                        </p>
                      </div>
                      <span className="px-2 py-0.5 bg-blue-100 text-blue-800 rounded text-[10px] font-bold">
                        OCR Scanned
                      </span>
                    </div>

                    {/* Extracted SKU Rows */}
                    <div className="space-y-1.5">
                      <p className="text-[10px] uppercase font-bold text-gray-500 tracking-wider">
                        Extracted Products:
                      </p>
                      {msg.data.items.length === 0 ? (
                        <p className="text-gray-500 italic">No recognized water products found.</p>
                      ) : (
                        msg.data.items.map((it, itemIdx) => (
                          <div
                            key={`${it.sku}-${itemIdx}`}
                            className="flex items-center justify-between bg-white p-2 rounded-lg border border-gray-200"
                          >
                            <div>
                              <span className="font-semibold text-gray-900">{it.sku}</span>
                              <span className="text-[10px] text-gray-400 block">
                                {it.unit}
                                {Number(it.rate) > 0 ? ` • ₹${Number(it.rate).toLocaleString('en-IN')}` : ''}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              {!inwardedBills[msg.id] && (
                                <button
                                  type="button"
                                  onClick={() => handleUpdateBillQty(msg.id, it.sku, -5)}
                                  className="w-6 h-6 rounded bg-gray-100 hover:bg-gray-200 flex items-center justify-center text-gray-700"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                              )}
                              <span className="font-bold text-sm w-8 text-center">{it.qty}</span>
                              {!inwardedBills[msg.id] && (
                                <button
                                  type="button"
                                  onClick={() => handleUpdateBillQty(msg.id, it.sku, 5)}
                                  className="w-6 h-6 rounded bg-gray-100 hover:bg-gray-200 flex items-center justify-center text-gray-700"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>

                    {/* Action Button */}
                    <div className="pt-2 space-y-1.5">
                      {inwardedBills[msg.id] ? (
                        <div className="w-full bg-emerald-50 border border-emerald-300 text-emerald-800 font-bold py-2 rounded-lg flex items-center justify-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          <span>Inwarded to Stock Ledger ✅</span>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(inwardedBills[msg.id] || inFlightActions[`bill:${msg.id}`])}
                          onClick={() => handleConfirmBillInward(msg.id, msg.data)}
                          className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2 px-3 rounded-lg flex items-center justify-center gap-1.5 shadow-sm transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          <Package className="w-4 h-4" />
                          <span>Confirm & Inward to Stock</span>
                        </button>
                      )}
                      {Number(msg.data.totalAmount) > 0 && (
                        loggedBillExpenses[msg.id] ? (
                          <div className="w-full bg-rose-50 border border-rose-200 text-rose-800 font-bold py-1.5 rounded-lg flex items-center justify-center gap-1 text-[11px]">
                            <CheckCircle2 className="w-3.5 h-3.5 text-rose-600" />
                            <span>Bill Expense Logged (₹{Number(msg.data.totalAmount).toLocaleString('en-IN')})</span>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={Boolean(inFlightActions[`bill_exp:${msg.id}`])}
                            onClick={() => handleLogVendorBillExpense(msg.id, msg.data)}
                            className="w-full bg-white hover:bg-rose-50 border border-rose-300 text-rose-700 font-bold py-1.5 px-3 rounded-lg flex items-center justify-center gap-1.5 text-[11px] transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            <IndianRupee className="w-3.5 h-3.5" />
                            <span>Log ₹{Number(msg.data.totalAmount).toLocaleString('en-IN')} Expense</span>
                          </button>
                        )
                      )}
                    </div>
                  </div>
                )}

                {/* 1.5. Interactive Retail Sales Batch Card */}
                {msg.type === 'retail_sales' && msg.data?.sales && (() => {
                  const isBatchDone = !!processedSalesBatches[msg.id]
                  const totalBatchQty = msg.data.sales.reduce(
                    (sum, s) =>
                      sum + (s.items || []).reduce((isum, it) => isum + Number(it.qty || 0), 0),
                    0
                  )
                  const totalBatchAmt = msg.data.sales.reduce(
                    (sum, s) => sum + Number(s.totalAmount || 0),
                    0
                  )

                  return (
                    <div className="mt-2.5 bg-gray-50 border border-gray-200 rounded-2xl p-2.5 space-y-2 text-xs text-gray-800 shadow-xs">
                      {/* Top Header with Instant 1-Tap Confirm Button */}
                      <div className="flex items-center justify-between gap-2 border-b border-gray-200 pb-2">
                        <div className="min-w-0">
                          <p className="font-black text-gray-900 text-xs flex items-center gap-1 truncate">
                            <Zap className="w-3.5 h-3.5 text-[#ff9900] shrink-0" />
                            <span>{msg.data.sales.length} Order{msg.data.sales.length !== 1 ? 's' : ''} Ready</span>
                          </p>
                          <p className="text-[10px] text-gray-500 font-semibold truncate">
                            {totalBatchQty} units • ₹{totalBatchAmt.toLocaleString('en-IN')} total
                          </p>
                        </div>

                        {!isBatchDone ? (
                          <span className="px-2 py-0.5 bg-amber-100 text-amber-800 rounded-full text-[9px] font-black uppercase tracking-wider shrink-0">
                            Ready
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded-full text-[9px] font-black uppercase tracking-wider flex items-center gap-1 shrink-0">
                            <Check size={10} /> Confirmed
                          </span>
                        )}
                      </div>

                      {/* Sales List */}
                      <div className="space-y-1.5 max-h-[340px] overflow-y-auto pr-0.5">
                        {msg.data.sales.length === 0 ? (
                          <p className="text-gray-400 italic text-center py-2 text-xs">No sales entries.</p>
                        ) : (
                          msg.data.sales.map((sale, sIdx) => {
                            const saleQtyTotal = (sale.items || []).reduce(
                              (sum, it) => sum + (Number(it.qty) || 0),
                              0
                            )

                            return (
                              <div
                                key={sale.id || sIdx}
                                className="bg-white p-2 rounded-xl border border-gray-100 shadow-2xs space-y-1.5 transition-all"
                              >
                                {/* Customer Header */}
                                <div className="flex items-center justify-between gap-1">
                                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                                    <span className="font-extrabold text-gray-900 text-xs truncate">
                                      {sale.clientName}
                                    </span>
                                    {sale.isConsolidatedRetail ? (
                                      <span className="px-1.5 py-0.2 rounded bg-blue-50 text-blue-700 text-[8px] font-black uppercase">
                                        Retail
                                      </span>
                                    ) : sale.isMatched ? (
                                      <span className="px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 text-[8px] font-black uppercase">
                                        Matched
                                      </span>
                                    ) : (
                                      <span className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-700 text-[8px] font-black uppercase">
                                        New
                                      </span>
                                    )}
                                    {sale.mobile && (
                                      <span className="text-[10px] text-gray-400 font-semibold truncate">
                                        ({sale.mobile})
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    {!isBatchDone && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          handleDeleteRetailSale(msg.id, sIdx)
                                        }}
                                        className="text-gray-400 hover:text-red-500 p-0.5 rounded transition-colors cursor-pointer"
                                        title="Remove"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {/* Delivery Date / Time / Address Badges */}
                                {(sale.date || sale.deliveryDate || sale.deliveryTime || sale.address || sale.mapLink) && (
                                  <div className="flex flex-wrap items-center gap-1 text-[10px] text-gray-700 bg-amber-50/70 p-1.5 rounded-lg border border-amber-200/60 font-semibold">
                                    {(sale.date || sale.deliveryDate) && (
                                      <span className="inline-flex items-center gap-1 font-black text-amber-900 bg-amber-100 px-1.5 py-0.5 rounded">
                                        📅 {sale.date || sale.deliveryDate}
                                      </span>
                                    )}
                                    {sale.deliveryTime && (
                                      <span className="inline-flex items-center gap-1 font-black text-blue-900 bg-blue-100 px-1.5 py-0.5 rounded">
                                        ⏰ {sale.deliveryTime}
                                      </span>
                                    )}
                                    {sale.address && (
                                      <span className="inline-flex items-center gap-1 text-gray-800 truncate max-w-[240px]" title={sale.address}>
                                        📍 {sale.address}
                                      </span>
                                    )}
                                    {sale.mapLink && (
                                      <a
                                        href={sale.mapLink}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        className="inline-flex items-center gap-0.5 font-black text-emerald-800 bg-emerald-100 hover:bg-emerald-200 px-1.5 py-0.5 rounded transition-colors"
                                        title={sale.mapLink}
                                      >
                                        📍 Map
                                      </a>
                                    )}
                                  </div>
                                )}

                                {/* Items in this sale (Distinct lines for different rates) */}
                                <div className="space-y-1 bg-gray-50/80 p-1.5 rounded-lg border border-gray-100">
                                  {sale.items.map((it, itIdx) => {
                                    const lineTotal = (Number(it.qty) || 0) * (Number(it.rate) || 0)
                                    return (
                                      <div
                                        key={`${it.sku}-${it.rate}-${itIdx}`}
                                        className="flex items-center justify-between text-xs py-0.5"
                                      >
                                        <div className="min-w-0 pr-1">
                                          <span className="font-bold text-gray-800 truncate block">
                                            {it.sku}
                                          </span>
                                          <div className="text-[10px] text-gray-500 font-semibold flex items-center flex-wrap gap-1">
                                            <span>{it.qty} {it.unit || 'cs'}</span>
                                            {!isBatchDone ? (
                                              <button
                                                type="button"
                                                onClick={async () => {
                                                  const newRateStr = await showPromptDialog({
                                                    title: `Edit Rate: ${it.sku}`,
                                                    message: 'Enter new rate per unit (₹):',
                                                    defaultValue: String(it.rate || 130),
                                                    inputType: 'number',
                                                    confirmText: 'Update Rate',
                                                  })
                                                  if (newRateStr !== null && newRateStr.trim() !== '') {
                                                    const parsed = parseFloat(newRateStr)
                                                    if (!isNaN(parsed) && parsed > 0) {
                                                      handleUpdateRetailSaleRate(msg.id, sIdx, itIdx, parsed)
                                                      toast.success(`Updated rate to ₹${parsed}`)
                                                    }
                                                  }
                                                }}
                                                className="px-1.5 py-0.2 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 font-bold text-[9px] inline-flex items-center gap-0.5 cursor-pointer border border-blue-200 transition-colors"
                                                title="Tap to edit rate"
                                              >
                                                <span>@ ₹{it.rate}</span>
                                                <Edit2 className="w-2.5 h-2.5 opacity-70" />
                                              </button>
                                            ) : (
                                              <span>{it.rate > 0 ? `@ ₹${it.rate}` : ''}</span>
                                            )}
                                            {lineTotal > 0 && <span>= ₹{lineTotal.toLocaleString('en-IN')}</span>}
                                          </div>
                                        </div>
                                        <div className="flex items-center gap-1 shrink-0">
                                          {!isBatchDone && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                handleUpdateRetailSaleQty(msg.id, sIdx, itIdx, -1)
                                              }
                                              className="w-4 h-4 rounded bg-gray-200 hover:bg-gray-300 flex items-center justify-center text-gray-700 cursor-pointer"
                                            >
                                              <Minus className="w-2.5 h-2.5" />
                                            </button>
                                          )}
                                          <span className="font-black text-xs w-5 text-center">
                                            {it.qty}
                                          </span>
                                          {!isBatchDone && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                handleUpdateRetailSaleQty(msg.id, sIdx, itIdx, 1)
                                              }
                                              className="w-4 h-4 rounded bg-gray-200 hover:bg-gray-300 flex items-center justify-center text-gray-700 cursor-pointer"
                                            >
                                              <Plus className="w-2.5 h-2.5" />
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    )
                                  })}
                                </div>

                                {/* Payment Mode & Total */}
                                <div className="flex items-center justify-between pt-1 border-t border-gray-100">
                                  <div className="flex items-center gap-1">
                                    {[
                                      { id: 'cash', label: 'Cash' },
                                      { id: 'online', label: 'UPI' },
                                      { id: 'credit', label: 'Udhar' },
                                    ].map((mode) => {
                                      const isActive = sale.paymentMode === mode.id
                                      return (
                                        <button
                                          key={mode.id}
                                          type="button"
                                          disabled={isBatchDone}
                                          onClick={() => handleTogglePaymentMode(msg.id, sIdx, mode.id)}
                                          className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase transition-all cursor-pointer ${
                                            isActive
                                              ? mode.id === 'cash'
                                                ? 'bg-emerald-600 text-white'
                                                : mode.id === 'online'
                                                  ? 'bg-blue-600 text-white'
                                                  : 'bg-amber-500 text-white'
                                              : 'bg-gray-100 text-gray-500 hover:bg-gray-200'
                                          }`}
                                        >
                                          {mode.label}
                                        </button>
                                      )
                                    })}
                                  </div>

                                  <div className="text-right">
                                    <span className="text-xs font-black text-gray-900">
                                      {sale.totalAmount > 0
                                        ? `₹${sale.totalAmount.toLocaleString('en-IN')}`
                                        : `${saleQtyTotal} box`}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            )
                          })
                        )}
                      </div>

                      {/* Bottom Action Button */}
                      <div className="pt-1">
                        {isBatchDone ? (
                          <button
                            type="button"
                            onClick={() => {
                              onNavigateTab?.('orders')
                              onClose()
                            }}
                            className="w-full bg-emerald-50 border border-emerald-300 text-emerald-800 font-black py-2 rounded-xl flex items-center justify-center gap-1.5 text-xs active:scale-98 transition-all cursor-pointer"
                          >
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                            <span>Orders Confirmed! View in Orders Tab ➔</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={loading || isBatchDone || Boolean(inFlightActions[`sales:${msg.id}`]) || msg.data.sales.length === 0}
                            onClick={() => handleConfirmRetailSales(msg.id, msg.data)}
                            className="w-full bg-[#131921] hover:bg-black text-[#ff9900] font-black py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 shadow-sm transition-all text-xs uppercase tracking-wider cursor-pointer disabled:opacity-50"
                          >
                            <Zap className="w-3.5 h-3.5" />
                            <span>Confirm & Log Orders (₹{totalBatchAmt.toLocaleString('en-IN')})</span>
                          </button>
                        )}
                      </div>

                      {/* Small Feedback Button */}
                      <div className="flex items-center justify-between text-[10px] text-gray-400 px-1 pt-0.5">
                        <span className="truncate">Catering & Retail Orders</span>
                        <button
                          type="button"
                          onClick={() => handleOpenFeedbackForMessage(msg)}
                          className="hover:text-amber-700 text-gray-500 flex items-center gap-1 font-bold cursor-pointer"
                          title="Submit feedback or correction on this AI result"
                        >
                          <MessageSquarePlus size={12} className="text-[#ff9900]" />
                          <span>Feedback</span>
                        </button>
                      </div>
                    </div>
                  )
                })()}

                {/* 1.5 Interactive Staff Cash & Accounts Entries Card */}
                {msg.type === 'accounts_cash' && msg.data && (() => {
                  const entries = msg.data.entries || []
                  const totalAmt = entries.reduce((s, e) => s + Number(e.amount || 0), 0)
                  const isBatchDone = processedSalesBatches[msg.id]
                  const isOnlyExpenseCard = entries.length > 0 && entries.every((e) => e.type === 'expense')

                  return (
                    <div
                      className="mt-2.5 bg-white border border-blue-200 rounded-2xl p-2.5 space-y-2 text-xs shadow-xs transition-all"
                    >
                      {/* Top Header with 1-Tap Confirm */}
                      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-gray-100">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="p-1 rounded-lg bg-blue-50 text-blue-600 font-black shrink-0">
                            <ArrowRightLeft className="w-3.5 h-3.5" />
                          </span>
                          <div className="min-w-0">
                            <span className="text-[11px] font-black uppercase text-gray-800 tracking-tight block">
                              {isOnlyExpenseCard ? 'Expense Card' : 'Handover Card'}
                            </span>
                            <span className="text-[10px] text-gray-500 font-bold block truncate">
                              {entries.length} {entries.length === 1 ? 'entry' : 'entries'} • ₹{totalAmt.toLocaleString('en-IN')}
                            </span>
                          </div>
                        </div>

                        {!isBatchDone ? (
                          <span className="text-[10px] font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full uppercase tracking-wide shrink-0">
                            Ready
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full flex items-center gap-1">
                            <Check className="w-3 h-3 text-emerald-600" /> Logged
                          </span>
                        )}
                      </div>

                      {/* Entries List */}
                      <div className="space-y-1.5 max-h-60 overflow-y-auto no-scrollbar">
                        {entries.length === 0 ? (
                          <p className="text-[11px] text-gray-400 text-center py-2">No entries detected.</p>
                        ) : (
                          entries.map((entry, eIdx) => {
                            const isTransfer = entry.type === 'transfer'
                            const isCollection = entry.type === 'collection'
                            const isExpense = entry.type === 'expense'

                            const fromMeta = getAccountMeta(entry.fromAccount || 'counter')
                            const toMeta = getAccountMeta(entry.toAccount || 'counter')
                            const acctMeta = getAccountMeta(entry.accountId || 'counter')

                            return (
                              <div
                                key={eIdx}
                                className="bg-gray-50/80 border border-gray-200/70 rounded-xl p-2 flex items-center justify-between gap-2"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded tracking-wide shrink-0 ${
                                      isTransfer
                                        ? 'bg-blue-100 text-blue-800'
                                        : isCollection
                                          ? 'bg-emerald-100 text-emerald-800'
                                          : 'bg-rose-100 text-rose-800'
                                    }`}
                                  >
                                    {isTransfer ? 'Handover' : isCollection ? 'Collection' : 'Expense'}
                                  </span>

                                  <div className="min-w-0">
                                    <div className="text-[11px] font-black text-gray-800 truncate">
                                      {isTransfer && `${fromMeta.shortLabel} ➔ ${toMeta.shortLabel}`}
                                      {isCollection && `${entry.clientName || 'Customer'} ➔ ${acctMeta.shortLabel}`}
                                      {isExpense && `${acctMeta.shortLabel} • ${entry.category || 'Expense'}`}
                                    </div>
                                    {entry.notes && (
                                      <p className="text-[10px] text-gray-400 truncate">{entry.notes}</p>
                                    )}
                                    {isExpense && !isBatchDone && (
                                      <div
                                        role="presentation"
                                        className="flex flex-wrap gap-1 mt-1"
                                        onClick={(e) => e.stopPropagation()}
                                        onKeyDown={(e) => e.stopPropagation()}
                                      >
                                        <select
                                          aria-label="Expense account"
                                          value={entry.accountId || 'counter'}
                                          onChange={(e) => handleUpdateAccountEntry(msg.id, eIdx, { accountId: e.target.value })}
                                          className="text-[10px] bg-white border border-gray-200 rounded px-1.5 py-0.5 font-semibold text-gray-700"
                                        >
                                          {DEFAULT_ACCOUNTS.map((acc) => (
                                            <option key={acc.id} value={acc.id}>
                                              {acc.name}
                                            </option>
                                          ))}
                                        </select>
                                        <select
                                          aria-label="Expense category"
                                          value={entry.category || 'Miscellaneous'}
                                          onChange={(e) => handleUpdateAccountEntry(msg.id, eIdx, { category: e.target.value })}
                                          className="text-[10px] bg-white border border-gray-200 rounded px-1.5 py-0.5 font-semibold text-gray-700"
                                        >
                                          {Array.from(
                                            new Set([
                                              ...(Array.isArray(expenseCategories) && expenseCategories.length > 0
                                                ? expenseCategories
                                                : [
                                                    'Fuel / Transport',
                                                    'Loading / Labor',
                                                    'Maintenance',
                                                    'Food & Refreshments',
                                                    'Salary',
                                                    'Staff Advance',
                                                    'Raw Material',
                                                    'Packaging',
                                                    'Rent',
                                                    'Electricity',
                                                  ]),
                                              ...(entry.category ? [entry.category] : []),
                                              'Miscellaneous',
                                            ]),
                                          ).map((cat) => (
                                            <option key={cat} value={cat}>{cat}</option>
                                          ))}
                                          </select>
                                          {/fuel|petrol|diesel|transport/i.test(entry.category || '') && (
                                            <input
                                              type="number"
                                              aria-label="Odometer KM"
                                              placeholder="Start KM"
                                              value={entry.startKm ?? ''}
                                              onChange={(e) =>
                                                handleUpdateAccountEntry(msg.id, eIdx, {
                                                  startKm: e.target.value === '' ? '' : Number(e.target.value),
                                                })
                                              }
                                              className="w-20 text-[10px] bg-white border border-gray-200 rounded px-1.5 py-0.5 font-semibold text-gray-700"
                                            />
                                          )}
                                        </div>
                                    )}
                                  </div>
                                </div>

                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="text-xs font-black text-gray-900">
                                    ₹{Number(entry.amount || 0).toLocaleString('en-IN')}
                                  </span>
                                  {!isBatchDone && (
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteAccountEntry(msg.id, eIdx)}
                                      className="text-gray-400 hover:text-rose-600 p-0.5 rounded cursor-pointer transition-colors"
                                      title="Remove entry"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            )
                          })
                        )}
                      </div>

                      {/* Bottom Action Button */}
                      <div className="pt-1">
                        {isBatchDone ? (
                          <button
                            type="button"
                            onClick={() => {
                              onNavigateTab?.('accounts')
                              onClose()
                            }}
                            className="w-full bg-emerald-50 border border-emerald-300 text-emerald-800 font-black py-2 rounded-xl flex items-center justify-center gap-1.5 text-xs active:scale-98 transition-all cursor-pointer"
                          >
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                            <span>Entries Logged! View in Accounts ➔</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={loading || isBatchDone || Boolean(inFlightActions[`accounts:${msg.id}`]) || entries.length === 0}
                            onClick={() => handleConfirmAccountEntries(msg.id, msg.data)}
                            className="w-full bg-[#131921] hover:bg-black text-[#ff9900] font-black py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 shadow-sm transition-all text-xs uppercase tracking-wider cursor-pointer disabled:opacity-50"
                          >
                            <Zap className="w-3.5 h-3.5" />
                            <span>Confirm & Log Entries (₹{totalAmt.toLocaleString('en-IN')})</span>
                          </button>
                        )}
                      </div>

                      {/* Small Feedback Button */}
                      <div className="flex items-center justify-between text-[10px] text-gray-400 px-1 pt-0.5">
                        <span className="truncate">Accounts & Cash Entries</span>
                        <button
                          type="button"
                          onClick={() => handleOpenFeedbackForMessage(msg)}
                          className="hover:text-amber-700 text-gray-500 flex items-center gap-1 font-bold cursor-pointer"
                          title="Submit feedback or correction on this AI result"
                        >
                          <MessageSquarePlus size={12} className="text-[#ff9900]" />
                          <span>Feedback</span>
                        </button>
                      </div>
                    </div>
                  )
                })()}

                {/* 2. Interactive Stock Summary Card */}
                {msg.type === 'stock_summary' && msg.data && (
                  <div className="mt-3 bg-gray-50 border border-gray-200 rounded-xl p-3 space-y-2 text-xs">
                    {Array.isArray(msg.data.stockItems) && msg.data.stockItems.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {msg.data.stockItems.map((item) => (
                          <div
                            key={item.sku}
                            className="bg-white p-2 rounded-lg border border-gray-200 flex items-center justify-between"
                          >
                            <div>
                              <span className="font-bold text-gray-900 block">{item.label}</span>
                              <span className="text-[10px] text-gray-400">{item.unit}</span>
                            </div>
                            <span
                              className="font-extrabold text-sm px-2 py-0.5 rounded"
                              style={{ color: item.color }}
                            >
                              {item.qty}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {Array.isArray(msg.data.movements) && msg.data.movements.length > 0 && (
                      <div className="space-y-1 pt-1 border-t border-gray-200">
                        <p className="text-[10px] font-black uppercase text-gray-500">
                          Recent {msg.data.movementType || 'Stock'} Entries
                        </p>
                        {msg.data.movements.map((m) => (
                          <div
                            key={m.id}
                            className="bg-white px-2.5 py-1.5 rounded-lg border border-gray-200 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <p className="font-bold text-gray-900 truncate">{m.narration}</p>
                              <p className="text-[10px] text-gray-500 truncate">{m.sku} • {m.date}</p>
                            </div>
                            <span className={`font-black shrink-0 ${m.qty >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                              {m.qty >= 0 ? '+' : ''}{m.qty}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="pt-1 flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onNavigateTab?.('stock')
                          onClose()
                        }}
                        className="flex-1 bg-gray-200 hover:bg-gray-300 text-gray-800 font-bold py-1.5 px-2 rounded-lg text-center transition-colors"
                      >
                        Open Stock Ledger
                      </button>
                    </div>
                  </div>
                )}

                {/* 3. Interactive Pending Orders Card (Compact 2-line layout, icon-only) */}
                {msg.type === 'orders_list' && msg.data?.orders?.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {msg.data.orders.map((ord) => {
                      const ordQty = getOrderBoxes(ord)
                      const ordSku = ord.sku || ord.items?.[0]?.sku || ord.product || '200ml'
                      const isOrdDelivered = String(ord.status || '').toLowerCase() === 'delivered'
                      const ordDate = ord.deliveryDate || ord.date || ''
                      return (
                      <div
                        key={ord.id}
                        className="bg-white border border-gray-200 rounded-lg p-2 text-xs space-y-1 shadow-2xs hover:shadow-xs transition-all"
                      >
                        <div className="flex items-center justify-between gap-1 min-w-0">
                          <span className="font-bold text-gray-900 truncate">
                            {ord.clientName || ord.customer || ord.name || 'Customer'}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <span className="text-[10px] px-1.5 py-0.2 rounded font-bold bg-amber-100 text-amber-800 uppercase">
                              {ordQty}x {ordSku}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-1 pt-0.5">
                          <span className="text-[10px] text-gray-500 truncate flex-1">
                            {ordDate ? `📅 ${ordDate}${ord.address ? ` • 📍 ${ord.address}` : ''}` : ord.address ? `📍 ${ord.address}` : `⏰ ${ord.time || 'Today'}`}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            {!isOrdDelivered && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                handleDeliverOrder(ord)
                              }}
                              aria-label="Mark Delivered"
                              title="Mark Delivered"
                              className="h-6 w-6 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 flex items-center justify-center transition-colors cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            )}
                            {onOpenOrderModal && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onOpenOrderModal(ord)
                                  onClose()
                                }}
                                aria-label="Edit Order"
                                title="View or edit order"
                                className="h-6 w-6 rounded bg-gray-100 hover:bg-gray-200 text-gray-700 flex items-center justify-center transition-colors cursor-pointer"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {onShareInvoice && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onShareInvoice(ord)
                                }}
                                aria-label="Invoice PDF"
                                title="Invoice PDF"
                                className="h-6 w-6 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 flex items-center justify-center transition-colors cursor-pointer"
                              >
                                <FileText className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                handleShareOrderWhatsApp(ord)
                              }}
                              aria-label="WhatsApp"
                              title="Send WhatsApp update"
                              className="h-6 w-6 rounded bg-green-600 hover:bg-green-700 text-white flex items-center justify-center transition-colors cursor-pointer"
                            >
                              <MessageSquare className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                      )
                    })}
                  </div>
                )}

                {/* 3.8. Interactive Clients Directory Card */}
                {msg.type === 'clients_list' && Array.isArray(msg.data?.clients) && msg.data.clients.length > 0 && (
                  <div className="mt-3 space-y-2">
                    {msg.data.clients.map((cli) => {
                      const cName = cli.displayName || cli.name || 'Unnamed Client'
                      const cMobile = (cli.mobile || cli.phone || '').replace(/\D/g, '')
                      const cLoc = cli.location || cli.address || ''
                      const cRate = Number(cli.rate) || 0
                      const cDue = Number(cli.outstanding ?? cli.balance ?? 0)

                      return (
                        <div
                          key={cli.id || cName}
                          className="bg-gray-50 border border-gray-200 rounded-xl p-2.5 text-xs transition-all hover:border-blue-300"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <p className="font-bold text-gray-900 truncate">{cName}</p>
                                {cli.active === false ? (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-gray-200 text-gray-600 font-bold">
                                    Inactive
                                  </span>
                                ) : (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-green-100 text-green-700 font-bold">
                                    Active
                                  </span>
                                )}
                                {cli.isRegular && (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-orange-100 text-orange-700 font-bold">
                                    Regular
                                  </span>
                                )}
                                {cli.isDefaulter && (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-bold">
                                    Defaulter
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2 mt-0.5 text-[11px] text-gray-600 flex-wrap">
                                {cMobile && (
                                  <span className="font-semibold text-gray-700">📱 {cMobile}</span>
                                )}
                                {cRate > 0 && (
                                  <span className="font-bold text-blue-700">₹{cRate}/box</span>
                                )}
                                {cDue > 0 && (
                                  <span className="font-bold text-rose-600">Due: ₹{cDue.toLocaleString('en-IN')}</span>
                                )}
                              </div>
                              {cLoc && (
                                <p className="text-[10px] text-gray-500 truncate mt-0.5">📍 {cLoc}</p>
                              )}
                              {cli.notes && (
                                <p className="text-[10px] text-purple-700 italic truncate mt-0.5">📝 {cli.notes}</p>
                              )}
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  handleSend(`Book order for ${cName}`)
                                }}
                                className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white font-bold text-[10px] transition-colors cursor-pointer"
                              >
                                Order
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  handleSend(`Send bill to ${cName}`)
                                }}
                                className="px-2 py-1 rounded bg-gray-200 hover:bg-gray-300 text-gray-800 font-bold text-[10px] transition-colors cursor-pointer"
                              >
                                Bill
                              </button>
                              {(onOpenEditClient || onNavigateTab) && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    if (onOpenEditClient) {
                                      onOpenEditClient(cli)
                                    } else if (onNavigateTab) {
                                      onNavigateTab('clients')
                                      onClose?.()
                                    }
                                  }}
                                  className="px-2 py-1 rounded bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 font-bold text-[10px] transition-colors cursor-pointer"
                                >
                                  Edit
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                {/* 4. Interactive Outstanding Balances Card */}
                {msg.type === 'outstanding_list' && msg.data?.clients?.length > 0 && (
                  <div className="mt-3 space-y-2">
                    {msg.data.clients.map((cli) => (
                      <div
                        key={cli.id}
                        className="bg-gray-50 border border-gray-200 rounded-xl p-2.5 text-xs flex items-center justify-between transition-all"
                      >
                        <div>
                          <p className="font-bold text-gray-900">{cli.name}</p>
                          <p className="text-[10px] text-red-600 font-bold">
                            ₹{Number(cli.outstanding ?? cli.balance ?? 0).toLocaleString()} Pending
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            onOpenPaymentModal?.(cli)
                            onClose()
                          }}
                          className="bg-amz-navy hover:bg-black text-[#ff9900] font-bold py-1 px-2.5 rounded text-[11px] transition-colors"
                        >
                          Record Payment
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* 5. Interactive Accounts / Staff Cash Custody Card */}
                {msg.type === 'accounts_summary' && msg.data?.balances && (() => {
                  const custodyList =
                    Array.isArray(msg.data.custodyEntries) && msg.data.custodyEntries.length > 0
                      ? msg.data.custodyEntries
                      : getCustodyAccountEntries(msg.data.balances)
                  return (
                  <div className="mt-3 bg-gray-50 border border-gray-200 rounded-xl p-3 space-y-2.5 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      {custodyList.map((entry, idx) => (
                        <div
                          key={entry.id}
                          className={`bg-white p-2 rounded-lg border flex flex-col justify-between ${
                            idx % 2 === 0 ? 'border-blue-100' : 'border-purple-100'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className={`font-extrabold ${idx % 2 === 0 ? 'text-blue-700' : 'text-purple-700'}`}>
                              {entry.label}
                            </span>
                            <span className={`w-2 h-2 rounded-full ${idx % 2 === 0 ? 'bg-blue-600' : 'bg-purple-600'}`} />
                          </div>
                          <span className={`text-sm font-black mt-1 ${idx % 2 === 0 ? 'text-blue-800' : 'text-purple-800'}`}>
                            ₹{Number(entry.balance || 0).toLocaleString('en-IN')}
                          </span>
                          <span className="text-[9px] text-gray-400 font-semibold">Staff Custody</span>
                        </div>
                      ))}

                      <div className="bg-white p-2 rounded-lg border border-emerald-100 flex flex-col justify-between">
                        <div className="flex items-center justify-between">
                          <span className="font-extrabold text-emerald-700">Counter</span>
                          <span className="w-2 h-2 rounded-full bg-emerald-600" />
                        </div>
                        <span className="text-sm font-black text-emerald-800 mt-1">
                          ₹{Number(msg.data.balances.counter || 0).toLocaleString('en-IN')}
                        </span>
                        <span className="text-[9px] text-gray-400 font-semibold">Drawer Cash</span>
                      </div>

                      <div className="bg-white p-2 rounded-lg border border-orange-100 flex flex-col justify-between">
                        <div className="flex items-center justify-between">
                          <span className="font-extrabold text-orange-700">Bank / UPI</span>
                          <span className="w-2 h-2 rounded-full bg-orange-600" />
                        </div>
                        <span className="text-sm font-black text-orange-800 mt-1">
                          ₹{Number(msg.data.balances.bank || 0).toLocaleString('en-IN')}
                        </span>
                        <span className="text-[9px] text-gray-400 font-semibold">Bank Balance</span>
                      </div>
                    </div>

                    <div className="pt-1 flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onNavigateTab?.('accounts')
                          onClose()
                        }}
                        className="flex-1 bg-[#131921] hover:bg-black text-white font-bold py-1.5 px-2.5 rounded-lg text-center transition-colors text-[11px]"
                      >
                        Manage Accounts & Handovers ➔
                      </button>
                    </div>
                  </div>
                  )
                })()}

                {/* 5B. Interactive Staff Order Delivery Reminder Card */}
                {msg.type === 'staff_order_reminder' && msg.data && (() => {
                  const currentReminderText =
                    editingReminderTexts[msg.id] !== undefined
                      ? editingReminderTexts[msg.id]
                      : (msg.data.message || '')
                  const isEditing = Boolean(editingReminderIds[msg.id])
                  const sentStatus = sentOrderReminders[msg.id]
                  const isSendingThis = sendingReminderId === msg.id

                  const handleSendMacroDroidSms = async () => {
                    const daytime = checkIsDayTime()
                    if (!daytime.isDayTime) {
                      const confirmSend = await showConfirmDialog({
                        title: `Outside Daytime Hours (${daytime.istTimeStr})`,
                        message: `Daytime is 9:00 AM – 8:00 PM IST to avoid disturbing staff at night.\n\nDo you want to send SMS to ${msg.data.assignedStaffName} anyway?`,
                        confirmText: 'Send SMS Anyway',
                        cancelText: 'Cancel',
                        variant: 'warning',
                      })
                      if (!confirmSend) return
                    }

                    try {
                      setSendingReminderId(msg.id)
                      await sendBackgroundSms({
                        phone: msg.data.staffPhone,
                        message: currentReminderText,
                      })
                      setSentOrderReminders((prev) => ({ ...prev, [msg.id]: 'sms' }))
                      toast.success(
                        `Delivery reminder sent to ${msg.data.assignedStaffName} via MacroDroid! 📲`,
                        { icon: '📲' }
                      )
                    } catch (err) {
                      toast.error('Failed to send SMS: ' + err.message)
                    } finally {
                      setSendingReminderId(null)
                    }
                  }

                  const handleOpenWhatsApp = () => {
                    const cleanPhone = normalizeIndianPhone(msg.data.staffPhone)
                    const waUrl = `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(currentReminderText)}`
                    window.open(waUrl, '_blank')
                    setSentOrderReminders((prev) => ({ ...prev, [msg.id]: 'whatsapp' }))
                    toast.success(`Opened WhatsApp for ${msg.data.assignedStaffName}! 💬`, { icon: '💬' })
                  }

                  const handleCopyReminder = () => {
                    navigator.clipboard.writeText(currentReminderText)
                    toast.success('Reminder copied to clipboard! 📋', { icon: '📋' })
                  }

                  return (
                    <div className="mt-2 bg-white border border-amber-300 rounded-lg p-2 text-xs space-y-1.5 shadow-2xs">
                      {/* Compact header bar with responsive wrap */}
                      <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="max-w-full truncate px-1.5 py-0.5 rounded text-[9px] font-black uppercase bg-amber-100 text-amber-900 border border-amber-200">
                            📲 Remind {msg.data.assignedStaffName || getAvailableStaffDirectory()[0]?.name || 'Staff'}
                          </span>
                          <span className="font-bold text-gray-900 truncate text-[11px]">
                            {Array.isArray(msg.data.orders) && msg.data.orders.length > 0
                              ? `${msg.data.orders[0].clientName || 'Customer'} (${msg.data.orders[0].qty || 1}x ${msg.data.orders[0].sku || '200ml'}${msg.data.orders.length > 1 ? ` +${msg.data.orders.length - 1}` : ''})`
                              : 'Delivery Reminder'}
                          </span>
                          <span
                            className="shrink-0 text-[10px]"
                            title={msg.data.daytimeCheck?.isDayTime ? 'Safe Daytime' : 'Night Held'}
                          >
                            {msg.data.daytimeCheck?.isDayTime ? '☀️' : '🌙'}
                          </span>
                        </div>

                        {/* Direct action buttons (strictly 2-3 words / icons) */}
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={isSendingThis || msg.data.noOrders}
                            onClick={handleSendMacroDroidSms}
                            aria-label="Send SMS"
                            title="Send SMS via MacroDroid"
                            className={`px-2 py-0.5 rounded text-[11px] font-bold transition-all shadow-2xs flex items-center gap-0.5 cursor-pointer ${
                              sentStatus === 'sms'
                                ? 'bg-emerald-600 text-white'
                                : 'bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-700 hover:to-orange-700 text-white'
                            } ${isSendingThis ? 'opacity-70 cursor-wait' : ''} ${msg.data.noOrders ? 'opacity-50 cursor-not-allowed' : ''}`}
                          >
                            {isSendingThis ? (
                              <Loader2 size={11} className="animate-spin" />
                            ) : sentStatus === 'sms' ? (
                              <CheckCircle2 size={11} />
                            ) : (
                              <Send size={11} />
                            )}
                            <span>{sentStatus === 'sms' ? 'Sent' : 'SMS'}</span>
                          </button>

                          <button
                            type="button"
                            disabled={msg.data.noOrders}
                            onClick={handleOpenWhatsApp}
                            aria-label="WhatsApp"
                            title="Open WhatsApp"
                            className="px-2 py-0.5 rounded text-[11px] font-bold bg-green-600 hover:bg-green-700 text-white transition-colors shadow-2xs flex items-center gap-0.5 cursor-pointer"
                          >
                            <MessageCircle size={11} />
                            <span>WhatsApp</span>
                          </button>

                          <button
                            type="button"
                            onClick={handleCopyReminder}
                            aria-label="Copy message"
                            title="Copy reminder text"
                            className="h-6 w-6 rounded bg-gray-100 hover:bg-gray-200 text-gray-700 flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <Copy size={11} />
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setEditingReminderIds((prev) => ({
                                ...prev,
                                [msg.id]: !prev[msg.id],
                              }))
                            }
                            aria-label="Edit text"
                            title="Edit text"
                            className="h-6 w-6 rounded bg-gray-100 hover:bg-gray-200 text-gray-700 flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <Edit2 size={11} />
                          </button>
                        </div>
                      </div>

                      {/* Optional inline text edit area (only shown if user clicks edit) */}
                      {isEditing && (
                        <div className="pt-1.5 border-t border-amber-200/60 space-y-1">
                          <textarea
                            value={currentReminderText}
                            onChange={(e) =>
                              setEditingReminderTexts((prev) => ({
                                ...prev,
                                [msg.id]: e.target.value,
                              }))
                            }
                            rows={2}
                            className="w-full text-[11px] font-sans border border-amber-300 rounded p-1.5 focus:outline-none focus:ring-1 focus:ring-amber-500 bg-amber-50/30"
                          />
                        </div>
                      )}
                    </div>
                  )
                })()}

                {/* 6. Interactive Staff Task Assignment Draft Card (Ultra-compact 2-line card) */}
                {msg.type === 'staff_task_draft' && msg.data && (() => {
                  const currentDraftText =
                    editingDraftTexts[msg.id] !== undefined
                      ? editingDraftTexts[msg.id]
                      : (msg.data.text || '')
                  const isEditingDraft = Boolean(editingDraftIds[msg.id])
                  const draftPreviewMsg = buildNewTaskAssignmentMessage({
                    staffName: msg.data.assignedStaffName,
                    taskText: currentDraftText,
                    dueDateStr: msg.data.targetLabel || 'Today',
                  })

                  return (
                    <div
                      className="mt-2 bg-white border border-teal-200 rounded-xl p-2 space-y-1 text-xs text-gray-800 shadow-2xs transition-all"
                    >
                      {/* Line 1: Staff, Target, Day/Night & Action Buttons */}
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="max-w-full truncate px-1.5 py-0.5 rounded text-[10px] font-black uppercase bg-teal-100 text-teal-800">
                            👤 {msg.data.assignedStaffName}
                          </span>
                          <span className="text-[10px] text-gray-500 font-semibold">
                            🎯 {msg.data.targetLabel || 'Today'}
                          </span>
                          <span
                            className="shrink-0 text-[10px] cursor-help"
                            title={
                              msg.data.daytimeCheck?.isDayTime
                                ? `☀️ Safe to SMS (${msg.data.daytimeCheck?.istTimeStr || 'IST'})`
                                : `🌙 Night - SMS held (${msg.data.daytimeCheck?.istTimeStr || 'IST'})`
                            }
                          >
                            {msg.data.daytimeCheck?.isDayTime ? '☀️' : '🌙'}
                          </span>
                        </div>

                        {!createdTasks[msg.id] ? (
                          <div className="flex items-center gap-1 shrink-0">
                            {/* WhatsApp */}
                            <button
                              type="button"
                              aria-label="WhatsApp"
                              title="Save & WhatsApp"
                              onClick={async () => {
                                try {
                                  const created = await addStaffJob({
                                    text: currentDraftText,
                                    assignedTo: msg.data.assignedTo,
                                    assignedStaffName: msg.data.assignedStaffName,
                                    staffPhone: msg.data.staffPhone,
                                    dueDate: msg.data.dueDate,
                                    isFollowUp: msg.data.isFollowUp,
                                    sendNotificationSms: false,
                                  })
                                  const waUrl = buildTaskWhatsAppUrl({
                                    staffPhone: msg.data.staffPhone,
                                    message: draftPreviewMsg,
                                  })
                                  if (waUrl) {
                                    window.open(waUrl, '_blank')
                                  }
                                  if (created?.id) {
                                    await recordTaskFollowUpHistory({
                                      taskId: created.id,
                                      staffName: msg.data.assignedStaffName,
                                      message: draftPreviewMsg,
                                      channel: 'whatsapp',
                                      followUpCount: 0,
                                    })
                                  }
                                  setCreatedTasks((prev) => ({ ...prev, [msg.id]: true }))
                                  toast.success(`Task saved & WhatsApp opened for ${msg.data.assignedStaffName}!`, { icon: '💬' })
                                } catch (err) {
                                  toast.error('Failed to assign task: ' + err.message)
                                }
                              }}
                              className="h-6 w-6 rounded bg-emerald-600 hover:bg-emerald-700 text-white flex items-center justify-center transition-colors cursor-pointer shadow-2xs"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                            </button>

                            {/* SMS */}
                            <button
                              type="button"
                              aria-label="SMS"
                              title="Save & Send SMS"
                              onClick={async () => {
                                const daytime = checkIsDayTime()
                                let force = false
                                if (!daytime.isDayTime) {
                                  const confirmSend = await showConfirmDialog({
                                    title: `Outside Daytime Hours (${daytime.istTimeStr})`,
                                    message: `Daytime is 9:00 AM – 8:00 PM IST to avoid disturbing staff at night.\n\nDo you want to send SMS to ${msg.data.assignedStaffName} anyway?`,
                                    confirmText: 'Send SMS Anyway',
                                    cancelText: 'Cancel',
                                    variant: 'warning',
                                  })
                                  if (!confirmSend) return
                                  force = true
                                }
                                try {
                                  await addStaffJob({
                                    text: currentDraftText,
                                    assignedTo: msg.data.assignedTo,
                                    assignedStaffName: msg.data.assignedStaffName,
                                    staffPhone: msg.data.staffPhone,
                                    dueDate: msg.data.dueDate,
                                    isFollowUp: msg.data.isFollowUp,
                                    sendNotificationSms: true,
                                    forceOutsideDaytime: force,
                                  })
                                  setCreatedTasks((prev) => ({ ...prev, [msg.id]: true }))
                                  toast.success(
                                    `Task assigned & SMS sent to ${msg.data.assignedStaffName}!`,
                                    { icon: '📲' }
                                  )
                                } catch (err) {
                                  toast.error('Failed to assign task: ' + err.message)
                                }
                              }}
                              className="h-6 w-6 rounded bg-teal-600 hover:bg-teal-700 text-white flex items-center justify-center transition-colors cursor-pointer shadow-2xs"
                            >
                              <Send className="w-3.5 h-3.5" />
                            </button>

                            {/* Save Only */}
                            <button
                              type="button"
                              aria-label="Save"
                              title="Save to Board"
                              onClick={async () => {
                                try {
                                  await addStaffJob({
                                    text: currentDraftText,
                                    assignedTo: msg.data.assignedTo,
                                    assignedStaffName: msg.data.assignedStaffName,
                                    staffPhone: msg.data.staffPhone,
                                    dueDate: msg.data.dueDate,
                                    isFollowUp: msg.data.isFollowUp,
                                    sendNotificationSms: false,
                                  })
                                  setCreatedTasks((prev) => ({ ...prev, [msg.id]: true }))
                                  toast.success(`Task assigned to ${msg.data.assignedStaffName}!`, { icon: '📋' })
                                } catch (err) {
                                  toast.error('Failed to create task: ' + err.message)
                                }
                              }}
                              className="h-6 w-6 rounded bg-gray-900 hover:bg-black text-white flex items-center justify-center transition-colors cursor-pointer shadow-2xs"
                            >
                              <Check className="w-3.5 h-3.5 text-teal-400" />
                            </button>
                          </div>
                        ) : (
                          <span className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-green-100 text-green-700 flex items-center gap-1">
                            <CheckCircle2 className="w-3 h-3" /> Saved
                          </span>
                        )}
                      </div>

                      {/* Line 2: Editable Task Text with Inline Edit Toggle */}
                      {isEditingDraft ? (
                        <div className="flex items-center gap-1.5 pt-0.5">
                          <input
                            type="text"
                            value={currentDraftText}
                            onChange={(e) =>
                              setEditingDraftTexts((prev) => ({ ...prev, [msg.id]: e.target.value }))
                            }
                            placeholder="Enter task text..."
                            className="flex-1 px-2 py-0.5 bg-gray-50 rounded border border-teal-300 text-gray-900 font-semibold text-xs focus:outline-none focus:ring-1 focus:ring-teal-500"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setEditingDraftIds((prev) => ({ ...prev, [msg.id]: false }))
                            }
                            className="px-2 py-0.5 bg-teal-600 text-white text-[10px] font-bold rounded cursor-pointer transition-colors shrink-0"
                          >
                            ✓ Done
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-1.5 pt-0.5 text-gray-900 font-semibold text-xs">
                          <span className="truncate flex-1">"{currentDraftText}"</span>
                          {!createdTasks[msg.id] && (
                            <button
                              type="button"
                              onClick={() =>
                                setEditingDraftIds((prev) => ({ ...prev, [msg.id]: true }))
                              }
                              className="text-gray-400 hover:text-teal-600 p-0.5 rounded cursor-pointer shrink-0 transition-colors"
                              title="Edit task text"
                            >
                              <Edit2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })()}

                {/* 6B. Interactive Customer Message Draft Card */}
                {msg.type === 'client_message_draft' && msg.data && (() => {
                  const currentDraftText =
                    editingDraftTexts[msg.id] !== undefined
                      ? editingDraftTexts[msg.id]
                      : (msg.data.message || '')
                  const isEditingDraft = Boolean(editingDraftIds[msg.id])
                  const isSent = Boolean(sentClientMessages[msg.id])
                  const cleanPhone = normalizeIndianPhone(msg.data.clientPhone)
                  const displayPhone =
                    cleanPhone && cleanPhone.length === 12 && cleanPhone.startsWith('91')
                      ? `+91 ${cleanPhone.slice(2)}`
                      : cleanPhone

                  return (
                    <div className="mt-2 bg-white border border-blue-200 hover:border-blue-400 rounded-xl p-2.5 space-y-1.5 text-xs text-gray-800 shadow-2xs transition-all">
                      {/* Line 1: Customer Name, Phone, and Action Buttons */}
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="max-w-full truncate px-2 py-0.5 rounded text-[11px] font-black uppercase bg-blue-100 text-blue-800 inline-flex items-center gap-1">
                            <User className="w-3 h-3 shrink-0 text-blue-600" />
                            <span className="truncate">{msg.data.clientName}</span>
                          </span>
                          <span className="text-[11px] text-gray-500 font-medium">
                            {displayPhone ? displayPhone : 'No phone'}
                          </span>
                        </div>

                        {!isSent ? (
                          <div className="flex items-center gap-1 shrink-0">
                            {/* WhatsApp */}
                            <button
                              type="button"
                              aria-label="WhatsApp Customer"
                              title="Send WhatsApp to Customer"
                              onClick={() => {
                                if (!cleanPhone) {
                                  toast.error('No phone number saved for ' + msg.data.clientName)
                                  return
                                }
                                const waUrl = `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(currentDraftText)}`
                                window.open(waUrl, '_blank')
                                setSentClientMessages((prev) => ({ ...prev, [msg.id]: true }))
                                toast.success(`WhatsApp opened for ${msg.data.clientName}!`, { icon: '💬' })
                              }}
                              className="h-7 px-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer shadow-2xs"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                              <span>WhatsApp</span>
                            </button>

                            {/* Direct SMS */}
                            <button
                              type="button"
                              aria-label="SMS Customer"
                              title="Send Direct SMS to Customer"
                              onClick={async () => {
                                if (!cleanPhone) {
                                  toast.error('No mobile number for ' + msg.data.clientName)
                                  return
                                }
                                try {
                                  await sendBackgroundSms({
                                    phone: cleanPhone,
                                    message: currentDraftText,
                                  })
                                  setSentClientMessages((prev) => ({ ...prev, [msg.id]: true }))
                                  toast.success(`SMS sent to ${msg.data.clientName}!`, { icon: '📲' })
                                } catch (smsErr) {
                                  toast.error('Failed to send SMS: ' + smsErr.message)
                                }
                              }}
                              className="h-7 px-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer shadow-2xs"
                            >
                              <Send className="w-3.5 h-3.5" />
                              <span>SMS</span>
                            </button>
                          </div>
                        ) : (
                          <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                            ✓ Message Sent
                          </span>
                        )}
                      </div>

                      {/* Line 2: Message Quote or Inline Edit */}
                      {isEditingDraft ? (
                        <div className="flex items-center gap-1 pt-1">
                          <input
                            type="text"
                            value={currentDraftText}
                            onChange={(e) =>
                              setEditingDraftTexts((prev) => ({ ...prev, [msg.id]: e.target.value }))
                            }
                            className="flex-1 px-2 py-1 bg-gray-50 rounded border border-blue-300 text-gray-900 font-semibold text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setEditingDraftIds((prev) => ({ ...prev, [msg.id]: false }))
                            }
                            className="px-2.5 py-1 bg-blue-600 text-white text-[10px] font-bold rounded cursor-pointer transition-colors shrink-0"
                          >
                            ✓ Save
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-1.5 pt-0.5 text-gray-900 font-medium text-xs bg-gray-50/70 p-1.5 rounded-lg border border-gray-100">
                          <span className="truncate flex-1 italic text-gray-700">"{currentDraftText}"</span>
                          {!isSent && (
                            <button
                              type="button"
                              onClick={() =>
                                setEditingDraftIds((prev) => ({ ...prev, [msg.id]: true }))
                              }
                              className="text-gray-400 hover:text-blue-600 p-0.5 rounded cursor-pointer shrink-0 transition-colors"
                              title="Edit message draft"
                            >
                              <Edit2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })()}

                {/* 7. Interactive Staff Tasks List & Follow-ups Card (Ultra-compact 2-line cards, icon-only) */}
                {msg.type === 'staff_tasks_list' && msg.data && (
                  <div className="mt-2 bg-gray-50 border border-gray-200 rounded-xl p-2 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between border-b border-gray-200/80 pb-1 px-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-extrabold text-gray-900 text-xs">
                          📋 Staff Tasks ({msg.data.tasks?.length || 0})
                        </span>
                        <span className="px-1.5 py-0.2 rounded text-[9px] font-black bg-cyan-100 text-cyan-800">
                          {msg.data.filterName || 'All'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onNavigateTab?.('tasks')
                          onClose()
                        }}
                        className="text-[10px] font-bold text-cyan-700 hover:text-cyan-900 flex items-center gap-0.5 cursor-pointer"
                      >
                        <span>Board</span> ➔
                      </button>
                    </div>

                    {msg.data.tasks?.length === 0 ? (
                      <div className="text-center py-2 text-gray-500 text-xs italic bg-white rounded-lg border border-dashed border-gray-200">
                        No active tasks. Tap below to assign a new task.
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {msg.data.tasks.map((task) => {
                          const staffDir = getAvailableStaffDirectory()
                          const matchedEmp =
                            staffDir.find((s) => s.id === task.assignedTo) ||
                            resolveStaffMemberFromText(task.assignedStaffName || task.assignedTo || '')
                          const staffName = task.assignedStaffName || matchedEmp?.name || task.assignedTo || 'Staff'
                          const staffPhone = task.staffPhone || matchedEmp?.mobile || ''
                          const staffIdx = matchedEmp ? staffDir.indexOf(matchedEmp) : 0
                          const followCount = Number(task.followUpCount || 0)
                          const isDone = task.stage === 'complete' || task.stage === 'archived'

                          return (
                            <div
                              key={task.id}
                              className={`p-1.5 rounded-lg border transition-all ${
                                isDone
                                  ? 'bg-gray-100 border-gray-200 opacity-60'
                                  : 'bg-white border-gray-200 shadow-2xs'
                              }`}
                            >
                              {/* Line 1: Staff Badge, Truncated Task Text, Due Date & Follow-up Count */}
                              <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                                <span className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${
                                  staffIdx % 2 === 1
                                    ? 'bg-purple-100 text-purple-800'
                                    : 'bg-blue-100 text-blue-800'
                                }`}>
                                  👤 {staffName}
                                </span>
                                <span className="truncate flex-1 min-w-[120px] font-bold text-xs text-gray-900" title={task.text}>
                                  {task.text}
                                </span>
                                <span className="shrink-0 text-[10px] text-gray-400 font-medium">
                                  🎯 {task.dueDate?.toDate ? task.dueDate.toDate().toLocaleDateString('en-IN') : 'Active'}
                                </span>
                                {followCount > 0 && (
                                  <span className="shrink-0 px-1 py-0.2 rounded text-[9px] font-black bg-teal-100 text-teal-800" title={`Follow-ups: ${followCount}`}>
                                    🔔{followCount}
                                  </span>
                                )}
                              </div>

                              {/* Line 2: Icon-Only Action Buttons in One Horizontal Line */}
                              <div className="flex items-center justify-end gap-1.5 pt-1">
                                {/* 1. WhatsApp Follow-up */}
                                <button
                                  type="button"
                                  disabled={isDone}
                                  aria-label="WhatsApp"
                                  title={`WhatsApp ${staffName}`}
                                  onClick={async (e) => {
                                    e.stopPropagation()
                                    const waMsg = buildHumanLikeFollowUpMessage({
                                      staffName,
                                      taskText: task.text,
                                      followUpCount: followCount,
                                    })
                                    const waUrl = buildTaskWhatsAppUrl({
                                      staffPhone,
                                      message: waMsg,
                                    })
                                    if (waUrl) {
                                      window.open(waUrl, '_blank')
                                    }
                                    await recordTaskFollowUpHistory({
                                      taskId: task.id,
                                      staffName,
                                      message: waMsg,
                                      channel: 'whatsapp',
                                      followUpCount: followCount,
                                    })
                                    setSentFollowUps((prev) => ({
                                      ...prev,
                                      [task.id]: (prev[task.id] || followCount) + 1,
                                    }))
                                    toast.success(`💬 WhatsApp opened for ${staffName}!`, { icon: '✅' })
                                    setMessages((prev) => [
                                      ...prev,
                                      {
                                        id: 'asst-' + Date.now(),
                                        sender: 'assistant',
                                        text: `💬 **WhatsApp to ${staffName}** (📞 ${staffPhone}):\n_"${waMsg}"_`,
                                        timestamp: new Date(),
                                      },
                                    ])
                                  }}
                                  className="h-6 w-6 rounded bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 flex items-center justify-center transition-colors disabled:opacity-50 cursor-pointer shadow-2xs"
                                >
                                  <MessageCircle className="w-3.5 h-3.5" />
                                </button>

                                {/* 2. SMS Follow-up */}
                                <button
                                  type="button"
                                  disabled={isDone || sendingFollowUpId === task.id}
                                  aria-label="SMS Follow-up"
                                  title={
                                    sendingFollowUpId === task.id
                                      ? 'Sending...'
                                      : `SMS Follow-up${followCount > 0 ? ` (#${followCount + 1})` : ''}`
                                  }
                                  onClick={async (e) => {
                                    e.stopPropagation()
                                    const daytime = checkIsDayTime()
                                    let force = false
                                    if (!daytime.isDayTime) {
                                      const confirmSend = await showConfirmDialog({
                                        title: `Outside Daytime Hours (${daytime.istTimeStr})`,
                                        message: `Daytime working hours are 9:00 AM – 8:00 PM IST to avoid disturbing staff at night.\n\nDo you want to send follow-up SMS to ${staffName} anyway?`,
                                        confirmText: 'Send SMS Anyway',
                                        cancelText: 'Cancel',
                                        variant: 'warning',
                                      })
                                      if (!confirmSend) return
                                      force = true
                                    }

                                    setSendingFollowUpId(task.id)
                                    try {
                                      const res = await sendStaffJobFollowUp({
                                        taskId: task.id,
                                        staffName,
                                        staffPhone,
                                        taskText: task.text,
                                        followUpCount: followCount,
                                        forceOutsideDaytime: force,
                                      })
                                      setSentFollowUps((prev) => ({
                                        ...prev,
                                        [task.id]: (prev[task.id] || followCount) + 1,
                                      }))
                                      toast.success(
                                        `📲 Follow-up SMS #${res.followUpCount} sent to ${staffName}!`,
                                        { icon: '✅' }
                                      )
                                      setMessages((prev) => [
                                        ...prev,
                                        {
                                          id: 'asst-' + Date.now(),
                                          sender: 'assistant',
                                          text: `📲 **Follow-up SMS Sent to ${staffName}** (📞 ${staffPhone}):\n_"${res.message}"_\n\n• **Follow-up Count**: #${res.followUpCount}\n• **Time**: ${res.istTime} (${daytime.isDayTime ? '☀️ Daytime' : '🌙 Night (Overridden)'})`,
                                          timestamp: new Date(),
                                        },
                                      ])
                                    } catch (err) {
                                      toast.error('Failed to send follow-up SMS: ' + err.message)
                                    } finally {
                                      setSendingFollowUpId(null)
                                    }
                                  }}
                                  className="h-6 w-6 rounded bg-teal-50 hover:bg-teal-100 border border-teal-200 text-teal-700 flex items-center justify-center transition-colors disabled:opacity-50 cursor-pointer shadow-2xs"
                                >
                                  <Send className="w-3.5 h-3.5" />
                                </button>

                                {/* 3. Mark Complete */}
                                <button
                                  type="button"
                                  disabled={isDone}
                                  aria-label="Mark Done"
                                  title="Mark Completed"
                                  onClick={async (e) => {
                                    e.stopPropagation()
                                    try {
                                      await updateStaffJobStage(task.id, 'complete')
                                      toast.success('Task marked completed!')
                                    } catch (err) {
                                      toast.error('Failed to update: ' + err.message)
                                    }
                                  }}
                                  className="h-6 w-6 rounded bg-gray-100 hover:bg-green-100 border border-gray-200 hover:border-green-300 text-gray-700 hover:text-green-700 flex items-center justify-center transition-colors disabled:opacity-50 cursor-pointer shadow-2xs"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                </button>

                                {/* 4. Add Follow-up Task */}
                                <button
                                  type="button"
                                  aria-label="Add Follow-up"
                                  title="Add Follow-up Task"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setInputMessage(`Follow up task for ${staffName}: ${task.text}`)
                                    inputRef.current?.focus()
                                  }}
                                  className="h-6 w-6 rounded bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-700 flex items-center justify-center transition-colors cursor-pointer shadow-2xs"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* 8. Interactive Delivery Invoice PDF Card */}
                {msg.type === 'invoice_ready' && msg.data && (() => {
                  const invData = msg.data
                  const cleanPhone = normalizeIndianPhone(invData.clientMobile)
                  const displayPhone =
                    cleanPhone && cleanPhone.length === 12 && cleanPhone.startsWith('91')
                      ? `+91 ${cleanPhone.slice(2)}`
                      : cleanPhone
                  const itemsText = Array.isArray(invData.items)
                    ? invData.items.map((it) => `${it.qty || 1} × ${it.sku || 'Anjani 200ml'}`).join(', ')
                    : `${invData.order?.qty || 10} × ${invData.order?.sku || 'Anjani 200ml'}`

                  const handleDownloadPdf = async () => {
                    try {
                      const file = buildSimpleInvoicePdfFile({
                        order: invData.order || {},
                        clientName: invData.clientName || 'Valued Customer',
                        mobile: invData.clientMobile || '',
                        paymentSettings: aiSettings?.paymentSettings,
                      })
                      await shareOrDownloadPdf(file, `Invoice - ${invData.clientName}`)
                      toast.success(`Invoice PDF ready for ${invData.clientName}!`, { icon: '📄' })
                    } catch (err) {
                      toast.error('Failed to generate PDF: ' + err.message)
                    }
                  }

                  const handleWhatsAppInvoice = () => {
                    const amountStr = Number(invData.totalAmount || invData.order?.totalAmount || 0).toLocaleString('en-IN')
                    const billMsg = `📄 *DELIVERY INVOICE - ANJANI WATER*\n*Bill To:* ${invData.clientName}\n*Date:* ${invData.order?.deliveryDate || invData.order?.date || 'Today'}\n*Items:* ${itemsText}\n*Total Amount:* ₹${amountStr}\n\n*Payment UPI:* anjaniwater@okicici\nThank you for choosing Anjani Water!`
                    const targetUrl = cleanPhone
                      ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(billMsg)}`
                      : `https://wa.me/?text=${encodeURIComponent(billMsg)}`
                    window.open(targetUrl, '_blank')
                    setSentInvoices((prev) => ({ ...prev, [msg.id]: true }))
                    toast.success(`WhatsApp invoice opened for ${invData.clientName}!`, { icon: '💬' })
                  }

                  const handleSmsInvoice = async () => {
                    if (!cleanPhone) {
                      toast.error('No phone number saved for ' + invData.clientName)
                      return
                    }
                    const amountStr = Number(invData.totalAmount || invData.order?.totalAmount || 0).toLocaleString('en-IN')
                    const smsMsg = `Anjani Water Invoice: ${invData.clientName}, Amount: Rs.${amountStr} for ${itemsText}. Pay via UPI: anjaniwater@okicici. Thank you!`
                    try {
                      await sendBackgroundSms({ phone: cleanPhone, message: smsMsg })
                      setSentInvoices((prev) => ({ ...prev, [msg.id]: true }))
                      toast.success(`Invoice SMS sent to ${invData.clientName}!`, { icon: '📲' })
                    } catch (err) {
                      toast.error('Failed to send invoice SMS: ' + err.message)
                    }
                  }

                  return (
                    <div className={`${msg.text ? 'mt-2' : ''} bg-white border border-emerald-200 hover:border-emerald-400 rounded-xl p-2.5 space-y-2 text-xs text-gray-800 shadow-2xs transition-all`}>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="max-w-full px-2 py-0.5 rounded text-[11px] font-black uppercase bg-emerald-100 text-emerald-800 inline-flex items-center gap-1">
                            <FileText className="w-3 h-3 shrink-0 text-emerald-600" />
                            <span className="truncate">{invData.clientName}</span>
                          </span>
                          <span className="text-[11px] text-gray-500 font-medium">
                            {displayPhone || 'No phone'}
                          </span>
                        </div>
                        <span className="shrink-0 text-[11px] font-black text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                          ₹{Number(invData.totalAmount || invData.order?.totalAmount || 0).toLocaleString('en-IN')}
                        </span>
                      </div>

                      <div className="p-1.5 bg-gray-50 rounded-lg text-gray-700 font-medium text-[11px] space-y-0.5 border border-gray-100">
                        <div className="truncate">📦 <span className="font-semibold text-gray-900">{itemsText}</span></div>
                        <div className="text-gray-500 text-[10px]">📅 Date: {invData.order?.deliveryDate || invData.order?.date || 'Today'} • Ref: {invData.order?.orderId || invData.order?.id || 'Direct'}</div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                        <button
                          type="button"
                          aria-label="Download Invoice PDF"
                          title="Download official PDF invoice"
                          onClick={handleDownloadPdf}
                          className="h-7 px-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer shadow-2xs"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>PDF</span>
                        </button>
                        <button
                          type="button"
                          aria-label="WhatsApp Invoice"
                          title="Send bill on WhatsApp"
                          onClick={handleWhatsAppInvoice}
                          className="h-7 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer shadow-2xs"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>WhatsApp</span>
                        </button>
                        <button
                          type="button"
                          aria-label="SMS Invoice"
                          title="Send SMS bill"
                          onClick={handleSmsInvoice}
                          className="h-7 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer shadow-2xs"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>SMS</span>
                        </button>
                      </div>
                    </div>
                  )
                })()}

                {/* 9. Interactive Driver Delivery Dispatch Roster Card */}
                {msg.type === 'dispatch_roster' && msg.data && (() => {
                  const rData = msg.data
                  const cleanStaffPhone = normalizeIndianPhone(rData.staffPhone)

                  const handleWhatsAppRoster = () => {
                    const targetUrl = cleanStaffPhone
                      ? `https://api.whatsapp.com/send?phone=${cleanStaffPhone}&text=${encodeURIComponent(rData.rosterText || '')}`
                      : `https://wa.me/?text=${encodeURIComponent(rData.rosterText || '')}`
                    window.open(targetUrl, '_blank')
                    setSentRosters((prev) => ({ ...prev, [msg.id]: true }))
                    toast.success('WhatsApp roster opened!', { icon: '🚚' })
                  }

                  const handleSmsRoster = async () => {
                    if (!cleanStaffPhone) {
                      toast.error('No mobile number saved for ' + (rData.staffName || 'driver'))
                      return
                    }
                    try {
                      await sendBackgroundSms({ phone: cleanStaffPhone, message: rData.rosterText?.slice(0, 480) || '' })
                      setSentRosters((prev) => ({ ...prev, [msg.id]: true }))
                      toast.success('Roster sent via SMS to ' + (rData.staffName || 'driver') + '!', { icon: '📲' })
                    } catch (err) {
                      toast.error('Failed to send SMS: ' + err.message)
                    }
                  }

                  const handleCopyRoster = () => {
                    if (navigator?.clipboard?.writeText) {
                      navigator.clipboard.writeText(rData.rosterText || '')
                      toast.success('Roster copied to clipboard!', { icon: '📋' })
                    }
                  }

                  const stopCount = rData.orders?.length || 0
                  return (
                    <div className={`${msg.text ? 'mt-2' : ''} bg-white border border-teal-200 hover:border-teal-400 rounded-xl p-2.5 space-y-2 text-xs text-gray-800 shadow-2xs transition-all`}>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="max-w-full px-2 py-0.5 rounded text-[11px] font-black uppercase bg-teal-100 text-teal-800 inline-flex items-center gap-1">
                            <Truck className="w-3 h-3 shrink-0 text-teal-600" />
                            <span>Dispatch Roster ({rData.targetDate})</span>
                          </span>
                          {rData.staffName && (
                            <span className="text-[11px] text-teal-700 font-bold bg-teal-50 px-1.5 py-0.5 rounded border border-teal-200">
                              👤 {rData.staffName}
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] font-black text-gray-700 bg-gray-100 px-1.5 py-0.5 rounded">
                          📦 {stopCount} {stopCount === 1 ? 'stop' : 'stops'} ({rData.totalBoxes || 0} bxs)
                        </span>
                      </div>

                      <div className="p-2 bg-gray-50 rounded-lg text-gray-700 text-[11px] max-h-36 overflow-y-auto space-y-1 border border-gray-100 font-mono">
                        {Array.isArray(rData.orders) && rData.orders.length > 0 ? (
                          rData.orders.map((o, idx) => (
                            <div key={o.id || idx} className="border-b border-gray-200/60 pb-1 last:border-0 last:pb-0">
                              <span className="font-bold text-gray-900">{idx + 1}. {o.clientName || o.name}</span>
                              <span className="text-gray-500 ml-1">({o.qty || o.items?.[0]?.qty || 1} bxs)</span>
                              <div className="text-[10px] text-gray-500 font-sans truncate">📍 {o.address || o.location || 'Vadodara'}</div>
                              {o.deliveryContactPerson && (
                                <div className="text-[10px] text-gray-600 font-sans truncate">👤 Contact: {o.deliveryContactPerson}</div>
                              )}
                            </div>
                          ))
                        ) : (
                          <div className="italic text-gray-500">No scheduled deliveries found for this date.</div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                        <button
                          type="button"
                          aria-label="WhatsApp Roster"
                          title="Share roster via WhatsApp"
                          onClick={handleWhatsAppRoster}
                          className="h-7 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer shadow-2xs"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>WhatsApp</span>
                        </button>
                        <button
                          type="button"
                          aria-label="SMS Roster"
                          title="Send roster via SMS"
                          onClick={handleSmsRoster}
                          className="h-7 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer shadow-2xs"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>SMS</span>
                        </button>
                        <button
                          type="button"
                          aria-label="Copy Roster"
                          title="Copy roster to clipboard"
                          onClick={handleCopyRoster}
                          className="h-7 px-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 border border-gray-200 flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </button>
                      </div>
                    </div>
                  )
                })()}

                {/* 10. Interactive Customer Statement PDF Card */}
                {msg.type === 'statement_ready' && msg.data && (() => {
                  const stmtData = msg.data
                  const cleanPhone = normalizeIndianPhone(stmtData.clientMobile)
                  const displayPhone =
                    cleanPhone && cleanPhone.length === 12 && cleanPhone.startsWith('91')
                      ? `+91 ${cleanPhone.slice(2)}`
                      : cleanPhone

                  const handleDownloadStatementPdf = () => downloadCustomerStatementPdf(stmtData)

                  const handleWhatsAppStatement = () => {
                    const duesStr = Number(stmtData.dues || 0).toLocaleString('en-IN')
                    const stmtMsg = `📊 *ACCOUNT STATEMENT - ANJANI WATER*\n*Customer:* ${stmtData.clientName}\n*Period:* ${stmtData.dateRange || 'Current Month'}\n*Current Balance Due:* ₹${duesStr}\n\n*Payment UPI:* anjaniwater@okicici\nThank you for your prompt clearance!`
                    const targetUrl = cleanPhone
                      ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(stmtMsg)}`
                      : `https://wa.me/?text=${encodeURIComponent(stmtMsg)}`
                    window.open(targetUrl, '_blank')
                    toast.success(`WhatsApp statement opened for ${stmtData.clientName}!`, { icon: '💬' })
                  }

                  return (
                    <div className={`${msg.text ? 'mt-2' : ''} bg-white border border-indigo-200 hover:border-indigo-400 rounded-xl p-2.5 space-y-2 text-xs text-gray-800 shadow-2xs transition-all`}>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="max-w-full px-2 py-0.5 rounded text-[11px] font-black uppercase bg-indigo-100 text-indigo-800 inline-flex items-center gap-1">
                            <ClipboardList className="w-3 h-3 shrink-0 text-indigo-600" />
                            <span className="truncate">{stmtData.clientName}</span>
                          </span>
                          <span className="text-[11px] text-gray-500 font-medium">
                            {displayPhone || 'No phone'}
                          </span>
                        </div>
                        <span className="shrink-0 text-[11px] font-black text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
                          {stmtData.targetType === 'staff' ? 'Advance' : 'Due'}: ₹{Number(stmtData.dues || 0).toLocaleString('en-IN')}
                        </span>
                      </div>

                      <div className="p-1.5 bg-gray-50 rounded-lg text-gray-700 font-medium text-[11px] space-y-0.5 border border-gray-100">
                        <div>📊 Period: <span className="font-semibold text-gray-900">{stmtData.dateRange || 'Current Month'}</span></div>
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                        <button
                          type="button"
                          aria-label="Download Statement PDF"
                          title="Download official statement PDF"
                          onClick={handleDownloadStatementPdf}
                          className="h-7 px-2.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer shadow-2xs"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>Statement PDF</span>
                        </button>
                        <button
                          type="button"
                          aria-label="WhatsApp Statement"
                          title="Send statement via WhatsApp"
                          onClick={handleWhatsAppStatement}
                          className="h-7 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer shadow-2xs"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>WhatsApp</span>
                        </button>
                        <button
                          type="button"
                          aria-label="Open Full Ledger"
                          title="Open Ledger Tab"
                          onClick={() => {
                            onNavigateTab?.('clients')
                            onClose?.()
                          }}
                          className="h-7 px-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 border border-gray-200 flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Ledger</span>
                        </button>
                      </div>
                    </div>
                  )
                })()}

                {/* 10b. Interactive Recent Transactions Card */}
                {msg.type === 'transactions_list' && msg.data && Array.isArray(msg.data.transactions) && msg.data.transactions.length > 0 && (() => {
                  const txCard = msg.data
                  const cleanPhone = normalizeIndianPhone(txCard.clientMobile)
                  const displayPhone =
                    cleanPhone && cleanPhone.length === 12 && cleanPhone.startsWith('91')
                      ? `+91 ${cleanPhone.slice(2)}`
                      : cleanPhone

                  const buildTxShareText = () => {
                    const lines = txCard.transactions.map((t, idx) => {
                      const tag = t.delta > 0 ? 'Billed (+Dr)' : 'Credited (-Cr)'
                      return `${idx + 1}. ${t.dateStr} | ${tag} ₹${Number(t.amount || 0).toLocaleString('en-IN')}${t.method && t.method !== 'SYSTEM' ? ` (${String(t.method).toUpperCase()})` : ''} - ${t.narration}`
                    })
                    return `📒 *RECENT TRANSACTIONS - ANJANI WATER*\n*Customer:* ${txCard.clientName}\n*Current Due:* ₹${Number(txCard.dues || 0).toLocaleString('en-IN')}\n\n${lines.join('\n')}`
                  }

                  const handleWhatsAppTx = () => {
                    const msgText = buildTxShareText()
                    const targetUrl = cleanPhone
                      ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(msgText)}`
                      : `https://wa.me/?text=${encodeURIComponent(msgText)}`
                    window.open(targetUrl, '_blank')
                    toast.success(`WhatsApp transactions opened for ${txCard.clientName}!`, { icon: '💬' })
                  }

                  const handleCopyTx = async () => {
                    try {
                      await navigator.clipboard.writeText(buildTxShareText())
                      toast.success('Transactions copied!', { icon: '📋' })
                    } catch {
                      toast.error('Copy failed')
                    }
                  }

                  return (
                    <div className={`${msg.text ? 'mt-2' : ''} bg-white border border-indigo-200 rounded-xl p-2.5 space-y-2 text-xs text-gray-800 shadow-2xs`}>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="max-w-full px-2 py-0.5 rounded text-[11px] font-black uppercase bg-indigo-100 text-indigo-800 truncate">
                            {txCard.clientName}
                          </span>
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
                            Last {txCard.transactions.length}
                          </span>
                          {displayPhone && (
                            <span className="text-[11px] text-gray-500 font-medium">{displayPhone}</span>
                          )}
                        </div>
                        <span className="shrink-0 text-[11px] font-black text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
                          Due: ₹{Number(txCard.dues || 0).toLocaleString('en-IN')}
                        </span>
                      </div>

                      <div className="divide-y divide-gray-100 rounded-lg border border-gray-100 bg-gray-50/60">
                        {txCard.transactions.map((t, idx) => {
                          const isDebit = t.delta > 0
                          return (
                            <div key={t.id || idx} className="px-2 py-1.5 flex items-center justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 text-[11px] font-bold text-gray-800">
                                  <span>{t.dateStr}</span>
                                  <span className="text-[9px] uppercase px-1.5 py-0 rounded bg-white border border-gray-200 text-gray-600">
                                    {t.type === 'invoice' ? 'Billed' : t.type === 'reversal' || t.type === 'adjustment' ? 'Reversal' : (t.method ? String(t.method).toUpperCase() : 'Paid')}
                                  </span>
                                </div>
                                <p className="text-[10px] text-gray-500 truncate">{t.narration}</p>
                              </div>
                              <span className={`shrink-0 font-black text-xs tabular-nums ${isDebit ? 'text-red-600' : 'text-emerald-700'}`}>
                                {isDebit ? '+' : '-'}₹{Number(t.amount || 0).toLocaleString('en-IN')}
                              </span>
                            </div>
                          )
                        })}
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
                        {txCard.clientId && txCard.clientId !== 'all' && (
                          <button
                            type="button"
                            onClick={() => downloadCustomerStatementPdf({
                              clientId: txCard.clientId,
                              clientName: txCard.clientName,
                              clientMobile: txCard.clientMobile,
                              clientAddress: txCard.clientAddress,
                              dues: txCard.dues,
                              dateRange: txCard.dateRange || 'All Time',
                            })}
                            className="h-7 px-2.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span>Statement PDF</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleWhatsAppTx}
                          className="h-7 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>WhatsApp</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleCopyTx}
                          className="h-7 px-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 border border-gray-200 flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </button>
                      </div>
                    </div>
                  )
                })()}

                {/* 10c. Generic Multi-Turn ReAct Records Card (records_view) */}
                {msg.type === 'records_view' && msg.data && (() => {
                  const rv = msg.data
                  const cleanPhone = normalizeIndianPhone(rv.clientMobile)
                  const buildShareSummary = () => {
                    if (rv.shareText) return rv.shareText
                    const metricLine = (rv.metrics || []).map((m) => `${m.label}: ${m.value}`).join(' | ')
                    const rowLines = (rv.rows || []).map(
                      (r, i) => `${i + 1}. ${r.date ? `${r.date} ` : ''}${r.badge ? `[${r.badge}] ` : ''}${r.title}${r.amount ? ` — ${r.amount}` : ''}`,
                    )
                    return `*${rv.title || 'Summary'}*${rv.clientName ? `\n*Customer:* ${rv.clientName}` : ''}${metricLine ? `\n${metricLine}` : ''}${rowLines.length ? `\n\n${rowLines.join('\n')}` : ''}`
                  }

                  const handleWhatsAppShare = () => {
                    const textBody = buildShareSummary()
                    const url = cleanPhone
                      ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(textBody)}`
                      : `https://wa.me/?text=${encodeURIComponent(textBody)}`
                    window.open(url, '_blank')
                    toast.success('WhatsApp opened!', { icon: '💬' })
                  }

                  const handleCopy = async () => {
                    try {
                      await navigator.clipboard.writeText(buildShareSummary())
                      toast.success('Summary copied!', { icon: '📋' })
                    } catch {
                      toast.error('Copy failed')
                    }
                  }

                  return (
                    <div className={`${msg.text ? 'mt-2' : ''} bg-white border border-indigo-200 rounded-xl p-2.5 space-y-2 text-xs text-gray-800 shadow-2xs`}>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="min-w-0">
                          <p className="font-black text-indigo-900 text-xs truncate">{rv.title || 'Summary'}</p>
                          {rv.subtitle && <p className="text-[10px] text-gray-500 font-medium truncate">{rv.subtitle}</p>}
                        </div>
                        {rv.currentDue !== undefined && !Number.isNaN(rv.currentDue) && (
                          <span className="shrink-0 text-[11px] font-black text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
                            Due: ₹{Number(rv.currentDue).toLocaleString('en-IN')}
                          </span>
                        )}
                      </div>

                      {Array.isArray(rv.metrics) && rv.metrics.length > 0 && (
                        <div className="grid grid-cols-2 gap-1.5">
                          {rv.metrics.slice(0, 4).map((m, idx) => (
                            <div key={idx} className="bg-gray-50 border border-gray-100 rounded-lg px-2 py-1">
                              <p className="text-[9px] font-bold uppercase text-gray-400">{m.label}</p>
                              <p className={`text-xs font-black truncate ${
                                m.tone === 'negative' ? 'text-red-600' : m.tone === 'positive' ? 'text-emerald-700' : 'text-gray-900'
                              }`}>{m.value}</p>
                            </div>
                          ))}
                        </div>
                      )}

                      {Array.isArray(rv.rows) && rv.rows.length > 0 && (
                        <div className="divide-y divide-gray-100 rounded-lg border border-gray-100 bg-gray-50/60">
                          {rv.rows.map((r, idx) => (
                            <div key={idx} className="px-2 py-1.5 flex items-center justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 text-[11px] font-bold text-gray-800">
                                  {r.date && <span>{r.date}</span>}
                                  {r.badge && (
                                    <span className="text-[9px] uppercase px-1.5 py-0 rounded bg-white border border-gray-200 text-gray-600">
                                      {r.badge}
                                    </span>
                                  )}
                                  <span className="truncate">{r.title}</span>
                                </div>
                                {r.subtitle && <p className="text-[10px] text-gray-500 truncate">{r.subtitle}</p>}
                              </div>
                              {r.amount && (
                                <span className={`shrink-0 font-black text-xs tabular-nums ${
                                  r.tone === 'negative' ? 'text-red-600' : r.tone === 'positive' ? 'text-emerald-700' : 'text-gray-800'
                                }`}>
                                  {r.amount}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
                        {rv.clientId && rv.clientName && (
                          <button
                            type="button"
                            onClick={() => downloadCustomerStatementPdf({
                              clientId: rv.clientId,
                              clientName: rv.clientName,
                              clientMobile: rv.clientMobile,
                              clientAddress: rv.clientAddress,
                              dues: rv.currentDue || 0,
                              dateRange: rv.subtitle || 'All Time',
                            })}
                            className="h-7 px-2.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span>Statement PDF</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleWhatsAppShare}
                          className="h-7 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>WhatsApp</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleCopy}
                          className="h-7 px-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 border border-gray-200 flex items-center gap-1 text-[11px] font-bold transition-colors cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </button>
                      </div>
                    </div>
                  )
                })()}

                {/* Contextual AI Follow-Up Prompts (Latest Assistant Turn Only, Hidden While Draft Unconfirmed) */}
                {shouldShowAiFollowUps(msg, lastAssistantMessage) && (
                    <div className="mt-2.5 pt-2 border-t border-amber-100 space-y-1.5">
                      <p className="text-[11px] font-semibold text-gray-500 flex items-center gap-1">
                        <Sparkles className="w-3 h-3 text-[#ff9900]" />
                        <span>What would you like to do next?</span>
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {msg.followUps.map((promptText, fIdx) => (
                          <button
                            key={fIdx}
                            type="button"
                            disabled={loading}
                            onClick={() => handleSend(promptText)}
                            className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50/80 hover:bg-[#ff9900] text-amber-950 hover:text-gray-950 border border-amber-200/80 hover:border-[#ff9900] transition-all cursor-pointer active:scale-95 flex items-center gap-1"
                          >
                            <span>✨ {promptText}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                {/* Tiny Thumbs Down Button on Assistant Output */}
                {msg.sender === 'assistant' && (
                  <div className="mt-2 pt-1 border-t border-gray-100 flex items-center justify-between text-[10px] text-gray-400">
                    <span className="truncate pr-1 text-[9px] text-gray-400">
                      {msg.modelUsed ? `⚡ ${msg.modelUsed}` : ''}
                    </span>
                    <button
                      type="button"
                      aria-label="Report Bad Output"
                      title="Record this output as bad output (Thumbs Down) to Firebase"
                      disabled={reportedBadOutputs[msg.id || msg.timestamp]}
                      onClick={() => handleReportBadOutput(msg)}
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold transition-all cursor-pointer ${
                        reportedBadOutputs[msg.id || msg.timestamp]
                          ? 'bg-red-50 text-red-600 border border-red-200 cursor-default'
                          : 'text-gray-400 hover:text-red-600 hover:bg-red-50 border border-transparent hover:border-red-200 active:scale-95'
                      }`}
                    >
                      <ThumbsDown className="w-3 h-3" />
                      <span>{reportedBadOutputs[msg.id || msg.timestamp] ? 'Reported 👎' : 'Bad output'}</span>
                    </button>
                  </div>
                )}
              </div>

              {msg.sender === 'user' && (
                <div className="w-7 h-7 rounded-full bg-gray-200 text-gray-700 flex items-center justify-center shrink-0 mt-0.5">
                  <User className="w-4 h-4" />
                </div>
              )}
            </div>
          )))}

          {loading && (
            <div className="flex gap-2.5 items-center text-gray-600 text-xs pl-2">
              <Loader2 className="w-4 h-4 animate-spin text-[#ff9900]" />
              <span className="font-medium text-gray-600">
                {selectedFile ? 'Anjani AI is scanning document…' : 'Anjani AI is thinking…'}
              </span>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Input Bar */}
        <div className="p-3 bg-white border-t border-gray-200 shrink-0 relative">
          {/* File Preview Pill if selected */}
          {filePreview && (
            <div className="mb-2 p-2 bg-orange-50 border border-orange-200 rounded-lg text-xs space-y-1.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 min-w-0">
                  {selectedFile?.isAudio ? (
                    <div className="w-9 h-9 rounded-lg bg-orange-500 text-white flex items-center justify-center shrink-0 shadow-2xs">
                      <Volume2 className="w-5 h-5 animate-pulse" />
                    </div>
                  ) : selectedFile?.mimeType === 'application/pdf' ? (
                    <div className="w-9 h-9 rounded-lg bg-orange-500 text-white flex items-center justify-center shrink-0 shadow-2xs">
                      <FileText className="w-5 h-5" />
                    </div>
                  ) : (
                    <img
                      src={filePreview}
                      alt="Selected bill"
                      className="w-9 h-9 rounded object-cover border border-orange-300 shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <p className="font-semibold text-gray-800 truncate max-w-[200px]">
                      {extraFiles.length > 0
                        ? `${extraFiles.length + 1} slips attached (${selectedFile?.fileName})`
                        : selectedFile?.fileName}
                    </p>
                    <p className="text-[10px] text-gray-500">
                      {selectedFile?.isAudio
                        ? 'Audio Note'
                        : selectedFile?.mimeType === 'application/pdf'
                          ? 'PDF Receipt'
                          : 'Photo'}{' '}
                      ({selectedFile?.sizeKb} KB)
                      {extraFiles.length > 0 ? ` + ${extraFiles.length} more` : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFile(null)
                    setExtraFiles([])
                    setFilePreview(null)
                    setIsClientMode(false)
                    setIsSalesMode(false)
                    setIsPaymentMode(false)
                    setIsAccountsMode(false)
                  }}
                  className="p-1 text-gray-400 hover:text-red-600 cursor-pointer"
                  title="Remove"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>


            </div>
          )}


          {/* Autocomplete Dropdown for @Client */}
          {matchingClients.length > 0 && (
            <div className="absolute bottom-full mb-1.5 left-3 right-3 z-30 max-h-52 overflow-y-auto bg-white/95 backdrop-blur-md border border-gray-200 rounded-xl shadow-xl divide-y divide-gray-100">
              <div className="px-2.5 py-1 bg-gray-50 text-[10px] font-bold text-gray-400 flex items-center gap-1 uppercase tracking-wider">
                <AtSign className="w-3 h-3 text-[#ff9900]" /> Clients
              </div>
              {matchingClients.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => handleSelectClient(c)}
                  className="w-full text-left px-3 py-2 hover:bg-orange-50/70 flex items-center justify-between gap-2 transition-colors cursor-pointer group"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-6 h-6 rounded-full bg-orange-100 text-amz-orange font-bold text-xs flex items-center justify-center shrink-0 group-hover:bg-[#131921] group-hover:text-[#ff9900] transition-colors">
                      {c.name?.[0]?.toUpperCase() || 'C'}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-gray-900 truncate">{c.name}</p>
                      {c.area && (
                        <p className="text-[10px] text-gray-400 flex items-center gap-0.5 truncate">
                          <MapPin className="w-2.5 h-2.5 shrink-0 text-gray-400" />
                          {c.area}
                        </p>
                      )}
                    </div>
                  </div>
                  {c.defaultRate > 0 && (
                    <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200 shrink-0">
                      ₹{c.defaultRate}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}

          {/* Autocomplete Dropdown for /SKU */}
          {matchingSkus.length > 0 && (
            <div className="absolute bottom-full mb-1.5 left-3 right-3 z-30 max-h-52 overflow-y-auto bg-white/95 backdrop-blur-md border border-gray-200 rounded-xl shadow-xl divide-y divide-gray-100">
              <div className="px-2.5 py-1 bg-gray-50 text-[10px] font-bold text-gray-400 flex items-center justify-between gap-1 uppercase tracking-wider">
                <div className="flex items-center gap-1">
                  <Package className="w-3 h-3 text-emerald-600" /> Products & SKUs
                </div>
                <span className="text-[9px] text-gray-400 font-semibold lowercase">tap to insert</span>
              </div>
              {matchingSkus.map((sku) => (
                <button
                  key={sku.id}
                  type="button"
                  onClick={() => handleSelectSku(sku)}
                  className="w-full text-left px-3 py-2 hover:bg-emerald-50/70 flex items-center justify-between gap-2 transition-colors cursor-pointer group"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-6 h-6 rounded-lg bg-emerald-100 text-emerald-700 font-bold text-xs flex items-center justify-center shrink-0 group-hover:bg-[#131921] group-hover:text-emerald-400 transition-colors">
                      <Package className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-gray-900 truncate">{sku.label || sku.name}</p>
                      <p className="text-[10px] text-gray-400">{sku.category || `${sku.brand} • ${sku.unit}`}</p>
                    </div>
                  </div>
                  {sku.price > 0 ? (
                    <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200 shrink-0">
                      ₹{sku.price}
                    </span>
                  ) : (
                    <span className="text-[10px] font-medium text-gray-400 shrink-0">
                      Standard
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (inputMessage.trim() || selectedFile) {
                handleSend()
              }
            }}
            className="flex items-end gap-2"
          >
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileSelect}
              multiple
              accept="image/*,audio/*,.ogg,.opus,.mp3,.m4a,.wav"
              className="hidden"
            />

            {/* WhatsApp-style full-width pill box with internal Paperclip attachment */}
            <div className="flex-1 flex items-end bg-white border-2 border-gray-300 focus-within:ring-2 focus-within:ring-[#ff9900] focus-within:border-[#ff9900] rounded-3xl pl-3.5 pr-1.5 py-1 transition-all min-w-0">
              <textarea
                ref={inputRef}
                rows={1}
                value={inputMessage}
                onChange={(e) => setInputMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !window.matchMedia('(pointer: coarse)').matches) {
                    e.preventDefault()
                    if (!loading && (inputMessage.trim() || selectedFile)) {
                      handleSend()
                    }
                  }
                }}
                placeholder={
                  activeChatbotFlow?.inputPrompt
                    ? activeChatbotFlow.inputPrompt
                    : isDictating
                      ? 'Listening... Speak now'
                      : filePreview
                        ? 'Add notes or send...'
                        : 'Ask bot above, type @client, /sku...'
                }
                style={{ minHeight: '32px', height: 'auto' }}
                className="flex-1 py-1 bg-transparent text-xs sm:text-sm outline-none resize-none max-h-36 overflow-y-auto leading-relaxed min-w-0"
              />

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="p-1.5 text-gray-500 hover:text-amz-orange rounded-full transition-colors shrink-0 cursor-pointer ml-1"
                title="Attach Bill, Receipt or Voice Note"
                aria-label="Attach file"
              >
                <Paperclip className="w-4 h-4 -rotate-45" />
              </button>
            </div>

            {/* Dynamic WhatsApp action button: Send when text/attachment exists, Mic when empty */}
            {inputMessage.trim() || selectedFile ? (
              <button
                type="submit"
                disabled={loading}
                className="w-10 h-10 rounded-full bg-[#131921] hover:bg-black text-[#ff9900] disabled:opacity-40 flex items-center justify-center transition-all font-bold cursor-pointer shrink-0 shadow-sm"
                title="Send message"
                aria-label="Send message"
              >
                <Send className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={toggleMic}
                disabled={loading}
                className={`w-10 h-10 rounded-full flex items-center justify-center transition-all shrink-0 cursor-pointer shadow-sm ${
                  isDictating
                    ? 'bg-red-500 text-white animate-pulse'
                    : 'bg-[#131921] hover:bg-black text-[#ff9900]'
                }`}
                title={isDictating ? 'Tap to stop voice dictation' : 'Voice Dictation'}
                aria-label={isDictating ? 'Stop voice dictation' : 'Start voice dictation'}
              >
                {isDictating ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
            )}
          </form>
        </div>
      </div>
    </div>
  )
}
