import { useState, useEffect, useMemo, useRef, useCallback, lazy, Suspense } from 'react'
import toast, { Toaster, ToastBar, useToasterStore } from 'react-hot-toast'
import { useClientStore } from './store/clientStore'
import {
  ShoppingCart,
  Menu,
  Plus,
  X,
  ClipboardPlus,
  UserPlus,
  HandCoins,
  BookText,
  Search,
  Package,
  CreditCard,
  Users,
  TrendingUp,
  Sliders,
  CheckSquare,
  LogOut,
  Bell,
  CheckCheck,
  Brain,
  Gift,
  Receipt,
  Sparkles,
  Wallet,
  Droplets,
  UserCheck,
  Bot,
  RefreshCw,
} from 'lucide-react'
import {
  collection,
  getDocs,
  onSnapshot,
  query,
  orderBy,
  where,
  limit,
} from 'firebase/firestore'
import { db, auth } from './firebase-config'
import { signOut, onAuthStateChanged } from 'firebase/auth'
import ClientList from './components/ClientList'
import AddClient from './components/AddClient'
import OrdersDashboard from './components/OrdersDashboard'
import OrderModal from './components/OrderModal'
import PaymentDashboard from './components/PaymentDashboard'
import PaymentModal from './components/PaymentModal'
const LeadsDashboard = lazy(() => import('./components/LeadsDashboard'))
const StockDashboard = lazy(() => import('./components/StockDashboard'))
import AiAssistantDrawer from './components/AiAssistantDrawer'
import Login from './components/Login'
const TasksPage = lazy(() => import('./TasksPage'))
const SettingsTab = lazy(() => import('./components/SettingsTab'))
import DefaulterReminderSettings from './components/DefaulterReminderSettings'
const IntelligenceDashboard = lazy(() => import('./components/IntelligenceDashboard'))
const CelebrationsTab = lazy(() => import('./components/CelebrationsTab'))
const ExpensesDashboard = lazy(() => import('./components/ExpensesDashboard'))
const AccountsDashboard = lazy(() => import('./components/AccountsDashboard'))
const StaffSalariesDashboard = lazy(() => import('./components/StaffSalariesDashboard'))
const AccountsLedgerReportModal = lazy(() => import('./components/AccountsLedgerReportModal'))
const CustomerLedgerReportModal = lazy(() => import('./components/CustomerLedgerReportModal'))
import NetworkStatusBar from './components/NetworkStatusBar'
import ConfirmDialogHost from './components/ConfirmDialogHost'
import { showPromptDialog } from './utils/confirmDialog'
import { resolveNotificationDestination } from './utils/notificationRouting'
import { isAdminRole, isStaffRole, sanitizeTabForRole, canAccessAi } from './utils/roleAccess'
import {
  parseShareTargetUrl,
  peekLatestSharedRecord,
  clearLatestSharedRecord,
} from './utils/shareTargetUtils'
import { processAiBillImage } from './utils/aiImageHelper'
import { subscribePwaUpdate, applyPendingPwaUpdate } from './utils/pwaUpdate'
import { parseGoogleMapsLocation, extractGoogleMapsUrl, normalizeCoordinate } from './utils/locationUtils'
import {
  isMobileOrNative,
  shareOrDownloadPdf,
  buildTabularReportPdf,
  buildSimpleInvoicePdfFile,
} from './utils/pdf'

const VALID_TABS = [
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
]

const TAB_STORAGE_KEY = 'anjani_active_tab'

const getInitialTab = () => {
  if (typeof window === 'undefined') return 'orders'
  const hash = window.location.hash.replace(/^#\/?/, '').trim()
  if (VALID_TABS.includes(hash)) {
    return hash
  }
  try {
    const saved = localStorage.getItem(TAB_STORAGE_KEY)
    if (saved && VALID_TABS.includes(saved)) {
      return saved
    }
  } catch {
    // localStorage unavailable or restricted
  }
  return 'orders'
}

export function AutoDismissToastGuard() {
  const { toasts } = useToasterStore()
  const timersRef = useRef(new Map())

  useEffect(() => {
    const activeIds = new Set()
    for (const t of toasts) {
      if (!t || !t.visible || t.type === 'loading') continue
      activeIds.add(t.id)
      if (!timersRef.current.has(t.id)) {
        const timeoutMs = Math.min(Math.max(Number(t.duration) || 2500, 1500), 4000)
        const handle = setTimeout(() => {
          timersRef.current.delete(t.id)
          toast.dismiss(t.id)
        }, timeoutMs)
        timersRef.current.set(t.id, handle)
      }
    }

    for (const [id, handle] of timersRef.current.entries()) {
      if (!activeIds.has(id)) {
        clearTimeout(handle)
        timersRef.current.delete(id)
      }
    }
  }, [toasts])

  useEffect(() => {
    const map = timersRef.current
    return () => {
      for (const handle of map.values()) {
        clearTimeout(handle)
      }
      map.clear()
    }
  }, [])

  return null
}

function App() {
  const NOTIFICATION_READ_STORAGE_PREFIX = 'anjani-notification-read-v1'
  const [activeTab, setActiveTabState] = useState(getInitialTab)

  const setActiveTab = useCallback(
    (tab) => {
      if (!VALID_TABS.includes(tab)) return
      const currentRole = useClientStore.getState().userRole
      const resolvedTab = currentRole ? sanitizeTabForRole(tab, currentRole) : tab
      setActiveTabState(resolvedTab)
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(TAB_STORAGE_KEY, resolvedTab)
          if (window.location.hash.replace(/^#\/?/, '').trim() !== resolvedTab) {
            window.history.replaceState(null, '', `#${resolvedTab}`)
          }
        } catch {
          // ignore
        }
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
      }
    },
    [],
  )
  const [editOrder, setEditOrder] = useState(null)
  const [editClient, setEditClient] = useState(null)
  const [addClientOpen, setAddClientOpen] = useState(false)
  const [clientPrefill, setClientPrefill] = useState(null)
  const [addExpenseOpen, setAddExpenseOpen] = useState(false)
  const [payClient, setPayClient] = useState(null)
  const [paymentPrefill, setPaymentPrefill] = useState(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [ledgerModalOpen, setLedgerModalOpen] = useState(false)
  const [ledgerClientId, setLedgerClientId] = useState('')
  const [notificationPanelOpen, setNotificationPanelOpen] = useState(false)
  const [notifications, setNotifications] = useState([])
  const [notificationReadMap, setNotificationReadMap] = useState({})
  const notificationPanelRef = useRef(null)
  const [stockModalOpen, setStockModalOpen] = useState(false)
  const [accountsLedgerModalOpen, setAccountsLedgerModalOpen] = useState(false)
  const [stockStatementMonth, setStockStatementMonth] = useState(
    new Date().toISOString().slice(0, 7),
  )
  const [pendingLeadAction, setPendingLeadAction] = useState(null)
  const [incomingSharedLead, setIncomingSharedLead] = useState(null)
  const [highlightTaskId, setHighlightTaskId] = useState('')
  const [pwaUpdateAvailable, setPwaUpdateAvailable] = useState(false)

  useEffect(() => subscribePwaUpdate(setPwaUpdateAvailable), [])
  // ─────────────────────────────────────────
  // AUTH — DO NOT MODIFY WITHOUT TEAM REVIEW
  // ─────────────────────────────────────────
  const AUTH_CACHE_KEY = 'anjani_cached_user_v1'
  const [cachedAuthUser] = useState(() => {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return null
      const raw = window.localStorage.getItem('anjani_cached_user_v1')
      if (!raw) return null
      const parsed = JSON.parse(raw)
      return parsed && parsed.uid ? parsed : null
    } catch {
      return null
    }
  })
  const [user, setUser] = useState(cachedAuthUser)
  const [authLoading, setAuthLoading] = useState(!cachedAuthUser)
  const {
    fetchClients,
    fetchOrders,
    fetchStock,
    fetchStockTotal,
    fetchPaymentSettings,
    fetchAiSettings,
    fetchExpensesData,
    aiDrawerOpen,
    setAiDrawerOpen,
    setAiPrefill,
    orders,
    clients,
    userRole,
    fetchUserRole,
  } = useClientStore()
  const [aiInitialMode, setAiInitialMode] = useState(null)
  const shareCheckInFlightRef = useRef(false)

  const openAiWithMode = useCallback(
    (mode = 'auto', initialPrompt = '', initialFile = null, { useAiTab = false } = {}) => {
      if (!canAccessAi(useClientStore.getState().userRole)) return false
      setAiInitialMode(mode)
      if (useAiTab || activeTab === 'ai') {
        setAiDrawerOpen(false)
        setAiPrefill(initialPrompt, initialFile)
        if (activeTab !== 'ai') {
          setActiveTab('ai')
        }
        return true
      }
      setAiDrawerOpen(true, initialPrompt, initialFile)
      if (typeof window !== 'undefined' && window.history?.pushState) {
        window.history.pushState({ modal: 'ai-drawer' }, '')
      }
      return true
    },
    [activeTab, setActiveTab, setAiDrawerOpen, setAiPrefill],
  )

  const handleCloseAiDrawer = () => {
    setAiDrawerOpen(false)
    if (typeof window !== 'undefined' && window.history.state?.modal === 'ai-drawer') {
      window.history.back()
    }
  }

  useEffect(() => {
    const handlePopState = () => {
      if (aiDrawerOpen) {
        setAiDrawerOpen(false)
      }
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [aiDrawerOpen, setAiDrawerOpen])

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
      if (activeTab === 'ai') {
        document.body.style.overflow = 'hidden'
      } else {
        document.body.style.overflow = ''
      }
    }
    return () => {
      if (typeof window !== 'undefined') {
        document.body.style.overflow = ''
      }
    }
  }, [activeTab])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const currentHash = window.location.hash.replace(/^#\/?/, '').trim()
    if (!currentHash || !VALID_TABS.includes(currentHash)) {
      try {
        window.history.replaceState(null, '', `#${activeTab}`)
      } catch (_err) {
        // Ignore history API errors in restricted environments
      }
    }
    const handleHashChange = () => {
      const hash = window.location.hash.replace(/^#\/?/, '').trim()
      if (VALID_TABS.includes(hash)) {
        setActiveTabState(hash)
        try {
          localStorage.setItem(TAB_STORAGE_KEY, hash)
        } catch (_err) {
          // Ignore storage errors
        }
      }
    }
    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [activeTab])

  // Android Web Share Target handler (captures shared phone/text/mapLink and GPay receipts on launch)
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (authLoading || !user || !userRole) return

    const handleParsedShare = (parsedShare) => {
      const currentRole = useClientStore.getState().userRole
      if (currentRole && !isAdminRole(currentRole)) {
        setActiveTab('orders')
        return
      }
      // Clean query search from URL so browser refresh does not re-trigger modal
      try {
        const fallbackHash = parsedShare.hasMapLink ? '#orders' : '#leads'
        const cleanUrl = window.location.pathname + (window.location.hash || fallbackHash)
        window.history.replaceState(null, '', cleanUrl)
      } catch (err) {
        void err
      }

      if (parsedShare.hasMapLink) {
        // MAP LINK SHARE -> Open New Order with pre-filled Map Link!
        const currentClients = useClientStore.getState().clients || []
        let matchedClient = null
        if (parsedShare.phone) {
          const clean = parsedShare.phone.replace(/\D/g, '').slice(-10)
          matchedClient = currentClients.find((c) => {
            const cp = String(c.mobile || c.phone || c.contact || '').replace(/\D/g, '').slice(-10)
            return cp && cp === clean
          })
        }

        setActiveTab('orders')
        setEditOrder({
          mapLink: parsedShare.mapLink,
          locationLat: normalizeCoordinate(parsedShare.locationLat),
          locationLng: normalizeCoordinate(parsedShare.locationLng),
          location: parsedShare.name || '',
          clientId: matchedClient ? matchedClient.id : '',
          address: matchedClient?.address || '',
        })

        toast.success(
          matchedClient
            ? `📍 Map link loaded for ${matchedClient.name || 'client'}!`
            : '📍 Map link loaded into New Order!',
          { id: 'map-link-share-toast', duration: 4000 },
        )
      } else {
        // EXISTING NUMBER / CONTACT SHARE -> Opens Leads tab (100% UNCHANGED)
        setActiveTab('leads')
        setIncomingSharedLead(parsedShare)
      }
    }

    const checkIncomingShare = async () => {
      if (shareCheckInFlightRef.current) return
      shareCheckInFlightRef.current = true
      try {
        // 1. Check for POST Web Share Target Level 2 in IndexedDB (GPay payment receipt or PDF)
        const sharedRecord = await peekLatestSharedRecord()
        if (sharedRecord) {
          // Clean search params if ?shared=media was in URL
          if (window.location.search.includes('shared=')) {
            try {
              const cleanUrl = window.location.pathname + (window.location.hash || '#ai')
              window.history.replaceState(null, '', cleanUrl)
            } catch (_err) {
              // Ignore history API errors
            }
          }

          if (sharedRecord.hasFile && (sharedRecord.file || sharedRecord.blob)) {
            const currentRole = useClientStore.getState().userRole
            if (!canAccessAi(currentRole)) {
              await clearLatestSharedRecord()
              setActiveTab('orders')
              return
            }
            const rawFile = sharedRecord.file || sharedRecord.blob
            const fileObj =
              rawFile instanceof File
                ? rawFile
                : new File([rawFile], sharedRecord.fileName || 'gpay_receipt.jpg', {
                    type: sharedRecord.fileType || rawFile.type || 'image/jpeg',
                  })

            const processed = await processAiBillImage(fileObj)
            const prompt = sharedRecord.text || ''

            const opened = openAiWithMode('auto', prompt, processed, { useAiTab: true })
            if (opened) {
              await clearLatestSharedRecord()
              toast.success('📷 Receipt/Image attached to AI Assistant!', {
                id: 'media-share-toast',
                duration: 3000,
              })
            }
            return
          }

          if (sharedRecord.text || sharedRecord.url || sharedRecord.title) {
            const queryStr = `?share_text=${encodeURIComponent(sharedRecord.text)}&share_title=${encodeURIComponent(sharedRecord.title)}&share_url=${encodeURIComponent(sharedRecord.url)}`
            const parsedShare = parseShareTargetUrl(queryStr)
            await clearLatestSharedRecord()
            if (parsedShare) {
              handleParsedShare(parsedShare)
              return
            }
          } else {
            await clearLatestSharedRecord()
          }
        }
      } catch (dbErr) {
        console.warn('Error reading shared record:', dbErr)
        await clearLatestSharedRecord()
        toast.error('Could not attach shared receipt. Please try again.', {
          id: 'media-share-toast',
          duration: 3500,
        })
      } finally {
        shareCheckInFlightRef.current = false
      }

      // 2. Check for traditional GET query share (?share_text=... or ?mapLink=...)
      const parsedShare = parseShareTargetUrl(window.location.search)
      if (parsedShare) {
        handleParsedShare(parsedShare)
      }
    }

    checkIncomingShare()
    window.addEventListener('popstate', checkIncomingShare)

    // Listen for Service Worker postMessage wakeup when app is already open
    const handleSwMessage = (event) => {
      if (event.data?.type === 'ANJANI_SHARE_TARGET_RECEIVED') {
        checkIncomingShare()
      }
    }
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage)
    }

    return () => {
      window.removeEventListener('popstate', checkIncomingShare)
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage)
      }
    }
  }, [authLoading, user, userRole, setActiveTab, openAiWithMode])

  // Handle native Android deep links (e.g. opened via Open With: Anjani Water from Google Maps link)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const isNative = Boolean(window.Capacitor?.isNativePlatform?.())
    if (!isNative) return

    let cleanup = null
    try {
      const appPlugin = window.Capacitor?.Plugins?.App
      if (appPlugin?.addListener) {
        const listenerPromise = appPlugin.addListener('appUrlOpen', (event) => {
          if (!event?.url) return
          const parsed = parseGoogleMapsLocation(event.url) || { mapLink: extractGoogleMapsUrl(event.url) }
          if (parsed?.mapLink) {
            setActiveTab('orders')
            setEditOrder({
              mapLink: parsed.mapLink,
              locationLat: normalizeCoordinate(parsed.lat),
              locationLng: normalizeCoordinate(parsed.lng),
            })
            toast.success('📍 Map link loaded into New Order!', { id: 'map-link-native-toast', duration: 4000 })
          }
        })
        if (listenerPromise?.then) {
          listenerPromise.then((handle) => {
            cleanup = () => handle?.remove?.()
          })
        }
      }
    } catch (err) {
      console.warn('Capacitor deep-link listener initialization:', err)
    }

    return () => {
      if (cleanup) cleanup()
    }
  }, [setActiveTab])

  useEffect(() => {
    if (!authLoading && userRole && !isAdminRole(userRole)) {
      const safeTab = sanitizeTabForRole(activeTab, userRole)
      if (activeTab !== safeTab) {
        setActiveTab(safeTab)
      }
      if (aiDrawerOpen) setAiDrawerOpen(false)
      if (editOrder !== null) setEditOrder(null)
    }
  }, [authLoading, userRole, activeTab, setActiveTab, aiDrawerOpen, setAiDrawerOpen, editOrder])

  const readStorageKey = user?.uid ? `${NOTIFICATION_READ_STORAGE_PREFIX}-${user.uid}` : null

  const visibleNotifications = useMemo(() => {
    return notifications.filter((item) => {
      if (isAdminRole(userRole)) return true
      if (item.targetRole === 'admin') return false
      return item.targetUserId === user?.uid
    })
  }, [notifications, userRole, user?.uid])

  const unreadNotificationCount = useMemo(() => {
    return visibleNotifications.reduce(
      (count, item) => (notificationReadMap[item.id] ? count : count + 1),
      0,
    )
  }, [notificationReadMap, visibleNotifications])

  // AUTH: monitors login/logout state with fast-path cache and watchdog timer
  useEffect(() => {
    // Safety watchdog: ensure loading screen NEVER hangs longer than 2.5s on slow mobile networks
    const watchdogTimer = setTimeout(() => {
      setAuthLoading(false)
    }, 2500)

    const unsubAuth = onAuthStateChanged(auth, async (currentUser) => {
      clearTimeout(watchdogTimer)
      setUser(currentUser)

      if (currentUser) {
        // Fast-path: immediate cache check so user sees UI instantly
        try {
          window.localStorage.setItem(
            AUTH_CACHE_KEY,
            JSON.stringify({
              uid: currentUser.uid,
              email: currentUser.email || '',
              displayName: currentUser.displayName || '',
            }),
          )
          const cachedRole = window.localStorage.getItem(`anjani_user_role_${currentUser.uid}`)
          if (cachedRole) {
            useClientStore.setState({ userRole: cachedRole })
          } else if (
            currentUser.email?.toLowerCase().includes('admin') ||
            currentUser.email?.toLowerCase().includes('owner')
          ) {
            useClientStore.setState({ userRole: 'admin' })
          }
        } catch (_e) {
          // Ignore localStorage errors
        }

        // Release loading screen immediately!
        setAuthLoading(false)

        // Fetch/sync fresh role in background without blocking screen
        fetchUserRole(currentUser.uid)
      } else {
        try {
          window.localStorage.removeItem(AUTH_CACHE_KEY)
        } catch (_e) {
          // Ignore localStorage errors
        }
        await fetchUserRole(null)
        setAuthLoading(false)
      }
    })

    return () => {
      clearTimeout(watchdogTimer)
      unsubAuth()
    }
  }, [fetchUserRole])

  // FCM Auto-initialization for robustness (wait until Firebase Auth session is verified so we never double-register)
  useEffect(() => {
    const canNotify = typeof Notification !== 'undefined' && Notification.permission === 'granted'
    if (user?.uid && auth?.currentUser?.uid === user.uid && canNotify) {
      const initFcmAuto = async () => {
        try {
          const { initializeFcm } = await import('./services/fcm-setup')
          await initializeFcm(user.uid, user.email)
        } catch (err) {
          console.error('FCM auto-init error:', err)
        }
      }
      initFcmAuto()
    }
  }, [user])

  const handleEnableNotifications = async () => {
    if (!user) {
      toast.error('User not logged in.')
      return
    }
    try {
      console.log('Starting notification setup...')
      const { initializeFcm, sendLocalTestNotification } = await import('./services/fcm-setup')
      console.log('FCM module imported successfully')
      const result = await initializeFcm(user.uid, user.email)
      console.log('FCM initialization result:', result)

      if (result.success) {
        toast.success(`Push notifications enabled (${result.tokenPreview})`)
        sendLocalTestNotification(result.serviceWorkerRegistration).then((testSent) => {
          if (testSent) {
            toast.success('Test notification sent to this device.')
          } else {
            toast.error('Device registered, but test notification could not be displayed.')
          }
        })
        if (!result.tokenStored) {
          toast.error('Notification permission granted, but token record could not be verified.')
        }
      } else {
        console.log('FCM initialization failed with reason:', result.reason)
        if (result.reason === 'permission-denied') {
          toast.error(
            'Notification permission denied. Please allow notifications in browser settings.',
          )
        } else if (result.reason === 'unsupported-browser') {
          toast.error('This browser does not support Firebase web push notifications.')
        } else if (result.reason === 'service-worker-unavailable') {
          toast.error('Service Worker is not available in this browser context.')
        } else if (result.reason === 'token-missing') {
          toast.error('Permission granted, but Firebase could not issue a device token.')
        } else {
          toast.error('Failed to enable notifications. Please check browser permissions.')
        }
      }
    } catch (error) {
      console.error('Error in handleEnableNotifications:', error)
      toast.error('Error enabling notifications: ' + error.message)
    }
  }

  const formatNotificationTime = (value) => {
    if (!value) return ''

    const asDate =
      value?.toDate?.() ||
      (typeof value === 'object' && typeof value.seconds === 'number'
        ? new Date(value.seconds * 1000)
        : new Date(value))

    if (!(asDate instanceof Date) || Number.isNaN(asDate.getTime())) return ''

    return asDate.toLocaleString([], {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })
  }

  const markNotificationAsRead = (notificationId) => {
    if (!notificationId) return

    setNotificationReadMap((prev) => {
      const next = { ...prev, [notificationId]: true }
      if (readStorageKey) {
        window.localStorage.setItem(readStorageKey, JSON.stringify(next))
      }
      return next
    })
  }

  const markAllNotificationsAsRead = () => {
    const next = visibleNotifications.reduce((acc, item) => {
      acc[item.id] = true
      return acc
    }, {})

    setNotificationReadMap(next)
    if (readStorageKey) {
      window.localStorage.setItem(readStorageKey, JSON.stringify(next))
    }
    toast.success('Notifications cleared')
  }

  const handleBellClick = () => {
    setNotificationPanelOpen((prev) => !prev)
  }

  const navigateFromNotification = useCallback(
    (item = {}, { openOrderModal = false } = {}) => {
      const { targetTab, orderId } = resolveNotificationDestination(item, { userRole })
      setNotificationPanelOpen(false)
      setActiveTab(targetTab)
      if (targetTab === 'tasks' && item.taskId) {
        setHighlightTaskId(String(item.taskId))
      }
      if (isAdminRole(userRole) && openOrderModal && orderId && Array.isArray(orders)) {
        const matched = orders.find((o) => o && (o.id === orderId || o.orderId === orderId))
        if (matched) {
          setEditOrder(matched)
        }
      }
    },
    [orders, setActiveTab, userRole],
  )

  const handleNotificationClick = (item) => {
    if (!item) return
    markNotificationAsRead(item.id)
    navigateFromNotification(item, { openOrderModal: Boolean(item.orderId) })
  }

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return undefined
    const handleSwMessage = (event) => {
      if (event?.data?.type !== 'ANJANI_NOTIFICATION_ACTION') return
      const payload = event.data.data || {}
      navigateFromNotification(payload, {
        openOrderModal: event.data.action === 'open_order' || Boolean(payload.orderId),
      })
    }
    navigator.serviceWorker.addEventListener('message', handleSwMessage)
    return () => navigator.serviceWorker.removeEventListener('message', handleSwMessage)
  }, [navigateFromNotification])

  useEffect(() => {
    if (!readStorageKey) {
      setNotificationReadMap({})
      return
    }

    const savedValue = window.localStorage.getItem(readStorageKey)
    if (!savedValue) {
      setNotificationReadMap({})
      return
    }

    try {
      const parsed = JSON.parse(savedValue)
      setNotificationReadMap(parsed && typeof parsed === 'object' ? parsed : {})
    } catch {
      setNotificationReadMap({})
    }
  }, [readStorageKey])

  useEffect(() => {
    if (!user || !userRole) return undefined

    const isAdminUser = isAdminRole(userRole)
    const notificationQuery = isAdminUser
      ? query(collection(db, 'notifications'), orderBy('timestamp', 'desc'), limit(20))
      : query(collection(db, 'notifications'), where('targetUserId', '==', user.uid), limit(30))

    const toMillis = (val) =>
      val?.toMillis?.() ||
      val?.toDate?.()?.getTime?.() ||
      (typeof val?.seconds === 'number' ? val.seconds * 1000 : new Date(val || 0).getTime()) ||
      0

    const unsubscribe = onSnapshot(
      notificationQuery,
      (snapshot) => {
        const fetchedNotifications = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
        if (!isAdminUser) {
          fetchedNotifications.sort((a, b) => toMillis(b.timestamp) - toMillis(a.timestamp))
        }
        setNotifications(fetchedNotifications.slice(0, 20))
      },
      (error) => {
        console.error('Failed to subscribe to notifications:', error)
      },
    )

    return () => {
      unsubscribe()
    }
  }, [user, userRole])

  useEffect(() => {
    if (!notificationPanelOpen) return undefined

    const handleOutsidePanelClick = (event) => {
      if (!notificationPanelRef.current?.contains(event.target)) {
        setNotificationPanelOpen(false)
      }
    }

    document.addEventListener('mousedown', handleOutsidePanelClick)
    return () => {
      document.removeEventListener('mousedown', handleOutsidePanelClick)
    }
  }, [notificationPanelOpen])

  // AUTH: data is only fetched when user is signed in — do not remove the guard
  useEffect(() => {
    if (!user) return undefined // AUTH: do not remove — prevents data fetch for unauthenticated users

    const unsubOrders = fetchOrders()
    let unsubClients, unsubStock, unsubStockTotal, unsubExpenseData
    fetchPaymentSettings()
    fetchAiSettings()

    if (userRole === 'admin') {
      unsubClients = fetchClients()
      unsubStock = fetchStock()
      unsubStockTotal = fetchStockTotal()
      if (typeof fetchExpensesData === 'function') {
        unsubExpenseData = fetchExpensesData()
      }
    }

    return () => {
      if (unsubOrders) unsubOrders()
      if (unsubClients) unsubClients()
      if (unsubStock) unsubStock()
      if (unsubStockTotal) unsubStockTotal()
      if (unsubExpenseData) unsubExpenseData()
    }
  }, [fetchClients, fetchOrders, fetchStock, fetchStockTotal, fetchPaymentSettings, fetchAiSettings, fetchExpensesData, user, userRole])

  // AUTH: signs out the current user and clears session
  const handleLogout = async () => {
    try {
      try {
        window.localStorage.removeItem(AUTH_CACHE_KEY)
      } catch (_e) {
        // Ignore localStorage errors
      }
      await signOut(auth)
      toast.success('Signed out successfully')
    } catch {
      toast.error('Failed to sign out')
    }
  }

  // AUTH: simple admin check — placeholder for proper role system
  const isAdmin =
    user?.email?.toLowerCase()?.includes('admin') || user?.email?.toLowerCase()?.includes('owner')

  const navItems = [
    { id: 'orders', label: 'Orders', icon: <ShoppingCart size={20} /> },
    ...(isStaffRole(userRole) ? [{ id: 'tasks', label: 'Tasks', icon: <CheckSquare size={20} /> }] : []),
    { id: 'clients', label: 'Clients', icon: <Users size={20} /> },
    { id: 'ai', label: 'AI', icon: <Bot size={20} /> },
  ].filter((item) => isAdminRole(userRole) || item.id === 'orders' || (isStaffRole(userRole) && item.id === 'tasks'))

  const drawerNavItems = [
    isAdminRole(userRole) && {
      id: 'payments',
      label: 'Transactions',
      icon: <CreditCard size={20} />,
    },
    isAdminRole(userRole) && {
      id: 'stock',
      label: 'Stock',
      icon: <Package size={20} />,
    },
    (isAdminRole(userRole) || isStaffRole(userRole)) && { id: 'tasks', label: 'Tasks', icon: <CheckSquare size={20} /> },
    isAdminRole(userRole) && {
      id: 'accounts',
      label: 'Accounts & Staff Cash',
      icon: <Wallet size={20} />,
    },
    isAdminRole(userRole) && {
      id: 'staff',
      label: 'Staff & Salaries',
      icon: <UserCheck size={20} />,
    },
    isAdminRole(userRole) && {
      id: 'intelligence',
      label: 'Intelligence Hub',
      icon: <Brain size={20} />,
    },
    isAdminRole(userRole) && {
      id: 'celebrations',
      label: 'Celebrations',
      icon: <Gift size={20} />,
    },
    ...navItems.filter((i) => i.id !== 'ai'),
    isAdminRole(userRole) && {
      id: 'expenses',
      label: 'Expenses',
      icon: <Receipt size={20} />,
    },
    isAdminRole(userRole) && {
      id: 'settings',
      label: 'Settings',
      icon: <Sliders size={20} />,
    },
  ].filter(Boolean)

  const drawerQuickActions = [
    {
      id: 'quick-new-order',
      label: 'New Order',
      icon: <ClipboardPlus size={18} />,
      onClick: () => {
        setActiveTab('orders')
        setEditOrder({})
        setDrawerOpen(false)
      },
    },
    {
      id: 'quick-open-leads',
      label: 'Open Leads',
      icon: <TrendingUp size={18} />,
      onClick: () => {
        setActiveTab('leads')
        setDrawerOpen(false)
      },
    },
    {
      id: 'quick-add-client',
      label: 'Add Client',
      icon: <UserPlus size={18} />,
      onClick: () => {
        setActiveTab('clients')
        setAddClientOpen(true)
        setDrawerOpen(false)
      },
    },
    {
      id: 'quick-record-payment',
      label: 'Record Payment',
      icon: <HandCoins size={18} />,
      onClick: () => {
        setActiveTab('payments')
        setPayClient({})
        setPaymentPrefill(null)
        setDrawerOpen(false)
      },
    },
  ].filter(() => userRole === 'admin')

  const openReportWindow = ({
    title,
    columns,
    rows,
    metadata = [],
    reportWindow: providedReportWindow = null,
    styles = '', // Optional: extra CSS
  }) => {
    const reportWindow = providedReportWindow || window.open('', '_blank', 'width=900,height=700')
    if (!reportWindow) {
      toast.error('Popup blocked. Please allow popups to generate PDF report.')
      return false
    }

    const generatedAt = new Date().toLocaleString('en-IN')
    const headerRow = columns.map((col) => `<th>${col}</th>`).join('')
    const bodyRows = rows
      .map((row) => `<tr>${row.map((cell) => `<td>${cell || '-'}</td>`).join('')}</tr>`)
      .join('')
    const metadataRows = metadata
      .filter(Boolean)
      .map((entry) => `<p class="meta">${entry}</p>`)
      .join('')

    reportWindow.document.write(`
      <html>
        <head>
          <title>${title}</title>
          <style>
            body { font-family: Arial, sans-serif; margin: 24px; color: #111827; }
            h1 { margin: 0 0 6px; font-size: 22px; }
            .meta { margin-bottom: 16px; color: #6b7280; font-size: 12px; }
            table { width: 100%; border-collapse: collapse; font-size: 13px; }
            th, td { border: 1px solid #e5e7eb; padding: 8px; text-align: left; }
            th { background: #f3f4f6; font-weight: 700; }
            ${styles}
          </style>
        </head>
        <body>
          <h1>${title}</h1>
          <p class="meta">Generated: ${generatedAt}</p>
          ${metadataRows}
          <table>
            <thead><tr>${headerRow}</tr></thead>
            <tbody>${bodyRows}</tbody>
          </table>
          <script>
            window.onload = () => {
              window.print();
            }
          </script>
        </body>
      </html>
    `)
    reportWindow.document.close()
    return true
  }


  const handleRecordPaymentFromOrder = (order) => {
    const client = clients.find((c) => c.id === order.clientId)
    const amount =
      Number(order.totalAmount) || (Number(order.qty) || 0) * (Number(order.rate) || 0)
    const now = new Date()
    const date = now.toISOString().slice(0, 10)
    const time = now.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })

    setPayClient(client || {})
    setPaymentPrefill({
      amount,
      date,
      time,
      note: `Payment received for order ${order.orderId || order.id}`,
    })
  }

  const handleOrderInvoiceWhatsApp = async (order) => {
    const client = clients.find((c) => c.id === order.clientId)
    const clientName = order.clientName || order.customerName || client?.name || 'Unknown Client'
    const mobile = order.mobile || order.phone || client?.mobile || ''
    const amountVal =
      Number(order.totalAmount) || (Number(order.qty) || 0) * (Number(order.rate) || 0)
    const amount = amountVal.toLocaleString('en-IN')
    const pdfFile = buildSimpleInvoicePdfFile({
      order,
      clientName,
      mobile,
      paymentSettings: useClientStore.getState()?.paymentSettings,
    })
    const invoiceTitle = `Invoice ${order.orderId || order.id || ''}`
    const msg = `${invoiceTitle}\nClient: ${clientName}\nAmount: Rs.${amount}`

    // Try native share sheet (opens WhatsApp, Drive, etc. on Android)
    try {
      if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [pdfFile] }))) {
        await navigator.share({ title: invoiceTitle, text: msg, files: [pdfFile] })
        toast.success('Invoice PDF copy ready — select app or WhatsApp to send.')
        return
      }
    } catch (err) {
      if (err?.name === 'AbortError') return
    }

    // Desktop fallback: download PDF + open WhatsApp with text
    await shareOrDownloadPdf(pdfFile, invoiceTitle, msg)
    if (mobile) {
      window.open(`https://wa.me/91${mobile}?text=${encodeURIComponent(msg)}`, '_blank')
    }
  }

  const handleStockStatementPdf = async () => {
    try {
      const selectedMonthStr = stockStatementMonth
      if (!selectedMonthStr) {
        toast.error('Please select a month.')
        return
      }

      const [year, month] = selectedMonthStr.split('-').map(Number)
      const startDate = new Date(year, month - 1, 1)
      const endDate = new Date(year, month, 0, 23, 59, 59, 999)

      const getTime = (value) => {
        if (!value) return 0
        if (value?.toMillis) return value.toMillis()
        if (value?.seconds) return value.seconds * 1000
        if (value instanceof Date) return value.getTime()
        if (typeof value === 'string') {
          const ddmmyyyy = value.match(/^(\d{2})-(\d{2})-(\d{4})$/)
          if (ddmmyyyy) {
            const [, dd, mm, yyyy] = ddmmyyyy
            return new Date(`${yyyy}-${mm}-${dd}T00:00:00`).getTime()
          }
          return new Date(value).getTime()
        }
        return 0
      }

      const getQty = (raw) => {
        const hasLegacyProducedDelivered =
          raw.produced !== undefined || raw.delivered !== undefined
        if (hasLegacyProducedDelivered && raw.qty === undefined) {
          return (Number(raw.produced) || 0) - (Number(raw.delivered) || 0)
        }
        return Number(raw.qty || raw.boxes || raw.quantity) || 0
      }

      // 1. Fetch ALL stock docs to ensure accuracy (handling legacy fields and various date formats)
      // If performance becomes an issue, we can optimize by storing monthly snapshots.
      console.log(`[StockReport] Fetching all stock entries for accurate calculation...`)
      const allSnap = await getDocs(collection(db, 'stock'))
      const allEntries = allSnap.docs.map((d) => ({ id: d.id, ...d.data() }))

      let openingBalance = 0
      const monthlyTxns = []

      const startMs = startDate.getTime()
      const endMs = endDate.getTime()

      allEntries.forEach((entry) => {
        const entryTime = getTime(entry.date || entry.createdAt)
        const qty = getQty(entry)

        if (entryTime < startMs) {
          openingBalance += qty
        } else if (entryTime >= startMs && entryTime <= endMs) {
          monthlyTxns.push({ ...entry, _time: entryTime, _qty: qty })
        }
      })

      // Sort monthly transactions by date
      monthlyTxns.sort((a, b) => a._time - b._time)

      let runningBalance = openingBalance
      const rows = []
      // Opening Balance Row
      rows.push(['-', 'OPENING BALANCE', '-', '-', openingBalance.toLocaleString('en-IN')])

      monthlyTxns.forEach((data) => {
        const qty = data._qty
        const debit = qty < 0 ? Math.abs(qty).toLocaleString('en-IN') : '-'
        const credit = qty > 0 ? qty.toLocaleString('en-IN') : '-'
        runningBalance += qty

        let dateDisplay = '-'
        const d = data.date || data.createdAt
        if (d?.toDate) {
          dateDisplay = d.toDate().toLocaleDateString('en-IN')
        } else if (typeof d === 'string') {
          dateDisplay = d
        } else if (d instanceof Date) {
          dateDisplay = d.toLocaleDateString('en-IN')
        }

        rows.push([
          dateDisplay,
          data.narration || data.note || '-',
          debit,
          credit,
          runningBalance.toLocaleString('en-IN'),
        ])
      })

      // Closing Balance Row
      rows.push(['-', 'CLOSING BALANCE', '-', '-', runningBalance.toLocaleString('en-IN')])

      const columns = ['Date', 'Description', 'Debit', 'Credit', 'Balance']
      const columnWidths = [0.18, 0.42, 0.12, 0.12, 0.16] // Better distribution for Description
      const metadata = [
        `Period: ${startDate.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}`,
      ]

      if (isMobileOrNative) {
        const file = buildTabularReportPdf({
          title: 'Stock Statement',
          columns,
          rows,
          metadata,
          columnWidths,
          filename: `stock_statement_${selectedMonthStr}.pdf`,
        })
        await shareOrDownloadPdf(file, 'Stock Statement')
      } else {
        // For web, we inject styles to handle widths
        openReportWindow({
          title: 'Stock Statement Report (PDF)',
          columns,
          rows,
          metadata,
          styles: 'table td:nth-child(2) { width: 42%; } table td:nth-child(3), table td:nth-child(4) { width: 12%; text-align: center; }',
        })
      }

      setStockModalOpen(false)
    } catch (error) {
      const errorMessage = error.message || 'Unknown error'
      if (errorMessage.includes('index')) {
        toast.error('Firestore index required. Check console for link.')
      } else {
        toast.error(`Error: ${errorMessage.slice(0, 50)}`)
      }
      console.error('[StockReport Error]', error)
    }
  }

  const handleOrderSpecificPrintPdf = async () => {
    if (orders.length === 0) {
      toast.error('No orders available for report.')
      return
    }

    const searchValue = await showPromptDialog({
      title: 'Find Order for Print',
      message: 'Enter Order ID, client name, or mobile number:',
      placeholder: 'e.g. ORD-1234 or Ramesh...',
      confirmText: 'Find Order',
    })
    if (searchValue === null) return

    const searchTerm = searchValue.trim().toLowerCase()
    if (!searchTerm) {
      toast.error('Please enter a value to search orders.')
      return
    }

    const matchedOrders = orders.filter((order) => {
      const client = clients.find((c) => c.id === order.clientId)
      const clientName = (
        client?.name ||
        order.clientName ||
        order.customerName ||
        ''
      ).toLowerCase()
      const mobile = String(client?.mobile || order.mobile || order.phone || '').toLowerCase()
      const orderId = String(order.orderId || order.id || '').toLowerCase()
      return (
        orderId.includes(searchTerm) ||
        clientName.includes(searchTerm) ||
        mobile.includes(searchTerm)
      )
    })

    if (matchedOrders.length === 0) {
      toast.error('No matching orders found.')
      return
    }

    if (matchedOrders.length > 1) {
      toast.error(
        'Multiple matching orders found. Please search by exact Order ID for single invoice.',
      )
      return
    }

    const order = matchedOrders[0]
    const client = clients.find((c) => c.id === order.clientId)
    const clientName = client?.name || order.clientName || order.customerName || 'Unknown Client'
    const mobile = client?.mobile || order.mobile || order.phone || '-'

    const pdfFile = buildSimpleInvoicePdfFile({
      order,
      clientName,
      mobile,
      paymentSettings: useClientStore.getState()?.paymentSettings,
    })
    await shareOrDownloadPdf(pdfFile, `Invoice ${order.orderId || order.id || ''}`)
  }

  const drawerReports = [
    {
      id: 'report-order-specific',
      label: 'Order Specific Print (PDF)',
      icon: <Search size={18} />,
      onClick: () => {
        handleOrderSpecificPrintPdf()
        setDrawerOpen(false)
      },
    },
    {
      id: 'report-ledger-statement',
      label: 'Ledger Statement (PDF)',
      icon: <BookText size={18} />,
      onClick: () => {
        if (clients.length === 0) {
          toast.error('No clients available for ledger statement.')
          setDrawerOpen(false)
          return
        }
        setLedgerClientId((prev) => prev || clients[0]?.id || '')
        setDrawerOpen(false)
        setLedgerModalOpen(true)
      },
    },
    {
      id: 'report-stock-statement',
      label: 'Stock Statement (PDF)',
      icon: <Package size={18} />,
      onClick: () => {
        setDrawerOpen(false)
        setStockModalOpen(true)
      },
    },
    {
      id: 'report-accounts-ledger',
      label: 'Accounts & Cash Ledger (PDF)',
      icon: <Wallet size={18} />,
      onClick: () => {
        setDrawerOpen(false)
        setAccountsLedgerModalOpen(true)
      },
    },
  ].filter((r) => {
    if (r.id === 'report-order-specific') return true
    return userRole === 'admin' || isAdmin
  })

  const handleAiOpenPaymentModal = (prefill, { closeDrawer = false } = {}) => {
    if (prefill?.clientId) {
      const client = clients.find((c) => c.id === prefill.clientId)
      setPayClient(client || {})
    } else if (prefill?.clientName) {
      const client = clients.find(
        (c) => c.name?.toLowerCase() === prefill.clientName.toLowerCase(),
      )
      setPayClient(client || { name: prefill.clientName })
    } else if (prefill && typeof prefill === 'object' && prefill.id) {
      setPayClient(prefill)
    } else {
      setPayClient({})
    }
    setPaymentPrefill(prefill || null)
    if (closeDrawer) setAiDrawerOpen(false)
  }

  const handleAiOpenModal = (target, payload = {}, { closeDrawer = false } = {}) => {
    if (target === 'new_expense_modal') {
      setActiveTab('expenses')
      setAddExpenseOpen(true)
    } else if (target === 'customer_ledger_modal') {
      setLedgerClientId(payload?.client?.id || clients[0]?.id || '')
      setLedgerModalOpen(true)
    } else if (target === 'accounts_ledger_modal') {
      setAccountsLedgerModalOpen(true)
    } else if (target === 'stock_report_modal') {
      setStockModalOpen(true)
    } else if (target === 'new_client_modal') {
      setClientPrefill(payload?.prefill || null)
      setAddClientOpen(true)
    }
    if (closeDrawer) setAiDrawerOpen(false)
  }

  // AUTH: show loading screen while Firebase resolves the auth state on startup
  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#f8f9fa] font-sans flex items-center justify-center px-4">
        <div className="text-center">
          <h1 className="text-2xl font-black tracking-tighter text-[#131921]">
            ANJANI <span className="text-[#ff9900]">WATER</span>
          </h1>
          <p className="mt-4 text-gray-600">Loading...</p>
        </div>
      </div>
    )
  }

  // AUTH: gate — unauthenticated users see login screen only, do not remove
  if (!user) {
    return <Login />
  }

  return (
    <div className="min-h-screen bg-[#f8f9fa] font-sans overflow-x-clip">
      <AutoDismissToastGuard />
      <Toaster
        position="top-center"
        toastOptions={{
          duration: 2500,
          style: {
            background: '#ffffff',
            color: '#131921',
            border: '1px solid #e5e7eb',
            boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.1)',
            borderRadius: '12px',
            fontWeight: '700',
            fontSize: '14px',
            padding: '12px 18px',
            cursor: 'pointer',
          },
          success: { iconTheme: { primary: '#25D366', secondary: '#fff' }, duration: 2500 },
          error: { iconTheme: { primary: '#EF4444', secondary: '#fff' }, duration: 4000 },
        }}
      >
        {(t) => (
          <ToastBar toast={t}>
            {({ icon, message }) => (
              <div
                role="button"
                tabIndex={0}
                onClick={() => toast.dismiss(t.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') toast.dismiss(t.id)
                }}
                className="flex items-center gap-2 cursor-pointer w-full select-none"
              >
                {icon}
                <div className="flex-1">{message}</div>
                {t.type !== 'loading' && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      toast.dismiss(t.id)
                    }}
                    className="p-1 rounded-full hover:bg-gray-100 text-gray-400 hover:text-gray-700 ml-1 inline-flex items-center justify-center text-xs font-bold transition-colors"
                    aria-label="Dismiss notification"
                  >
                    ✕
                  </button>
                )}
              </div>
            )}
          </ToastBar>
        )}
      </Toaster>

      {/* Unified Top Header (all screen sizes) */}
      <header className="sticky top-0 bg-white shadow-sm z-40 flex items-center justify-between px-4 py-3">
        <div className="flex items-center">
          <button
            onClick={() => setDrawerOpen(true)}
            className="p-2 rounded-xl text-gray-500 hover:bg-gray-100 transition-colors"
            aria-label="Open menu"
          >
            <Menu size={22} />
          </button>
          <div className="ml-2">
            <h1 className="text-xl font-black tracking-tighter text-[#131921]">
              ANJANI <span className="text-[#ff9900]">WATER</span>
            </h1>
          </div>
        </div>
        {/* AUTH: user email + logout button — do not remove */}
        <div className="flex items-center gap-2 relative" ref={notificationPanelRef}>
          {canAccessAi(userRole) && (
            <button
              onClick={() => setActiveTab('ai')}
              className="p-2 rounded-xl text-[#ff9900] bg-orange-50 hover:bg-orange-100 transition-colors relative flex items-center justify-center border border-orange-200"
              aria-label="Anjani AI Assistant"
              title="Anjani AI Assistant (Scan Vendor Bill / Queries)"
            >
              <Sparkles size={19} className="text-[#ff9900]" />
            </button>
          )}
          <button
            onClick={handleBellClick}
            className="p-2 rounded-xl text-orange-500 hover:bg-orange-50 transition-colors relative"
            aria-label="Notifications"
            title="Notifications"
          >
            <Bell size={20} />
            {unreadNotificationCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] rounded-full bg-red-500 text-white text-[11px] font-bold px-1 flex items-center justify-center">
                {unreadNotificationCount > 9 ? '9+' : unreadNotificationCount}
              </span>
            )}
          </button>
          {notificationPanelOpen && (
            <div className="absolute right-0 top-12 w-[320px] max-h-[420px] overflow-hidden bg-white border border-gray-100 rounded-2xl shadow-xl z-50">
              <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between">
                <p className="text-sm font-black text-[#131921]">Notifications</p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={markAllNotificationsAsRead}
                    disabled={visibleNotifications.length === 0}
                    className="inline-flex items-center gap-1 text-xs font-bold text-gray-500 hover:text-[#131921] disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <CheckCheck size={14} />
                    Clear all
                  </button>
                  <button
                    onClick={handleEnableNotifications}
                    className="text-xs font-bold text-orange-500 hover:text-orange-600"
                  >
                    Enable
                  </button>
                </div>
              </div>
              <div className="max-h-[360px] overflow-y-auto">
                {visibleNotifications.length === 0 ? (
                  <p className="px-4 py-6 text-sm text-gray-500">No notifications yet.</p>
                ) : (
                  visibleNotifications.map((item) => {
                    const isRead = !!notificationReadMap[item.id]
                    return (
                      <button
                        type="button"
                        key={item.id}
                        onClick={() => handleNotificationClick(item)}
                        className={`w-full text-left px-4 py-3 border-b border-gray-50 hover:bg-gray-50 transition-colors cursor-pointer ${isRead ? 'bg-white' : 'bg-orange-50/40'}`}
                      >
                        <p className="text-sm font-bold text-[#131921]">
                          {item.title || item.message || 'Notification'}
                        </p>
                        {item.message && item.title ? (
                          <p className="mt-1 text-xs text-gray-600">{item.message}</p>
                        ) : null}
                        <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-gray-400">
                          <span>{formatNotificationTime(item.timestamp)}</span>
                          <span className="font-bold text-orange-500">Tap to open →</span>
                        </div>
                      </button>
                    )
                  })
                )}
              </div>
            </div>
          )}
          <span className="text-sm text-gray-600 hidden sm:inline">{user?.email}</span>
          <button
            onClick={handleLogout}
            className="p-2 rounded-xl text-gray-500 hover:bg-gray-100 transition-colors"
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut size={20} />
          </button>
        </div>
      </header>

      <NetworkStatusBar />

      {/* Main Content Area */}
      <div
        className={`flex flex-col ${
          activeTab === 'ai'
            ? 'h-[calc(100dvh-130px-env(safe-area-inset-bottom,0px))] max-h-[calc(100dvh-130px-env(safe-area-inset-bottom,0px))] overflow-hidden'
            : 'min-h-screen'
        }`}
      >
        <div
          className={`max-w-5xl mx-auto w-full min-w-0 ${
            activeTab === 'ai'
              ? 'flex-1 flex flex-col h-full p-0 overflow-hidden'
              : 'px-3.5 sm:px-4 pb-28'
          }`}
        >
          {(activeTab === 'orders' || !isAdminRole(userRole)) && (
            <OrdersDashboard
              onEdit={setEditOrder}
              onCopy={(o) => {
                const now = new Date()
                const yyyy = now.getFullYear()
                const mm = String(now.getMonth() + 1).padStart(2, '0')
                const dd = String(now.getDate()).padStart(2, '0')
                const localDate = `${yyyy}-${mm}-${dd}`
                const hh = String(now.getHours()).padStart(2, '0')
                const min = String(now.getMinutes()).padStart(2, '0')
                const localTime = `${hh}:${min}`
                setEditOrder({
                  ...o,
                  id: null,
                  date: localDate,
                  time: localTime,
                  deliveryDate: localDate,
                  orderDate: localDate,
                  deliveryTime: localTime,
                })
              }}
              onRecordPayment={handleRecordPaymentFromOrder}
              onShareInvoice={handleOrderInvoiceWhatsApp}
            />
          )}
          {isAdminRole(userRole) && (
            <>
              {activeTab === 'stock' && (
                <Suspense fallback={<div className="p-6 text-center text-xs text-gray-400">Loading Stock...</div>}>
                  <StockDashboard
                    onOpenReport={() => setStockModalOpen(true)}
                  />
                </Suspense>
              )}
              {activeTab === 'payments' && (
                <PaymentDashboard onNavigateAccounts={() => setActiveTab('accounts')} />
              )}
              {activeTab === 'accounts' && (
                <Suspense fallback={<div className="p-6 text-center text-xs text-gray-400">Loading Accounts...</div>}>
                  <AccountsDashboard />
                </Suspense>
              )}
              {activeTab === 'staff' && (
                <Suspense fallback={<div className="p-6 text-center text-xs text-gray-400">Loading Staff...</div>}>
                  <StaffSalariesDashboard />
                </Suspense>
              )}
              {activeTab === 'clients' && (
                <div className="space-y-6">
                  <ClientList
                    onEdit={setEditClient}
                    onPay={(client) => {
                      setPaymentPrefill(null)
                      setPayClient(client)
                    }}
                    onLedger={(client) => {
                      setLedgerClientId(client?.id || '')
                      setLedgerModalOpen(true)
                    }}
                    onOrder={(client) =>
                      setEditOrder({
                        clientId: client.id,
                        clientName: client.name || '',
                        address: client.address || '',
                        location: client.location || client.mapLink || '',
                        mapLink: client.mapLink || '',
                        locationLat: normalizeCoordinate(client.locationLat),
                        locationLng: normalizeCoordinate(client.locationLng),
                        rate: Number(client.rate) || 0,
                      })
                    }
                  />
                  <DefaulterReminderSettings />
                </div>
              )}
              {activeTab === 'tasks' && (
                <Suspense fallback={<div className="p-6 text-center text-xs text-gray-400">Loading Tasks...</div>}>
                  <TasksPage
                    onOpenAiAssistant={canAccessAi(userRole) ? () => setAiDrawerOpen(true) : undefined}
                    userRole={userRole || 'admin'}
                    currentUser={user}
                    highlightTaskId={highlightTaskId}
                  />
                </Suspense>
              )}
              {activeTab === 'intelligence' && (
                <Suspense fallback={<div className="p-6 text-center text-xs text-gray-400">Loading Intelligence...</div>}>
                  <IntelligenceDashboard />
                </Suspense>
              )}
              {activeTab === 'celebrations' && (
                <Suspense fallback={<div className="p-6 text-center text-xs text-gray-400">Loading Celebrations...</div>}>
                  <CelebrationsTab />
                </Suspense>
              )}
              {activeTab === 'expenses' && (
                <Suspense fallback={<div className="p-6 text-center text-xs text-gray-400">Loading Expenses...</div>}>
                  <ExpensesDashboard
                    showAddForm={addExpenseOpen}
                    onOpenAddForm={() => setAddExpenseOpen(true)}
                    onCloseAddForm={() => setAddExpenseOpen(false)}
                  />
                </Suspense>
              )}
              {activeTab === 'leads' && (
                <Suspense fallback={<div className="p-6 text-center text-xs text-gray-400">Loading Leads...</div>}>
                  <LeadsDashboard
                    pendingAction={pendingLeadAction}
                    onPendingActionHandled={() => setPendingLeadAction(null)}
                    incomingSharedLead={incomingSharedLead}
                    onClearSharedLead={() => setIncomingSharedLead(null)}
                  />
                </Suspense>
              )}
              {activeTab === 'settings' && (
                <Suspense fallback={<div className="p-6 text-center text-xs text-gray-400">Loading Settings...</div>}>
                  <SettingsTab />
                </Suspense>
              )}
              {activeTab === 'ai' && canAccessAi(userRole) && (
                <div className="w-full flex-1 flex flex-col h-full overflow-hidden bg-white sm:h-[calc(100dvh-135px)] sm:max-w-2xl sm:mx-auto sm:rounded-2xl sm:border sm:border-gray-200 sm:shadow-xs">
                  <AiAssistantDrawer
                    isOpen={true}
                    isPage={true}
                    onClose={() => setActiveTab('orders')}
                    initialMode={aiInitialMode}
                    onNavigateTab={(tab) => setActiveTab(tab)}
                    onOpenPaymentModal={(prefill) => handleAiOpenPaymentModal(prefill)}
                    onOpenAddClient={(prefill) => {
                      setClientPrefill(prefill || null)
                      setAddClientOpen(true)
                    }}
                    onOpenEditClient={(client) => {
                      setEditClient(client || null)
                    }}
                    onOpenOrderModal={(order) => {
                      setEditOrder(order)
                    }}
                    onOpenModal={(target, payload) => handleAiOpenModal(target, payload)}
                    onShareInvoice={handleOrderInvoiceWhatsApp}
                  />
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Slide-in Drawer (all screen sizes) */}
      {drawerOpen && (
        <div className="fixed inset-0 z-[1001]">
          <div
            role="presentation"
            className="absolute inset-0 bg-black/20"
            onClick={() => setDrawerOpen(false)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setDrawerOpen(false)
            }}
          />
          <aside className="absolute left-0 top-0 h-full w-72 bg-white shadow-2xl flex flex-col">
            <div className="flex items-center justify-between p-5 border-b border-gray-100">
              <div>
                <h2 className="text-lg font-black tracking-tighter text-[#131921]">
                  ANJANI <span className="text-[#ff9900]">WATER</span>
                </h2>
              </div>
              <button
                onClick={() => setDrawerOpen(false)}
                className="p-2 rounded-xl text-gray-400 hover:bg-gray-100"
                aria-label="Close menu"
              >
                <X size={18} />
              </button>
            </div>
            <nav className="flex-1 p-4 space-y-6 overflow-y-auto">
              {drawerQuickActions.length > 0 && (
                <div className="space-y-1">
                  <p className="px-2 text-[11px] font-black tracking-[0.14em] text-gray-400 uppercase">
                    Quick Actions
                  </p>
                  {drawerQuickActions.map((action) => (
                    <button
                      key={action.id}
                      onClick={action.onClick}
                      className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-bold text-gray-600 hover:bg-gray-50 transition-all"
                    >
                      <span className="text-[#ff9900]">{action.icon}</span>
                      {action.label}
                    </button>
                  ))}
                </div>
              )}
              <div className="space-y-1">
                {drawerNavItems.map((item) => (
                  <button
                    key={`drawer-${item.id}`}
                    onClick={() => {
                      setActiveTab(item.id)
                      setDrawerOpen(false)
                    }}
                    className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-bold transition-all ${
                      activeTab === item.id
                        ? 'bg-orange-50 text-[#131921] border border-orange-100'
                        : 'text-gray-500 hover:bg-gray-50'
                    }`}
                  >
                    <span className={activeTab === item.id ? 'text-[#ff9900]' : 'text-gray-400'}>
                      {item.icon}
                    </span>
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="space-y-1">
                <p className="px-2 text-[11px] font-black tracking-[0.14em] text-gray-400 uppercase">
                  Reports (PDF)
                </p>
                {drawerReports
                  .filter((report) => report.id !== 'report-stock-statement' || isAdmin)
                  .map((report) => (
                    <button
                      key={report.id}
                      onClick={report.onClick}
                      className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-bold text-gray-600 hover:bg-gray-50 transition-all"
                    >
                      <span className="text-[#ff9900]">{report.icon}</span>
                      {report.label}
                    </button>
                  ))}
              </div>

              {/* Force Cache Bust & Reload App Button */}
              <div className="pt-2 border-t border-gray-100 px-1 pb-4">
                <button
                  type="button"
                  onClick={async () => {
                    if (typeof window !== 'undefined') {
                      try {
                        if ('caches' in window) {
                          const keys = await caches.keys()
                          await Promise.all(keys.map((k) => caches.delete(k)))
                        }
                        if ('serviceWorker' in navigator) {
                          const regs = await navigator.serviceWorker.getRegistrations()
                          await Promise.all(regs.map((r) => r.unregister()))
                        }
                      } catch (_e) {
                        // Ignore cache/SW cleanup errors before reload
                      }
                      window.location.reload()
                    }
                  }}
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl bg-orange-50 hover:bg-orange-100 text-[#ff9900] border border-orange-200 text-xs font-bold transition-all cursor-pointer shadow-2xs"
                  title="Clear cache and reload the latest version of the app"
                >
                  <RefreshCw size={14} />
                  <span>Update / Reload Latest App</span>
                </button>
              </div>
            </nav>
          </aside>
        </div>
      )}

      {/* Order Modal */}
      {isAdminRole(userRole) && editOrder !== null && (
        <div
          role="presentation"
          className="fixed inset-0 bg-black/50 z-[1000] flex items-end md:items-center justify-center p-4"
          onClick={() => setEditOrder(null)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setEditOrder(null)
          }}
        >
          <div
            role="presentation"
            className="relative bg-white rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-6 pt-12"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setEditOrder(null)}
              className="absolute top-3 right-3 p-2 rounded-lg text-gray-500 bg-gray-100 hover:bg-gray-200"
              aria-label="Close order form"
            >
              <X size={18} />
            </button>
            <OrderModal orderToEdit={editOrder} onClose={() => setEditOrder(null)} />
          </div>
        </div>
      )}

      {/* Edit Client Modal */}
      {editClient !== null && (
        <div
          role="presentation"
          className="fixed inset-0 bg-black/50 z-[1000] flex items-center justify-center p-3 sm:p-4"
          onClick={() => setEditClient(null)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setEditClient(null)
          }}
        >
          <div
            role="presentation"
            className="bg-white rounded-2xl w-full max-w-lg max-h-[92dvh] sm:max-h-[90vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <AddClient client={editClient} onDone={() => setEditClient(null)} />
          </div>
        </div>
      )}

      {/* Add Client Modal */}
      {addClientOpen && (
        <div
          role="presentation"
          className="fixed inset-0 bg-black/50 z-[1000] flex items-center justify-center p-3 sm:p-4"
          onClick={() => {
            setAddClientOpen(false)
            setClientPrefill(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setAddClientOpen(false)
              setClientPrefill(null)
            }
          }}
        >
          <div
            role="presentation"
            className="bg-white rounded-2xl w-full max-w-lg max-h-[92dvh] sm:max-h-[90vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <AddClient
              initialValues={clientPrefill || {}}
              onDone={() => {
                setAddClientOpen(false)
                setClientPrefill(null)
              }}
            />
          </div>
        </div>
      )}

      {/* Payment Modal */}
      {(payClient !== null || paymentPrefill !== null) && (
        <div
          role="presentation"
          className="fixed inset-0 bg-black/50 z-[1000] flex items-end md:items-center justify-center p-4"
          onClick={() => {
            setPayClient(null)
            setPaymentPrefill(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setPayClient(null)
              setPaymentPrefill(null)
            }
          }}
        >
          <div
            role="presentation"
            className="relative bg-white rounded-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-4 pt-10 md:p-5 md:pt-10"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => {
                setPayClient(null)
                setPaymentPrefill(null)
              }}
              className="absolute top-3 right-3 p-2 rounded-lg text-gray-500 bg-gray-100 hover:bg-gray-200"
              aria-label="Close payment form"
            >
              <X size={18} />
            </button>
            <PaymentModal
              client={payClient}
              initialValues={paymentPrefill || {}}
              onClose={() => {
                setPayClient(null)
                setPaymentPrefill(null)
              }}
            />
          </div>
        </div>
      )}

      {/* Customer Ledger Statement Modal */}
      {ledgerModalOpen && (
        <Suspense fallback={null}>
          <CustomerLedgerReportModal
            isOpen={ledgerModalOpen}
            onClose={() => setLedgerModalOpen(false)}
            initialClientId={ledgerClientId}
          />
        </Suspense>
      )}

      {/* Stock Statement Modal */}
      {stockModalOpen && (
        <div
          role="presentation"
          className="fixed inset-0 bg-black/50 z-[1000] flex items-end md:items-center justify-center p-4"
          onClick={() => setStockModalOpen(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setStockModalOpen(false)
          }}
        >
          <div
            role="presentation"
            className="relative bg-white rounded-2xl w-full max-w-lg p-5"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setStockModalOpen(false)}
              className="absolute top-3 right-3 p-2 rounded-lg text-gray-500 bg-gray-100 hover:bg-gray-200"
              aria-label="Close stock statement options"
            >
              <X size={18} />
            </button>

            <h3 className="text-lg font-black text-[#131921]">Stock Statement Options</h3>
            <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mt-1">
              Admin Only • Max 1 Month
            </p>

            <div className="mt-4 space-y-4">
              <label className="block">
                <span className="text-sm font-bold text-gray-700">Select Month</span>
                <input
                  type="month"
                  value={stockStatementMonth}
                  onChange={(e) => setStockStatementMonth(e.target.value)}
                  max={new Date().toISOString().slice(0, 7)}
                  className="mt-1 w-full rounded-xl border border-gray-200 px-4 py-3 text-sm font-semibold text-gray-700 focus:outline-none focus:ring-2 focus:ring-orange-300"
                />
              </label>
            </div>

            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setStockModalOpen(false)}
                className="rounded-xl bg-gray-100 px-4 py-2 text-sm font-bold text-gray-600 hover:bg-gray-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleStockStatementPdf}
                className="rounded-xl bg-[#ff9900] px-4 py-2 text-sm font-bold text-white hover:bg-orange-600"
              >
                Generate PDF
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Accounts & Cash Ledger Modal */}
      {accountsLedgerModalOpen && (
        <Suspense fallback={null}>
          <AccountsLedgerReportModal
            isOpen={accountsLedgerModalOpen}
            onClose={() => setAccountsLedgerModalOpen(false)}
            initialAccountId="all"
          />
        </Suspense>
      )}

      {/* Bottom Navigation (admin only; staff has view-only Orders access) */}
      {navItems.length > 1 && (
        <nav
          className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-200 px-2 pt-1 flex justify-around items-center z-[999] shadow-[0_-10px_20px_rgba(0,0,0,0.08)] min-h-[64px]"
          style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom, 16px))' }}
        >
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center justify-center flex-1 py-1 rounded-xl transition-all ${
                activeTab === item.id
                  ? 'text-[#ff9900] bg-[#fff4e5] shadow-[0_4px_10px_rgba(255,153,0,0.15)]'
                  : 'text-gray-400 hover:text-gray-600'
              }`}
              aria-label={`Open ${item.label}`}
            >
              {item.icon}
              <span
                className={`text-[9px] mt-0 uppercase tracking-tight ${activeTab === item.id ? 'font-black' : 'font-bold'}`}
              >
                {item.label}
              </span>
            </button>
          ))}
        </nav>
      )}

      {/* FAB: New Order (Orders tab) */}
      {activeTab === 'orders' && userRole === 'admin' && (
        <button
          onClick={() => setEditOrder({})}
          className="fixed right-4 z-[998] bg-[#ff9900] text-white w-14 h-14 rounded-full shadow-lg shadow-orange-300/50 flex items-center justify-center active:scale-95 transition-all"
          style={{ bottom: 'calc(5.5rem + env(safe-area-inset-bottom, 0px))' }}
          aria-label="New Order"
        >
          <Plus size={24} strokeWidth={2.5} />
        </button>
      )}

      {/* FAB: Add Client (Clients tab) */}
      {activeTab === 'clients' && userRole === 'admin' && (
        <button
          onClick={() => setAddClientOpen(true)}
          className="fixed right-4 z-[998] h-14 w-14 rounded-full bg-[#ff9900] text-white shadow-lg shadow-orange-300/50 flex items-center justify-center active:scale-95 transition-all"
          style={{ bottom: 'calc(5.5rem + env(safe-area-inset-bottom, 0px))' }}
          aria-label="Add new client"
        >
          <Plus size={24} strokeWidth={2.5} />
        </button>
      )}

      {/* FAB: Record Payment (Transactions tab) */}
      {activeTab === 'payments' && userRole === 'admin' && (
        <button
          onClick={() => {
            setPaymentPrefill(null)
            setPayClient({})
          }}
          className="fixed right-4 z-[998] h-14 w-14 rounded-full bg-[#ff9900] text-white shadow-lg shadow-orange-300/50 flex items-center justify-center active:scale-95 transition-all"
          style={{ bottom: 'calc(5.5rem + env(safe-area-inset-bottom, 0px))' }}
          aria-label="Record payment"
        >
          <Plus size={24} strokeWidth={2.5} />
        </button>
      )}

      {/* FAB: Record Expense (Expenses tab) */}
      {activeTab === 'expenses' && userRole === 'admin' && (
        <button
          onClick={() => setAddExpenseOpen(true)}
          className="fixed right-4 z-[998] h-14 w-14 rounded-full bg-[#ff9900] text-white shadow-lg shadow-orange-300/50 flex items-center justify-center active:scale-95 transition-all"
          style={{ bottom: 'calc(5.5rem + env(safe-area-inset-bottom, 0px))' }}
          aria-label="Record expense"
        >
          <Plus size={24} strokeWidth={2.5} />
        </button>
      )}

      {/* AI Assistant Drawer (when opened as overlay from floating button or shortcuts on non-AI tabs) */}
      {canAccessAi(userRole) && activeTab !== 'ai' && (
        <AiAssistantDrawer
          isOpen={aiDrawerOpen}
          onClose={handleCloseAiDrawer}
          initialMode={aiInitialMode}
          onNavigateTab={(tab) => {
            setActiveTab(tab)
            setAiDrawerOpen(false)
          }}
          onOpenPaymentModal={(prefill) =>
            handleAiOpenPaymentModal(prefill, { closeDrawer: true })
          }
          onOpenAddClient={(prefill) => {
            setClientPrefill(prefill || null)
            setAddClientOpen(true)
            setAiDrawerOpen(false)
          }}
          onOpenEditClient={(client) => {
            setEditClient(client || null)
            setAiDrawerOpen(false)
          }}
          onOpenOrderModal={(order) => {
            setEditOrder(order)
            setAiDrawerOpen(false)
          }}
          onOpenModal={(target, payload) =>
            handleAiOpenModal(target, payload, { closeDrawer: true })
          }
          onShareInvoice={handleOrderInvoiceWhatsApp}
        />
      )}
      {pwaUpdateAvailable && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[1250] bg-[#131921] text-white border border-[#ff9900]/70 rounded-full px-3.5 py-1.5 shadow-xl flex items-center gap-2.5 text-xs"
        >
          <Sparkles size={14} className="text-[#ff9900] shrink-0" />
          <span className="font-semibold whitespace-nowrap">New app update ready</span>
          <button
            type="button"
            onClick={() => applyPendingPwaUpdate()}
            className="px-2.5 py-0.5 rounded-full bg-[#ff9900] hover:bg-orange-400 text-gray-950 font-black cursor-pointer transition-colors"
          >
            Refresh
          </button>
          <button
            type="button"
            aria-label="Dismiss update notice"
            onClick={() => setPwaUpdateAvailable(false)}
            className="p-0.5 text-gray-400 hover:text-white cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      )}
      <ConfirmDialogHost />
    </div>
  )
}

export default App
