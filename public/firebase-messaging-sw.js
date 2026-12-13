importScripts('https://www.gstatic.com/firebasejs/10.7.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.7.0/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyANmqfdu8rccsTrfTF_-m4D2aeRHRNaqsU",
  authDomain: "anjaniappnew.firebaseapp.com",
  projectId: "anjaniappnew",
  storageBucket: "anjaniappnew.firebasestorage.app",
  messagingSenderId: "892497799371",
  appId: "1:892497799371:web:5671e248e6c8f05d16934e"
});

const messaging = firebase.messaging();

function writeFcmWakeupToIdb(entry) {
  try {
    if (typeof indexedDB === 'undefined') return Promise.resolve(false);
    return new Promise((resolve) => {
      const req = indexedDB.open('anjani_local_cache_v1', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv');
        }
      };
      req.onsuccess = () => {
        try {
          const db = req.result;
          const tx = db.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(entry, 'fcm_wakeup_latest_v1');
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (_e) {
          resolve(false);
        }
      };
      req.onerror = () => resolve(false);
    });
  } catch (_e) {
    return Promise.resolve(false);
  }
}

messaging.onBackgroundMessage((payload) => {
  console.log('[firebase-messaging-sw.js] Received background message ', payload);
  
  const title = payload.notification?.title || payload.data?.title || 'Anjani Water Update';
  const body = payload.notification?.body || payload.data?.body || '';
  writeFcmWakeupToIdb({
    title,
    body,
    data: payload.data || {},
    receivedAt: Date.now(),
  });
  
  const hasOrder = Boolean(payload.data?.orderId);
  const notificationOptions = {
    body: body,
    icon: '/favicon.svg',
    badge: '/favicon.svg',
    data: payload.data || {},
    tag: payload.data?.orderId || payload.data?.tag || 'order-notification',
    renotify: true,
    requireInteraction: true,
    vibrate: [200, 100, 200],
    actions: hasOrder
      ? [
          { action: 'open_order', title: 'Open Order' },
          { action: 'dismiss', title: 'Dismiss' },
        ]
      : [{ action: 'open_app', title: 'Open App' }],
  };

  return self.registration
    .showNotification(title, notificationOptions)
    .catch(() => {
      const { actions: _dropActions, ...fallbackOptions } = notificationOptions;
      return self.registration.showNotification(title, fallbackOptions);
    });
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'dismiss') return;

  const data = event.notification.data || {};
  const clickAction = data.click_action || (data.targetTab ? `/#${data.targetTab}` : (data.orderId ? '/#orders' : '/'));
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          client.postMessage({
            type: 'ANJANI_NOTIFICATION_ACTION',
            action: event.action || 'default',
            data,
          });
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(clickAction);
      }
    })
  );
});
