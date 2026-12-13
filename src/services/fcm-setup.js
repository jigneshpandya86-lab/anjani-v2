import { getMessaging, getToken, onMessage, isSupported } from 'firebase/messaging'
import { getFunctions, httpsCallable } from 'firebase/functions'
import { db, app } from '../firebase-config'
import { doc, setDoc, deleteDoc, getDoc, serverTimestamp } from 'firebase/firestore'

let messaging = null
let fcmInitInFlight = null
let foregroundListenerAttached = false
const LAST_FCM_TOKEN_KEY = 'anjani_last_fcm_token_v1'

export async function initializeFcm(userId, userEmail = null) {
  if (!userId) return { success: false, reason: 'missing-user' }
  if (fcmInitInFlight) return fcmInitInFlight
  fcmInitInFlight = (async () => {
  try {
    const supported = await isSupported()
    if (!supported) {
      return { success: false, reason: 'unsupported-browser' }
    }

    if (!('serviceWorker' in navigator)) {
      return { success: false, reason: 'service-worker-unavailable' }
    }

    // Get active service worker registration (unified with PWA sw)
    let serviceWorkerRegistration
    try {
      serviceWorkerRegistration = await navigator.serviceWorker.ready
    } catch {
      serviceWorkerRegistration = await navigator.serviceWorker.register('/firebase-messaging-sw.js')
    }

    // Initialize messaging
    messaging = getMessaging(app)

    const permission = await Notification.requestPermission()
    if (permission !== 'granted') {
      return { success: false, reason: 'permission-denied' }
    }

    // Get FCM token
    const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY
    if (!vapidKey) {
      console.warn('VITE_FIREBASE_VAPID_KEY is not set. Notifications may not work.')
    }
    const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration })

    if (!token) {
      return { success: false, reason: 'token-missing' }
    }

    // Remove previous rotated token for this browser to avoid duplicate/dead tokens
    try {
      const prevToken = window.localStorage?.getItem(LAST_FCM_TOKEN_KEY)
      if (prevToken && prevToken !== token) {
        await deleteDoc(doc(db, 'userDevices', userId, 'tokens', prevToken)).catch(() => {})
      }
      window.localStorage?.setItem(LAST_FCM_TOKEN_KEY, token)
    } catch (_e) {
      // Ignore storage errors
    }

    // Store token in Firestore (legacy collection)
    const tokenDocRef = doc(db, 'userDevices', userId, 'tokens', token)

    await setDoc(tokenDocRef, {
      token: token,
      loginId: userEmail || userId,
      platform: 'web',
      status: 'active',
      createdAt: serverTimestamp(),
      lastActive: serverTimestamp(),
    }, { merge: true })

    // Call Cloud Function for logging/registration
    try {
      const functions = getFunctions(app, 'asia-south1')
      const registerDevice = httpsCallable(functions, 'registerDevice')
      await registerDevice({
        token,
        loginId: userEmail || userId,
        deviceName: window.navigator.userAgent,
      })
    } catch (regError) {
      console.error('registerDevice error:', regError)
    }

    const tokenSnapshot = await getDoc(tokenDocRef)

    if (!foregroundListenerAttached) {
      foregroundListenerAttached = true
      onMessage(messaging, (payload) => {
        handleForegroundMessage(payload)
      })
    }

    return {
      success: true,
      token,
      tokenPreview: `${token.slice(0, 8)}...${token.slice(-8)}`,
      tokenStored: tokenSnapshot.exists(),
      serviceWorkerRegistration,
    }
  } catch (error) {
    console.error('Error initializing FCM:', error)
    return { success: false, reason: 'unknown-error', error: error.message }
  } finally {
    fcmInitInFlight = null
  }
  })()
  return fcmInitInFlight
}

export async function sendLocalTestNotification(existingRegistration = null) {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      return false
    }

    const notificationTitle = 'Test notification enabled ✅'
    const notificationOptions = {
      body: 'This device is now registered for Anjani Water alerts.',
      icon: '/favicon.svg',
      badge: '/favicon.svg',
      tag: 'notification-test',
    }

    if (existingRegistration && typeof existingRegistration.showNotification === 'function') {
      await existingRegistration.showNotification(notificationTitle, notificationOptions)
      return true
    }

    if ('serviceWorker' in navigator) {
      const readyRegistration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 2000)),
      ])
      if (readyRegistration && typeof readyRegistration.showNotification === 'function') {
        await readyRegistration.showNotification(notificationTitle, notificationOptions)
        return true
      }
    }

    // Fallback: show in-page notification without service worker dependency.
    new Notification(notificationTitle, notificationOptions)
    return true
  } catch (error) {
    console.error('Failed to show local test notification:', error)
    return false
  }
}

function handleForegroundMessage(payload) {
  const { notification, data } = payload

  if (!notification && !data) {
    return
  }

  const title = notification?.title || data?.title || 'New Update'
  const body = notification?.body || data?.body || ''

  // Create and show notification programmatically
  if ('serviceWorker' in navigator && messaging) {
    navigator.serviceWorker.ready
      .then((registration) =>
        registration.showNotification(title, {
          body: body,
          icon: '/favicon.svg',
          badge: '/favicon.svg',
          tag: data?.orderId || data?.tag || 'foreground-notification',
          renotify: true,
          data: data || {},
        }),
      )
      .catch(() => {})
  }
}

export async function cleanupFcm(userId, token) {
  try {
    if (!token) return

    const tokenDocRef = doc(db, 'userDevices', userId, 'tokens', token)

    await deleteDoc(tokenDocRef)
  } catch (error) {
    console.error('Error cleaning up FCM:', error)
  }
}

export function getMessagingInstance() {
  return messaging
}
