const { onDocumentCreated, onDocumentWritten, onDocumentUpdated } = require('firebase-functions/v2/firestore')
const { onSchedule } = require('firebase-functions/v2/scheduler')
const { onCall, HttpsError } = require('firebase-functions/v2/https')
const { setGlobalOptions } = require('firebase-functions/v2')
const logger = require('firebase-functions/logger')
const admin = require('firebase-admin')
const { GoogleGenAI } = require('@google/genai')
const {
  getCoreSkillRules,
  getTextAgentSkillRules,
  getVisionSkillRules,
  formatSkuSlangForPrompt,
  buildStaticSystemInstruction,
} = require('./aiSkillPrompt')
const {
  SERVER_READ_TOOLS,
  READ_AGENT_TOOL_DECLARATIONS,
  executeServerReadTool,
} = require('./aiReadTools')
const {
  CLIENT_CONTEXT_DOMAINS,
  compactToolDeclarations,
  selectScopedDeclarations,
  filterRelevantClientNames,
  extractUsageStats,
  mergeUsageStats,
  classifyIntentMicroRouter,
  executeFastReadDomain,
  normalizeDeliveryTime,
  normalizeOrderCreateArgs,
  resolveGeminiEndpointLocation,
  resolveAdaptiveThinkingLevel,
  normalizeGenerationConfigForModel,
  capPromptSegment,
  buildBoundedRuntimeContext,
} = require('./aiRouter')
const {
  buildHistoricalPayeeMap,
  reconcileVisionClassification,
} = require('./visionReconcile')
const {
  buildClientSearchIndexFields,
  formatCompactDirectoryTuple,
  sameStringArray,
  searchCompactDirectory,
  loadFullCustomerDirectory,
  upsertCustomerInShard,
} = require('./clientSearchIndex')
const {
  DEFAULT_INACTIVITY_DAYS,
  toIstYmd,
  extractYmdFromField,
  runInactiveClientDeactivation,
} = require('./clientLifecycle')
const {
  normalizeStaffTasksFollowUpConfig,
  isStaffTaskReminderWindow,
  isStaffTaskEligibleForReminder,
  buildStaffTaskFollowUpMessage,
  buildStaffTaskAssignmentBody,
  dispatchStaffTaskAppNotification,
} = require('./taskNotifications')

admin.initializeApp()

const project = process.env.GCLOUD_PROJECT || 'anjaniappnew'
const genAIRegional = new GoogleGenAI({ vertexai: true, project, location: 'asia-south1' })
const genAIGlobal = new GoogleGenAI({ vertexai: true, project, location: 'global' })

/**
 * Invokes Vertex AI Gemini via the unified @google/genai SDK.
 * Routes Gemini 4 models to Vertex AI global endpoint with LOW thinking by default,
 * while regional 3.x/2.5 fallback models execute in asia-south1.
 */
async function generateWithGemini({
  model = 'gemini-4-hydrogen',
  contents,
  systemInstruction,
  tools,
  generationConfig = {},
}) {
  const client = resolveGeminiEndpointLocation(model) === 'global' ? genAIGlobal : genAIRegional
  const config = normalizeGenerationConfigForModel(model, generationConfig)
  if (systemInstruction) config.systemInstruction = systemInstruction
  if (tools) config.tools = tools
  return client.models.generateContent({
    model,
    contents,
    config,
  })
}

const MACRODROID_URL = "https://trigger.macrodroid.com/25efcbac-eb13-4461-ae90-3158ba6c5b90/anjani_sms";
const INDIA_COUNTRY_CODE = "91";

function normalizeIndianPhone(phone) {
  let clean = String(phone || "").replace(/\D/g, "");
  if (clean.length === 10) clean = `${INDIA_COUNTRY_CODE}${clean}`;
  return clean;
}

const PROMPTS = [
  { title: 'Ready to connect?', body: 'Ready to connect with new leads?', link: '/leads' },
  { title: 'Payments due', body: 'Check your outstanding payments', link: '/payments' },
  { title: 'Follow up needed', body: 'Follow up with pending customers', link: '/clients' },
  { title: 'New opportunities', body: 'Time to reach out to your leads!', link: '/leads' }
];

// Global settings for all functions
setGlobalOptions({
  region: 'asia-south1',
  maxInstances: 5,
})

// Global Constants
const STAFF_MOBILE = '917990943652'

// --- EXISTING FUNCTIONS ---

exports.sendSmsViaMacrodroid = onDocumentCreated('leads/{docId}', async (event) => {
  const db = admin.firestore()
  const leadRef = db.collection('leads').doc(event.params.docId)

  let leadData = null
  try {
    await db.runTransaction(async (transaction) => {
      const doc = await transaction.get(leadRef)
      if (!doc.exists) {
        throw new Error('Lead document does not exist')
      }
      const data = doc.data()
      if (data.Tag) {
        throw new Error(`ALREADY_PROCESSED: Tag is ${data.Tag}`)
      }
      transaction.update(leadRef, { Tag: 'SENDING' })
      leadData = data
    })
  } catch (err) {
    if (err.message.includes('ALREADY_PROCESSED')) {
      logger.info(`Lead ${event.params.docId} already has tag or is sending: ${err.message}. Skipping SMS.`)
      return
    }
    logger.error(`Transaction failed for lead ${event.params.docId}: ${err.message}`)
    return
  }

  if (!leadData.mobile) {
    logger.error('ERROR: Missing mobile number for lead', { docId: event.params.docId })
    await leadRef.update({ Tag: 'FAILED_NO_MOBILE' })
    return
  }

  let cleanPhone = String(leadData.mobile).replace(/\D/g, '')
  if (!cleanPhone) {
    logger.error('ERROR: Empty mobile number for lead', { docId: event.params.docId })
    await leadRef.update({ Tag: 'FAILED_NO_MOBILE' })
    return
  }

  let last10 = cleanPhone
  if (cleanPhone.length >= 10) {
    last10 = cleanPhone.slice(-10)
  }

  try {
    const q1 = db.collection('leads').where('mobile', '==', last10).get()
    const q2 = db.collection('leads').where('mobile', '==', '91' + last10).get()
    const [snap1, snap2] = await Promise.all([q1, q2])

    let alreadySent = false
    const checkSnap = (snap) => {
      for (const doc of snap.docs) {
        if (doc.id !== event.params.docId) {
          const d = doc.data()
          if (d.Tag === 'SMS_SENT' || d.Tag === 'SENDING') {
            alreadySent = true
            break
          }
        }
      }
    }
    checkSnap(snap1)
    if (!alreadySent) checkSnap(snap2)

    if (alreadySent) {
      logger.info(`Lead ${event.params.docId} (${cleanPhone}) has a duplicate document that was already sent SMS or is sending. Marking as DUPLICATE.`)
      await leadRef.update({
        Tag: 'SMS_DUPLICATE_SKIPPED',
        skippedAt: admin.firestore.FieldValue.serverTimestamp(),
      })
      return
    }
  } catch (err) {
    logger.error(`Error checking duplicate lead mobile numbers for doc ${event.params.docId}:`, err)
  }

  let smsPhone = cleanPhone
  if (smsPhone.length === 10) {
    smsPhone = '91' + smsPhone
  } else if (smsPhone.length > 10 && !smsPhone.startsWith('91')) {
    smsPhone = '91' + smsPhone.slice(-10)
  }

  const message = `Dear Sir/Madam,
I'm Jignesh Pandya, owner of *Anjani Water* (Vadodara). 💧

Along with *Anjani Water*, we provide *Bisleri* as well at direct wholesale rates!

Looking for packaged water for:
🎉 *Marriages & Family Events*
📦 *Retail & Daily Supply*

Let us know your requirement! 😊

To view photo of Anjani Water:

https://maps.app.goo.gl/TgqHa1veYG6Da8MRA?g_st=ac

To Order Anjani Water:

https://www.anjaniwater.in/contact.html#order`
  const packet = `${smsPhone}@@@${message}`

  const baseUrl = 'https://trigger.macrodroid.com/25efcbac-eb13-4461-ae90-3158ba6c5b90/anjani_sms'
  const finalUrl = `${baseUrl}?data=${encodeURIComponent(packet)}`

  try {
    const response = await fetch(finalUrl)

    if (response.ok) {
      logger.info('SMS Webhook Sent to ' + smsPhone)
      await leadRef.update({
        Tag: 'SMS_SENT',
        smsSentAt: admin.firestore.FieldValue.serverTimestamp(),
      })
      logger.info('Updated Tag to SMS_SENT for doc: ' + event.params.docId)
    } else {
      logger.error('Macrodroid webhook failed:', response.status)
      await leadRef.update({ Tag: 'FAILED' })
    }
  } catch (e) {
    logger.error('SMS Error: ' + e.message)
    await leadRef.update({ Tag: 'FAILED' })
  }
})

/**
 * Sanitizes fields for SMS by removing special characters that might break the packet format.
 */
function sanitizeSmsField(field) {
  if (field === null || field === undefined) return 'N/A'
  return (
    String(field)
      .replace(/[@@@?&=]/g, ' ')
      .trim() || 'N/A'
  )
}

/**
 * Resolves full order and client context using order data and/or clientId/orderId.
 * Prioritizes explicitly provided orderData, but fetches from Firestore if needed to ensure
 * all required details are present.
 */
async function resolveOrderContext(orderDataOrId, clientIdOverride = null) {
  let orderData = typeof orderDataOrId === 'object' && orderDataOrId !== null ? orderDataOrId : null
  const orderId =
    typeof orderDataOrId === 'string'
      ? orderDataOrId
      : orderData?.id || orderData?.orderId || orderData?.OrderID

  // 1. If we only have an ID or incomplete data, fetch the order document
  if ((!orderData || !orderData.qty) && orderId) {
    try {
      const orderDoc = await admin.firestore().collection('orders').doc(String(orderId)).get()
      if (orderDoc.exists) {
        orderData = { ...orderDoc.data(), id: orderDoc.id }
      }
    } catch (e) {
      logger.error(`Error fetching order ${orderId}:`, e)
    }
  }

  if (!orderData) orderData = {}

  const clientId = clientIdOverride || orderData.clientId || orderData.ClientID
  let clientData = null

  // 2. Fetch customer data if clientId is available to get latest name/mobile/mapLink
  if (clientId) {
    try {
      const clientDoc = await admin.firestore().collection('customers').doc(String(clientId)).get()
      if (clientDoc.exists) {
        clientData = clientDoc.data()
      }
    } catch (e) {
      logger.error(`Error fetching customer ${clientId}:`, e)
    }
  }

  // 3. Consolidate details (Order Data > Client Data > Fallback)
  return {
    orderId: orderId || 'N/A',
    name: orderData.clientName || orderData.name || orderData.customer || clientData?.name || 'N/A',
    mobile: orderData.mobile || orderData.phone || clientData?.mobile || clientData?.phone || 'N/A',
    deliveryContactPerson:
      orderData.deliveryContactPerson ||
      orderData.deliveryContact ||
      orderData.contactPerson ||
      clientData?.contactPerson ||
      '',
    sku: orderData.sku || orderData.product || 'Anjani 200ml',
    qty: orderData.qty || orderData.quantity || orderData.boxes || 'N/A',
    date: orderData.date || orderData.deliveryDate || orderData.orderDate || 'N/A',
    time: orderData.time || orderData.deliveryTime || 'N/A',
    address: orderData.address || orderData.deliveryAddress || 'N/A',
    location: orderData.location || orderData.area || 'N/A',
    mapLink: orderData.mapLink || orderData.googleMapsLink || clientData?.mapLink || 'N/A',
  }
}

exports.sendOrderSmsToStaff = onDocumentWritten('orders/{docId}', async (event) => {
  const beforeData = event.data.before.exists ? event.data.before.data() : null
  const afterData = event.data.after.exists ? event.data.after.data() : null

  logger.info(`Processing sendOrderSmsToStaff for ${event.params.docId}:`, {
    beforeData,
    afterData,
  })

  if (!afterData) {
    logger.info(`Order ${event.params.docId} deleted. Skipping SMS.`)
    return
  }

  const currentStatus = (afterData.status || '').toLowerCase()
  const previousStatus = beforeData ? (beforeData.status || '').toLowerCase() : null

  logger.info(
    `Processing order ${event.params.docId}: Status ${previousStatus} -> ${currentStatus}`,
  )

  const isCancelled = currentStatus === 'cancelled' || afterData.isCancelled === true
  const wasCancelled =
    beforeData && (previousStatus === 'cancelled' || beforeData.isCancelled === true)
  const justCancelled = isCancelled && !wasCancelled

  const importantFields = [
    'clientName',
    'name',
    'sku',
    'product',
    'qty',
    'quantity',
    'date',
    'time',
    'deliveryTime',
    'address',
    'deliveryAddress',
    'location',
    'area',
    'mapLink',
    'googleMapsLink',
    'mobile',
    'phone',
    'deliveryContactPerson',
    'status',
    'rate',
    'price',
    'amount',
  ]

  let anyDetailChanged = false
  let changedFields = []

  if (beforeData) {
    importantFields.forEach((field) => {
      const valBefore = beforeData[field]
      const valAfter = afterData[field]

      // Treat null, undefined, and empty string as equivalent
      const normalize = (v) => (v === null || v === undefined ? '' : String(v).trim())
      const normBefore = normalize(valBefore)
      const normAfter = normalize(valAfter)

      if (normBefore !== normAfter) {
        anyDetailChanged = true
        changedFields.push(field)
      }
    })
  }

  let shouldSend = false
  let statusHeader = 'ORDER UPDATED'

  if (!beforeData) {
    // New order - ALWAYS send
    shouldSend = true
    statusHeader = 'NEW ORDER'
    logger.info(`Decision: Sending notification for NEW order ${event.params.docId}`)
  } else if (justCancelled) {
    // Transition to cancelled - ALWAYS send
    shouldSend = true
    statusHeader = 'ORDER CANCELLED'
    logger.info(`Decision: Sending notification for CANCELLED order ${event.params.docId}`)
  } else if (anyDetailChanged) {
    // Skip notifications for confirmed or delivered status as requested
    if (currentStatus === 'confirmed' || currentStatus === 'delivered') {
      logger.info(
        `Decision: Skipping notification for order ${event.params.docId} - Status is ${currentStatus}.`,
      )
      return
    }

    shouldSend = true
    // Specific headers for important status transitions
    if (isCancelled) {
      statusHeader = 'ORDER CANCELLED'
    } else {
      statusHeader = 'ORDER UPDATED'
    }
    logger.info(
      `Decision: Sending notification for UPDATED order ${event.params.docId}. Changed: ${changedFields.join(', ')}`,
    )
  }

  if (!shouldSend) {
    logger.info(
      `Decision: Skipping notification for order ${event.params.docId} - no important details changed.`,
    )
    return
  }

  logger.info(
    `Sending notification for ${event.params.docId} with header: ${statusHeader}. Changed fields: ${changedFields.join(', ')}`,
  )

  // Resolve full order context including client details
  const resolved = await resolveOrderContext({ ...afterData, id: event.params.docId })

  // Sanitize all resolved fields for safe SMS construction
  const sName = sanitizeSmsField(resolved.name)
  const sMobile = sanitizeSmsField(resolved.mobile)
  const sContactPerson = resolved.deliveryContactPerson
    ? sanitizeSmsField(resolved.deliveryContactPerson)
    : ''
  const sSku = sanitizeSmsField(resolved.sku || 'Anjani 200ml')
  const sQty = sanitizeSmsField(resolved.qty)
  const sDate = sanitizeSmsField(resolved.date)
  const sTime = sanitizeSmsField(resolved.time)
  const sAddress = sanitizeSmsField(resolved.address)
  const sLocation = sanitizeSmsField(resolved.location)
  const sMapLink = sanitizeSmsField(resolved.mapLink)

  const contactLine =
    sContactPerson && sContactPerson !== 'N/A' ? `\nContact Person: ${sContactPerson}` : ''
  const message = `${statusHeader} Details:
Client: ${sName}
Mobile: ${sMobile}${contactLine}
SKU: ${sSku}
Qty: ${sQty}
Date: ${sDate}
Time: ${sTime}
Address: ${sAddress}
Location: ${sLocation}
MapLink: ${sMapLink}`

  const pushMessage = `${statusHeader}: ${sQty} ${sSku} for ${sName}${sContactPerson && sContactPerson !== 'N/A' ? ` (Contact: ${sContactPerson})` : ''} at ${sTime} (${sDate}).`

  logger.info(`Constructed Staff message for ${event.params.docId}: ${message}`)

  // Send Push Notification
  try {
    await broadcastNotification(message, statusHeader, pushMessage, event.params.docId)
    logger.info(`Push notification sent for order: ${event.params.docId}`)
  } catch (pushError) {
    logger.error('Error sending push notification for order:', {
      orderId: event.params.docId,
      error: pushError.message,
    })
  }

  const staffMobile = STAFF_MOBILE
  const packet = `${staffMobile}@@@${message}`

  const baseUrl = MACRODROID_URL
  const finalUrl = `${baseUrl}?data=${encodeURIComponent(packet)}`

  try {
    const response = await fetch(finalUrl)
    if (response.ok) {
      logger.info(`${statusHeader} SMS Webhook Sent to Staff for order: ${event.params.docId}`)
    } else {
      logger.error('Staff SMS webhook failed:', {
        orderId: event.params.docId,
        status: response.status,
      })
    }
  } catch (e) {
    logger.error('Staff SMS Error:', { orderId: event.params.docId, error: e.message })
  }
})

/**
 * Helper to format date as YYYY-MM-DD
 */
exports.formatDate = (date) => {
  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

/**
 * Helper to send order reminder SMS
 */
exports.sendOrderReminder = async function sendOrderReminder(doc, type, skipPush = false) {
  const data = doc.data()
  logger.info(`Processing ${type} reminder for order ${doc.id}:`, data)
  if (data.status === 'cancelled' || data.isCancelled === true) return

  // Resolve full order context including client details
  const resolved = await resolveOrderContext({ ...data, id: doc.id })

  // Skip if essential data is still missing (to avoid sending N/A messages for stub documents)
  if (resolved.name === 'N/A' && resolved.mobile === 'N/A') {
    logger.info(`Skipping reminder for doc ${doc.id} - missing client name and mobile.`)
    return
  }

  const sSku = sanitizeSmsField(resolved.sku || 'Anjani 200ml')
  const sContactPerson = resolved.deliveryContactPerson
    ? sanitizeSmsField(resolved.deliveryContactPerson)
    : ''
  const contactLine =
    sContactPerson && sContactPerson !== 'N/A' ? `\nContact Person: ${sContactPerson}` : ''
  const message = `DELIVERY REMINDER (${type}):
Client: ${resolved.name}
Mobile: ${resolved.mobile}${contactLine}
SKU: ${sSku}
Qty: ${resolved.qty}
Date: ${resolved.date}
Time: ${resolved.time}
Address: ${resolved.address}
Location: ${resolved.location}
MapLink: ${resolved.mapLink}`

  logger.info(`Constructed message for ${doc.id}: ${message}`)

  // Send Push Notification
  if (!skipPush) {
    try {
      await broadcastNotification(message, `DELIVERY REMINDER (${type})`, null, doc.id)
      logger.info(`Push reminder (${type}) sent for order: ${doc.id}`)
    } catch (pushError) {
      logger.error(`Error sending push reminder (${type}) for order:`, {
        orderId: doc.id,
        error: pushError.message,
      })
    }
  } else {
    logger.info(`Skipping individual push reminder for order ${doc.id} as per skipPush flag.`)
  }

  const staffMobile = '917990943652'
  const packet = `${staffMobile}@@@${message}`
  const baseUrl = 'https://trigger.macrodroid.com/25efcbac-eb13-4461-ae90-3158ba6c5b90/anjani_sms'
  const finalUrl = `${baseUrl}?data=${encodeURIComponent(packet)}`

  try {
    const response = await fetch(finalUrl)
    if (response.ok) {
      logger.info(`Reminder (${type}) SMS Sent for order: ${doc.id}`)
    } else {
      logger.error(`Reminder (${type}) SMS failed:`, { orderId: doc.id, status: response.status })
    }
  } catch (e) {
    logger.error(`Reminder (${type}) SMS Error:`, { orderId: doc.id, error: e.message })
  }
}

// Morning reminder for TODAY's orders
exports.sendMorningOrderReminders = onSchedule(
  {
    schedule: '0 8 * * *',
    timeZone: 'Asia/Kolkata',
  },
  async (_event) => {
    logger.info('Running morning order reminder job.')
    try {
      const todayStr = exports.formatDate(new Date())
      const snapshot = await admin
        .firestore()
        .collection('orders')
        .where('date', '==', todayStr)
        .get()

      const activeOrders = snapshot.docs.filter((doc) => {
        const data = doc.data()
        return !(data.status === 'cancelled' || data.isCancelled === true)
      })

      if (activeOrders.length > 0) {
        const summaryMessage = `Good Morning! You have ${activeOrders.length} order${activeOrders.length > 1 ? 's' : ''} scheduled for today. Check the app for details.`
        await broadcastNotification(summaryMessage, "TODAY'S ORDERS SUMMARY")

        // Still send individual SMS for staff automation, but skip individual push
        const promises = activeOrders.map((doc) => exports.sendOrderReminder(doc, 'TODAY', true))
        await Promise.all(promises)
        logger.info(
          `Morning order reminder job completed. Sent ${activeOrders.length} SMS reminders and 1 summary push.`,
        )
      } else {
        logger.info('No active orders found for today.')
      }
    } catch (e) {
      logger.error('Morning Order Reminder Job Error:', e.message)
    }
  },
)

// Evening reminder for TOMORROW's orders
exports.sendEveningOrderReminders = onSchedule(
  {
    schedule: '0 20 * * *',
    timeZone: 'Asia/Kolkata',
  },
  async (_event) => {
    logger.info('Running evening order reminder job.')
    try {
      const tomorrow = new Date()
      tomorrow.setDate(tomorrow.getDate() + 1)
      const tomorrowStr = exports.formatDate(tomorrow)

      const snapshot = await admin
        .firestore()
        .collection('orders')
        .where('date', '==', tomorrowStr)
        .get()

      const activeOrders = snapshot.docs.filter((doc) => {
        const data = doc.data()
        return !(data.status === 'cancelled' || data.isCancelled === true)
      })

      if (activeOrders.length > 0) {
        const summaryMessage = `Evening Update: There are ${activeOrders.length} order${activeOrders.length > 1 ? 's' : ''} scheduled for tomorrow. Be ready!`
        await broadcastNotification(summaryMessage, "TOMORROW'S ORDERS SUMMARY")

        // Still send individual SMS for staff automation, but skip individual push
        const promises = activeOrders.map((doc) => exports.sendOrderReminder(doc, 'TOMORROW', true))
        await Promise.all(promises)
        logger.info(
          `Evening order reminder job completed. Sent ${activeOrders.length} SMS reminders and 1 summary push.`,
        )
      } else {
        logger.info('No active orders found for tomorrow.')
      }
    } catch (e) {
      logger.error('Evening Order Reminder Job Error:', e.message)
    }
  },
)


// Constants and Helpers for the Follow-Up Logic
const MACRO_URL_FOLLOWUP =
  'https://trigger.macrodroid.com/25efcbac-eb13-4461-ae90-3158ba6c5b90/anjani_sms'
const FOLLOW_UP_DAYS = [20, 45]
const DAY_IN_MS = 24 * 60 * 60 * 1000

function toDateObject(value) {
  if (!value) return null
  const { Timestamp } = require('firebase-admin/firestore')
  if (value instanceof Timestamp) return value.toDate()
  if (value?.toDate) return value.toDate()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function getLeadPhone(lead) {
  return lead.mobile || lead.phone || ''
}

/*
 * Note: generateWeeklyPaymentSmsTemplate is commented out because the general weekly payment reminder schedule (for non-defaulters) was deactivated.
 * Keep this for future reference if general payment reminders are re-enabled.
 *
async function generateWeeklyPaymentSmsTemplate() {
  const prompt = `Write an extremely polite, humble, and friendly SMS reminder (max 140 chars) for a customer regarding their outstanding payment balance for "Anjani 200ml Packaged Drinking Water".
Tone: Very respectful, friendly, and soft (like family business). Use "Ji" for respect.
Language: Use a warm and natural mix of Hindi, Gujarati, and English (Hinglish/Gujarish).
Include placeholders {name} for name and {amount} for balance.
Output only the plain text of the SMS template.`

  try {
    const resp = await generativeModel.generateContent(prompt)
    const text = resp.response.candidates[0].content.parts[0].text.trim()
    return text
  } catch (error) {
    logger.error('Error generating weekly payment AI template:', error)
    // Fallback to a static message if AI fails
    return `Namaste {name} ji, a gentle reminder from Anjani Water for your pending balance of Rs {amount}. Krupaya apna payment clear karein. Thank you! 🙏`
  }
}
*/


async function sendBackgroundSms({ macroUrl, phone, message }) {
  const packet = `${normalizeIndianPhone(phone)}@@@${message}`
  const finalUrl = `${macroUrl}?data=${encodeURIComponent(packet)}`
  const res = await fetch(finalUrl, { method: 'GET' })
  if (!res.ok) {
    throw new Error(`Webhook failed with status ${res.status}`)
  }
}

function buildFollowUpSmsMessage({ reminderDay, lead = {} }) {
  const isBailey =
    (lead.target_product && String(lead.target_product).toLowerCase().includes('bailey')) ||
    lead.source === 'Bailey_Water_Radar' ||
    (lead.business_type && /restaurant|snack|farsan|dhaba|cafe|food/i.test(lead.business_type))

  if (isBailey) {
    return `Sir/Madam, gentle follow-up from Anjani & Bailey Water, Vadodara. Can we supply Bailey (250ml/500ml/1L/2L) or Anjani 200ml for your outlet? Order: https://wa.me/919925997750`
  }

  return `Sir/Madam, gentle follow-up from Anjani & Bailey Water Distributorship, Vadodara. It's been ${reminderDay} day${reminderDay > 1 ? 's' : ''} since our last message. Can we help with your water bottle supply? Order: https://wa.me/919925997750`
}

function getDueReminderContext(lead, now = new Date()) {
  const step = Number.isInteger(lead.followUpStep) ? lead.followUpStep : 0

  if (step >= FOLLOW_UP_DAYS.length) {
    return { shouldMarkComplete: true }
  }

  const lastSmsAt = toDateObject(lead.lastSmsAt) || toDateObject(lead.smsSentAt)
  if (!lastSmsAt) {
    logger.warn(
      `Lead ${lead.id} has Tag 'SMS_SENT' but no smsSentAt or lastSmsAt timestamp. Skipping.`,
    )
    return null
  }

  const fallbackDueAt = new Date(lastSmsAt.getTime() + FOLLOW_UP_DAYS[step] * DAY_IN_MS)
  const dueAt = toDateObject(lead.nextFollowUpAt) || fallbackDueAt
  if (dueAt > now) return null

  return {
    shouldMarkComplete: false,
    reminderDay: FOLLOW_UP_DAYS[step],
    nextStep: step + 1,
  }
}

function buildFollowUpUpdate({ lead, reminderDay, nextStep, now = new Date() }) {
  const { FieldValue, Timestamp } = require('firebase-admin/firestore')
  const payload = {
    followUpStep: nextStep,
    lastSmsAt: FieldValue.serverTimestamp(),
    smsCount: (Number(lead.smsCount) || 0) + 1,
    lastReminderDay: reminderDay,
  }

  if (nextStep >= FOLLOW_UP_DAYS.length) {
    payload.Tag = 'FOLLOWUP_DONE'
    payload.nextFollowUpAt = null
    payload.followUpDoneAt = FieldValue.serverTimestamp()
  } else {
    payload.nextFollowUpAt = Timestamp.fromDate(
      new Date(now.getTime() + FOLLOW_UP_DAYS[nextStep] * DAY_IN_MS),
    )
  }

  return payload
}

async function processDueFollowUpsInternal() {
  const now = new Date()
  const db = admin.firestore()

  const snap = await db.collection('leads').where('Tag', '==', 'SMS_SENT').limit(100).get()

  if (snap.empty) {
    return { checked: 0, sent: 0, markedDone: 0, skipped: 0 }
  }

  let checked = 0
  let sent = 0
  let markedDone = 0
  let skipped = 0

  const processedMobiles = new Set()

  for (const leadDoc of snap.docs) {
    checked += 1
    const lead = leadDoc.data()
    lead.id = leadDoc.id // For logging
    const mobile = getLeadPhone(lead)
    if (!mobile) {
      skipped += 1
      continue
    }

    const cleanPhone = String(mobile).replace(/\D/g, '')
    const last10 = cleanPhone.slice(-10)

    if (processedMobiles.has(last10)) {
      logger.info(`Duplicate mobile ${last10} found in this follow-up batch. Marking doc ${lead.id} as FOLLOWUP_DONE without sending SMS.`)
      await leadDoc.ref.update({ Tag: 'FOLLOWUP_DONE' })
      markedDone += 1
      continue
    }
    processedMobiles.add(last10)

    const context = getDueReminderContext(lead, now)
    if (!context) {
      skipped += 1
      continue
    }

    if (context.shouldMarkComplete) {
      await leadDoc.ref.update({ Tag: 'FOLLOWUP_DONE' })
      markedDone += 1
      continue
    }

    try {
      await sendBackgroundSms({
        macroUrl: MACRO_URL_FOLLOWUP,
        phone: mobile,
        message: buildFollowUpSmsMessage({
          name: lead.name,
          reminderDay: context.reminderDay,
          lead,
        }),
      })

      await leadDoc.ref.update(
        buildFollowUpUpdate({
          lead,
          reminderDay: context.reminderDay,
          nextStep: context.nextStep,
          now,
        }),
      )
      sent += 1
    } catch (e) {
      logger.error(`Failed to process follow-up for lead ${lead.id}:`, e)
      skipped += 1
    }
  }

  return { checked, sent, markedDone, skipped }
}

// Scheduled job: weekly (Friday at 20:00 PM India Time)
exports.scheduleDueFollowUps = onSchedule(
  {
    schedule: '0 20 * * 5', // 8 PM on Friday
    timeZone: 'Asia/Kolkata',
    retryCount: 2,
  },
  async () => {
    logger.info('Starting weekly follow-up job...')
    const result = await processDueFollowUpsInternal()
    logger.info('Weekly follow-up job finished.', { result })
  },
)

exports.sendStaffLeadReminders = onSchedule(
  {
    schedule: '0 19 * * 6', // 7 PM on Saturday
    timeZone: 'Asia/Kolkata',
    retryCount: 2,
  },
  async () => {
    logger.info('Running weekly staff lead reminder job.')
    const staffMobile = STAFF_MOBILE
    const db = admin.firestore()

    try {
      const recentLeadsSnapshot = await db
        .collection('leads')
        .orderBy('createdAt', 'desc')
        .limit(5)
        .get()

      if (recentLeadsSnapshot.empty) {
        logger.info('No recent leads found for staff reminder. Exiting.')
        return
      }

      let leadsDetails = []
      recentLeadsSnapshot.forEach((doc) => {
        const lead = doc.data()
        const sName = sanitizeSmsField(lead.name)
        const sMobile = sanitizeSmsField(lead.mobile)
        leadsDetails.push(`- ${sName} (ID: ${doc.id}, Mobile: ${sMobile})`)
      })

      const mainMessage = `Hello Team, here are 5 recent leads for 200ml packaged drinking water. Please engage with them via call, message, or meeting to close the deal!

${leadsDetails.join('\n')}

Good luck!`

      // Re-use existing helper function
      const cleanPhone = normalizeIndianPhone(staffMobile)

      const packet = `${cleanPhone}@@@${mainMessage}`
      const baseUrl = MACRODROID_URL
      const finalUrl = `${baseUrl}?data=${encodeURIComponent(packet)}`

      const response = await fetch(finalUrl)

      if (response.ok) {
        logger.info('Staff lead reminder SMS sent successfully.')
      } else {
        logger.error('Staff lead reminder SMS failed:', { status: response.status })
      }
    } catch (error) {
      logger.error('Error running staff lead reminder job:', error)
    }
  },
)

/**
 * Scheduled job to identify regular clients and ask for new orders.
 * Runs every Monday at 11:00 AM India Time.
 */
exports.sendIntelligentOrderReminders = onSchedule(
  {
    schedule: '0 11 * * 1',
    timeZone: 'Asia/Kolkata',
    retryCount: 1,
  },
  async () => {
    logger.info('Starting intelligent order reminder job...')
    const db = admin.firestore()
    const now = new Date()
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000

    try {
      // 1. Get clients marked as suitable for intelligent reminders
      // Added limit to prevent unbounded memory usage
      const clientsSnap = await db
        .collection('clients')
        .where('suitable_with_intelki', '==', true)
        .limit(200)
        .get()

      if (clientsSnap.empty) {
        logger.info('No clients found with suitable_with_intelki: true. Exiting.')
        return
      }

      // Process sequentially to avoid webhook flooding
      for (const clientDoc of clientsSnap.docs) {
        const client = clientDoc.data()
        const clientId = clientDoc.id
        const clientName = client.name || client.clientName || 'Customer'
        const mobile = client.mobile || client.phone

        if (!mobile) {
          logger.warn(`Client ${clientId} is missing a mobile number.`)
          continue
        }

        // 2. Check last intelligent reminder date to avoid spamming
        const lastReminderAt = toDateObject(client.lastIntelligentReminderAt)
        if (lastReminderAt && now.getTime() - lastReminderAt.getTime() < SEVEN_DAYS_MS) {
          logger.info(`Client ${clientId} was recently reminded. Skipping.`)
          continue
        }

        // 3. Find the most recent order for this client to determine if they need a refill
        const ordersSnap = await db
          .collection('orders')
          .where('clientName', '==', clientName)
          .limit(50) // Reasonable limit for checking history
          .get()

        if (ordersSnap.empty) {
          logger.info(`No orders found for client ${clientName}. Skipping.`)
          continue
        }

        // Find the most recent order in memory (date is YYYY-MM-DD string)
        let lastOrder = null
        ordersSnap.forEach((orderDoc) => {
          const orderData = orderDoc.data()
          if (!lastOrder || orderData.date > lastOrder.date) {
            lastOrder = orderData
          }
        })

        if (!lastOrder || !lastOrder.date) {
          logger.warn(`Missing or invalid order date for client ${clientName}`)
          continue
        }

        // 4. If last order was more than 7 days ago, send a friendly reminder
        const lastOrderDate = new Date(lastOrder.date)
        if (isNaN(lastOrderDate.getTime())) {
          logger.warn(`Invalid order date format for client ${clientName}: ${lastOrder.date}`)
          continue
        }

        if (now.getTime() - lastOrderDate.getTime() >= SEVEN_DAYS_MS) {
          const sName = sanitizeSmsField(clientName)
          const message = `Hello ${sName}, this is Anjani Water. We noticed it's been about a week since your last order. Would you like to place a new order for packaged water bottles? You can order here: https://wa.me/919925997750. Have a great day!`

          try {
            await sendBackgroundSms({
              macroUrl: MACRODROID_URL,
              phone: mobile,
              message: message,
            })

            await clientDoc.ref.update({
              lastIntelligentReminderAt: admin.firestore.FieldValue.serverTimestamp(),
            })
            logger.info(`Intelligent reminder sent to ${sName} (${mobile})`)
          } catch (smsError) {
            logger.error(`Failed to send intelligent reminder to ${sName}:`, smsError)
          }
        } else {
          logger.info(
            `Client ${clientName} ordered recently (${lastOrder.date}). No reminder needed.`,
          )
        }
      }

      logger.info('Intelligent order reminder job finished.')
    } catch (error) {
      logger.error('Error running intelligent order reminder job:', error)
    }
  },
)

/**
 * Standalone scheduled job to discover new B2B leads using dynamic festival radar.
 * Checks the saved lead discovery schedule hourly in India Time.
 */
exports.discoverLeadsWithAI = onSchedule(
  {
    schedule: '0 * * * *',
    timeZone: 'Asia/Kolkata',
    retryCount: 1,
  },
  async () => {
    try {
      logger.info('Starting scheduled dynamic AI lead discovery job...')
      const db = admin.firestore()
      const localParts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Kolkata',
        hour: 'numeric',
        hourCycle: 'h23',
        weekday: 'short',
      }).formatToParts(new Date())
      const localHour = Number(localParts.find((part) => part.type === 'hour')?.value)
      const weekdayIndex = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
      const localDay = weekdayIndex[localParts.find((part) => part.type === 'weekday')?.value]
      const result = await processDynamicLeadDiscovery(db, localHour, localDay, false)
      if (result?.success === false) {
        logger.error('Scheduled lead discovery failed:', result.error || 'Unknown error')
      }
    } catch (error) {
      logger.error('Scheduled lead discovery failed:', error)
    }
  }
)

/**
 * On-demand callable function to trigger Bailey Water potential customer discovery.
 */
exports.triggerBaileyLeadDiscovery = onCall(async (request) => {
  if (!request.auth) {
    throw new Error('Authentication required')
  }
  const db = admin.firestore()
  const customConfig = request.data || null
  const result = await processDynamicLeadDiscovery(db, null, null, true, customConfig)
  return result || { success: true, addedCount: 0 }
})

/**
 * Helper to send a notification to a specific user's active device tokens.
 */
async function sendNotificationToUser(
  userId,
  message,
  title = 'Anjani Alert',
  tag = 'user-notification',
  options = {},
) {
  const db = admin.firestore()
  try {
    const snapshot = await db.collection('userDevices').doc(userId).collection('tokens').get()
    const tokens = []
    const tokenRefs = []
    snapshot.forEach((doc) => {
      const data = doc.data()
      if (data.token && data.status !== 'invalid') {
        tokens.push(data.token)
        tokenRefs.push(doc.ref)
      }
    })

    logger.info(`sendNotificationToUser (${userId}): Found ${tokens.length} active tokens.`)

    if (tokens.length === 0) {
      logger.info(`sendNotificationToUser (${userId}): No active tokens found.`)
      return { successCount: 0, failureCount: 0, tokenCount: 0 }
    }

    const targetTab = String(options.targetTab || '').trim()
    const taskId = String(options.taskId || '').trim()
    const clickAction =
      String(options.clickAction || '').trim() ||
      (targetTab ? `https://anjaniappnew.web.app/#${targetTab}` : 'https://anjaniappnew.web.app')

    const messages = tokens.map((token) => ({
      token,
      notification: { title, body: message },
      data: {
        title,
        body: message,
        tag: String(tag || 'user-notification'),
        ...(targetTab ? { targetTab } : {}),
        ...(taskId ? { taskId } : {}),
        click_action: clickAction,
      },
      webpush: {
        fcmOptions: { link: clickAction },
      },
    }))

    const response = await admin.messaging().sendEach(messages)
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
      if (invalidCleanup.length > 0) await Promise.all(invalidCleanup)
    }
    logger.info(`sendNotificationToUser (${userId}): Successfully sent ${response.successCount} messages; failures: ${response.failureCount}`)
    return { successCount: response.successCount, failureCount: response.failureCount, tokenCount: tokens.length }
  } catch (error) {
    logger.error(`Error in sendNotificationToUser for user ${userId}:`, error)
    return { successCount: 0, failureCount: 0, tokenCount: 0 }
  }
}

// --- NOTIFICATION SYSTEM FUNCTIONS ---

/**
 * Helper to send a notification message strictly to ADMIN users (e.g. Jignesh) via FCM
 * and record it in the Firestore notifications collection with targetRole: 'admin'.
 * Staff members (like Nilesh) will NEVER receive these notifications.
 */
function resolveServerNotificationRoute(tag = '', title = '', message = '') {
  const cleanTag = String(tag || '').trim()
  const lowerTag = cleanTag.toLowerCase()
  const systemTags = new Set([
    'admin-notification',
    'broadcast-notification',
    'daily-expense-summary',
    'ai-feedback-resolved',
    'ai-code-deployed',
    'dormant-clients-archived',
    'staff-task',
  ])
  const orderId = cleanTag && !systemTags.has(lowerTag) ? cleanTag : ''
  if (lowerTag === 'staff-task') return { targetTab: 'tasks', orderId: '' }
  if (lowerTag === 'daily-expense-summary') return { targetTab: 'expenses', orderId: '' }
  if (lowerTag === 'ai-feedback-resolved' || lowerTag === 'ai-code-deployed') return { targetTab: 'ai', orderId: '' }
  if (lowerTag === 'dormant-clients-archived') return { targetTab: 'clients', orderId: '' }
  if (orderId) return { targetTab: 'orders', orderId }

  const text = `${cleanTag} ${title || ''} ${message || ''}`.toLowerCase()
  if (/(staff task|follow-up|task reminder|task assigned|task completed)/i.test(text)) return { targetTab: 'tasks', orderId: '' }
  if (/(expense|daily expense|fuel|labour)/i.test(text)) return { targetTab: 'expenses', orderId: '' }
  if (/(feedback|correction deployed)/i.test(text)) return { targetTab: 'ai', orderId: '' }
  if (/(dormant client|inactive client|defaulter)/i.test(text)) return { targetTab: 'clients', orderId: '' }
  if (/(lead|b2b)/i.test(text)) return { targetTab: 'leads', orderId: '' }
  if (/(stock|inventory)/i.test(text)) return { targetTab: 'stock', orderId: '' }
  if (/(birthday|anniversary|celebration)/i.test(text)) return { targetTab: 'celebrations', orderId: '' }
  return { targetTab: 'orders', orderId: '' }
}

async function sendNotificationToAdmins(
  message,
  title = 'Admin Notification',
  pushMessage = null,
  tag = 'admin-notification',
) {
  const db = admin.firestore()
  try {
    const route = resolveServerNotificationRoute(tag, title, message)
    const newNotification = {
      message,
      title,
      tag: tag || 'admin-notification',
      targetTab: route.targetTab,
      ...(route.orderId ? { orderId: route.orderId } : {}),
      targetRole: 'admin',
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
    }

    const notificationDocRef = await db.collection('notifications').add(newNotification)

    // 1. Identify all Admin user IDs from the 'users' collection
    // Known staff accounts/IDs (like Nilesh: nilesh@gmail.com / 7JhyNPnmLBUCH5f6YhZtMCeL0BA3) are strictly excluded
    const staffUserIds = new Set(['7JhyNPnmLBUCH5f6YhZtMCeL0BA3'])
    const staffEmails = new Set(['nilesh@gmail.com'])
    const adminUserIds = new Set([
      'kb2RgmI7Iafjd8iSpJFE84kUwuJ2', // Jignesh
      '99sjK9Fgn4Y6jv4tZiIsTOoGVLm1',
      'zmlSrAFLycN1Z4qpQaylggm9VCy1',
    ])

    try {
      const usersSnapshot = await db.collection('users').get()
      usersSnapshot.forEach((doc) => {
        const uData = doc.data() || {}
        const uid = doc.id
        const email = (uData.email || '').toLowerCase()
        const role = (uData.role || '').toLowerCase()

        if (
          role === 'staff' ||
          staffEmails.has(email) ||
          staffUserIds.has(uid) ||
          email.includes('nilesh')
        ) {
          staffUserIds.add(uid)
          adminUserIds.delete(uid)
        } else if (role === 'admin' || email.includes('admin') || email.includes('jignesh')) {
          adminUserIds.add(uid)
        }
      })
    } catch (userQueryErr) {
      logger.warn(
        'sendNotificationToAdmins: Could not query users collection, using known admin UIDs:',
        userQueryErr.message,
      )
    }

    logger.info(
      `sendNotificationToAdmins (${tag}): Identified ${adminUserIds.size} admin UIDs; strictly excluding ${staffUserIds.size} staff UIDs.`,
    )

    // 2. Collect FCM tokens exclusively for admin accounts
    const adminTokens = []
    const seenTokens = new Set()

    // Primary: fetch tokens from userDevices/{adminId}/tokens
    for (const adminId of adminUserIds) {
      try {
        const tokenSnap = await db.collection('userDevices').doc(adminId).collection('tokens').get()
        tokenSnap.forEach((doc) => {
          const tData = doc.data() || {}
          if (tData.token && tData.status !== 'invalid' && !seenTokens.has(tData.token)) {
            seenTokens.add(tData.token)
            adminTokens.push({ token: tData.token, ref: doc.ref })
          }
        })
      } catch (tokErr) {
        logger.warn(
          `sendNotificationToAdmins: Failed reading tokens for admin ${adminId}:`,
          tokErr.message,
        )
      }
    }

    // Secondary / Fallback check across collectionGroup('tokens') with rigorous staff filtering
    try {
      const groupSnap = await db.collectionGroup('tokens').get()
      groupSnap.forEach((doc) => {
        const tData = doc.data() || {}
        const token = tData.token
        if (!token || tData.status === 'invalid' || seenTokens.has(token)) {
          return
        }

        // Determine owner from path: userDevices/{userId}/tokens/{tokenDoc}
        const parentUserRef = doc.ref.parent.parent
        const ownerUid = parentUserRef ? parentUserRef.id : null
        const loginId = (tData.loginId || '').toLowerCase()

        // STRICT EXCLUSION: If belongs to staff (Nilesh), NEVER send!
        if (
          staffUserIds.has(ownerUid) ||
          staffEmails.has(loginId) ||
          loginId.includes('nilesh') ||
          tData.role === 'staff'
        ) {
          return
        }

        // Inclusion: If UID is confirmed admin or loginId is admin/jignesh
        if (
          adminUserIds.has(ownerUid) ||
          loginId.includes('admin') ||
          loginId.includes('jignesh')
        ) {
          seenTokens.add(token)
          adminTokens.push({ token, ref: doc.ref })
        }
      })
    } catch (groupErr) {
      logger.warn('sendNotificationToAdmins: collectionGroup fallback error:', groupErr.message)
    }

    logger.info(`sendNotificationToAdmins (${tag}): Found ${adminTokens.length} active admin tokens.`)

    if (adminTokens.length === 0) {
      logger.info(`sendNotificationToAdmins (${tag}): No active admin tokens found.`)
      return { id: notificationDocRef.id, ...newNotification, tokensNotified: 0 }
    }

    const displayBody = pushMessage || message
    let totalSuccessCount = 0
    let totalFailureCount = 0

    // FCM sendEach with chunk size 500
    const chunkSize = 500
    for (let i = 0; i < adminTokens.length; i += chunkSize) {
      const tokenChunk = adminTokens.slice(i, i + chunkSize)

      const messages = tokenChunk.map(({ token }) => ({
        token,
        notification: { title, body: displayBody },
        data: {
          title,
          body: message,
          click_action: `/#${route.targetTab}`,
          targetTab: route.targetTab,
          ...(route.orderId ? { orderId: route.orderId } : {}),
          type: 'admin-alert',
          tag: tag || 'admin-notification',
        },
        android: {
          priority: 'high',
          notification: {
            channelId: 'admin_alerts',
            priority: 'high',
            defaultVibrateTimings: true,
            defaultSound: true,
          },
        },
        webpush: {
          headers: {
            Urgency: 'high',
            TTL: '86400',
          },
          notification: {
            title,
            body: displayBody,
            icon: '/favicon.svg',
            badge: '/favicon.svg',
            vibrate: [200, 100, 200],
            requireInteraction: true,
            renotify: true,
            tag: tag || 'admin-notification',
          },
          fcm_options: { link: `https://anjaniappnew.web.app/#${route.targetTab}` },
        },
      }))

      const response = await admin.messaging().sendEach(messages)
      totalSuccessCount += response.successCount
      totalFailureCount += response.failureCount

      if (response.failureCount > 0) {
        response.responses.forEach((resp, idx) => {
          if (!resp.success) {
            const errCode = resp.error?.code
            const failedTokenObj = tokenChunk[idx]
            if (
              errCode === 'messaging/registration-token-not-registered' ||
              errCode === 'messaging/invalid-registration-token' ||
              errCode === 'messaging/third-party-auth-error' ||
              errCode === 'messaging/mismatched-credential'
            ) {
              failedTokenObj.ref
                .update({
                  status: 'invalid',
                  invalidAt: admin.firestore.FieldValue.serverTimestamp(),
                  lastError: errCode,
                })
                .catch((e) => logger.warn('Failed to mark invalid admin token:', e.message))
            }
          }
        })
      }
    }

    logger.info(
      `sendNotificationToAdmins (${tag}): Sent to ${totalSuccessCount} admin tokens; ${totalFailureCount} failed.`,
    )
    return { id: notificationDocRef.id, ...newNotification, tokensNotified: totalSuccessCount }
  } catch (error) {
    logger.error('Error in sendNotificationToAdmins:', error)
    throw error
  }
}

/**
 * Helper to broadcast a notification message to all users via FCM
 * and record it in the Firestore notifications collection.
 * Includes token chunking for robustness.
 */
async function broadcastNotification(
  message,
  title = 'New Notification',
  pushMessage = null,
  tag = 'broadcast-notification',
) {
  const db = admin.firestore()
  try {
    const route = resolveServerNotificationRoute(tag, title, message)
    const newNotification = {
      message,
      title,
      tag: tag || 'broadcast-notification',
      targetTab: route.targetTab,
      ...(route.orderId ? { orderId: route.orderId } : {}),
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
    }

    const notificationDocRef = await db.collection('notifications').add(newNotification)

    // Fetch all user devices to get FCM tokens across all users
    const devicesSnapshot = await db.collectionGroup('tokens').get()

    logger.info(`Broadcast (${tag}): Found ${devicesSnapshot.size} total token documents.`)

    if (devicesSnapshot.empty) {
      logger.info(`Broadcast (${tag}): No user devices found to send FCM.`)
      return { id: notificationDocRef.id, ...newNotification, tokensNotified: 0 }
    }

    const allTokens = []
    devicesSnapshot.forEach((doc) => {
      const data = doc.data()
      if (data.token && data.status !== 'invalid') {
        allTokens.push({ token: data.token, ref: doc.ref })
      }
    })

    if (allTokens.length === 0) {
      logger.info(`Broadcast (${tag}): No valid FCM tokens found.`)
      return { id: notificationDocRef.id, ...newNotification, tokensNotified: 0 }
    }

    const displayBody = pushMessage || message
    let totalSuccessCount = 0
    let totalFailureCount = 0

    // FCM limit for sendEach is 500 messages per call
    const chunkSize = 500
    for (let i = 0; i < allTokens.length; i += chunkSize) {
      const tokenChunk = allTokens.slice(i, i + chunkSize)

      const messages = tokenChunk.map(({ token }) => ({
        token,
        notification: { title, body: displayBody },
        data: {
          title,
          body: message,
          click_action: `/#${route.targetTab}`,
          targetTab: route.targetTab,
          type: 'broadcast',
          orderId: route.orderId || '',
          tag: tag || 'broadcast-notification',
        },
        android: {
          priority: 'high',
          notification: {
            channelId: 'order_alerts',
            priority: 'high',
            defaultVibrateTimings: true,
            defaultSound: true,
          },
        },
        webpush: {
          headers: {
            Urgency: 'high',
            TTL: '86400',
          },
          notification: {
            title,
            body: displayBody,
            icon: '/favicon.svg',
            badge: '/favicon.svg',
            vibrate: [200, 100, 200],
            requireInteraction: true,
            renotify: true,
            tag: tag || 'order-alert',
          },
          fcm_options: { link: `https://anjaniappnew.web.app/#${route.targetTab}` },
        },
      }))

      const response = await admin.messaging().sendEach(messages)
      totalSuccessCount += response.successCount
      totalFailureCount += response.failureCount

      if (response.failureCount > 0) {
        response.responses.forEach((resp, idx) => {
          if (!resp.success) {
            const errCode = resp.error?.code
            const failedTokenObj = tokenChunk[idx]
            logger.info(
              `Broadcast (${tag}): Token ${failedTokenObj.token.substring(0, 10)}... failed with error: ${errCode}`,
            )
            if (
              errCode === 'messaging/registration-token-not-registered' ||
              errCode === 'messaging/invalid-registration-token' ||
              errCode === 'messaging/third-party-auth-error' ||
              errCode === 'messaging/mismatched-credential'
            ) {
              failedTokenObj.ref
                .update({
                  status: 'invalid',
                  invalidAt: admin.firestore.FieldValue.serverTimestamp(),
                  lastError: errCode,
                })
                .catch((e) => logger.warn('Failed to mark token invalid:', e.message))
            }
          }
        })
      }
    }

    logger.info(
      `Broadcast (${tag}): Sent to ${totalSuccessCount} tokens; ${totalFailureCount} failed.`,
    )
    return { id: notificationDocRef.id, ...newNotification, tokensNotified: totalSuccessCount }
  } catch (error) {
    logger.error('Error in broadcastNotification:', error)
    throw error
  }
}

/**
 * Fetch the latest notifications for the app.
 */
exports.getNotifications = onCall(async (_request) => {
  try {
    const snapshot = await admin
      .firestore()
      .collection('notifications')
      .orderBy('timestamp', 'desc')
      .limit(20)
      .get()

    const notifications = []
    snapshot.forEach((doc) => {
      notifications.push({ id: doc.id, ...doc.data() })
    })

    return { notifications }
  } catch (error) {
    logger.error('Error fetching notifications:', error)
    throw new Error('Failed to fetch notifications')
  }
})

/**
 * Broadcast a notification to all users.
 */
exports.sendNotification = onCall(async (request) => {
  // In a real app, you'd check request.auth for admin permissions here
  const { message } = request.data

  if (!message) {
    throw new Error('Message is required')
  }

  try {
    const result = await broadcastNotification(message)
    return { ...result, status: 'success' }
  } catch (error) {
    logger.error('Error sending notification:', error)
    throw new Error('Failed to send notification')
  }
})

/**
 * Register or update a user device token.
 * Logs the login ID (mobile number or email) while registering.
 */
exports.registerDevice = onCall(async (request) => {
  const { token, loginId, deviceName } = request.data
  // Use authenticated UID or fallback to loginId if not authenticated
  const userId = request.auth ? request.auth.uid : loginId || 'unknown'

  if (!token) {
    throw new Error('Token is required')
  }

  const db = admin.firestore()
  try {
    // Standardize to userDevices/{userId}/tokens/{token}
    const deviceRef = db.collection('userDevices').doc(userId).collection('tokens').doc(token)
    await deviceRef.set(
      {
        token,
        loginId: loginId || 'anonymous',
        deviceName: deviceName || 'unknown',
        status: 'active', // Ensure the token is active when registered/refreshed
        lastRegistered: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true },
    )

    logger.info(`Device registered: ${token} for loginId: ${loginId} under user: ${userId}`)
    return { status: 'success' }
  } catch (error) {
    logger.error('Error registering device:', error)
    throw new Error('Failed to register device')
  }
})

/**
 * Callable Cloud Function: askAnjaniAi
 * Handles multimodal vendor bill OCR and general assistant queries with strict token caps.
 * Supports hot-swappable models configured in Firestore `config/aiSettings`.
 */
let cachedAiSettings = null
let cachedAiSettingsTime = 0

async function getAiSettings() {
  const now = Date.now()
  if (cachedAiSettings && now - cachedAiSettingsTime < 5 * 60 * 1000) {
    return cachedAiSettings
  }
  try {
    const doc = await admin.firestore().collection('config').doc('aiSettings').get()
    if (doc.exists) {
      cachedAiSettings = doc.data()
    } else {
      cachedAiSettings = {
        activeModel: 'gemini-4-hydrogen',
        fallbackModel: 'gemini-3.6-flash',
        maxOutputTokens: 1200,
        temperature: 0.15,
      }
    }
  } catch (e) {
    logger.warn('Failed to read config/aiSettings, using default:', e.message)
    cachedAiSettings = {
      activeModel: 'gemini-4-hydrogen',
      fallbackModel: 'gemini-3.6-flash',
      maxOutputTokens: 1200,
      temperature: 0.15,
    }
  }
  cachedAiSettingsTime = now
  return cachedAiSettings
}

let cachedAiMemories = null
let cachedAiMemoriesTime = 0

async function getAiMemories() {
  const now = Date.now()
  if (cachedAiMemories && now - cachedAiMemoriesTime < 60 * 1000) {
    return cachedAiMemories
  }
  try {
    const snap = await admin
      .firestore()
      .collection('aiMemories')
      .where('active', '==', true)
      .limit(60)
      .get()

    const rawMemories = snap.docs.map((d) => ({ id: d.id, ...d.data() }))

    // Also auto-map reviewed/completed owner feedbacks directly into Gemini prompt memory
    let feedbackMemories = []
    try {
      const fbSnap = await admin
        .firestore()
        .collection('ai_feedbacks')
        .where('status', 'in', ['reviewed', 'completed'])
        .limit(6)
        .get()

      feedbackMemories = fbSnap.docs
        .map((d) => {
          const data = d.data()
          if (!data?.message) return null
          return {
            id: 'fb-' + d.id,
            category: 'error_correction',
            rule: capPromptSegment(data.message, 180),
            active: true,
          }
        })
        .filter(Boolean)
    } catch (_fbErr) {
      logger.warn('Failed to fetch completed ai_feedbacks for prompt memory:', _fbErr.message)
    }

    cachedAiMemories = [...rawMemories, ...feedbackMemories]
  } catch (e) {
    logger.warn('Failed to fetch aiMemories in cloud function:', e.message)
    cachedAiMemories = []
  }
  cachedAiMemoriesTime = now
  return cachedAiMemories
}

function formatMemoriesForPrompt(memories = []) {
  if (!Array.isArray(memories) || memories.length === 0) return ''
  const active = memories.filter((m) => m && m.active !== false && m.rule)
  if (active.length === 0) return ''

  const categoryHeaders = {
    error_correction: '⚠️ Learned Error Corrections (DO NOT REPEAT THESE MISTAKES)',
    client_rule: '👤 Client & Pricing Rules',
    shorthand: '📖 Shorthand & Slang Mappings',
    staff_rule: '🚚 Staff & Cash Custody Rules',
    operational: '⏱️ Delivery & Route Operations',
    general_rule: '📌 Business Directives',
    ui_action_tray: '📱 Interactive UI & Action Tray Rules',
    feedback_standard: '📝 Standard Feedback Directives',
  }

  const grouped = {}
  for (const m of active) {
    const cat = m.category || 'general_rule'
    if (!grouped[cat]) grouped[cat] = []
    grouped[cat].push(m.rule)
  }

  let output = '\n\n## 🧠 PERMANENT BUSINESS MEMORIES & LEARNED ERROR CORRECTIONS (STRICTLY ENFORCE):\n'
  output += 'The business owner has trained you with these persistent rules and past error corrections. You MUST obey every single rule below and avoid repeating past errors:\n\n'

  for (const [cat, rules] of Object.entries(grouped)) {
    output += `### ${categoryHeaders[cat] || cat.toUpperCase()}:\n`
    rules.forEach((r, idx) => {
      output += `${idx + 1}. ${r}\n`
    })
    output += '\n'
  }

  return output.trimEnd()
}

/**
 * Context-Targeted Rule Slicing (Cost & Token Optimizer)
 * Prevents prompt bloat and saves tokens by prioritizing relevant rules for the query.
 */
function sliceMemoriesForContext(memories = [], queryText = '', mode = 'auto') {
  if (!Array.isArray(memories) || memories.length === 0) return []
  const active = memories.filter((m) => m && m.active !== false && m.rule)
  if (active.length <= 12) return active

  const qLower = String(queryText || '').toLowerCase()
  const selected = []
  const remaining = []

  for (const m of active) {
    const struct = m.structured || {}
    const ruleLower = String(m.rule || '').toLowerCase()

    // 1. Always prioritize error corrections
    if (m.category === 'error_correction' || m.isCorrection) {
      selected.push(m)
      continue
    }

    // 2. Client-targeted match
    if (
      struct.clientName &&
      (qLower.includes(struct.clientName.toLowerCase()) || ruleLower.includes(qLower))
    ) {
      selected.push(m)
      continue
    }

    // 3. Shorthand mappings & expense payee rules
    if (m.category === 'shorthand' && (mode === 'sales' || mode === 'auto')) {
      selected.push(m)
      continue
    }
    if (
      struct.type === 'expense_payee_rule' ||
      struct.actionType === 'expense' ||
      /\bexpense\b/i.test(ruleLower)
    ) {
      selected.push(m)
      continue
    }

    remaining.push(m)
  }

  while (selected.length < 12 && remaining.length > 0) {
    selected.push(remaining.shift())
  }

  return selected.slice(0, 12)
}

let cachedKnownCustomerDirectory = null
let cachedKnownCustomerNames = null
let cachedKnownCustomersTime = 0

async function getKnownCustomerDirectory() {
  const now = Date.now()
  if (cachedKnownCustomerDirectory && now - cachedKnownCustomersTime < 5 * 60 * 1000) {
    return cachedKnownCustomerDirectory
  }
  try {
    const dir = await loadFullCustomerDirectory(admin.firestore(), admin)
    cachedKnownCustomerDirectory = Array.isArray(dir) ? dir : []
    cachedKnownCustomerNames = Array.from(
      new Set(cachedKnownCustomerDirectory.map((t) => t.formatted).filter(Boolean)),
    )
  } catch (e) {
    logger.warn('Failed to load customer directory in cloud function:', e.message)
    cachedKnownCustomerDirectory = []
    cachedKnownCustomerNames = []
  }
  cachedKnownCustomersTime = now
  return cachedKnownCustomerDirectory
}

async function getKnownCustomerNames() {
  const now = Date.now()
  if (cachedKnownCustomerNames && now - cachedKnownCustomersTime < 5 * 60 * 1000) {
    return cachedKnownCustomerNames
  }
  await getKnownCustomerDirectory()
  return cachedKnownCustomerNames || []
}

let cachedExpenseCategories = null
let cachedExpenseCategoriesTime = 0

async function getKnownExpenseCategories() {
  const now = Date.now()
  if (cachedExpenseCategories && now - cachedExpenseCategoriesTime < 5 * 60 * 1000) {
    return cachedExpenseCategories
  }
  try {
    const snap = await admin.firestore().collection('config').doc('expenseCategories').get()
    const cats = snap.exists && Array.isArray(snap.data()?.categories) ? snap.data().categories : []
    cachedExpenseCategories = cats.map((c) => String(c || '').trim()).filter(Boolean)
  } catch (e) {
    logger.warn('Failed to load expenseCategories in cloud function:', e.message)
    cachedExpenseCategories = []
  }
  cachedExpenseCategoriesTime = now
  return cachedExpenseCategories
}

let cachedHistoricalPayeeMap = null
let cachedHistoricalPayeeTime = 0

async function getHistoricalExpensePayeeMap() {
  const now = Date.now()
  if (cachedHistoricalPayeeMap && now - cachedHistoricalPayeeTime < 5 * 60 * 1000) {
    return cachedHistoricalPayeeMap
  }
  try {
    const snap = await admin
      .firestore()
      .collection('expenses')
      .orderBy('createdAt', 'desc')
      .limit(250)
      .get()
    const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    cachedHistoricalPayeeMap = buildHistoricalPayeeMap(docs)
  } catch (e) {
    logger.warn('Failed to build historical expense payee cache:', e.message)
    cachedHistoricalPayeeMap = new Map()
  }
  cachedHistoricalPayeeTime = now
  return cachedHistoricalPayeeMap
}

let cachedActiveStaffTasks = null
let cachedActiveStaffTasksTime = 0

async function getActiveStaffTasks() {
  const now = Date.now()
  if (cachedActiveStaffTasks && now - cachedActiveStaffTasksTime < 60000) {
    return cachedActiveStaffTasks
  }
  try {
    const snap = await admin
      .firestore()
      .collection('Jobs')
      .where('stage', 'in', ['new', 'due'])
      .limit(20)
      .get()
    cachedActiveStaffTasks = snap.docs.map((d) => {
      const data = d.data()
      return {
        id: d.id,
        text: data.text || '',
        assignedStaffName: data.assignedStaffName || data.assignedTo || 'Staff',
        dueDate: data.dueDate
          ? (data.dueDate.toDate
              ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(data.dueDate.toDate())
              : String(data.dueDate).slice(0, 10))
          : '',
        stage: data.stage || 'new',
      }
    })
  } catch (e) {
    logger.warn('Failed to load active tasks in cloud function:', e.message)
    cachedActiveStaffTasks = []
  }
  cachedActiveStaffTasksTime = now
  return cachedActiveStaffTasks
}

function formatActiveTasksForPrompt(tasks = []) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return '\n\n## 📋 ACTIVE STAFF TASKS & ASSIGNMENTS IN SYSTEM:\nCurrently, there are ZERO active/pending tasks assigned to staff in the Anjani Water system.\nCRITICAL RULE: If the user asks about staff tasks or pending driver errands, state clearly that there are currently no pending tasks in the system. NEVER invent or hallucinate fictional, generic, or corporate office tasks.'
  }

  let block = '\n\n## 📋 ACTIVE STAFF TASKS & ASSIGNMENTS IN SYSTEM:\n'
  block += 'These are the ONLY actual tasks currently active in the Anjani Water system:\n'
  block += tasks.map((t, idx) => `${idx + 1}. [${t.assignedStaffName}] "${t.text}" (Due: ${t.dueDate || 'Today'}, Stage: ${t.stage})`).join('\n') + '\n\n'
  block += 'CRITICAL TASK RULE: When the user asks about staff tasks or what staff has to do today, ONLY report the real tasks listed above. NEVER invent or suggest hypothetical, vague, or non-existent tasks (like cleaning desks, filing papers, checking inventory, etc.).'
  return block
}

function formatKnownClientsForPrompt(clientNames = []) {
  if (!Array.isArray(clientNames) || clientNames.length === 0) return ''
  const uniqueNames = Array.from(new Set(clientNames.filter(Boolean))).slice(0, 120)
  if (uniqueNames.length === 0) return ''

  let block = '\n\n## 👥 KNOWN EXISTING CUSTOMERS:\n'
  block += uniqueNames.map((n) => `• "${n}"`).join(', ') + '\n'
  block += 'Entries list Display Name [Alternate Name | Anjani Rate | Primary Mobile]. Match display aliases, phonetics, and 10-digit phones to canonical names above. NEVER swap customers sharing a surname, never coerce vendors into clients, and never mark orders with phone/address as "Retail".'
  return block
}

exports.askAnjaniAi = onCall(async (request) => {
  const uid = request.auth?.uid
  if (!uid) {
    throw new HttpsError('unauthenticated', 'Authentication required to access Anjani AI.')
  }

  const authEmail = String(request.auth?.token?.email || '').toLowerCase()
  const knownStaffUids = new Set(['7JhyNPnmLBUCH5f6YhZtMCeL0BA3'])
  const knownAdminUids = new Set([
    'kb2RgmI7Iafjd8iSpJFE84kUwuJ2',
    '99sjK9Fgn4Y6jv4tZiIsTOoGVLm1',
    'zmlSrAFLycN1Z4qpQaylggm9VCy1',
  ])
  const userSnap = await admin.firestore().collection('users').doc(uid).get()
  const docRole = userSnap.exists ? String(userSnap.data()?.role || '').toLowerCase() : ''
  const isExplicitStaff =
    docRole === 'staff' ||
    knownStaffUids.has(uid) ||
    authEmail === 'nilesh@gmail.com' ||
    authEmail.includes('nilesh')
  const isAdminCaller =
    !isExplicitStaff &&
    (docRole === 'admin' ||
      knownAdminUids.has(uid) ||
      authEmail.includes('admin') ||
      authEmail.includes('owner') ||
      authEmail.includes('jignesh'))
  if (!isAdminCaller) {
    throw new HttpsError(
      'permission-denied',
      'Anjani AI access is restricted to administrators. Staff accounts only have view access to Orders.',
    )
  }

  const {
    text,
    imageBase64,
    mimeType = 'image/jpeg',
    attachments = [],
    mode = 'auto',
    conversationHistory = [],
    knownClients = [],
    knownClientsMode = 'auto',
    knownSkus = [],
    knownAccounts = [],
    knownExpenseCategories = [],
    staffDirectory = [],
    memories: clientMemories = [],
    isVoiceMode = false,
    recentUploadedImages = [],
    forceIntent = '',
  } = request.data || {}

  const mediaAttachments = Array.isArray(attachments) && attachments.length > 0
    ? attachments
        .filter((a) => a && typeof a.imageBase64 === 'string' && a.imageBase64.length > 0)
        .slice(0, 4)
        .map((a) => ({
          imageBase64: a.imageBase64,
          mimeType: a.mimeType || mimeType || 'image/jpeg',
          fileName: a.fileName || '',
        }))
    : imageBase64
      ? [{ imageBase64, mimeType: mimeType || 'image/jpeg', fileName: '' }]
      : []
  const hasMediaAttachment = mediaAttachments.length > 0

  if (!text && !hasMediaAttachment) {
    throw new Error('Either text prompt or image is required')
  }

  // Anti-abuse payload guard: reject oversized base64 (> 3MB per item)
  if (mediaAttachments.some((m) => m.imageBase64.length > 3 * 1024 * 1024)) {
    throw new Error('Image too large. Please upload images under 2MB each.')
  }

  // Parallel pre-AI context cache warmups (zero sequential Firestore round-trips)
  const hasClientNamesFromClient = Array.isArray(knownClients) && knownClients.length > 0
  const shouldLoadServerDirectory = knownClientsMode === 'delta' || !hasClientNamesFromClient || hasMediaAttachment
  const hasExpenseCatsFromClient = Array.isArray(knownExpenseCategories) && knownExpenseCategories.length > 0
  const [
    aiSettings,
    serverMemories,
    serverClientDirectory,
    activeTasks,
    serverExpenseCategories,
  ] = await Promise.all([
    getAiSettings(),
    getAiMemories(),
    shouldLoadServerDirectory
      ? getKnownCustomerDirectory()
      : Promise.resolve([]),
    getActiveStaffTasks(),
    hasExpenseCatsFromClient
      ? Promise.resolve(knownExpenseCategories)
      : getKnownExpenseCategories(),
  ])

  // Strict token & voice budget guard (dynamic capping in IST, zero hardwiring)
  const todayDateStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
  const userRateKey = `${uid}_${todayDateStr}`
  const userVoiceRateKey = `${uid}_voice_${todayDateStr}`

  if (!global.aiRequestCounter) {
    global.aiRequestCounter = new Map()
  }
  if (global.aiRequestCounter.size > 2000) {
    global.aiRequestCounter.clear()
  }

  const dailyBudgetInr = Number(aiSettings.dailyBudgetInr || aiSettings.dailyVoiceBudgetInr) || 10
  const dailyMaxRequests = Number(aiSettings.dailyMaxRequests) || 300
  const dailyMaxVoiceTurns = Number(aiSettings.dailyMaxVoiceTurns) || Math.max(50, Math.floor(dailyBudgetInr * 15))

  if (isVoiceMode) {
    const currentVoiceUsage = global.aiRequestCounter.get(userVoiceRateKey) || 0
    if (currentVoiceUsage >= dailyMaxVoiceTurns) {
      throw new Error(`Daily AI voice budget limit reached (₹${dailyBudgetInr}/day). Limit resets at midnight IST. You can continue using standard text mode.`)
    }
    global.aiRequestCounter.set(userVoiceRateKey, currentVoiceUsage + 1)
  }

  const currentUsage = global.aiRequestCounter.get(userRateKey) || 0
  if (currentUsage >= dailyMaxRequests) {
    throw new Error(`Daily AI budget limit reached (${dailyMaxRequests} requests/day). Limit resets at midnight IST.`)
  }
  global.aiRequestCounter.set(userRateKey, currentUsage + 1)

  const activeMemoriesMap = new Map()
  for (const m of [...(Array.isArray(clientMemories) ? clientMemories : []), ...serverMemories]) {
    if (!m || m.active === false || !m.rule) continue
    const key = m.id || String(m.rule).trim().toLowerCase()
    if (!activeMemoriesMap.has(key)) {
      activeMemoriesMap.set(key, m)
    }
  }
  const activeMemories = Array.from(activeMemoriesMap.values())
  const slicedMemories = sliceMemoriesForContext(activeMemories, text, mode)
  const memoriesBlock = formatMemoriesForPrompt(slicedMemories)
  const deltaTuplePool = (Array.isArray(knownClients) ? knownClients : [])
    .filter(Boolean)
    .map((entry, idx) => {
      if (entry && typeof entry === 'object') return entry
      const base = String(entry).split('[')[0].trim()
      return formatCompactDirectoryTuple(`delta-${idx}`, {
        name: base,
        displayName: base,
        mobile: (String(entry).match(/\b[6-9]\d{9}\b/) || [''])[0],
      })
    })
  const fullReconcileDirectory =
    Array.isArray(serverClientDirectory) && serverClientDirectory.length > 0
      ? [...deltaTuplePool, ...serverClientDirectory]
      : deltaTuplePool
  const mergedFormattedClients = Array.from(
    new Set([
      ...(Array.isArray(knownClients) ? knownClients : []),
      ...(Array.isArray(serverClientDirectory) ? serverClientDirectory.map((t) => t.formatted) : []),
    ].filter(Boolean)),
  )
  // Keep prompt compact at 10,000+ client scale: cap prompt clients to top 15 matches when > 300 exist
  const clientNames =
    mergedFormattedClients.length > 300
      ? searchCompactDirectory(fullReconcileDirectory, text, 15)
          .map((t) => t.formatted)
          .filter(Boolean)
      : mergedFormattedClients
  const knownClientsBlock = formatKnownClientsForPrompt(clientNames)
  const tasksBlock = formatActiveTasksForPrompt(activeTasks)
  const resolvedSkus = Array.isArray(knownSkus) && knownSkus.length > 0
    ? knownSkus.filter((s) => s && (s.label || s.name))
    : []
  const skuSlangBlock = formatSkuSlangForPrompt(resolvedSkus)
  const activeSkuCatalogBlock = resolvedSkus.length > 0
    ? `\n- Active SKU Catalog (strictly use these canonical labels, units & defaults): ${resolvedSkus
        .map((s) => {
          const label = s.label || s.name
          const unit = s.unit || 'Box'
          const ppb = Number(s.piecesPerBox) > 0 ? `, ${s.piecesPerBox} pcs/box` : ''
          const rate = Number(s.defaultRate) > 0 ? `, default ₹${s.defaultRate}/${unit.toLowerCase()}` : ''
          return `${label} (${unit}${ppb}${rate})`
        })
        .join('; ')}`
    : '\n- Active SKU Catalog: Derived dynamically from store & live order context (default Anjani 200ml, 48 pcs/box)'

  const resolvedStaffList = Array.isArray(staffDirectory) && staffDirectory.length > 0
    ? staffDirectory.filter((st) => st && (st.name || st.id))
    : []
  const resolvedAccountsList = Array.isArray(knownAccounts) && knownAccounts.length > 0
    ? knownAccounts.filter((ac) => ac && (ac.id || ac.name))
    : []
  const staffSummaryText = resolvedStaffList.length > 0
    ? resolvedStaffList.map((st) => `${st.name || st.id}${st.mobile ? ` [${st.mobile}]` : ''}`).join(', ')
    : 'Loaded dynamically from live staff context'
  const accountsSummaryText = resolvedAccountsList.length > 0
    ? resolvedAccountsList.map((ac) => `"${ac.id}": ${ac.name || ac.shortLabel || ac.id} (${ac.description || ac.type || 'account'})`).join('; ')
    : 'Custody/Cash/Bank accounts resolved dynamically from live context'
  const resolvedExpenseCategories = (Array.isArray(serverExpenseCategories) ? serverExpenseCategories : [])
    .map((c) => String(c || '').trim())
    .filter(Boolean)
  const expenseCategoriesText = resolvedExpenseCategories.length > 0
    ? resolvedExpenseCategories.join(', ')
    : 'Loaded dynamically from config/expenseCategories'
  const dynamicOpsContextBlock = `${activeSkuCatalogBlock}\n- Active Staff Directory: ${staffSummaryText}\n- Active Custody & Cash Accounts: ${accountsSummaryText}\n- Active Expense Categories: ${expenseCategoriesText}`

  const recentImagesList = Array.isArray(recentUploadedImages)
    ? recentUploadedImages
        .filter((img) => img && img.imageRefId)
        .slice(-3)
    : []
  const recentImagesBlock = recentImagesList.length > 0
    ? `\n- Recent User-Uploaded Images in This Chat (ONLY actual user attachments, NEVER generated cards): ${recentImagesList.map((img) => `${img.imageRefId} ("${img.fileName || 'photo'}"${img.extractedSummary ? ` -> ${img.extractedSummary}` : ''})`).join('; ')}`
    : '\n- Recent User-Uploaded Images in This Chat: None'
  const contextInjectionsNoSku = `${memoriesBlock}${knownClientsBlock}`
  const contextInjectionsWithSku = `${memoriesBlock}${knownClientsBlock}${skuSlangBlock}`
  const primaryModelName = aiSettings.activeModel || 'gemini-4-hydrogen'
  const fallbackModelName = aiSettings.fallbackModel || 'gemini-3.6-flash'
  const rawMaxOut = Number(aiSettings.maxOutputTokens) || 1200
  const configuredMaxOutputTokens = Math.min(2000, Math.max(/gemini-4/i.test(primaryModelName) ? 800 : 400, rawMaxOut))
  const chatMaxTokens = configuredMaxOutputTokens
  const jsonMaxTokens = Math.max(configuredMaxOutputTokens, 2500)
  const temperature = Number(aiSettings.temperature) || 0.15

  const parseStructuredJson = (rawJson) => {
    let clean = String(rawJson || '').replace(/^```json\s*|\s*```$/g, '').trim()
    try {
      return JSON.parse(clean)
    } catch (_pe) {
      // Auto-repair if output was truncated mid-array
      const lastBrace = clean.lastIndexOf('}')
      if (lastBrace !== -1) {
        const candidate = clean.slice(0, lastBrace + 1)
        const attempts = [candidate + ']}', candidate + ']', candidate + '}']
        for (const att of attempts) {
          try {
            return JSON.parse(att)
          } catch (_e) {
            // ignore and try next repair attempt
          }
        }
      }
      throw _pe
    }
  }

  const formatCurrentIstClockTime = (dateObj = new Date()) =>
    new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
      .format(dateObj)
      .toUpperCase()

  const normalizeDeliveryTimeHelper = (rawTime, fallbackNow = formatCurrentIstClockTime()) =>
    normalizeDeliveryTime(rawTime, fallbackNow)

  const DIGIT_MAP = {
    '૦': '0', '૧': '1', '૨': '2', '૩': '3', '૪': '4',
    '૫': '5', '૬': '6', '૭': '7', '૮': '8', '૯': '9',
    '०': '0', '१': '1', '२': '2', '३': '3', '४': '4',
    '५': '5', '६': '6', '७': '7', '८': '8', '९': '9',
  }

  const normalizeDigits = (str) => {
    if (!str) return ''
    let out = String(str)
    for (const [k, v] of Object.entries(DIGIT_MAP)) {
      out = out.split(k).join(v)
    }
    return out
  }

  const transliterateIndic = (str) => {
    if (!str) return ''
    let out = normalizeDigits(str)
    const vocab = [
      [/ચાર\s*રસ્તા/gi, 'Char Rasta'],
      [/ચાર\s*રાસ્તા/gi, 'Char Rasta'],
      [/શાક\s*માર્કેટ|શાકભાજી\s*માર્કેટ/gi, 'Vegetable Market'],
      [/સુપર\s*માર્કેટ|સુપરમાર્કેટ/gi, 'Super Market'],
      [/પાર્ટી\s*પ્લોટ|પાર્ટીપ્લોટ/gi, 'Party Plot'],
      [/પાર્ટી/gi, 'Party'],
      [/પ્લોટ/gi, 'Plot'],
      [/પ્રોવિઝન\s*સ્ટોર્સ?/gi, 'Provision Store'],
      [/જનરલ\s*સ્ટોર્સ?/gi, 'General Store'],
      [/કિરાણા\s*સ્ટોર્સ?/gi, 'Kirana Store'],
      [/દુકાન\s*નં(?:\.|\s*|બર)/gi, 'Shop No. '],
      [/આઈસ્ક્રીમ|આઇસ્ક્રીમ/gi, 'Ice Cream'],
      [/ડેરી\s*ફાર્મ/gi, 'Dairy Farm'],
      [/શ્રી|श्री/g, 'Shree '],
      [/જય\s*અંબે|જયઅંબે|जय\s*अम्बे/gi, 'Jay Ambe '],
      [/અંબે|अम्બે/gi, 'Ambe'],
      [/મહાદેવ|महादेव/gi, 'Mahadev'],
      [/ગણેશ|गणेश/gi, 'Ganesh'],
      [/બાલાજી|बालाजी/gi, 'Balaji'],
      [/હનુમાન|हनुमान/gi, 'Hanuman'],
      [/શિવ\s*શક્તિ|शिव\s*शक्ति/gi, 'Shiv Shakti'],
      [/રાધા\s*કૃષ્ણ|राधा\s*कृष्ण/gi, 'Radha Krishna'],
      [/પ્રોવિઝન|પ્રોવિજન/gi, 'Provision'],
      [/કિરાણા/gi, 'Kirana'],
      [/સુપર|सुपर/gi, 'Super'],
      [/સ્ટોર[્સાં]*|સ્ટોર્સ/gi, 'Store'],
      [/રેસ્ટોરન્ટ|રેસ્ટોરેન્ટ/gi, 'Restaurant'],
      [/હોટેલ|હોટલ/gi, 'Hotel'],
      [/ડેરી/gi, 'Dairy'],
      [/પાર્લર/gi, 'Parlour'],
      [/એન્ટરપ્રાઈઝ|એન્ટરપ્રાઇઝ/gi, 'Enterprise'],
      [/ટ્રેડર્સ|ટ્રેડિંગ/gi, 'Traders'],
      [/એજન્સી[સઝ]?/gi, 'Agency'],
      [/મેડિકલ/gi, 'Medical'],
      [/કેટરર્સ|કેટરિંગ/gi, 'Caterers'],
      [/હરણી/gi, 'Harni'],
      [/સાંજે|સાંજ/gi, 'Evening'],
      [/સવારે|સવાર/gi, 'Morning'],
      [/બપોરે|બપોર/gi, 'Afternoon'],
      [/નંગ/gi, 'Nung'],
      [/બોટલ|બોતલ/gi, 'Bottle'],
      [/હજાર/gi, 'Thousand'],
      [/સામે/gi, 'Opp.'],
      [/પાસે|નજીક/gi, 'Near'],
      [/પાછળ/gi, 'Behind'],
      [/રોડ|માર્ગ/gi, 'Road'],
      [/સર્કલ/gi, 'Circle'],
      [/સોસાયટી/gi, 'Society'],
      [/નગર/gi, 'Nagar'],
      [/કોમ્પ્લેક્સ/gi, 'Complex'],
      [/પ્લાઝા/gi, 'Plaza'],
      [/સેન્ટર/gi, 'Center'],
      [/દુકાન/gi, 'Shop'],
      [/માંજલપુર/gi, 'Manjalpur'],
      [/વડોદરા/gi, 'Vadodara'],
      [/મકરપુરા/gi, 'Makarpura'],
      [/ગોરવા/gi, 'Gorwa'],
      [/અલકાપુરી/gi, 'Alkapuri'],
      [/સુભાનપુરા/gi, 'Subhanpura'],
      [/વાઘોડિયા|વાઘોડીયા/gi, 'Waghodia'],
      [/ગોત્રી/gi, 'Gotri'],
      [/વાસણા/gi, 'Vasna'],
      [/તરસાળી/gi, 'Tarsali'],
      [/કારેલીબાગ/gi, 'Karelibaug'],
      [/અને/gi, '&'],
      [/પટેલ/gi, 'Patel'],
      [/શાહ/gi, 'Shah'],
      [/જોષી|જોશી/gi, 'Joshi'],
      [/પંડ્યા/gi, 'Pandya'],
      [/ભાઈ|ભાઇ/gi, 'bhai'],
      [/બેન|બહેન/gi, 'ben'],
      [/કુમાર/gi, 'kumar'],
    ]
    for (const [pattern, repl] of vocab) {
      out = out.replace(pattern, repl)
    }

    const charMap = {
      '\u0A85': 'a', '\u0A86': 'aa', '\u0A87': 'i', '\u0A88': 'ee', '\u0A89': 'u', '\u0A8A': 'oo',
      '\u0A8B': 'ru', '\u0A8F': 'e', '\u0A90': 'ai', '\u0A93': 'o', '\u0A94': 'au',
      '\u0A95': 'k', '\u0A96': 'kh', '\u0A97': 'g', '\u0A98': 'gh', '\u0A99': 'ng',
      '\u0A9A': 'ch', '\u0A9B': 'chh', '\u0A9C': 'j', '\u0A9D': 'z', '\u0A9E': 'ny',
      '\u0A9F': 't', '\u0AA0': 'th', '\u0AA1': 'd', '\u0AA2': 'dh', '\u0AA3': 'n',
      '\u0AA4': 't', '\u0AA5': 'th', '\u0AA6': 'd', '\u0AA7': 'dh', '\u0AA8': 'n',
      '\u0AAA': 'p', '\u0AAB': 'f', '\u0AAC': 'b', '\u0AAD': 'bh', '\u0AAE': 'm',
      '\u0AAF': 'y', '\u0AB0': 'r', '\u0AB2': 'l', '\u0AB3': 'l', '\u0AB5': 'v',
      '\u0AB6': 'sh', '\u0AB7': 'sh', '\u0AB8': 's', '\u0AB9': 'h',
      '\u0ABE': 'a', '\u0ABF': 'i', '\u0AC0': 'i', '\u0AC1': 'u', '\u0AC2': 'u',
      '\u0AC3': 'ru', '\u0AC4': 'ru', '\u0AC7': 'e', '\u0AC8': 'ai', '\u0ACB': 'o', '\u0ACC': 'au',
      '\u0A82': 'n', '\u0A81': 'n', '\u0A83': 'h',
      '\u0905': 'a', '\u0906': 'aa', '\u0907': 'i', '\u0908': 'ee', '\u0909': 'u', '\u090A': 'oo',
      '\u090B': 'ru', '\u090F': 'e', '\u0910': 'ai', '\u0913': 'o', '\u0914': 'au',
      '\u0915': 'k', '\u0916': 'kh', '\u0917': 'g', '\u0918': 'gh', '\u0919': 'ng',
      '\u091A': 'ch', '\u091B': 'chh', '\u091C': 'j', '\u091D': 'jh', '\u091E': 'ny',
      '\u091F': 't', '\u0920': 'th', '\u0921': 'd', '\u0922': 'dh', '\u0923': 'n',
      '\u0924': 't', '\u0925': 'th', '\u0926': 'd', '\u0927': 'dh', '\u0928': 'n',
      '\u092A': 'p', '\u092B': 'f', '\u092C': 'b', '\u092D': 'bh', '\u092E': 'm',
      '\u092F': 'y', '\u0930': 'r', '\u0932': 'l', '\u0935': 'v',
      '\u0936': 'sh', '\u0937': 'sh', '\u0938': 's', '\u0939': 'h',
      '\u093E': 'a', '\u093F': 'i', '\u0940': 'i', '\u0941': 'u', '\u0942': 'u',
      '\u0943': 'ru', '\u0947': 'e', '\u0948': 'ai', '\u094B': 'o', '\u094C': 'au',
      '\u0902': 'n', '\u0901': 'n', '\u0903': 'h',
    }

    const isCons = (c) => (c >= '\u0A95' && c <= '\u0AB9') || (c >= '\u0915' && c <= '\u0939')
    const isMtr = (c) => (c >= '\u0ABE' && c <= '\u0ACC') || (c >= '\u093E' && c <= '\u094C')
    const isVir = (c) => c === '\u0ACD' || c === '\u094D'

    let res = ''
    for (let i = 0; i < out.length; i++) {
      const ch = out[i]
      const next = out[i + 1]
      if (charMap[ch]) {
        res += charMap[ch]
        if (isCons(ch) && next && !isVir(next) && !isMtr(next) && !/[\s,.;:!?'"()[\]{}/\\-]/.test(next)) {
          res += 'a'
        }
      } else if (!isVir(ch)) {
        res += ch
      }
    }
    return res
      .replace(/[^\x20-\x7E\s]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b[a-z]/g, (l) => l.toUpperCase())
  }

  const toEnglish = (val) => {
    if (!val) return ''
    const norm = normalizeDigits(val)
    if (/[\u0900-\u0DFF]/.test(norm)) {
      return transliterateIndic(norm)
    }
    return String(norm).replace(/\s+/g, ' ').trim()
  }

  const isMerchantName = (val) => {
    if (!val || typeof val !== 'string') return false
    const clean = val.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (!clean) return false
    return (
      clean.includes('annapurna') ||
      clean.includes('anjani') ||
      clean.includes('jignesh')
    )
  }

  const ensureEnglishClient = (cli) => {
    if (!cli || typeof cli !== 'object') return cli
    const rawName = toEnglish(cli.name)
    const rawDisplay = cli.displayName ? toEnglish(cli.displayName) : ''
    const rawContact = toEnglish(cli.contactPerson)
    return {
      ...cli,
      name: isMerchantName(rawName) ? '' : rawName,
      ...(rawDisplay && !isMerchantName(rawDisplay) ? { displayName: rawDisplay } : {}),
      contactPerson: isMerchantName(rawContact) ? '' : rawContact,
      address: toEnglish(cli.address),
      location: toEnglish(cli.location || cli.address),
      mobile: normalizeDigits(cli.mobile || cli.phone || '').replace(/\D/g, ''),
      alternateMobile: normalizeDigits(cli.alternateMobile || '').replace(/\D/g, ''),
      notes: toEnglish(cli.notes),
    }
  }

  // Zero-regex dynamic custody account resolver across active staff directory, counter, and bank
  const resolveDynamicPaymentAccountId = (rawAcc, contextText, staffArr = resolvedStaffList, payMode = '') => {
    const matchStaffFromStr = (str) => {
      const lower = String(str || '').toLowerCase().trim()
      if (!lower) return null
      for (const st of Array.isArray(staffArr) ? staffArr : []) {
        const sid = String(st?.id || '').toLowerCase().trim()
        const sname = String(st?.name || '').toLowerCase().trim()
        if ((sid && lower === sid) || (sname && lower === sname)) return st
      }
      for (const st of Array.isArray(staffArr) ? staffArr : []) {
        const sid = String(st?.id || '').toLowerCase().trim()
        const sname = String(st?.name || '').toLowerCase().trim()
        const firstTok = splitWhitespaceTokens(sname)[0] || ''
        if (
          (sid && lower.includes(sid)) ||
          (sname && lower.includes(sname)) ||
          (firstTok.length >= 3 && lower.includes(firstTok))
        ) {
          return st
        }
      }
      return null
    }

    const rawLower = String(rawAcc || '').toLowerCase().trim()
    if (rawLower === 'bank' || rawLower === 'upi' || rawLower === 'online') return 'bank'
    if (rawLower) {
      const matchedExplicit = matchStaffFromStr(rawLower)
      if (matchedExplicit?.id) return String(matchedExplicit.id)
      if (rawLower === 'counter') return 'counter'
    }

    const modeLower = String(payMode || '').toLowerCase().trim()
    if (modeLower !== 'online' && modeLower !== 'upi') {
      const matchedFromText = matchStaffFromStr(contextText)
      if (matchedFromText?.id) return String(matchedFromText.id)
    }

    return ''
  }

  const coreSkillRules = getCoreSkillRules();
  const coreSkillPrefix = coreSkillRules ? `${coreSkillRules}\n\n---\n` : '';

  const now = new Date();
  const istToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  const istTimeNow = formatCurrentIstClockTime(now);
  const tmDate = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const istTomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(tmDate);
  const dayAfterDate = new Date(now.getTime() + 48 * 60 * 60 * 1000);
  const istDayAfter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(dayAfterDate);

  const normalizeDateStringHelper = (dateStr) => {
    if (!dateStr || typeof dateStr !== 'string') return null;
    const s = normalizeDigits(dateStr.trim());
    if (!s) return null;

    if (/\b(?:today|aaj|aaje|now|આજે|આજ)\b/i.test(s)) {
      return istToday;
    }
    if (/\b(?:tomorrow|kal|kale|કાલે|કાલ)\b/i.test(s)) {
      return istTomorrow;
    }
    if (/\b(?:parso|day\s*after\s*tomorrow)\b/i.test(s)) {
      return istDayAfter;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      return s;
    }
    const m = s.match(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b/);
    if (m) {
      const day = m[1].padStart(2, '0');
      const month = m[2].padStart(2, '0');
      let year = m[3];
      if (year.length === 2) {
        year = `20${year}`;
      }
      return `${year}-${month}-${day}`;
    }
    const mIso = s.match(/\b(\d{4})[./-](\d{1,2})[./-](\d{1,2})\b/);
    if (mIso) {
      const year = mIso[1];
      const month = mIso[2].padStart(2, '0');
      const day = mIso[3].padStart(2, '0');
      return `${year}-${month}-${day}`;
    }
    return null;
  };

  // Helper: Sanitize AI-generated follow-up prompts into concise 2-5 word pills (Strictly 0 regex)
  const sanitizeFollowUps = (rawList) => {
    if (!Array.isArray(rawList)) return [];
    const cleaned = [];
    for (const item of rawList) {
      if (typeof item !== 'string') continue;
      const words = item.trim().split(' ').filter((w) => w.length > 0);
      if (words.length === 0) continue;
      const concise = words.slice(0, 5).join(' ').slice(0, 42).trim();
      if (concise && !cleaned.includes(concise)) {
        cleaned.push(concise);
      }
      if (cleaned.length >= 3) break;
    }
    return cleaned;
  };

  // Helper: Zero-regex whitespace tokenizer
  const splitWhitespaceTokens = (str) => {
    if (!str || typeof str !== 'string') return [];
    let flat = '';
    for (let i = 0; i < str.length; i += 1) {
      const ch = str[i];
      flat += (ch === '\n' || ch === '\r' || ch === '\t' || ch === ',') ? ' ' : ch;
    }
    return flat.split(' ').filter((t) => t.length > 0);
  };

  // Helper: Zero-regex check whether raw user text contains an explicit date or relative day token
  const hasExplicitDateToken = (str) => {
    if (!str || typeof str !== 'string') return false;
    const isAsciiDigits = (s) => {
      if (!s) return false;
      for (let i = 0; i < s.length; i += 1) {
        const c = s.charCodeAt(i);
        if (c < 48 || c > 57) return false;
      }
      return true;
    };
    const trimPunct = (s) => {
      let start = 0;
      let end = s.length;
      const punct = '()[]{},;:\'"!?.';
      while (start < end && punct.includes(s[start])) start += 1;
      while (end > start && punct.includes(s[end - 1])) end -= 1;
      return s.slice(start, end);
    };
    const dateWords = new Set(['today', 'aaj', 'aaje', 'tomorrow', 'kal', 'kale', 'parso', 'આજે', 'આજ', 'કાલે', 'કાલ']);
    const monthWords = new Set([
      'jan', 'january', 'feb', 'february', 'mar', 'march', 'apr', 'april', 'may',
      'jun', 'june', 'jul', 'july', 'aug', 'august', 'sep', 'sept', 'september',
      'oct', 'october', 'nov', 'november', 'dec', 'december',
    ]);
    const rawTokens = splitWhitespaceTokens(normalizeDigits(str));
    for (const rawTok of rawTokens) {
      const lowerRaw = rawTok.toLowerCase();
      if (lowerRaw.includes('http://') || lowerRaw.includes('https://')) continue;
      const tok = trimPunct(lowerRaw);
      if (!tok) continue;
      if (dateWords.has(tok) || monthWords.has(tok)) return true;
      for (const sep of ['/', '-', '.']) {
        if (!tok.includes(sep)) continue;
        const parts = tok.split(sep).filter((p) => p.length > 0);
        if (parts.length === 3 && parts.every(isAsciiDigits)) {
          const [p0, p1, p2] = parts;
          if (p0.length === 4 && Number(p1) >= 1 && Number(p1) <= 12 && Number(p2) >= 1 && Number(p2) <= 31) {
            return true;
          }
          if (p0.length <= 2 && p1.length <= 2 && p2.length <= 4 && Number(p0) >= 1 && Number(p0) <= 31 && Number(p1) >= 1 && Number(p1) <= 12) {
            return true;
          }
        }
        if (parts.length === 2 && sep === '/' && parts.every(isAsciiDigits)) {
          const n0 = Number(parts[0]);
          const n1 = Number(parts[1]);
          if (parts[0].length <= 2 && parts[1].length <= 2 && !(n0 === 24 && n1 === 7) && n0 >= 1 && n0 <= 31 && n1 >= 1 && n1 <= 12) {
            return true;
          }
        }
        if (parts.length >= 2 && parts.some((p) => monthWords.has(p)) && parts.some((p) => isAsciiDigits(p) && Number(p) >= 1 && Number(p) <= 31)) {
          return true;
        }
      }
    }
    return false;
  };

  // Helper: Zero-regex Google Maps URL extractor
  const extractMapLinkFromText = (str) => {
    if (!str || typeof str !== 'string') return '';
    const tokens = splitWhitespaceTokens(str);
    const leadingTrim = '(["\'<';
    const trailingTrim = '),;"\'>.';
    for (const rawTok of tokens) {
      let tok = rawTok;
      while (tok.length > 0 && leadingTrim.includes(tok[0])) tok = tok.slice(1);
      while (tok.length > 0 && trailingTrim.includes(tok[tok.length - 1])) tok = tok.slice(0, -1);
      const lower = tok.toLowerCase();
      if (
        (lower.startsWith('https://') || lower.startsWith('http://')) &&
        (lower.includes('maps') || lower.includes('goo.gl') || lower.includes('g.page'))
      ) {
        return tok;
      }
    }
    return '';
  };

  // Helper: Extract optional ---NEXT--- / DEFAULT-NEXT follow-up prompts from text replies (Strictly 0 regex)
  const extractTextAndFollowUps = (rawPlainText) => {
    const str = String(rawPlainText || '');
    const rawLines = str.split('\n');
    const normalizeHeading = (line) => {
      let s = String(line || '').trim();
      while (s.length > 0 && '-*•#:_ '.includes(s[0])) s = s.slice(1);
      while (s.length > 0 && '-*•#:_ '.includes(s[s.length - 1])) s = s.slice(0, -1);
      return s.toUpperCase();
    };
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
    ]);
    let splitIdx = -1;
    for (let i = rawLines.length - 1; i >= 0; i--) {
      if (NEXT_HEADINGS.has(normalizeHeading(rawLines[i]))) {
        splitIdx = i;
        break;
      }
    }
    if (splitIdx === -1) {
      return { text: str.trim(), followUps: [] };
    }
    let textEndIdx = splitIdx;
    while (textEndIdx > 0 && rawLines[textEndIdx - 1].trim() === '') {
      textEndIdx--;
    }
    if (textEndIdx > 0) {
      const prevTrimmed = rawLines[textEndIdx - 1].trim();
      if (prevTrimmed.length >= 3 && prevTrimmed.split('').every((ch) => ch === '-' || ch === '*')) {
        textEndIdx--;
      }
    }
    const mainText = rawLines.slice(0, textEndIdx).join('\n').trim();
    const tailLines = rawLines
      .slice(splitIdx + 1)
      .map((line) => {
        let s = line.trim();
        if (s.startsWith('- ') || s.startsWith('* ') || s.startsWith('• ')) {
          s = s.slice(2).trim();
        }
        if (s.startsWith('[') && s.endsWith(']')) {
          s = s.slice(1, -1).trim();
        }
        return s;
      })
      .filter((s) => s.length > 0);
    return { text: mainText, followUps: sanitizeFollowUps(tailLines) };
  };

  const db = admin.firestore()
  const recordUsageTelemetry = (usageObj, routeMode, domainTag, extraMeta = {}) => {
    try {
      const inc = admin.firestore.FieldValue.increment
      const usedModelKey = String(extraMeta.modelUsed || usageObj.modelUsed || primaryModelName || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_')
      const thinkingTag = extraMeta.thinkingLevel || usageObj.thinkingLevel || 'LOW'
      db.collection('meta').doc(`aiUsage_${istToday}`).set(
        {
          date: istToday,
          requests: inc(1),
          promptTokens: inc(usageObj.promptTokens || 0),
          outputTokens: inc(usageObj.outputTokens || 0),
          cachedTokens: inc(usageObj.cachedTokens || 0),
          totalTokens: inc(usageObj.totalTokens || 0),
          lastRouteMode: routeMode || 'unknown',
          lastDomain: domainTag || 'ALL',
          lastThinkingLevel: thinkingTag,
          models: {
            [usedModelKey]: {
              requests: inc(1),
              promptTokens: inc(usageObj.promptTokens || 0),
              outputTokens: inc(usageObj.outputTokens || 0),
              cachedTokens: inc(usageObj.cachedTokens || 0),
              totalTokens: inc(usageObj.totalTokens || 0),
            },
          },
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true },
      ).catch(() => {})
    } catch {
      // Non-critical telemetry
    }
  }

  const tryGenerate = async (modelName) => {
    if (hasMediaAttachment) {
      const visionSkillInstructions = getVisionSkillRules();
      const firstMime = mediaAttachments[0]?.mimeType || mimeType || 'image/jpeg'
      const isAudio = firstMime && firstMime.startsWith('audio/');
      const isMultiAttachment = mediaAttachments.length > 1
      const userTextPrompt = text ? `\nUSER SPECIFIC INSTRUCTION / NOTE: "${capPromptSegment(text, 1200)}"\n` : '';
      const explicitOrderOverride = forceIntent === 'order';
      const modeHint = explicitOrderOverride
        ? `\nUSER EXPLICIT INTENT OVERRIDE ("order"): Even if this image looks like a UPI/bank receipt or screenshot, extract ORDER / DELIVERY / SALES DETAILS (payer/sender as customer, venue/remark/note as delivery address, estimated boxes from amount / default ₹130 if qty not printed) and return docType "retail_sales".\n`
        : mode && mode !== 'auto'
          ? `\nUSER PREFERRED FOCUS: "${mode}" (verify visual ground truth and payment direction before classifying).\n`
          : '';

      const includeVisionSkuSlang =
        explicitOrderOverride || !['receive_payment', 'accounts_cash', 'create_client'].includes(mode)
      const includeVisionClients = mode !== 'accounts_cash'
      const visionContextInjections = buildBoundedRuntimeContext({
        baseHeader: '',
        recentImagesBlock: '',
        memoriesBlock,
        clientsBlock: includeVisionClients ? knownClientsBlock : '',
        maxChars: 5500,
      })
      const visionSkuBlock = includeVisionSkuSlang ? skuSlangBlock : ''

      const multiImageInstruction = isMultiAttachment
        ? `\nMULTIPLE ATTACHMENTS (${mediaAttachments.length} items): Analyze EVERY attached image/slip cleanly. If there are multiple independent receipts/orders/expenses, return { "docType": "batch_actions", "actions": [ <one JSON object per extracted slip using exact docType schemas> ], "followUps": [...] }. If they belong to a single multi-page bill, return one unified object.`
        : '';

      const multimodalPrompt = `${visionSkillInstructions}

---
RUNTIME CONTEXT:
- Current Date: ${istToday} (Today), Current Time: ${istTimeNow} (IST). Tomorrow is: ${istTomorrow}. Day after tomorrow is: ${istDayAfter}.
- Available Internal Accounts: "counter" (drawer / owner), "bank" (Bank / UPI), plus active driver custody accounts.${dynamicOpsContextBlock}
${modeHint}${userTextPrompt}${visionContextInjections}${visionSkuBlock}

TASK INSTRUCTION:
Analyze ${isMultiAttachment ? `these ${mediaAttachments.length} attached photos/receipts` : `this attached ${isAudio ? 'audio recording' : 'photo, document, or payment screenshot'}`} strictly following the skill rules above.
For payment/receipt images, extract in order BEFORE choosing "docType": "visualActionText" (verbatim header/status line e.g. Paid to / Received from), "fromParty", "toParty", "transactionDirection" ("incoming" | "outgoing"), and "suggestedCategory" (best match from Active Expense Categories if expense, or "Miscellaneous").${multiImageInstruction}
Return a single valid JSON object with "followUps" (2–3 ultra-short 2–5 word next actions after this entry is saved) matching the schema for ${explicitOrderOverride ? 'retail_sales' : isMultiAttachment ? 'batch_actions (containing retail_sales, accounts_cash, staff_advance, receive_payment, create_client, compound_action, or vendor_bill entries)' : 'retail_sales, accounts_cash, staff_advance, receive_payment, create_client, compound_action, or vendor_bill'}.`;

      const parts = [
        ...mediaAttachments.map((att) => ({
          inlineData: {
            data: att.imageBase64,
            mimeType: att.mimeType || 'image/jpeg',
          },
        })),
        { text: multimodalPrompt },
      ];

      const visionThinkingLevel = resolveAdaptiveThinkingLevel({
        domain: isMultiAttachment || mode === 'compound_action' ? 'COMPOUND' : '',
        modelName,
        isMultimodal: true,
        attachmentCount: mediaAttachments.length,
      })

      // Warm historical expense payee cache concurrently while Gemini processes the image
      const historicalPayeePromise = getHistoricalExpensePayeeMap()
      const res = await generateWithGemini({
        model: modelName,
        contents: [{ role: 'user', parts }],
        generationConfig: {
          maxOutputTokens: jsonMaxTokens,
          temperature,
          responseMimeType: 'application/json',
          ...(visionThinkingLevel ? { thinkingConfig: { thinkingLevel: visionThinkingLevel } } : {}),
        },
      });

      const rawJson = (res.candidates?.[0]?.content?.parts?.[0]?.text || res.text || '').trim()
      const rawParsedData = parseStructuredJson(rawJson)
      const historicalPayeeMap = await historicalPayeePromise
      const visionUsage = extractUsageStats(res)

      const processSingleVisionItem = (itemRaw) => {
        const { parsedData, reconciledBy } = reconcileVisionClassification({
          parsedData: itemRaw,
          clientNames: fullReconcileDirectory.length > 0 ? fullReconcileDirectory : clientNames,
          staffDirectory: resolvedStaffList,
          activeMemories,
          expenseCategories: resolvedExpenseCategories,
          historicalPayeeMap,
          isMerchantName,
          istToday,
          mode,
        })
        if (reconciledBy) {
          logger.info('Zero-token Vision post-OCR reconciliation applied', {
            reconciledBy,
            docType: parsedData.docType,
          })
        }

        const resolveVisionResult = () => {
      // 1. Explicit Compound Action: Trigger only when combination requested or multimodal explicitly outputs compound_action
      if (
        (mode === 'compound_action' || parsedData.docType === 'compound_action') ||
        (parsedData.client && (parsedData.order || parsedData.payment) && mode !== 'receive_payment' && mode !== 'create_client' && mode !== 'retail_sales' && mode !== 'accounts_cash')
      ) {
        const payAmount = Number(parsedData.payment?.amount) || 0
        const defaultRate = 130
        const defaultQty = payAmount > 0 ? Math.max(1, Math.round(payAmount / defaultRate)) : 10
        const orderData = parsedData.order || (mode === 'compound_action' || parsedData.docType === 'compound_action' ? {
          sku: 'Anjani 200ml',
          qty: defaultQty,
          rate: defaultRate,
          totalAmount: payAmount || (defaultQty * defaultRate),
        } : null)

        const sanitizedClient = ensureEnglishClient(parsedData.client || {})
        const extractedMap = extractMapLinkFromText(
          [
            orderData?.mapLink,
            orderData?.location,
            orderData?.address,
            sanitizedClient.mapLink,
            sanitizedClient.location,
            sanitizedClient.address,
            text,
          ]
            .filter(Boolean)
            .join(' '),
        )
        if (extractedMap && !sanitizedClient.mapLink) {
          sanitizedClient.mapLink = extractedMap
        }
        const rawPayer = parsedData.payment?.payerName || ''
        const sanitizedPayer = isMerchantName(rawPayer) ? (sanitizedClient.name || '') : rawPayer
        const promptLower = String(text || '').toLowerCase()
        const paymentKeywords = ['payment', 'paid', 'advance', 'jama', 'chuko', 'gpay', 'phonepe', 'paytm', 'upi', 'cheque', 'received']
        const hasPaymentIntent = paymentKeywords.some((w) => promptLower.includes(w))
        const hasUtr = Boolean(parsedData.payment?.utr && String(parsedData.payment.utr).trim().length >= 6)
        const shouldIncludePayment = Boolean(parsedData.payment && Number(parsedData.payment.amount) > 0 && (mode === 'receive_payment' || hasPaymentIntent || hasUtr))

        return {
          type: 'compound_action',
          modelUsed: modelName,
          data: {
            client: sanitizedClient,
            order: orderData ? {
              sku: orderData.sku && orderData.sku.trim() ? orderData.sku : 'Anjani 200ml',
              qty: Number(orderData.qty) || defaultQty,
              rate: Number(orderData.rate) || defaultRate,
              totalAmount: Number(orderData.totalAmount) || ((Number(orderData.qty) || defaultQty) * (Number(orderData.rate) || defaultRate)),
              deliveryDate: orderData.deliveryDate ? (normalizeDateStringHelper(orderData.deliveryDate) || orderData.deliveryDate) : istToday,
              deliveryTime: normalizeDeliveryTimeHelper(orderData.deliveryTime || orderData.time || '11 AM'),
              address: orderData.address || orderData.location || '',
              location: orderData.location || orderData.address || '',
              deliveryContactPerson: orderData.deliveryContactPerson || sanitizedClient.contactPerson || '',
              mapLink: orderData.mapLink || sanitizedClient.mapLink || extractedMap || '',
            } : null,
            payment: shouldIncludePayment ? {
              ...parsedData.payment,
              date: parsedData.payment?.date ? (normalizeDateStringHelper(parsedData.payment.date) || parsedData.payment.date) : istToday,
              payerName: sanitizedPayer,
            } : null,
          },
        }
      }

      // 1.5. Outgoing Staff Salary Advance Screenshot Detection (e.g. UPI transfer + "<Staff> Salary Advance")
      if (parsedData.docType === 'staff_advance') {
        const rawAmt = Number(parsedData.amount || parsedData.payment?.amount) || 0
        const rawSource = parsedData.sourceAccountId || (parsedData.paymentMode === 'cash' ? 'counter' : 'bank')
        const rawDate = normalizeDateStringHelper(parsedData.date || parsedData.payment?.date) || parsedData.date || parsedData.payment?.date || istToday
        const rawUtr = parsedData.utr || parsedData.payment?.utr || ''
        const payee = String(parsedData.payeeName || parsedData.receiverName || '').trim()
        const rawNotes = String(parsedData.notes || parsedData.payment?.notes || (payee ? `Salary advance paid to ${payee}` : '')).trim()
        return {
          type: 'staff_advance',
          modelUsed: modelName,
          data: {
            staffName: String(parsedData.staffName || parsedData.employeeName || '').trim(),
            payeeName: isMerchantName(payee) ? '' : payee,
            amount: rawAmt,
            sourceAccountId: rawSource,
            date: rawDate,
            utr: rawUtr,
            mobile: parsedData.mobile || '',
            notes: rawNotes,
          },
        }
      }

      // 2. Outgoing Payment / Accounts / Cash Handover / Expense Detection
      // Checked BEFORE receive_payment so Gemini-classified outgoing UPI screenshots ("Paid to",
      // "Payment made to", fuel/vendor payouts, or receipts where our business is the sender) are
      // never misrouted as incoming client receipts.
      const candidatePayee = String(parsedData.payeeName || parsedData.receiverName || parsedData.toName || '').trim()
      const candidateRawPayer = String(parsedData.payerName || parsedData.payment?.payerName || parsedData.senderName || parsedData.fromName || '').trim()
      const merchantIsSenderToExternalPayee =
        isMerchantName(candidateRawPayer) &&
        candidatePayee &&
        !isMerchantName(candidatePayee)

      const isClearlyAccountsOrOutgoing =
        parsedData.docType === 'accounts_cash' ||
        parsedData.docType === 'record_expense' ||
        parsedData.transactionDirection === 'outgoing' ||
        parsedData.direction === 'outgoing' ||
        parsedData.isOutgoing === true ||
        merchantIsSenderToExternalPayee ||
        (Array.isArray(parsedData.entries) && parsedData.entries.length > 0)

      if (isClearlyAccountsOrOutgoing && parsedData.docType !== 'compound_action' && parsedData.docType !== 'retail_sales') {
        const rawEntries = (Array.isArray(parsedData.entries) && parsedData.entries.length > 0
          ? parsedData.entries
          : (Number(parsedData.amount || parsedData.payment?.amount) > 0
            ? [{
                type: parsedData.type || 'expense',
                fromAccount: parsedData.fromAccount || '',
                toAccount: parsedData.toAccount || '',
                accountId: parsedData.accountId || (parsedData.paymentMode === 'cash' ? 'counter' : 'bank'),
                clientName: parsedData.clientName || '',
                category: parsedData.category || 'Miscellaneous',
                amount: Number(parsedData.amount || parsedData.payment?.amount) || 0,
                utr: parsedData.utr || parsedData.payment?.utr || '',
                date: parsedData.date || parsedData.payment?.date || istToday,
                notes:
                  parsedData.notes ||
                  parsedData.payment?.notes ||
                  (parsedData.payeeName || parsedData.payerName ? `Paid to ${parsedData.payeeName || parsedData.payerName}` : ''),
              }]
            : []))
          .map((entry) => (entry && typeof entry === 'object'
            ? {
                ...entry,
                date: normalizeDateStringHelper(entry.date) || entry.date || istToday,
              }
            : entry))
        const normalizedSummary = parsedData.summary && typeof parsedData.summary === 'object'
          ? {
              ...parsedData.summary,
              date: normalizeDateStringHelper(parsedData.summary.date) || parsedData.summary.date || istToday,
            }
          : parsedData.summary
        return {
          type: 'accounts_cash',
          modelUsed: modelName,
          data: {
            ...parsedData,
            ...(normalizedSummary ? { summary: normalizedSummary } : {}),
            docType: 'accounts_cash',
            entries: rawEntries,
          },
        }
      }

      // 3. Full Auto Incoming Payment Detection: True incoming customer receipts
      const isClearlyPayment =
        !explicitOrderOverride &&
        (parsedData.docType === 'receive_payment' ||
          (Number(parsedData.amount || parsedData.payment?.amount) > 0 &&
            (parsedData.payerName || parsedData.payment?.payerName || parsedData.utr || parsedData.payment?.utr) &&
            !Array.isArray(parsedData.sales) &&
            parsedData.docType !== 'accounts_cash' &&
            !Array.isArray(parsedData.entries)))

      if (explicitOrderOverride && parsedData.docType === 'receive_payment' && !Array.isArray(parsedData.sales)) {
        const payAmt = Number(parsedData.amount || parsedData.payment?.amount) || 0
        const estRate = 130
        const estQty = payAmt >= estRate ? Math.max(1, Math.round(payAmt / estRate)) : 10
        const rawCustomer = String(parsedData.payerName || parsedData.clientName || parsedData.client?.name || '').trim()
        const rawVenue = String(parsedData.address || parsedData.location || parsedData.notes || '').trim()
        return {
          type: 'retail_sales',
          modelUsed: modelName,
          data: {
            docType: 'retail_sales',
            summary: { totalOrders: 1, totalQty: estQty, date: normalizeDateStringHelper(parsedData.date) || parsedData.date || istToday },
            sales: [
              {
                clientName: isMerchantName(rawCustomer) ? '' : rawCustomer,
                mobile: parsedData.mobile || '',
                address: rawVenue,
                deliveryDate: istToday,
                deliveryTime: '11 AM',
                items: [{ sku: 'Anjani 200ml', qty: estQty, rate: estRate, unit: 'Box' }],
                totalAmount: estQty * estRate,
                paymentMode: parsedData.paymentMode || 'online',
                notes: rawVenue || 'Extracted from image for order',
              },
            ],
          },
          followUps: sanitizeFollowUps(parsedData.followUps),
        }
      }

      if (isClearlyPayment && parsedData.docType !== 'compound_action') {
        const rawPayment = parsedData.payment ? { ...parsedData.payment } : { ...parsedData }
        const payerCandidates = [
          rawPayment.payerName,
          parsedData.payerName,
          rawPayment.senderName,
          parsedData.senderName,
          parsedData.fromName,
          parsedData.client?.name,
        ]
          .map((v) => String(v || '').trim())
          .filter((v) => v && !isMerchantName(v))
        const cleanPayment = {
          ...rawPayment,
          amount: Number(rawPayment.amount || parsedData.amount) || 0,
          payerName: payerCandidates[0] || '',
          mobile: rawPayment.mobile || parsedData.mobile || parsedData.client?.mobile || '',
          utr: rawPayment.utr || parsedData.utr || '',
          date: rawPayment.date || parsedData.date || istToday,
          onlineProvider: rawPayment.onlineProvider || parsedData.onlineProvider || 'UPI',
          paymentMode: rawPayment.paymentMode || parsedData.paymentMode || 'online',
          notes: rawPayment.notes || parsedData.notes || '',
        }
        return {
          type: 'receive_payment',
          modelUsed: modelName,
          data: cleanPayment,
        }
      }

      // 4. Full Auto Sales Order Detection: Order notepads, challans, delivery bills
      const isClearlySales =
        parsedData.docType === 'retail_sales' ||
        (Array.isArray(parsedData.sales) && parsedData.sales.length > 0)

      if (isClearlySales && parsedData.docType !== 'compound_action' && parsedData.docType !== 'receive_payment') {
        if (parsedData.summary && typeof parsedData.summary === 'object') {
          parsedData.summary.date = normalizeDateStringHelper(parsedData.summary.date) || parsedData.summary.date || istToday
        }
        const summaryDateFallback = parsedData.summary?.date || istToday
        const defaultVisionSkuLabel = resolvedSkus[0]?.label || resolvedSkus[0]?.name || 'Anjani 200ml'
        const defaultVisionPpb = Number(resolvedSkus[0]?.piecesPerBox) || 48
        if (Array.isArray(parsedData.sales)) {
          for (const s of parsedData.sales) {
            if (s) {
              const resolvedDate = normalizeDateStringHelper(s.deliveryDate || s.date) || s.deliveryDate || s.date || summaryDateFallback
              s.date = normalizeDateStringHelper(s.date) || resolvedDate
              s.deliveryDate = normalizeDateStringHelper(s.deliveryDate) || resolvedDate
              const rawTimeVal = s.deliveryTime || s.time || '11 AM'
              s.deliveryTime = normalizeDeliveryTimeHelper(rawTimeVal, istTimeNow)
              if (s.amountCollected !== undefined) {
                s.amountCollected = Number(s.amountCollected) || 0
              }
              if (Array.isArray(s.items)) {
                for (const it of s.items) {
                  if (!it || typeof it !== 'object') continue
                  if (!it.sku || it.sku.toLowerCase() === 'box' || it.sku.toLowerCase() === 'case' || it.sku.toLowerCase() === 'peti') {
                    it.sku = defaultVisionSkuLabel
                  }
                  if (!it.rate || Number(it.rate) <= 0 || it.isExplicitRate === false) {
                    it.rate = 0
                    it.isExplicitRate = false
                  }
                  const matchedSkuCfg = resolvedSkus.find(
                    (sk) => String(sk.label || sk.name || '').toLowerCase() === String(it.sku || '').toLowerCase(),
                  )
                  const ppb = Number(matchedSkuCfg?.piecesPerBox) || defaultVisionPpb || 48
                  const skuStr = String(it.sku || '').toLowerCase()
                  const unitStr = String(it.unit || '').toLowerCase()
                  if (skuStr.includes('200') || skuStr.includes('anjani') || !it.sku || Number(matchedSkuCfg?.piecesPerBox) > 0) {
                    if (
                      unitStr === 'piece' ||
                      unitStr === 'bottle' ||
                      (Number(it.qty) > 100 && !unitStr.includes('box') && !unitStr.includes('case'))
                    ) {
                      const rawPieces = Number(it.qty) || 1
                      it.originalPieces = rawPieces
                      it.qty = Math.ceil(rawPieces / ppb)
                      it.unit = matchedSkuCfg?.unit || 'Box'
                    }
                  }
                }
              }
            }
          }
        }
        return {
          type: 'retail_sales',
          modelUsed: modelName,
          data: parsedData,
        }
      }

      // 5. Full Auto New Client Detection: Visiting cards, customer estimate headers
      const isClearlyClient =
        parsedData.docType === 'create_client' ||
        (parsedData.name && (parsedData.mobile || parsedData.address) && !isClearlyPayment && !isClearlySales)

      if (isClearlyClient || mode === 'create_client') {
        let clientData = { ...parsedData }
        // Fallback recovery if Gemini still returned a sales order format for a bill book:
        if (!clientData.name && Array.isArray(parsedData.sales) && parsedData.sales.length > 0) {
          const first = parsedData.sales[0]
          clientData = {
            docType: 'create_client',
            name: first.clientName && first.clientName !== 'Retail' && !isMerchantName(first.clientName) ? first.clientName : '',
            contactPerson: '',
            mobile: first.mobile || '',
            alternateMobile: '',
            address: first.notes || '',
            location: '',
            mapLink: first.mapLink || '',
            rate: first.items?.[0]?.rate || 0,
            notes: first.notes || 'Extracted from bill book photo',
          }
        }
        const extractedMap = extractMapLinkFromText([clientData.mapLink, clientData.location, clientData.address, text].filter(Boolean).join(' '))
        if (extractedMap && !clientData.mapLink) {
          clientData.mapLink = extractedMap
        }
        if (clientData.name || mode === 'create_client') {
          return {
            type: 'create_client',
            modelUsed: modelName,
            data: ensureEnglishClient(clientData),
          }
        }
      }

      // 6. Ambiguous Fallbacks based on user mode hint
      if (mode === 'receive_payment') {
        const rawPayment = parsedData.payment ? { ...parsedData.payment } : { ...parsedData }
        return {
          type: 'receive_payment',
          modelUsed: modelName,
          data: {
            ...rawPayment,
            amount: Number(rawPayment.amount || parsedData.amount) || 0,
            payerName: isMerchantName(rawPayment.payerName || parsedData.payerName) ? '' : (rawPayment.payerName || parsedData.payerName || ''),
            date: rawPayment.date || parsedData.date || istToday,
            paymentMode: rawPayment.paymentMode || 'online',
            onlineProvider: rawPayment.onlineProvider || 'UPI',
          },
        }
      }

      if (mode === 'accounts_cash') {
        const fallbackEntries = Array.isArray(parsedData.entries)
          ? parsedData.entries.map((entry) =>
              entry && typeof entry === 'object'
                ? { ...entry, date: normalizeDateStringHelper(entry.date) || entry.date || istToday }
                : entry
            )
          : parsedData.entries
        const fallbackSummary = parsedData.summary && typeof parsedData.summary === 'object'
          ? {
              ...parsedData.summary,
              date: normalizeDateStringHelper(parsedData.summary.date) || parsedData.summary.date || istToday,
            }
          : parsedData.summary
        return {
          type: 'accounts_cash',
          modelUsed: modelName,
          data: {
            ...parsedData,
            ...(fallbackSummary ? { summary: fallbackSummary } : {}),
            ...(fallbackEntries !== undefined ? { entries: fallbackEntries } : {}),
          },
        }
      }

      const billItems = Array.isArray(parsedData.items)
        ? parsedData.items.map((it) => ({
            sku: it?.sku || 'Anjani 200ml',
            qty: Number(it?.qty) || 0,
            rate: Number(it?.rate) || 0,
            unit: it?.unit || 'Box',
          }))
        : []
      return {
        type: 'vendor_bill',
        modelUsed: modelName,
        data: {
          ...parsedData,
          vendorName: parsedData.vendorName || parsedData.supplierName || '',
          billNumber: parsedData.billNumber || parsedData.invoiceNumber || '',
          billDate: normalizeDateStringHelper(parsedData.billDate || parsedData.date) || parsedData.billDate || parsedData.date || istToday,
          items: billItems,
          totalAmount: Number(parsedData.totalAmount) || 0,
        },
      }
      }
      const visionResult = resolveVisionResult()
      const itemFollowUps = sanitizeFollowUps(parsedData?.followUps)
      if (visionResult && visionResult.data && typeof visionResult.data === 'object' && 'followUps' in visionResult.data) {
        const { followUps: _dropVisionFollowUps, ...cleanVisionData } = visionResult.data
        visionResult.data = cleanVisionData
      }
      return {
        ...visionResult,
        followUps: itemFollowUps,
      }
      }

      const visionUsagePayload = {
        ...visionUsage,
        routeMode: mediaAttachments.length > 1 ? 'multi_vision' : 'vision',
        domain: rawParsedData?.docType || mode || 'AUTO',
        thinkingLevel: visionThinkingLevel || 'DEFAULT',
        modelUsed: modelName,
      }
      recordUsageTelemetry(visionUsagePayload, visionUsagePayload.routeMode, visionUsagePayload.domain, {
        modelUsed: modelName,
        thinkingLevel: visionUsagePayload.thinkingLevel,
      })

      if (rawParsedData?.docType === 'batch_actions' && Array.isArray(rawParsedData.actions) && rawParsedData.actions.length > 0) {
        const actions = rawParsedData.actions
          .filter((a) => a && typeof a === 'object')
          .map((itemRaw) => processSingleVisionItem(itemRaw))
        const visionFollowUps = sanitizeFollowUps(rawParsedData.followUps)
        return {
          type: 'batch_actions',
          modelUsed: modelName,
          text: '',
          data: { actions },
          followUps: visionFollowUps,
          tokenUsage: visionUsagePayload,
        }
      }

      const singleVisionOut = processSingleVisionItem(rawParsedData)
      return {
        ...singleVisionOut,
        tokenUsage: visionUsagePayload,
      }
    } else {
      // Text mode
      const rawText = String(text || '').trim()

      // Check if this is an explicit accounts & staff cash entry or pasted ledger
      const isExplicitAccounts = mode === 'accounts_cash' || mode === 'accounts'
      const isMultiLineAccounts =
        rawText.includes('\n') &&
        rawText.split('\n').filter((l) => l.trim().length > 0).length >= 3 &&
        /\d+/.test(rawText) &&
        /(?:handover|jama|lidha|aapy[ao]|transfer|petrol|diesel|kharch|expense)/i.test(rawText)
      const isAccountsNotes = isExplicitAccounts || isMultiLineAccounts

      if (isAccountsNotes) {
        const accountsListText = resolvedAccountsList.length > 0
          ? resolvedAccountsList.map((ac, idx) => `${idx + 1}. "${ac.id}": ${ac.name || ac.id} (${ac.description || ac.type || 'account'})`).join('\n')
          : '1. Staff custody accounts (from Active Staff Directory)\n2. "counter": Counter Cash Drawer\n3. "bank": Bank / UPI / Online'
        const accountIdsHint = resolvedAccountsList.length > 0
          ? resolvedAccountsList.map((ac) => `"${ac.id}"`).join(' | ')
          : '"counter" | "bank" | <staffAccountId>'

        const accountsCashPrompt = `You are an expert accounts & staff cash custody assistant for Annapurna Foods in Vadodara, Gujarat.
The user provided staff cash notes, handovers, customer collections, or route expenses (in English, Gujarati, or Gujlish).
- Current Date: ${istToday} (Today). Tomorrow is: ${istTomorrow}.
Available accounts:
${accountsListText}

Parse each transaction into structured JSON:
{
  "docType": "accounts_cash",
  "summary": {
    "totalInward": number,
    "totalOutward": number,
    "entryCount": number,
    "date": string (YYYY-MM-DD; use "${istToday}" unless another date is explicitly stated)
  },
  "entries": [
    {
      "type": "transfer" | "collection" | "expense",
      "fromAccount": ${accountIdsHint},
      "toAccount": ${accountIdsHint},
      "accountId": ${accountIdsHint},
      "clientName": string (customer or shop name if collection, else ""),
      "category": string (e.g. "Fuel / Petrol", "Vehicle Maintenance", "Tea / Refreshments", "General"),
      "amount": number (positive number),
      "date": string (YYYY-MM-DD; use "${istToday}" unless another date is explicitly stated),
      "notes": string
    }
  ],
  "followUps": string[] (2 to 3 ultra-short context-aware next-step prompts, 2 to 5 words max each, tailored strictly to actions AFTER these entries are saved, e.g. checking daily balance or cash register)
}

Classification Rules:
1. "transfer" (Cash Handover / Transfer between accounts):
   - When delivery staff hands over cash to Counter / Owner -> type: "transfer", fromAccount: <staffAccountId>, toAccount: "counter".
   - When cash is deposited into Bank / UPI from Counter or Staff -> type: "transfer", fromAccount: "counter" (or staffAccountId), toAccount: "bank".
2. "collection" (Money collected from customer / shop):
   - When cash/payment is collected from a customer / shop (e.g. "<staff> collected 2000 from <Client>") -> type: "collection", accountId: <staffAccountId> (or "counter"), clientName: "<Client>".
3. "expense" (Expense or petty cash spent by staff):
   - Petrol, diesel, tea, repair, or food paid by staff on route -> type: "expense", accountId: <staffAccountId> (or "counter"), category: appropriate category (e.g. "Fuel / Petrol").

Notes:
${rawText.slice(0, 3000)}`

        try {
          const res = await generateWithGemini({
            model: modelName,
            contents: [{ role: 'user', parts: [{ text: `${coreSkillPrefix}${accountsCashPrompt}${contextInjectionsNoSku}` }] }],
            generationConfig: {
              maxOutputTokens: jsonMaxTokens,
              temperature,
              responseMimeType: 'application/json',
            },
          })
          const rawJson = (res.candidates?.[0]?.content?.parts?.[0]?.text || res.text || '').trim()
          const parsedData = parseStructuredJson(rawJson)

          if (Array.isArray(parsedData.entries) && parsedData.entries.length > 0) {
            const rawHasDate = hasExplicitDateToken(rawText)
            const { followUps: rawAccFollowUps, ...cleanAccData } = parsedData
            if (cleanAccData.summary && typeof cleanAccData.summary === 'object') {
              cleanAccData.summary.date = rawHasDate
                ? (normalizeDateStringHelper(cleanAccData.summary.date) || cleanAccData.summary.date || istToday)
                : istToday
            }
            for (const entry of cleanAccData.entries) {
              if (entry && typeof entry === 'object') {
                entry.date = rawHasDate
                  ? (normalizeDateStringHelper(entry.date) || entry.date || istToday)
                  : istToday
              }
            }
            return {
              type: 'accounts_cash',
              modelUsed: modelName,
              data: cleanAccData,
              followUps: sanitizeFollowUps(rawAccFollowUps),
            }
          }
        } catch (parseErr) {
          logger.warn('Failed to parse accounts notes as JSON, falling back to chat:', parseErr.message)
        }
      }

      // 0. Check for compound action intent in text (only if explicit mode or explicit combination requested)
      const hasClientWord =
        /\b(?:client|customer|khata)\b/i.test(rawText) ||
        (/\bparty\b/i.test(rawText) && !/\bparty\s*plot\b/i.test(rawText))
      const hasOrderWord = /\b(?:order|sales?|peti|box|cases?)\b/i.test(rawText)
      const hasPaymentWord = /\b(?:pay(?:ment|ing)?|jama|received?|cheque|gpay|upi|cash)\b/i.test(rawText)
      const isExplicitCombinationPhrase =
        /\b(?:client\s*(?:\+|plus|and)\s*order|create\s*client\s*and|combination|all[- ]in[- ]one|both\s*client\s*and)\b/i.test(rawText)
      const isCompoundTextIntent = mode === 'compound_action' || isExplicitCombinationPhrase || (hasClientWord && hasOrderWord && hasPaymentWord)

      if (isCompoundTextIntent) {
        const textCompoundPrompt = `You are an expert multi-entity assistant for Annapurna Foods in Vadodara, Gujarat.
- Current Date: ${istToday} (Today). Tomorrow is: ${istTomorrow}.
Parse the user's multi-action request (Client + Order + Payment) into strict JSON:
{
  "docType": "compound_action",
  "client": {
    "name": string (Shop or customer name in English Title Case),
    "contactPerson": string,
    "mobile": string (10-digit mobile number, digits 0-9 only),
    "alternateMobile": string (digits 0-9 only),
    "address": string,
    "location": string,
    "mapLink": string (exact Google Maps URL if provided in text, else ""),
    "notes": string
  },
  "order": {
    "sku": "Anjani 200ml" (CRITICAL: default strictly to "Anjani 200ml" if not specified),
    "qty": number (Calculate integer boxes from totalAmount / rate, or default to 10 if total is around 1300),
    "rate": number (unit rate, CRITICAL: default strictly to 130 Rs per box if not specified),
    "totalAmount": number,
    "address": string,
    "deliveryDate": string (delivery or event date in YYYY-MM-DD; use "${istToday}" unless another date is explicitly stated; convert DD.MM.YY, DD/MM/YYYY, DD-MM-YY to YYYY-MM-DD),
    "deliveryTime": string (delivery time slot, e.g. "5 PM", "4 PM" for evening/sanje, "9 AM" for morning/savare, "11 AM" if unspecified),
    "location": string (venue, party plot, or delivery address),
    "deliveryContactPerson": string (recipient/contact name if different from shop),
    "mapLink": string (exact Google Maps URL if provided in text, else "")
  },
  "payment": null or {
    "payerName": string,
    "amount": number,
    "paymentMode": "online" | "cash" | "cheque",
    "onlineProvider": "GPay" | "PhonePe" | "Paytm" | "UPI" | "Bank",
    "utr": string,
    "date": string (YYYY-MM-DD; use "${istToday}" unless another date is explicitly stated),
    "notes": string
  },
  "followUps": string[] (2 to 3 ultra-short context-aware next-step prompts, 2 to 5 words max each, tailored strictly to actions AFTER this combo entry is confirmed)
}
CRITICAL PAYMENT RULE:
If the user text does NOT explicitly state that a payment was made or money was received (e.g. order inquiry, price check, delivery booking without payment, or unpaid order), you MUST return "payment": null. NEVER invent, assume, or auto-fill a payment for an unpaid order inquiry!
User Text: ${rawText.slice(0, 1000)}`

        try {
          const res = await generateWithGemini({
            model: modelName,
            contents: [{ role: 'user', parts: [{ text: `${coreSkillPrefix}${textCompoundPrompt}${contextInjectionsWithSku}` }] }],
            generationConfig: {
              maxOutputTokens: jsonMaxTokens,
              temperature,
              responseMimeType: 'application/json',
            },
          })
          const rawJson = (res.candidates?.[0]?.content?.parts?.[0]?.text || res.text || '').trim()
          const parsedData = parseStructuredJson(rawJson)
          if (parsedData.client?.name && parsedData.client.name.trim().length > 0 && ((parsedData.order && Number(parsedData.order.qty) > 0) || (parsedData.payment && Number(parsedData.payment.amount) > 0))) {
            const payAmount = Number(parsedData.payment?.amount) || 0
            const defaultRate = 130
            const defaultQty = payAmount > 0 ? Math.max(1, Math.round(payAmount / defaultRate)) : 10
            const orderData = parsedData.order || {
              sku: 'Anjani 200ml',
              qty: defaultQty,
              rate: defaultRate,
              totalAmount: payAmount || (defaultQty * defaultRate),
            }

            // Piece conversion safety (48 pieces = 1 Box for Anjani 200ml)
            if (orderData) {
              const skuStr = String(orderData.sku || '').toLowerCase()
              const unitStr = String(orderData.unit || '').toLowerCase()
              if (skuStr.includes('200') || skuStr.includes('anjani') || !orderData.sku) {
                if (
                  unitStr === 'piece' ||
                  unitStr === 'bottle' ||
                  (Number(orderData.qty) > 100 && /(?:nung|nang|નંગ|pieces?|pcs?|bottle|બોટલ)/i.test(rawText))
                ) {
                  const rawPieces = Number(orderData.qty) || 1
                  orderData.originalPieces = rawPieces
                  orderData.qty = Math.ceil(rawPieces / 48)
                  orderData.unit = 'Box'
                }
              }
            }
            const sanitizedClient = ensureEnglishClient(parsedData.client || {})
            const rawPayer = parsedData.payment?.payerName || ''
            const sanitizedPayer = isMerchantName(rawPayer) ? (sanitizedClient.name || '') : rawPayer
            const promptLower = String(rawText || '').toLowerCase()
            const explicitPaymentKeywords = ['payment', 'paid', 'advance', 'jama', 'chuko', 'gpay', 'phonepe', 'paytm', 'upi', 'cheque', 'received']
            const hasExplicitPaymentInPrompt = explicitPaymentKeywords.some((w) => promptLower.includes(w))
            const hasUtr = Boolean(parsedData.payment?.utr && String(parsedData.payment.utr).trim().length >= 6)
            const shouldIncludePayment = (hasExplicitPaymentInPrompt || hasUtr) && Number(parsedData.payment?.amount) > 0

            const rawHasDate = hasExplicitDateToken(rawText)
            const extractedMap = extractMapLinkFromText(rawText)
            if (extractedMap && !sanitizedClient.mapLink) {
              sanitizedClient.mapLink = extractedMap
            }

            return {
              type: 'compound_action',
              modelUsed: modelName,
              data: {
                client: sanitizedClient,
                order: {
                  sku: orderData.sku && orderData.sku.trim() ? orderData.sku : 'Anjani 200ml',
                  qty: Number(orderData.qty) || defaultQty,
                  rate: Number(orderData.rate) || defaultRate,
                  totalAmount: Number(orderData.totalAmount) || ((Number(orderData.qty) || defaultQty) * (Number(orderData.rate) || defaultRate)),
                  deliveryDate: rawHasDate
                    ? (orderData.deliveryDate ? (normalizeDateStringHelper(orderData.deliveryDate) || orderData.deliveryDate) : (normalizeDateStringHelper(rawText) || istToday))
                    : (orderData.deliveryDate ? (normalizeDateStringHelper(orderData.deliveryDate) || istToday) : istToday),
                  deliveryTime: normalizeDeliveryTimeHelper(orderData.deliveryTime || orderData.time || '11 AM'),
                  address: orderData.address || orderData.location || '',
                  location: orderData.location || orderData.address || '',
                  deliveryContactPerson: orderData.deliveryContactPerson || sanitizedClient.contactPerson || '',
                  mapLink: orderData.mapLink || sanitizedClient.mapLink || extractedMap || '',
                },
                payment: shouldIncludePayment ? {
                  ...parsedData.payment,
                  date: rawHasDate
                    ? (normalizeDateStringHelper(parsedData.payment?.date) || parsedData.payment?.date || istToday)
                    : istToday,
                  payerName: sanitizedPayer,
                } : null,
              },
              followUps: sanitizeFollowUps(parsedData.followUps),
            }
          }
        } catch (compErr) {
          logger.warn('Failed to parse text compound intent as JSON:', compErr.message)
        }
      }

      // 1. Check for client creation intent in text (only if explicit create_client mode)
      const isClientTextIntent = mode === 'create_client'

      if (isClientTextIntent) {
        const textClientPrompt = `You are a client onboarding assistant for Annapurna Foods in Vadodara, Gujarat.
Parse the user's client details into strict JSON:
{
  "docType": "create_client",
  "name": string (Shop or customer name in English Title Case),
  "contactPerson": string (Contact person name in English),
  "mobile": string (10-digit mobile number, digits 0-9 only),
  "alternateMobile": string (digits 0-9 only),
  "address": string (Shop address/area in English),
  "location": string (Landmark/area in English),
  "rate": number (Default 200ml rate if mentioned, else 0),
  "mapLink": string (exact Google Maps URL if present in text, else ""),
  "notes": string (in English),
  "followUps": string[] (2 to 3 ultra-short context-aware next-step prompts, 2 to 5 words max each, tailored strictly to actions AFTER saving this customer)
}
CRITICAL REQUIREMENT: ALL CLIENT INFORMATION MUST BE RETURNED IN ENGLISH (Latin alphabet / Roman script) ONLY!
Even if the user writes in Gujarati, Hindi, Marathi, or mixed language:
- Transliterate and translate all business names, person names, and addresses into clean English in Title Case (e.g. 'શ્રી ગણેશ પ્રોવિઝન સ્ટોર' -> 'Shree Ganesh Provision Store', 'માંજલપુર' -> 'Manjalpur', 'કિશોરભાઈ પટેલ' -> 'Kishorbhai Patel').
- Convert any Gujarati (૦-૯) or Hindi (०-९) digits into standard English digits (0-9).
- Under NO circumstance return Gujarati or Devanagari script in client fields.
User Text: ${rawText.slice(0, 1000)}`

        try {
          const res = await generateWithGemini({
            model: modelName,
            contents: [{ role: 'user', parts: [{ text: `${coreSkillPrefix}${textClientPrompt}${contextInjectionsNoSku}` }] }],
            generationConfig: {
              maxOutputTokens: jsonMaxTokens,
              temperature,
              responseMimeType: 'application/json',
            },
          })
          const rawJson = (res.candidates?.[0]?.content?.parts?.[0]?.text || res.text || '').trim()
          const parsedData = parseStructuredJson(rawJson)
          if (parsedData.name) {
            const { followUps: rawClientFollowUps, ...cleanClientData } = parsedData
            const extractedMap = extractMapLinkFromText(rawText)
            if (extractedMap && !cleanClientData.mapLink) {
              cleanClientData.mapLink = extractedMap
            }
            return {
              type: 'create_client',
              modelUsed: modelName,
              data: ensureEnglishClient(cleanClientData),
              followUps: sanitizeFollowUps(rawClientFollowUps),
            }
          }
        } catch (clientErr) {
          logger.warn('Failed to parse text client as JSON:', clientErr.message)
        }
      }

      // 2. Check for payment received intent in text (only if explicit receive_payment mode)
      const isPaymentTextIntent = mode === 'receive_payment'

      if (isPaymentTextIntent) {
        const textPaymentPrompt = `You are an accounts and payment assistant for Annapurna Foods in Vadodara, Gujarat.
- Current Date: ${istToday} (Today). Tomorrow is: ${istTomorrow}.
The user provided a customer payment received record in English, Gujarati, or Hindi.
CRITICAL: Payer name must be the customer who paid, NEVER "Annapurna Foods" or "Jignesh Pandya".
Parse into strict JSON:
{
  "docType": "receive_payment",
  "payerName": string (Customer or shop name who paid. NEVER "Annapurna Foods"),
  "amount": number (Payment amount in INR),
  "paymentMode": "online" | "cash" | "cheque",
  "accountId": string (custody/cash/bank account ID from Active Custody & Cash Accounts: staff ID if payment is with/received by staff, "counter" for office drawer, "bank" for online/UPI),
  "onlineProvider": "GPay" | "PhonePe" | "Paytm" | "UPI" | "Bank",
  "utr": string (UTR, reference number, or cheque no if mentioned, else ""),
  "date": string (YYYY-MM-DD; use "${istToday}" unless another date is explicitly stated),
  "notes": string,
  "followUps": string[] (2 to 3 ultra-short context-aware next-step prompts, 2 to 5 words max each, tailored strictly to actions AFTER logging this payment)
}
User Text: ${rawText.slice(0, 1000)}`

        try {
          const res = await generateWithGemini({
            model: modelName,
            contents: [{ role: 'user', parts: [{ text: `${coreSkillPrefix}${textPaymentPrompt}${contextInjectionsNoSku}` }] }],
            generationConfig: {
              maxOutputTokens: jsonMaxTokens,
              temperature,
              responseMimeType: 'application/json',
            },
          })
          const rawJson = (res.candidates?.[0]?.content?.parts?.[0]?.text || res.text || '').trim()
          const parsedData = parseStructuredJson(rawJson)
          if (Number(parsedData.amount) > 0) {
            const { followUps: rawPayFollowUps, ...restPayment } = parsedData
            const rawHasDate = hasExplicitDateToken(rawText)
            const candidateTextPayer = restPayment.payerName || restPayment.clientName || restPayment.customerName || ''
            const cleanPayment = {
              ...restPayment,
              payerName: isMerchantName(candidateTextPayer) ? '' : String(candidateTextPayer).trim(),
              date: rawHasDate
                ? (normalizeDateStringHelper(restPayment.date) || restPayment.date || istToday)
                : istToday,
            }
            const resolvedAcc = resolveDynamicPaymentAccountId(
              cleanPayment.accountId || cleanPayment.receivedBy,
              `${rawText} ${cleanPayment.notes || ''}`,
              resolvedStaffList,
              cleanPayment.paymentMode,
            )
            if (resolvedAcc) {
              cleanPayment.accountId = resolvedAcc
            }
            return {
              type: 'receive_payment',
              modelUsed: modelName,
              data: cleanPayment,
              followUps: sanitizeFollowUps(rawPayFollowUps),
            }
          }
        } catch (payErr) {
          logger.warn('Failed to parse text payment as JSON:', payErr.message)
        }
      }

      // 3. Check for sales notes / customer orders (Only if in retail_sales mode or actual pasted multi-line sales notepad)
      const isOperationalCommand =
        /(?:mark|delivered|deliver|cancel|reschedule|edit|change|update|send\s*(?:sms|message)|tell\s+\w+|ask\s+\w+|staff\s*(?:task|reminder)|today'?s\s*orders|pending\s*orders)/i.test(rawText)

      const isMultiLineSalesNotepad =
        rawText.includes('\n') &&
        rawText.split('\n').filter((l) => l.trim().length > 0).length >= 2 &&
        /\d+/.test(rawText) &&
        /(?:sales|peti|box|case|rate|bhav|nung|botal)/i.test(rawText)

      const isSalesNotes =
        !isOperationalCommand &&
        mode !== 'create_client' &&
        mode !== 'receive_payment' &&
        (mode === 'retail_sales' || isMultiLineSalesNotepad)

      if (isSalesNotes) {
        const defaultSkuLabel = resolvedSkus[0]?.label || resolvedSkus[0]?.name || 'Anjani 200ml'
        const defaultSkuUnit = resolvedSkus[0]?.unit || 'Box'
        const defaultSkuRate = Number(resolvedSkus[0]?.defaultRate) > 0 ? Number(resolvedSkus[0].defaultRate) : 130
        const defaultSkuPiecesPerBox = Number(resolvedSkus[0]?.piecesPerBox) > 0 ? Number(resolvedSkus[0].piecesPerBox) : 48
        const skuCatalogPromptLines =
          resolvedSkus.length > 0
            ? resolvedSkus
                .map((s, idx) => `${idx + 1}. "${s.label || s.name}" (unit: ${s.unit || 'Box'}${Number(s.defaultRate) > 0 ? `, default rate: ${s.defaultRate}` : ''})`)
                .join('\n')
            : `Derive exclusively from Active SKU Catalog in RUNTIME CONTEXT (default flagship SKU: "${defaultSkuLabel}", unit: "${defaultSkuUnit}", default rate: ${defaultSkuRate}).`
        const skuEnumHint =
          resolvedSkus.length > 0
            ? resolvedSkus.map((s) => `"${s.label || s.name}"`).join(' | ')
            : `canonical SKU from Active SKU Catalog (DEFAULT to "${defaultSkuLabel}")`

        const textSalesPrompt = `You are an expert sales notepad parser for Annapurna Foods, authorized water distributor in Vadodara, Gujarat.
- Current Date: ${istToday} (Today). Tomorrow is: ${istTomorrow}.
The user pasted daily retail sales notes (from WhatsApp or notepad in English, Gujarati, or Gujlish).
Parse every customer sale into structured JSON.
Map all products EXCLUSIVELY to the active SKUs from Active SKU Catalog:
${skuCatalogPromptLines}

CRITICAL RULES & USER INSTRUCTIONS:
1. DEFAULT PRODUCT SKU IS "${defaultSkuLabel}" (MANDATORY): When the user specifies a quantity of boxes, peti, cases, nung, or pieces WITHOUT explicitly naming a brand/size, ALWAYS DEFAULT TO "${defaultSkuLabel}" (unit: "${defaultSkuUnit}"). Never substitute another brand/size unless explicitly stated in the note! If the user does NOT explicitly write a per-unit price, set "rate": 0 and "isExplicitRate": false (NEVER guess catalog default rates over a client's master rate).
2. CLIENT IDENTIFICATION VS RETAIL CONSOLIDATION (MANDATORY):
   - If an order note contains a customer mobile number (e.g. 10-digit number like "97144 17771"), customer name, or delivery location/venue (e.g. "Gangotri Party plot, Sama"):
     * Check if it matches any registered customer in KNOWN EXISTING CUSTOMERS by name or phone number.
     * If matched, set "clientName" to the matching client's canonical name.
     * If NOT registered in KNOWN EXISTING CUSTOMERS, set "clientName" to "Customer (<mobile>)" (or venue name if given). NEVER set "clientName": "Retail" when a phone number or delivery address is provided!
     * Always extract the 10-digit phone number into the "mobile" field.
   - ONLY anonymous, walk-in counter cash pickups with NO customer name, NO mobile number, and NO delivery address should be consolidated into 'clientName': 'Retail'. NEVER generate multiple separate 'Retail' entries in the 'sales' array.
3. DIFFERENT RATES MUST REMAIN SEPARATE LINE ITEMS (MANDATORY): If the user writes or pastes the same SKU at different rates (for example: "${defaultSkuLabel} 10 @ 125" and "${defaultSkuLabel} 5 @ 130", or "10 case 120 bhav, 5 case 125 bhav"), ALWAYS output them as SEPARATE items in the "items" array with their own qty and rate. NEVER combine items that have different rates into one line! Only combine items if BOTH the product SKU AND unit rate are identical.
4. NAMED CUSTOMERS: Regular business / named customers (e.g., "Jay Ambe Provision", "Rohitbhai", "Dhanlaxmi Caterers") each get their own individual order in the "sales" array.
5. EXTRACT ADDRESS / DELIVERY LOCATION / MAPS PIN:
   - If an address, delivery location, road, area, or landmark is written or dictated for a customer (e.g. 'Gangotri Party plot, Sama', 'Waghodia Road', 'Manjalpur', 'Opposite D-Mart'), ALWAYS extract it into the 'address' field in clean English Title Case.
   - If a Google Maps URL (https://maps.app.goo.gl/..., https://maps.google.com/..., https://goo.gl/maps/...) appears in the note, ALWAYS preserve the exact verbatim URL in the "mapLink" field (NEVER strip it or move it only into notes).
   - If an alternate recipient or site contact name is written, populate "deliveryContactPerson" in English Title Case.
6. MULTI-DATE / CATERING / EVENT ORDERS (MANDATORY): If a note or message contains multiple dates, shifts (sanje/evening, savare/morning), or venues (e.g. Party Plots, marriage halls), each date/event represents a SEPARATE ORDER for that client. Generate an individual entry in the "sales" array for EACH date/event.
   - Populate "date": "YYYY-MM-DD" for that specific order. When NO date is written in the notes, ALWAYS use "${istToday}". Convert dates like "30.11.26", "18/11/26", or "18/11/2026" to "YYYY-MM-DD".
   - Populate "deliveryDate": "YYYY-MM-DD" matching date (always "${istToday}" if undated).
   - Current IST clock time is ${istTimeNow}. Populate "deliveryTime": preserve any explicit clock time or range literally (e.g. "8 PM", "5 PM", "7:30 AM", "20:00" -> "8 PM", "ratre 8" -> "8 PM")! IMPORTANT: ignore WhatsApp message metadata header timestamps like "[08/12, 11:57 am] Name:" — they are chat timestamps, NOT delivery time. When order says "Now" / "Abhi" / "Immediately" / "Urgent" / "અત્યારે" / "હમણાં", set "${istTimeNow}". When shift-only "sanje" / "evening" / "saanj" / "સાંજે" (without clock time), set "4 PM". When shift-only "savare" / "morning" / "સવારે", set "9 AM". When shift-only "bapore" / "afternoon" / "બપોરે", set "1 PM". When NO time or shift is defined, set "11 AM".
   - Populate "address": venue/location in English Title Case.
   - Understand Gujarati colloquial expressions:
     * "nung" / "nang" / "નંગ" / "bottle" / "બોટલ" = Individual bottle pieces. CRITICAL CONVERSION: ${defaultSkuPiecesPerBox} pieces (નંગ) = 1 Box of ${defaultSkuLabel} (or piecesPerBox from Active SKU Catalog). All order quantities MUST be output in whole Boxes rounded UP using ceiling!
     * "hajar" / "હજાર" = thousand.
7. USER INSTRUCTIONS: Strictly follow any explicit instructions written by the user in the prompt (such as specific pricing, dates, or payment notes).

Return strict JSON:
{
  "docType": "retail_sales",
  "summary": {
    "totalOrders": number,
    "totalQty": number,
    "date": string (YYYY-MM-DD; use "${istToday}" unless another date is explicitly written)
  },
  "sales": [
    {
      "clientName": string (customer or shop name; for unregistered customer with mobile, use "Customer (<mobile>)"; ONLY for anonymous walk-in counter sales without mobile/address, use "Retail"),
      "mobile": string (10-digit mobile number if provided, else ""),
      "address": string (delivery address, road, area, or landmark in English if mentioned, else ""),
      "mapLink": string (exact Google Maps URL verbatim if present in note, else ""),
      "deliveryContactPerson": string (site contact person if different from clientName, else ""),
      "date": string (order or event date in YYYY-MM-DD; ALWAYS use "${istToday}" unless another date is explicitly written),
      "deliveryDate": string (delivery/event date in YYYY-MM-DD; ALWAYS use "${istToday}" unless another date is explicitly written),
      "deliveryTime": string (delivery shift/time: set "${istTimeNow}" for now/abhi/urgent/immediately, "4 PM" for sanje/evening, "1 PM" for bapore/afternoon, "9 AM" for savare/morning, "11 AM" if no time is defined, else the specific clock time written),
      "items": [
        {
          "sku": ${skuEnumHint},
          "qty": number (positive integer),
          "rate": number (unit rate ONLY if explicitly written in text, else 0),
          "isExplicitRate": boolean (true ONLY if user explicitly wrote a price/rate, else false),
          "unit": string ("Box" | "Case / Box")
        }
      ],
      "totalAmount": number (total amount if stated, else 0),
      "paymentMode": "cash" | "online" | "credit" (cash if cash/rokda/paid/jama, online if gpay/upi/phonepe, credit if udhar/baaki/due/pending or unspecified),
      "amountCollected": number (if cash/online, else 0),
      "notes": string
    }
  ],
  "followUps": string[] (2 to 3 ultra-short context-aware next-step prompts, 2 to 5 words max each, tailored strictly to actions AFTER these order(s) are confirmed, e.g. viewing today's orders or checking customer balance)
}

Sales Notes:
${rawText.slice(0, 3000)}`

        try {
          const res = await generateWithGemini({
            model: modelName,
            contents: [{ role: 'user', parts: [{ text: `${coreSkillPrefix}${textSalesPrompt}${contextInjectionsWithSku}` }] }],
            generationConfig: {
              maxOutputTokens: jsonMaxTokens,
              temperature,
              responseMimeType: 'application/json',
            },
          })
          const rawJson = (res.candidates?.[0]?.content?.parts?.[0]?.text || res.text || '').trim()
          const parsedData = parseStructuredJson(rawJson)

          if (Array.isArray(parsedData.sales) && parsedData.sales.length > 0) {
            const rawHasExplicitDate = hasExplicitDateToken(rawText)
            const rawMapLink = extractMapLinkFromText(rawText)
            const { followUps: rawSalesFollowUps, ...cleanSalesData } = parsedData
            if (cleanSalesData.summary && typeof cleanSalesData.summary === 'object') {
              cleanSalesData.summary.date = rawHasExplicitDate
                ? (normalizeDateStringHelper(cleanSalesData.summary.date) || cleanSalesData.summary.date || istToday)
                : istToday
            }
            // Delivery time normalization & piece conversion safety (48 pieces = 1 Box for Anjani 200ml)
            for (const sale of cleanSalesData.sales) {
              if (sale) {
                sale.date = rawHasExplicitDate
                  ? (normalizeDateStringHelper(sale.date || sale.deliveryDate) || sale.date || istToday)
                  : istToday
                sale.deliveryDate = rawHasExplicitDate
                  ? (normalizeDateStringHelper(sale.deliveryDate || sale.date) || sale.deliveryDate || sale.date || istToday)
                  : istToday
                const rawModelTime = sale.deliveryTime || sale.time || ''
                sale.deliveryTime = normalizeDeliveryTimeHelper(rawModelTime, istTimeNow)
                if (!sale.mapLink && rawMapLink && cleanSalesData.sales.length === 1) {
                  sale.mapLink = rawMapLink
                } else if (!sale.mapLink && sale.notes) {
                  const noteMapLink = extractMapLinkFromText(sale.notes)
                  if (noteMapLink) sale.mapLink = noteMapLink
                }

                // Extract 10-digit mobile if present in note/rawText but missed in sale.mobile
                if (!sale.mobile) {
                  const mMatch = rawText.match(/\b([6-9]\d{4}\s*\d{5})\b/) || rawText.match(/\b([6-9]\d{9})\b/)
                  if (mMatch) {
                    sale.mobile = mMatch[1].replace(/\D/g, '')
                  }
                }

                // If sale has mobile or address and was labeled 'Retail', fix clientName
                if ((sale.mobile || sale.address) && (!sale.clientName || sale.clientName.toLowerCase() === 'retail')) {
                  sale.clientName = sale.mobile ? `Customer (${sale.mobile})` : (sale.address ? `${sale.address} (Client)` : 'Customer')
                }
              }
              if (Array.isArray(sale.items)) {
                for (const it of sale.items) {
                  if (!it.sku || it.sku.toLowerCase() === 'box' || it.sku.toLowerCase() === 'case' || it.sku.toLowerCase() === 'peti') {
                    it.sku = defaultSkuLabel
                  }
                  const matchedSkuCfg = resolvedSkus.find(
                    (s) => String(s.label || s.name || '').toLowerCase() === String(it.sku || '').toLowerCase(),
                  )
                  if (!it.rate || Number(it.rate) <= 0 || it.isExplicitRate === false) {
                    it.rate = 0
                    it.isExplicitRate = false
                  }
                  const ppb = Number(matchedSkuCfg?.piecesPerBox) || defaultSkuPiecesPerBox || 48
                  const skuStr = String(it.sku || '').toLowerCase()
                  const unitStr = String(it.unit || '').toLowerCase()
                  if (skuStr.includes('200') || skuStr.includes('anjani') || !it.sku || Number(matchedSkuCfg?.piecesPerBox) > 0) {
                    if (
                      unitStr === 'piece' ||
                      unitStr === 'bottle' ||
                      (Number(it.qty) > 100 && !unitStr.includes('box') && !unitStr.includes('case'))
                    ) {
                      const rawPieces = Number(it.qty) || 1
                      it.originalPieces = rawPieces
                      it.qty = Math.ceil(rawPieces / ppb)
                      it.unit = matchedSkuCfg?.unit || 'Box'
                    }
                  }
                }
                const calcAmt = sale.items.reduce((sum, item) => sum + (Number(item.qty) || 0) * (Number(item.rate) || 0), 0)
                if (!sale.totalAmount || Number(sale.totalAmount) <= 0) {
                  sale.totalAmount = calcAmt
                }
              }
            }
            return {
              type: 'retail_sales',
              modelUsed: modelName,
              data: cleanSalesData,
              followUps: sanitizeFollowUps(rawSalesFollowUps),
            }
          }
        } catch (parseErr) {
          logger.warn('Failed to parse sales notes as JSON, falling back to chat:', parseErr.message)
        }
      }


      const ANJANI_FUNCTION_DECLARATIONS = [
        {
          name: 'edit_order',
          description:
            'Modifies a saved Firestore order, OR confirms/cancels an active unconfirmed order_draft/retail_sales draft (fieldToUpdate: "confirm"/"cancel", with targetDate or confirmAll: true). Supports quantity, rate, delivery date, delivery time, location, deliveryContactPerson, SKU, payment mode, notes, or status. CRITICAL: When editing fields on an unconfirmed draft card before confirmation, prefer update_draft and NEVER set status to "Confirmed" unless the user explicitly asks to confirm/place it now.',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientName: {
                type: 'STRING',
                description: 'Customer or caterer name whose order is being viewed or modified',
              },
              changes: {
                type: 'STRING',
                description:
                  'Specific modification requested, e.g. "change quantity to 50 boxes and time to 4 PM", "change location to PG Party Plot", "cancel order"',
              },
              fieldToUpdate: {
                type: 'STRING',
                description:
                  'Specific single attribute being updated, e.g. "quantity", "date", "time", "location", "mapLink", "deliveryContactPerson", "price", "sku", "paymentMode", "notes", "confirm", "deliver", "cancel", "delete".',
              },
              newValue: {
                type: 'STRING',
                description: 'The new value for the single attribute being updated',
              },
              deletePermanent: {
                type: 'BOOLEAN',
                description:
                  'Set true ONLY when user explicitly asks to permanently delete/remove an order record (triggers safety confirmation).',
              },
              targetDate: {
                type: 'STRING',
                description: 'Order date if known (YYYY-MM-DD)',
              },
              confirmAll: {
                type: 'BOOLEAN',
                description:
                  'Set true ONLY when user explicitly asks to confirm/place ALL or BOTH active unconfirmed order drafts in chat (or emit separate edit_order calls with distinct targetDate values).',
              },
              updates: {
                type: 'OBJECT',
                description:
                  'Dictionary of fields to update simultaneously for multi-field modifications (e.g. { qty: 50, time: "16:00", location: "PG Party Plot", mapLink: "https://..." })',
                properties: {
                  qty: { type: 'INTEGER', description: 'Updated quantity of boxes' },
                  rate: { type: 'NUMBER', description: 'Updated rate or price per box' },
                  deliveryDate: { type: 'STRING', description: 'Updated delivery date (YYYY-MM-DD)' },
                  deliveryTime: { type: 'STRING', description: 'Updated delivery time (e.g. 11 AM, 4 PM, 16:00)' },
                  location: { type: 'STRING', description: 'Updated delivery venue, party plot, or address' },
                  address: { type: 'STRING', description: 'Updated delivery address' },
                  mapLink: { type: 'STRING', description: 'Updated Google Maps URL' },
                  deliveryContactPerson: { type: 'STRING', description: 'Optional updated delivery contact / receiver name at venue' },
                  sku: { type: 'STRING', description: 'Updated product SKU (e.g. Anjani 200ml, Bailey 500ml)' },
                  paymentMode: { type: 'STRING', description: 'Updated payment mode: cash, credit, upi' },
                  notes: { type: 'STRING', description: 'Updated delivery notes or instructions' },
                  status: { type: 'STRING', description: 'Updated status: Confirmed, Delivered, cancelled' }
                }
              }
            },
            required: ['clientName'],
          },
        },
        {
          name: 'create_order',
          description: 'Books or creates a new water delivery order for a customer with specified items and quantity. NEVER call if quantity or items are missing.',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientName: { type: 'STRING', description: 'Customer or caterer name exactly as stated by user (or matched canonical client with matching given+surname; NEVER substitute another person just for a shared surname)' },
              qty: { type: 'INTEGER', description: 'Total quantity of boxes' },
              deliveryDate: { type: 'STRING', description: 'Delivery date (YYYY-MM-DD)' },
              date: { type: 'STRING', description: 'Order date (YYYY-MM-DD)' },
              deliveryTime: {
                type: 'STRING',
                description:
                  'Delivery clock time or range preserved literally from user text (e.g. "8 PM", "7:30 AM", "4:00 PM – 5:00 PM"; "20:00" -> "8 PM"; "4 PM" for evening/sanje without clock time; "9 AM" for morning/savare; "1 PM" for afternoon/bapore; current IST time for now/abhi; "11 AM" ONLY if no time is mentioned). Ignore WhatsApp forward header timestamps like [08/12, 11:57 am].',
              },
              time: { type: 'STRING', description: 'Optional alias for deliveryTime' },
              location: { type: 'STRING', description: 'Full delivery venue, hall, or address preserved completely' },
              address: { type: 'STRING', description: 'Delivery address or area name' },
              deliveryContactPerson: { type: 'STRING', description: 'Optional delivery contact person or receiver name at the venue' },
              mapLink: { type: 'STRING', description: 'Google Maps URL if provided (e.g. https://maps.app.goo.gl/... or https://maps.google.com/...)' },
              items: {
                type: 'ARRAY',
                description: 'Line items',
                items: {
                  type: 'OBJECT',
                  properties: {
                    sku: { type: 'STRING', description: 'Product SKU from Active SKU Catalog (default Anjani 200ml)' },
                    qty: { type: 'INTEGER', description: 'Quantity' },
                    rate: { type: 'NUMBER', description: 'Rate per box or bottle ONLY if user explicitly stated a price, else 0' },
                    isExplicitRate: { type: 'BOOLEAN', description: 'true ONLY if user explicitly wrote a price/rate, else false' }
                  }
                }
              }
            },
            required: ['clientName', 'qty']
          }
        },
        {
          name: 'query_orders',
          description: 'Queries, lists, counts, or summarizes delivery orders by date, date range (e.g. "past 60 days"), customer, or status (including delivered/completed box quantities).',
          parameters: {
            type: 'OBJECT',
            properties: {
              dateFilter: { type: 'STRING', enum: ['today', 'tomorrow', 'range', 'all', 'specific'], description: 'Date filter ("range" for past N days / date spans)' },
              targetDate: { type: 'STRING', description: 'Target single date (YYYY-MM-DD)' },
              startDate: { type: 'STRING', description: 'Range start date (YYYY-MM-DD) for multi-day queries like past 60 days' },
              endDate: { type: 'STRING', description: 'Range end date (YYYY-MM-DD, defaults to today)' },
              days: { type: 'INTEGER', description: 'Number of past days to include (e.g. 60 for "past 60 days", 30 for "last 30 days")' },
              clientName: { type: 'STRING', description: 'Filter by specific customer name' },
              status: { type: 'STRING', enum: ['open', 'completed', 'all'], description: 'Order status filter ("open" for Pending/Confirmed/remaining deliveries, "completed" for Delivered orders / boxes delivered, "all" for everything)' }
            }
          }
        },
        {
          name: 'mark_orders_delivered',
          description: 'Marks one or more customer delivery orders as delivered or completed for today or a specific date. If user asks to mark delivered "one by one" / "step by step" / "ek ek karke", set sequential: true.',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientNames: {
                type: 'ARRAY',
                description: 'List of customer or caterer names whose orders are marked as delivered (may be empty if sequential: true and marking from shown open orders)',
                items: { type: 'STRING' }
              },
              targetDate: {
                type: 'STRING',
                description: 'Target delivery date (YYYY-MM-DD). If user mentions "today" or "today\'s orders", pass today\'s date. Never mark future/tomorrow orders when user asks for today.'
              },
              sequential: {
                type: 'BOOLEAN',
                description: 'Set true ONLY when user explicitly asks to mark delivered one by one, one at a time, or step by step so only the first open order is marked and the next is prompted.'
              }
            }
          }
        },
        {
          name: 'send_client_message',
          description: 'Drafts or sends an explicit outbound WhatsApp/SMS message when the user asks to message, notify, or remind a customer, lead, or staff member. NEVER use when reporting or logging a customer payment already received (in any language, even if the customer promised to pay a remaining balance later — route to receive_payment instead). Always extract the 10-digit mobile number if visible.',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientName: { type: 'STRING', description: 'Primary recipient name (customer, lead, or staff member)' },
              phone: { type: 'STRING', description: 'Recipient 10-digit mobile number if known or visible in context' },
              message: { type: 'STRING', description: 'Polite drafted message in Gujarati or English' },
              channel: { type: 'STRING', enum: ['sms', 'whatsapp', 'auto'], description: 'Delivery channel' },
              recipients: {
                type: 'ARRAY',
                description: 'Optional list of recipients if user requested messaging multiple contacts (e.g. "first 2", "top 3")',
                items: {
                  type: 'OBJECT',
                  properties: {
                    name: { type: 'STRING', description: 'Recipient name' },
                    phone: { type: 'STRING', description: '10-digit mobile number' }
                  },
                  required: ['name']
                }
              }
            },
            required: ['clientName', 'message']
          }
        },
        {
          name: 'staff_reminder',
          description: 'Assigns an operational delivery task, route errand, empty jar collection, or SMS/WhatsApp reminder to an internal staff member or driver from the active staff directory. NEVER use for external customers.',
          parameters: {
            type: 'OBJECT',
            properties: {
              staffName: { type: 'STRING', description: 'Staff member name from Active Staff Directory' },
              message: { type: 'STRING', description: 'Task description, errand, or alert text' },
              phone: { type: 'STRING', description: 'Staff 10-digit mobile number if known or visible' },
              channel: { type: 'STRING', enum: ['sms', 'whatsapp', 'auto'], description: 'Delivery channel (defaults to "auto")' },
              dueDate: { type: 'STRING', description: 'Due date in YYYY-MM-DD or relative like today' }
            },
            required: ['staffName', 'message']
          }
        },
        {
          name: 'send_roster',
          description: 'Prepares and shares the delivery dispatch roster/plan (today or specified date) with order list, quantities, amounts, customer addresses, and Google Maps links to share with delivery staff/drivers via WhatsApp or SMS.',
          parameters: {
            type: 'OBJECT',
            properties: {
              targetDate: { type: 'STRING', description: 'Target date in YYYY-MM-DD format, or "today" / "tomorrow" (defaults to today)' },
              staffName: { type: 'STRING', description: 'Optional name of the delivery staff/driver from Active Staff Directory' },
              phone: { type: 'STRING', description: 'Staff mobile number if known or visible' },
              channel: { type: 'STRING', enum: ['whatsapp', 'sms', 'auto'], description: 'Share channel (defaults to "whatsapp")' }
            }
          }
        },
        {
          name: 'query_stock',
          description: 'Checks warehouse inventory balances or (when explicitly asked) recent stock inward/outward movement log entries.',
          parameters: {
            type: 'OBJECT',
            properties: {
              sku: { type: 'STRING', description: 'Specific SKU name or "all"' },
              movementType: { type: 'STRING', enum: ['all', 'inward', 'outward'], description: 'ONLY set ("inward", "outward", or "all") if user explicitly asks for movements, entries, or history; OMIT for normal stock checks like "Check stock"' },
              limit: { type: 'NUMBER', description: 'Number of recent entries to return ONLY when movements are explicitly requested; OMIT otherwise' },
              reconcile: { type: 'BOOLEAN', description: 'Set true when user asks to recalculate/reconcile/fix stock totals from ledger entries' },
              statementMonth: { type: 'STRING', description: 'Optional month YYYY-MM to export Monthly Stock Statement PDF' },
              exportPdf: { type: 'BOOLEAN', description: 'Set true when user asks to generate/download Monthly Stock Statement PDF' }
            }
          }
        },
        {
          name: 'query_accounts',
          description: 'Inquires about route cash custody with active staff, counter cash balance, or bank balance.',
          parameters: {
            type: 'OBJECT',
            properties: {
              staffName: { type: 'STRING', description: 'Staff member name from Active Staff Directory, or empty for counter/all balances' }
            }
          }
        },
        {
          name: 'query_dues',
          description: 'Inquires about customer outstanding dues, balances, pending ledgers, or which delivered bills/boxes make up an outstanding balance (e.g. "Hashmukhbhai outstanding?", "Related to outstanding?", "Outstanding bill boxes?").',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientName: { type: 'STRING', description: 'Customer name or empty for all (infer from recent context if omitted)' },
              includeOrdersBreakdown: { type: 'BOOLEAN', description: 'Set true when user asks which boxes, bills, or orders make up the customer outstanding balance (e.g. "Related to outstanding?", "Outstanding boxes?", "Unpaid bills breakdown")' }
            }
          }
        },
        {
          name: 'query_transactions',
          description: 'Queries or shares recent customer ledger transactions (payments received, delivered invoices, and reversals) for a specific customer or overall (e.g. "Share me last 5 transaction from Vedant Shah", "Show recent transactions for Maruti Caterers", "Last 10 payments"). ALWAYS use this instead of query_orders when the user asks for transactions, payment history, or ledger entries.',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientName: { type: 'STRING', description: 'Customer or shop name exactly as stated by user (never substitute a different business if ambiguous)' },
              limitCount: { type: 'INTEGER', description: 'Number of most recent transactions to return (defaults to 5 when user asks for last 5 / recent transactions, max 25)' },
              dateRange: { type: 'STRING', enum: ['today', 'current-month', 'last-month', 'past-6-months', 'financial-year', 'all'], description: 'Optional period filter (defaults to "all" when asking for last N transactions)' },
              startDate: { type: 'STRING', description: 'Optional start date (YYYY-MM-DD)' },
              endDate: { type: 'STRING', description: 'Optional end date (YYYY-MM-DD)' },
              txType: { type: 'STRING', enum: ['all', 'payment', 'invoice', 'reversal'], description: 'Transaction type filter ("all", "payment", "invoice", or "reversal")' },
              channel: { type: 'STRING', enum: ['view', 'whatsapp', 'copy'], description: 'Share channel preference (defaults to "view")' }
            }
          }
        },
        {
          name: 'query_tasks',
          description: 'Views active driver delivery tasks and follow-up errands for staff.',
          parameters: {
            type: 'OBJECT',
            properties: {
              staffName: { type: 'STRING', description: 'Staff member name from Active Staff Directory, or "all"' }
            }
          }
        },
        {
          name: 'location_update',
          description: 'Updates delivery GPS location or map link for an order.',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientName: { type: 'STRING', description: 'Customer name' },
              mapLink: { type: 'STRING', description: 'Google Maps link or location address' },
              targetDate: { type: 'STRING', description: 'Target date (YYYY-MM-DD)' }
            },
            required: ['clientName', 'mapLink']
          }
        },
        {
          name: 'create_client',
          description: 'Registers or adds a new customer, client, party, or shop with contact details, address, location, regular/defaulter status, and default rate.',
          parameters: {
            type: 'OBJECT',
            properties: {
              name: { type: 'STRING', description: 'Customer or shop name in English Title Case' },
              displayName: { type: 'STRING', description: 'Display name or business alias (Zoho-style, optional)' },
              contactPerson: { type: 'STRING', description: 'Contact person name in English' },
              mobile: { type: 'STRING', description: '10-digit mobile number (digits 0-9 only)' },
              alternateMobile: { type: 'STRING', description: 'Alternate mobile number' },
              address: { type: 'STRING', description: 'Shop address, delivery location, or landmark in English' },
              location: { type: 'STRING', description: 'Area or neighborhood in English' },
              mapLink: { type: 'STRING', description: 'Google Maps URL if provided (e.g. https://maps.app.goo.gl/...)' },
              rate: { type: 'NUMBER', description: 'Default rate per box (e.g. 130 or 65)' },
              notes: { type: 'STRING', description: 'Additional notes or payment terms' },
              isRegular: { type: 'BOOLEAN', description: 'True if regular/daily customer' },
              isDefaulter: { type: 'BOOLEAN', description: 'True if flagged as payment defaulter' }
            },
            required: ['name']
          }
        },
        {
          name: 'create_client_and_order',
          description:
            'Simultaneously registers a new customer AND books or drafts their water delivery order in a unified compound action. MUST be used whenever an incoming inquiry, message, or website order form contains BOTH customer details (name, phone, address) and water delivery order details (quantity, items/SKU, delivery date, delivery time slot, location). Never split these into separate calls or drop the order. This action strictly registers the client and books the delivery order; it NEVER records payments.',
          parameters: {
            type: 'OBJECT',
            properties: {
              client: {
                type: 'OBJECT',
                description: 'Customer or party details',
                properties: {
                  name: { type: 'STRING', description: 'Customer or shop name in English Title Case' },
                  contactPerson: { type: 'STRING', description: 'Contact person name in English' },
                  mobile: { type: 'STRING', description: '10-digit mobile phone number' },
                  alternateMobile: { type: 'STRING', description: 'Alternate contact number' },
                  address: { type: 'STRING', description: 'Delivery address, shop address, or landmark' },
                  location: { type: 'STRING', description: 'Area or neighborhood in Vadodara' },
                  mapLink: { type: 'STRING', description: 'Google Maps URL if provided (e.g. https://maps.app.goo.gl/...)' },
                  rate: { type: 'NUMBER', description: 'Agreed rate per box (default 130)' },
                  notes: { type: 'STRING', description: 'Customer notes or preferences' }
                },
                required: ['name']
              },
              order: {
                type: 'OBJECT',
                description: 'Delivery order details',
                properties: {
                  sku: { type: 'STRING', description: 'Product SKU (default: Anjani 200ml)' },
                  qty: { type: 'INTEGER', description: 'Total quantity of boxes or cases' },
                  rate: { type: 'NUMBER', description: 'Agreed rate per box if explicitly stated, else 0' },
                  deliveryDate: { type: 'STRING', description: 'Delivery date (YYYY-MM-DD)' },
                  deliveryTime: { type: 'STRING', description: 'Delivery time slot, e.g. 4:00 PM – 5:00 PM, 11 AM' },
                  location: { type: 'STRING', description: 'Delivery venue, landmark, or party plot' },
                  address: { type: 'STRING', description: 'Delivery address' },
                  deliveryContactPerson: { type: 'STRING', description: 'Optional delivery contact / receiver name at venue' },
                  mapLink: { type: 'STRING', description: 'Google Maps link if provided' },
                  notes: { type: 'STRING', description: 'Special delivery instructions' }
                },
                required: ['qty']
              }
            },
            required: ['client', 'order']
          }
        },
        {
          name: 'receive_payment',
          description: 'Records an INCOMING customer payment received FROM a client in cash, UPI, GPay, PhonePe, Paytm, or Cheque in any language (English, Hindi, Gujarati, or romanized Gujlish), storing any remaining-balance promise in notes. Interpret abbreviated numbers contextually from open dues/order scale when unambiguous. Set accountId/receivedBy dynamically from Active Custody & Cash Accounts when cash is collected or held by staff. NEVER use for outgoing payouts (use record_expense instead).',
          parameters: {
            type: 'OBJECT',
            properties: {
              payerName: { type: 'STRING', description: 'Customer or shop name who paid US. NEVER Annapurna Foods or Jignesh Pandya, and never a vendor/fuel pump we paid' },
              amount: { type: 'NUMBER', description: 'Payment amount received in INR' },
              paymentMode: { type: 'STRING', enum: ['cash', 'online', 'cheque'], description: 'Payment mode' },
              accountId: { type: 'STRING', description: 'Destination custody/cash/bank account ID from Active Custody & Cash Accounts ("bank" for UPI/online, staff ID when cash is collected/held by staff e.g. "payment is with <staff>", "received by <staff>", else "counter")' },
              receivedBy: { type: 'STRING', description: 'Optional staff member name/ID holding the collected cash' },
              onlineProvider: { type: 'STRING', enum: ['GPay', 'PhonePe', 'Paytm', 'UPI', 'Bank'], description: 'Online app or provider' },
              utr: { type: 'STRING', description: 'UTR reference number or Cheque number' },
              date: { type: 'STRING', description: 'Payment date (YYYY-MM-DD)' },
              notes: { type: 'STRING', description: 'Payment notes or balance promise details' }
            },
            required: ['amount']
          }
        },
        {
          name: 'update_price',
          description: 'Updates agreed product rate/price (e.g. bhav, rate) for a specific customer or party.',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientName: { type: 'STRING', description: 'Customer or shop name whose price is being updated' },
              rate: { type: 'NUMBER', description: 'New unit rate in INR (e.g. 135, 140)' },
              sku: { type: 'STRING', description: 'Product SKU if specified, defaults to Anjani 200ml' }
            },
            required: ['rate']
          }
        },
        {
          name: 'query_clients',
          description:
            'Queries, searches, views, or lists customer clients by name, area/location, phone number, status, regular customer flag, or defaulter flag (e.g. "View Clients", "Show customers", "Search client Afzal", "Show regular clients", "List defaulters", "List clients in Manjalpur").',
          parameters: {
            type: 'OBJECT',
            properties: {
              searchTerm: {
                type: 'STRING',
                description: 'Customer name, contact person, phone number, or area to search for (or empty to view/list all clients)',
              },
              status: {
                type: 'STRING',
                enum: ['active', 'inactive', 'all'],
                description: 'Client status filter (defaults to active)',
              },
              isRegular: {
                type: 'BOOLEAN',
                description: 'Set true to filter only regular customers',
              },
              isDefaulter: {
                type: 'BOOLEAN',
                description: 'Set true to filter only defaulter customers',
              },
            },
          },
        },
        {
          name: 'edit_client',
          description:
            'Updates an existing customer profile: name, displayName/alias, phone number, address, location, mapLink, contact person, default rate, notes, regular/defaulter flags, or active/inactive status. Supports single or multiple fields simultaneously.',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientName: { type: 'STRING', description: 'Existing customer or shop name to look up' },
              fieldToUpdate: {
                type: 'STRING',
                description:
                  'The attribute to update (e.g. name, displayName, rate, mobile, address, location, mapLink, contactPerson, notes, isRegular, isDefaulter, active, inactive)',
              },
              newValue: { type: 'STRING', description: 'The new value for the field' },
              active: {
                type: 'BOOLEAN',
                description:
                  'CRITICAL: Only set if user explicitly asks to mark client active (true) or inactive (false). Omit when updating other fields like notes, alias, mobile, rate, address, isRegular, or isDefaulter!',
              },
              updates: {
                type: 'OBJECT',
                description:
                  'Dictionary of client fields to update simultaneously (e.g. { mobile: "9825012345", rate: 125, address: "Karelibaug", isRegular: true })',
                properties: {
                  name: { type: 'STRING', description: 'Updated legal/company name' },
                  displayName: { type: 'STRING', description: 'Updated display name or business alias' },
                  mobile: { type: 'STRING', description: 'New phone number' },
                  rate: { type: 'NUMBER', description: 'New default agreed rate' },
                  address: { type: 'STRING', description: 'New address or venue' },
                  location: { type: 'STRING', description: 'New location' },
                  mapLink: { type: 'STRING', description: 'Google Maps URL' },
                  contactPerson: { type: 'STRING', description: 'Contact person name' },
                  notes: { type: 'STRING', description: 'Client notes' },
                  isRegular: { type: 'BOOLEAN', description: 'Regular customer flag (true/false)' },
                  isDefaulter: { type: 'BOOLEAN', description: 'Defaulter flag (true/false)' },
                  active: { type: 'BOOLEAN', description: 'Active or inactive status (ONLY set if user explicitly requests status change)' },
                },
              },
            },
            required: ['clientName'],
          },
        },
        {
          name: 'edit_payment',
          description:
            'Modifies an existing customer payment or active payment draft (amount, payment mode, custody/received-by account, or date). Use even if only custody account, collector, or payment mode changed without changing amount.',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientName: {
                type: 'STRING',
                description: 'Customer or shop name (infer from recent context if omitted in follow-up)',
              },
              amount: { type: 'NUMBER', description: 'New or existing payment amount' },
              newAmount: { type: 'NUMBER', description: 'Corrected payment amount (if amount changed)' },
              oldAmount: { type: 'NUMBER', description: 'Existing payment amount to match the record' },
              paymentMode: { type: 'STRING', enum: ['cash', 'online', 'cheque'], description: 'Payment mode' },
              accountId: { type: 'STRING', description: 'Corrected custody/cash/bank account ID from Active Custody & Cash Accounts ("counter", "bank", or staff ID)' },
              receivedBy: { type: 'STRING', description: 'Updated staff collector name/ID if user asks to change received by / cash with <staff>' },
              paymentId: { type: 'STRING', description: 'Payment transaction ID if known' },
              changes: {
                type: 'STRING',
                description: 'Human-readable description of modification, e.g. "Changed collector to <staff>" or "Edit to 2000"',
              },
            },
          },
        },
        {
          name: 'cancel_payment',
          description:
            'Cancels or deletes a recorded customer payment transaction and reverses the ledger.',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientName: {
                type: 'STRING',
                description: 'Customer or shop name whose payment is to be cancelled (infer from context if omitted)',
              },
              amount: { type: 'NUMBER', description: 'Payment amount to cancel' },
              paymentId: { type: 'STRING', description: 'Payment transaction ID if known' },
              reason: { type: 'STRING', description: 'Reason for cancellation' },
            },
          },
        },
        {
          name: 'record_expense',
          description:
            'Records an OUTGOING operating expense or supplier/vendor/inward bill payment made BY the business/owner (e.g. "Record bill payment of 125000 towards Dievera beverages", "Paid 7200 to Ankush Namdev", "Shree Sai Petroleum 2000", "Record Expense of 500 Rs for Loader", "Petrol kharch 300", "Diesel 1200 paid from bank"). NEVER create an order or receive_payment when the user is paying money towards a supplier, vendor, or expense, and NEVER use record_expense for staff salary advances (e.g. "6000 <staff> advance", "salary advance") — ALWAYS use record_staff_advance instead!',
          parameters: {
            type: 'OBJECT',
            properties: {
              amount: {
                type: 'NUMBER',
                description: 'Expense amount in INR (e.g. 500)',
              },
              category: {
                type: 'STRING',
                description: 'Expense category (e.g. "Raw Material", "Packaging", "Fuel / Transport", "Maintenance", "Food & Refreshments", "Loading / Labor", "Electricity", "Rent", "Salary", "Miscellaneous")',
              },
              note: {
                type: 'STRING',
                description: 'Details, vendor/supplier name, or reason for payment/expense (e.g. "Bill payment towards Dievera Beverages", "Loader", "Tempo diesel", "Chai pani")',
              },
              accountId: {
                type: 'STRING',
                description: 'Custody/cash/bank account or staff ID from Active Custody & Cash Accounts (defaults to "counter" for cash, "bank" for online/UPI, or staff member ID)',
              },
              paymentMode: {
                type: 'STRING',
                enum: ['cash', 'online', 'cheque'],
                description: 'Payment mode (cash, online, cheque)',
              },
              date: {
                type: 'STRING',
                description: 'Date of expense in YYYY-MM-DD format (defaults to today)',
              },
              isRecurring: { type: 'BOOLEAN', description: 'Set true to create a recurring expense template (e.g. monthly rent/electricity)' },
              frequency: { type: 'STRING', enum: ['daily', 'weekly', 'monthly', 'yearly'], description: 'Recurring frequency (defaults to "monthly")' },
              nextOccurrenceDate: { type: 'STRING', description: 'Next due date YYYY-MM-DD for recurring expense' },
              startKm: { type: 'NUMBER', description: 'Opening odometer KM for Fuel/Transport expense' },
              endKm: { type: 'NUMBER', description: 'Closing odometer KM for Fuel/Transport expense' },
            },
            required: ['amount'],
          },
        },
        {
          name: 'edit_expense',
          description:
            'Modifies an existing recorded business expense or recurring expense template in Firestore or updates an active unconfirmed expense draft in chat (amount, category, account, note, or date).',
          parameters: {
            type: 'OBJECT',
            properties: {
              amount: { type: 'NUMBER', description: 'New or corrected expense amount' },
              newAmount: { type: 'NUMBER', description: 'Corrected expense amount' },
              oldAmount: { type: 'NUMBER', description: 'Existing expense amount' },
              category: {
                type: 'STRING',
                description: 'Corrected expense category (e.g. "Fuel / Transport", "Maintenance", "Food & Refreshments", "Miscellaneous", "Loading / Labor")',
              },
              accountId: {
                type: 'STRING',
                description: 'Corrected custody/cash/bank or staff account ID from Active Custody & Cash Accounts',
              },
              note: { type: 'STRING', description: 'Corrected note or reason for expense' },
              date: { type: 'STRING', description: 'Corrected date in YYYY-MM-DD format' },
              expenseId: { type: 'STRING', description: 'Expense document ID if known' },
              isRecurring: { type: 'BOOLEAN', description: 'Set true if editing a recurring expense template' },
              changes: {
                type: 'STRING',
                description: 'Human-readable description of modification, e.g. "Edit to 600"',
              },
            },
          },
        },
        {
          name: 'cancel_expense',
          description:
            'Cancels or deletes a recorded expense or recurring expense template from Firestore and credits the account balance back, or cancels an active unconfirmed expense draft in chat.',
          parameters: {
            type: 'OBJECT',
            properties: {
              amount: { type: 'NUMBER', description: 'Expense amount to cancel' },
              category: { type: 'STRING', description: 'Category of expense to cancel (e.g. "Fuel / Transport")' },
              accountId: { type: 'STRING', description: 'Account from which expense was paid (defaults to "counter")' },
              expenseId: { type: 'STRING', description: 'Expense document ID if known' },
              isRecurring: { type: 'BOOLEAN', description: 'Set true to delete/stop a recurring expense template' },
              reason: { type: 'STRING', description: 'Reason for cancellation' },
            },
          },
        },
        {
          name: 'query_expenses',
          description:
            'Queries and calculates business expense totals, breakdowns by category and account/staff, and lists individual expense records for a time period. Used for queries like "Show today\'s expenses", "How much paid to staff this month for fuel expense", "What did we spend on petrol this month?", "Total expenses this week".',
          parameters: {
            type: 'OBJECT',
            properties: {
              dateFilter: {
                type: 'STRING',
                enum: ['today', 'yesterday', 'this_week', 'this_month', 'last_month', 'all', 'custom'],
                description: 'Time window to query expenses for (use "this_month" for "this month", "last_month" for "last month", "this_week" for "this week", defaults to "today")',
              },
              targetDate: { type: 'STRING', description: 'Specific target date in YYYY-MM-DD (only when querying a specific single day)' },
              startDate: { type: 'STRING', description: 'Custom range start date YYYY-MM-DD' },
              endDate: { type: 'STRING', description: 'Custom range end date YYYY-MM-DD (defaults to today)' },
              category: { type: 'STRING', description: 'Specific category to filter by (e.g. "Fuel / Transport")' },
              accountId: { type: 'STRING', description: 'Specific custody/cash/bank or staff account ID from Active Custody & Cash Accounts' },
              viewCategories: { type: 'BOOLEAN', description: 'Set true when user asks to list configured expense categories' },
            },
          },
        },
        {
          name: 'record_transfer',
          description:
            'Records a cash handover/transfer between custody/cash/bank accounts or adjusts an account balance directly (e.g. "<staff> handed over 5000 cash to counter", "Deposit 5000 into bank", "Adjust Counter Cash balance to 15000").',
          parameters: {
            type: 'OBJECT',
            properties: {
              action: { type: 'STRING', enum: ['transfer', 'adjust_balance'], description: 'Defaults to "transfer"; use "adjust_balance" only when user explicitly sets a direct account balance' },
              accountId: { type: 'STRING', description: 'Target account ID when action="adjust_balance"' },
              targetBalance: { type: 'NUMBER', description: 'New closing balance in INR when action="adjust_balance"' },
              fromAccountId: {
                type: 'STRING',
                description: 'Source account or staff custody ID from Active Custody & Cash Accounts',
              },
              toAccountId: {
                type: 'STRING',
                description: 'Destination account ID from Active Custody & Cash Accounts (defaults to "counter" for staff handover, or "bank" for bank deposits)',
              },
              amount: { type: 'NUMBER', description: 'Transfer amount in INR (e.g. 5000)' },
              notes: { type: 'STRING', description: 'Narration or note (e.g. "Route cash handover", "Bank deposit")' },
              date: { type: 'STRING', description: 'Date in YYYY-MM-DD format (defaults to today)' },
            },
            required: ['amount'],
          },
        },
        {
          name: 'add_stock',
          description:
            'Records inward stock received at warehouse from factory/plant or adds new stock inventory.',
          parameters: {
            type: 'OBJECT',
            properties: {
              sku: { type: 'STRING', description: 'Canonical product SKU from Active SKU Catalog' },
              qty: { type: 'NUMBER', description: 'Quantity of boxes inwarded (e.g. 200)' },
              narration: { type: 'STRING', description: 'Inward note or supplier name (e.g. "Factory Delivery", "Plant Inward")' },
            },
            required: ['qty'],
          },
        },
        {
          name: 'query_leads',
          description:
            'Queries and lists prospective B2B client leads (hotels, restaurants, caterers, snack outlets) discovered by AI radar. Used for queries like "Show leads", "Show prospective clients", "List leads in Manjalpur", "B2B leads".',
          parameters: {
            type: 'OBJECT',
            properties: {
              area: { type: 'STRING', description: 'Optional area or corridor filter (e.g. "Manjalpur", "Alkapuri", "Harni")' },
              business_type: { type: 'STRING', description: 'Optional business category filter' },
            },
          },
        },
        {
          name: 'discover_leads',
          description:
            'Triggers the AI lead discovery radar to find new prospective B2B customers in Vadodara, prioritizing Caterers and Banquet Halls / Party Plots during marriage season as well as HoReCa / snack outlets. Used for commands like "Discover new leads", "Find Caterers and Banquet Halls in Vadodara", "Run lead discovery".',
          parameters: {
            type: 'OBJECT',
            properties: {
              corridor: { type: 'STRING', description: 'Specific corridor or city area to scan (defaults to "Vadodara", or e.g. "Alkapuri", "Gotri", "Manjalpur")' },
              categories: {
                type: 'ARRAY',
                items: { type: 'STRING' },
                description: 'Business segments to target (e.g. ["Caterers & Wedding Event Planners", "Banquet Halls & Party Plots"])',
              },
            },
          },
        },
        {
          name: 'record_stock_damage',
          description:
            'Records damaged, broken, or leaked stock written off from warehouse inventory.',
          parameters: {
            type: 'OBJECT',
            properties: {
              sku: { type: 'STRING', description: 'Canonical product SKU from Active SKU Catalog' },
              qty: { type: 'NUMBER', description: 'Quantity of boxes or cases damaged / written off' },
              reason: { type: 'STRING', description: 'Reason for damage (e.g. "Transit breakage", "Leaking caps", "Warehouse damage")' },
            },
            required: ['qty'],
          },
        },
        {
          name: 'cancel_transfer',
          description:
            'Reverses or cancels an erroneous cash handover or account transfer between staff and counter/bank.',
          parameters: {
            type: 'OBJECT',
            properties: {
              amount: { type: 'NUMBER', description: 'Transfer amount in INR to cancel/reverse' },
              fromAccountId: { type: 'STRING', description: 'Original source account ID from Active Custody & Cash Accounts' },
              toAccountId: { type: 'STRING', description: 'Original destination account ID from Active Custody & Cash Accounts' },
              reason: { type: 'STRING', description: 'Reason for cancellation' },
            },
            required: ['amount'],
          },
        },
        {
          name: 'convert_lead',
          description:
            'Converts a prospective B2B lead into an active customer client (e.g. "Convert lead Shreeji Dining to customer with rate 130", "Convert Maruti Caterers from leads to client", "Onboard lead into client").',
          parameters: {
            type: 'OBJECT',
            properties: {
              leadName: { type: 'STRING', description: 'Name of the prospective lead to convert' },
              rate: { type: 'NUMBER', description: 'Agreed box delivery rate in INR (defaults to 130)' },
              mobile: { type: 'STRING', description: 'Contact phone number' },
              address: { type: 'STRING', description: 'Shop or venue address' },
              notes: { type: 'STRING', description: 'Notes or remarks' },
            },
            required: ['leadName'],
          },
        },
        {
          name: 'create_lead',
          description:
            'Adds a new prospective business lead into the Leads database without converting to client (e.g. "Add new lead Ramesh Caterers Gotri 9825012345", "New lead Krishna Provision Alkapuri", "Save lead").',
          parameters: {
            type: 'OBJECT',
            properties: {
              name: { type: 'STRING', description: 'Name of lead or shop or contact person' },
              phone: { type: 'STRING', description: '10-digit mobile number' },
              area: { type: 'STRING', description: 'Area or corridor (e.g. Gotri, Sama, Alkapuri, Manjalpur)' },
              businessType: { type: 'STRING', enum: ['Caterer', 'Banquet Hall', 'Party Plot', 'Hotel', 'Provision', 'Other'], description: 'Business category (defaults to Caterer)' },
              notes: { type: 'STRING', description: 'Notes or requirement details' },
            },
            required: ['name'],
          },
        },
        {
          name: 'add_celebration',
          description:
            'Saves or records a customer or personal contact anniversary, birthday, or celebration date into the Celebrations database (e.g. "Add Harshit N Pandya anniversary today", "Harshit N Pandya, Happy Anniversary Today", "Record birthday for Kamleshbhai 15 August", "Add to celebration", "Save celebration for Ramesh").',
          parameters: {
            type: 'OBJECT',
            properties: {
              name: { type: 'STRING', description: 'Full name of the contact or customer' },
              phone: { type: 'STRING', description: 'Contact 10-digit mobile number if stated or known' },
              relation: { type: 'STRING', enum: ['Client', 'Friend', 'Family', 'Vendor', 'Staff', 'Other'], description: 'Relation to business (defaults to Client)' },
              celebrationType: { type: 'STRING', enum: ['anniversary', 'birthday', 'both'], description: 'Type of celebration being added' },
              date: { type: 'STRING', description: 'Date in natural form or MM-DD or YYYY-MM-DD (e.g. "today", "tomorrow", "11-23", "2026-11-23")' },
              birthday: { type: 'STRING', description: 'Birthday in MM-DD format if adding birthday' },
              anniversary: { type: 'STRING', description: 'Anniversary in MM-DD format if adding anniversary' },
            },
            required: ['name'],
          },
        },
        {
          name: 'update_celebration',
          description:
            'Updates or removes an existing celebration date or contact details in Celebrations database (e.g. "Change Harshit anniversary to 25th Nov", "Update birthday for Jay Ambe", "Delete XYZ from celebrations").',
          parameters: {
            type: 'OBJECT',
            properties: {
              action: { type: 'STRING', enum: ['update', 'delete'], description: 'Defaults to "update"; set "delete" only when explicitly removing a contact' },
              contactName: { type: 'STRING', description: 'Name of the contact to update or delete' },
              fieldToUpdate: { type: 'STRING', enum: ['anniversary', 'birthday', 'phone', 'relation'], description: 'Field being modified' },
              newValue: { type: 'STRING', description: 'New value or date (MM-DD or phone number)' },
            },
            required: ['contactName'],
          },
        },
        {
          name: 'query_celebrations',
          description:
            'Inquires customer or contact birthdays and anniversaries for today, upcoming this week, or this month, or checks if a contact is already saved in celebrations (e.g. "Whose birthday is it today?", "Upcoming birthdays", "Any anniversaries this month?", "Is XYZ added to celebration?").',
          parameters: {
            type: 'OBJECT',
            properties: {
              period: { type: 'STRING', enum: ['today', 'upcoming', 'month'], description: 'Time window to check (defaults to "today")' },
              contactName: { type: 'STRING', description: 'Optional contact/customer name when checking if a specific person is saved in celebrations' },
            },
          },
        },
        {
          name: 'send_celebration_wish',
          description:
            'Prepares and sends a personalized festive, birthday, or anniversary greeting on WhatsApp (e.g. "Send birthday wish to Jay Ambe", "Wish Kamleshbhai happy anniversary", "Send Diwali greeting to Maruti Caterers").',
          parameters: {
            type: 'OBJECT',
            properties: {
              contactName: { type: 'STRING', description: 'Name of the customer or contact person' },
              type: { type: 'STRING', enum: ['birthday', 'anniversary', 'festival'], description: 'Type of celebration wish' },
              customMessage: { type: 'STRING', description: 'Optional custom greeting message' },
            },
            required: ['contactName'],
          },
        },
        {
          name: 'generate_invoice',
          description:
            'Generates or triggers a customer delivery invoice PDF to view, download, or share on WhatsApp or SMS (e.g. "Create invoice for Maruti Caterers", "Send invoice pdf to Bhaveshbhai", "Bill WhatsApp karo", "Generate invoice for today delivery").',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientName: { type: 'STRING', description: 'Customer or shop name' },
              phone: { type: 'STRING', description: 'Customer 10-digit mobile number if known or visible' },
              channel: { type: 'STRING', enum: ['whatsapp', 'pdf', 'sms', 'view'], description: 'Share channel (defaults to "whatsapp")' },
            },
            required: ['clientName'],
          },
        },
        {
          name: 'generate_statement',
          description:
            'Generates a customer ledger statement PDF, staff advance/salary statement PDF, monthly staff salary slip PDF, or accounts passbook PDF (e.g. "Statement for Maruti Caterers", "Staff statement for driver", "Salary slip for driver for November", "Counter cash passbook PDF").',
          parameters: {
            type: 'OBJECT',
            properties: {
              clientName: { type: 'STRING', description: 'Customer name, staff member name, or account name (Counter, Bank, or staff custody)' },
              targetType: { type: 'STRING', enum: ['client', 'staff', 'salary_slip', 'account'], description: 'Defaults to "client"; use "staff" for advance statement, "salary_slip" for single-month pay slip PDF, or "account" for accounts passbook PDF' },
              month: { type: 'STRING', description: 'Optional month YYYY-MM for "salary_slip" (defaults to latest settled month)' },
              phone: { type: 'STRING', description: '10-digit mobile number if known or visible' },
              dateRange: { type: 'STRING', enum: ['current-month', 'last-month', 'financial-year', 'all'], description: 'Statement period (defaults to "current-month")' },
              channel: { type: 'STRING', enum: ['whatsapp', 'pdf', 'view'], description: 'Share channel (defaults to "whatsapp")' },
            },
            required: ['clientName'],
          },
        },
        {
          name: 'navigate_ui',
          description:
            'Opens any UI screen, dashboard tab, or modal dialog in the app (e.g. "Open Settings", "Go to Intelligence Hub", "Open Stock tab", "Open Stock Statement modal", "Open New Order form", "Open Customer Ledger modal", "Open Accounts Ledger PDF modal").',
          parameters: {
            type: 'OBJECT',
            properties: {
              target: {
                type: 'STRING',
                enum: [
                  'orders',
                  'clients',
                  'payments',
                  'stock',
                  'tasks',
                  'accounts',
                  'staff',
                  'intelligence',
                  'celebrations',
                  'expenses',
                  'leads',
                  'settings',
                  'new_order_modal',
                  'new_client_modal',
                  'new_payment_modal',
                  'new_expense_modal',
                  'customer_ledger_modal',
                  'accounts_ledger_modal',
                  'stock_report_modal',
                ],
                description: 'Destination UI tab or modal dialog',
              },
              clientName: { type: 'STRING', description: 'Optional customer name to preselect (e.g. for customer_ledger_modal or new_order_modal)' },
              accountId: { type: 'STRING', description: 'Optional account ID (counter, bank, or staff ID) for accounts_ledger_modal' },
              settingsSubTab: { type: 'STRING', description: 'Optional settings sub-tab (e.g. ai, qr, schedulers, leads)' },
            },
            required: ['target'],
          },
        },
        {
          name: 'query_staff_balance',
          description:
            'Inquires staff route cash custody, pending salary advances, and outstanding dues for drivers/staff members.',
          parameters: {
            type: 'OBJECT',
            properties: {
              staffName: { type: 'STRING', description: 'Driver or staff name from Active Staff Directory, or "all"' },
            },
          },
        },
        {
          name: 'record_staff_advance',
          description:
            'Records a staff salary advance / loan paid to an employee or driver from Active Staff Directory (updates staff_transactions and employee advanceBalance). ALWAYS use this for queries like "<amount> <staff> advance", "Give 5000 salary advance to <staff>", OR follow-ups like "Record in salary advance as well" / "Move to salary advance" after a Salary expense was recorded.',
          parameters: {
            type: 'OBJECT',
            properties: {
              staffName: {
                type: 'STRING',
                description: 'Employee/driver name or ID from Active Staff Directory (infer from recent conversation history if omitted on follow-ups)',
              },
              amount: {
                type: 'NUMBER',
                description: 'Advance amount in INR (infer from recent conversation history if omitted on follow-ups like "Record in salary advance as well")',
              },
              sourceAccountId: {
                type: 'STRING',
                description: 'Source custody/cash/bank account ID from Active Custody & Cash Accounts (defaults to "counter" for cash or "bank" for online/UPI)',
              },
              note: {
                type: 'STRING',
                description: 'Optional narration or reason for the salary advance',
              },
              date: {
                type: 'STRING',
                description: 'Advance date in YYYY-MM-DD format (defaults to today)',
              },
              linkedExpenseId: {
                type: 'STRING',
                description: 'Recent expense ID from conversation history if linking/converting an already-recorded Salary expense to prevent double account debit',
              },
              reclassifyExpense: {
                type: 'BOOLEAN',
                description: 'Set true ONLY if user wants to move/convert a mistaken expense cleanly into salary advance (removing the duplicate expense); leave false/omitted when user says "as well" or on fresh advances',
              },
            },
          },
        },
        {
          name: 'edit_staff_advance',
          description:
            'Edits/updates a previously recorded staff salary advance (amount, payment account, date, or note), atomically adjusting employee advanceBalance and payout account balances.',
          parameters: {
            type: 'OBJECT',
            properties: {
              staffName: { type: 'STRING', description: 'Staff name or ID from Active Staff Directory' },
              transactionId: { type: 'STRING', description: 'Optional staff_transactions document ID if known' },
              oldAmount: { type: 'NUMBER', description: 'Existing advance amount in INR to match if multiple advances exist' },
              amount: { type: 'NUMBER', description: 'New corrected advance amount in INR' },
              sourceAccountId: { type: 'STRING', description: 'New source custody/cash/bank account ID ("counter", "bank", or staff custody ID)' },
              date: { type: 'STRING', description: 'New advance date in YYYY-MM-DD format' },
              note: { type: 'STRING', description: 'Updated narration or note' },
            },
            required: ['staffName'],
          },
        },
        {
          name: 'cancel_staff_advance',
          description:
            'Voids or deletes a previously recorded staff salary advance, decrementing employee advanceBalance and refunding the source cash/bank/custody account.',
          parameters: {
            type: 'OBJECT',
            properties: {
              staffName: { type: 'STRING', description: 'Staff name or ID from Active Staff Directory' },
              amount: { type: 'NUMBER', description: 'Advance amount in INR to void/delete if known' },
              transactionId: { type: 'STRING', description: 'Optional staff_transactions document ID if known' },
              reason: { type: 'STRING', description: 'Reason for cancelling/voiding the advance' },
            },
          },
        },
        {
          name: 'settle_staff_salary',
          description:
            'Calculates or settles monthly staff salary, edits an existing salary settlement, deletes/undoes a settlement, or restores excess carried-forward advance.',
          parameters: {
            type: 'OBJECT',
            properties: {
              action: {
                type: 'STRING',
                enum: ['settle', 'edit_settlement', 'delete_settlement', 'restore_excess_advance'],
                description: 'Defaults to "settle"; use "edit_settlement" to modify a settlement record, "delete_settlement" to undo/delete, or "restore_excess_advance" to restore carried advance',
              },
              staffName: { type: 'STRING', description: 'Staff member name or ID from Active Staff Directory' },
              month: { type: 'STRING', description: 'Salary month in YYYY-MM format (defaults to current month)' },
              settlementId: { type: 'STRING', description: 'Optional settlement document ID for edit_settlement or delete_settlement' },
              restoreAmount: { type: 'NUMBER', description: 'Excess advance amount in INR to restore when action="restore_excess_advance"' },
              baseSalary: { type: 'NUMBER', description: 'Monthly base salary if overriding or editing' },
              incentives: { type: 'NUMBER', description: 'Bonus or incentives amount' },
              overtime: { type: 'NUMBER', description: 'Overtime pay amount' },
              advancesDeducted: { type: 'NUMBER', description: 'Override advances deducted amount when editing a settlement' },
              otherDeductions: { type: 'NUMBER', description: 'Other deductions besides active advances' },
              sourceAccountId: { type: 'STRING', description: 'Payout account ID from Active Custody & Cash Accounts (defaults to "counter")' },
              note: { type: 'STRING', description: 'Optional settlement note' },
              confirmSettlement: {
                type: 'BOOLEAN',
                description: 'Set true when user explicitly instructs to pay/settle now; false when user only asks to calculate/preview net salary payable',
              },
            },
            required: ['staffName'],
          },
        },
        {
          name: 'update_staff_task',
          description:
            'Updates stage, edits details/due date/assignee, or archives a pending staff task/job (e.g. "Mark pickup task complete", "Edit task due date to tomorrow", "Archive task").',
          parameters: {
            type: 'OBJECT',
            properties: {
              action: {
                type: 'STRING',
                enum: ['stage', 'edit', 'archive'],
                description: 'Defaults to "stage"; set "edit" to modify text/dueDate/assignee or "archive" to delete/archive',
              },
              staffName: { type: 'STRING', description: 'Assigned staff member name or ID from Active Staff Directory' },
              taskText: { type: 'STRING', description: 'Keywords or description matching the task' },
              taskId: { type: 'STRING', description: 'Task document ID if known' },
              stage: {
                type: 'STRING',
                enum: ['new', 'in_progress', 'complete'],
                description: 'Target task stage (defaults to "complete")',
              },
              newText: { type: 'STRING', description: 'Updated task description when action is "edit"' },
              newDueDate: { type: 'STRING', description: 'Updated due date in YYYY-MM-DD format when action is "edit"' },
              assignedTo: { type: 'STRING', description: 'Reassigned staff member name or ID when action is "edit"' },
            },
          },
        },
        {
          name: 'manage_staff',
          description:
            'Lists, adds, updates (mobile, role, base salary, active status), or removes staff members in the Active Staff Directory (e.g. "Show staff list", "Add staff Ramesh 9876543210 base salary 14000", "Set base salary 18000").',
          parameters: {
            type: 'OBJECT',
            properties: {
              action: {
                type: 'STRING',
                enum: ['list', 'add', 'update', 'deactivate', 'delete'],
                description: 'Directory operation to perform',
              },
              staffName: { type: 'STRING', description: 'Staff member name (required for add/update/deactivate/delete)' },
              mobile: { type: 'STRING', description: '10-digit mobile number' },
              role: { type: 'STRING', description: 'Role/designation (e.g. Delivery Staff & Driver)' },
              baseSalary: { type: 'NUMBER', description: 'Monthly base salary in INR' },
              active: { type: 'BOOLEAN', description: 'Active status (false to deactivate)' },
            },
            required: ['action'],
          },
        },
        {
          name: 'edit_transfer',
          description:
            'Modifies an existing cash handover or internal account transfer (amount, source account, destination account, notes, or date).',
          parameters: {
            type: 'OBJECT',
            properties: {
              transferId: { type: 'STRING', description: 'Transfer document ID if known' },
              amount: { type: 'NUMBER', description: 'Updated transfer amount in INR' },
              oldAmount: { type: 'NUMBER', description: 'Previous transfer amount to locate the record if ID omitted' },
              fromAccountId: { type: 'STRING', description: 'Updated source account or staff ID from Active Custody & Cash Accounts' },
              toAccountId: { type: 'STRING', description: 'Updated destination account ID from Active Custody & Cash Accounts' },
              notes: { type: 'STRING', description: 'Updated transfer note' },
              date: { type: 'STRING', description: 'Updated date in YYYY-MM-DD format' },
            },
          },
        },
        {
          name: 'cancel_stock_entry',
          description:
            'Undoes or deletes a recent warehouse stock inward or damage entry, restoring stock counts cleanly.',
          parameters: {
            type: 'OBJECT',
            properties: {
              entryId: { type: 'STRING', description: 'Stock entry document ID if known' },
              sku: { type: 'STRING', description: 'Product SKU from Active SKU Catalog to match latest entry if ID omitted' },
              qty: { type: 'NUMBER', description: 'Quantity on the entry to match/undo if ID omitted' },
              reason: { type: 'STRING', description: 'Reason for deleting/undoing the stock entry' },
            },
          },
        },
        {
          name: 'manage_ai_memory',
          description:
            'Saves, removes, or lists persistent business rules and instructions taught by the user in chat (e.g. "Remember that Royal Hotel rate is 115", "Forget rule about ...", "Show saved AI rules").',
          parameters: {
            type: 'OBJECT',
            properties: {
              action: {
                type: 'STRING',
                enum: ['add', 'delete', 'list'],
                description: 'Action to perform on AI business rules/memories',
              },
              rule: { type: 'STRING', description: 'Rule text to remember or match for deletion' },
              category: {
                type: 'STRING',
                enum: ['client_rule', 'pricing_rule', 'delivery_rule', 'general_rule'],
                description: 'Category of persistent rule (defaults to "general_rule")',
              },
              memoryId: { type: 'STRING', description: 'Existing memory ID when deleting a specific rule' },
            },
            required: ['action'],
          },
        },
        {
          name: 'update_lead',
          description:
            'Updates a prospective B2B lead status/phone/area/notes, deletes a dead/invalid lead, or prepares WhatsApp/SMS outreach for a lead (e.g. "Mark Krishna Hotel lead not interested", "Send WhatsApp to lead X", "Send SMS to lead X", "Delete lead XYZ").',
          parameters: {
            type: 'OBJECT',
            properties: {
              action: {
                type: 'STRING',
                enum: ['update', 'delete', 'whatsapp', 'sms'],
                description: 'Defaults to "update"; set "delete" to remove lead, or "whatsapp" / "sms" to message the lead',
              },
              leadName: { type: 'STRING', description: 'Lead business or contact name' },
              status: { type: 'STRING', description: 'New lead status/tag (e.g. "contacted", "interested", "not_interested", "FOLLOWUP_DONE")' },
              phone: { type: 'STRING', description: 'Updated 10-digit mobile number if provided' },
              area: { type: 'STRING', description: 'Updated area/address if provided' },
              notes: { type: 'STRING', description: 'Updated follow-up notes if provided' },
              customMessage: { type: 'STRING', description: 'Optional custom message text for WhatsApp/SMS outreach' },
            },
            required: ['leadName'],
          },
        },
        {
          name: 'record_vendor_bill',
          description:
            'Records an inward factory/supplier purchase bill from text (creating the stock inward entries and bill summary card), e.g. "Purchase bill from Dievera: 200 boxes Anjani 200ml @ 100, bill #45".',
          parameters: {
            type: 'OBJECT',
            properties: {
              vendorName: { type: 'STRING', description: 'Supplier or manufacturer name' },
              billNumber: { type: 'STRING', description: 'Supplier invoice or bill number' },
              billDate: { type: 'STRING', description: 'Bill date in YYYY-MM-DD format (defaults to today)' },
              items: {
                type: 'ARRAY',
                description: 'Purchased SKUs and quantities',
                items: {
                  type: 'OBJECT',
                  properties: {
                    sku: { type: 'STRING', description: 'Canonical SKU from Active SKU Catalog' },
                    qty: { type: 'NUMBER', description: 'Number of boxes/cases' },
                    rate: { type: 'NUMBER', description: 'Purchase rate per box/case' },
                    unit: { type: 'STRING', description: 'Unit ("Box" or "Case / Box")' },
                  },
                },
              },
              totalAmount: { type: 'NUMBER', description: 'Total bill amount in INR' },
              notes: { type: 'STRING', description: 'Optional purchase bill notes' },
            },
            required: ['vendorName', 'items'],
          },
        },
        {
          name: 'inspect_prior_image',
          description:
            'Re-analyzes an earlier user-uploaded image/photo in THIS conversation when the user refers to it (e.g. "Take from above image", "Use the photo I sent", "That screenshot is for order, not payment"). NEVER call for generated UI cards/rosters, and ONLY call when at least 1 image is listed under Recent User-Uploaded Images.',
          parameters: {
            type: 'OBJECT',
            properties: {
              imageRefId: { type: 'STRING', description: 'The imageRefId from Recent User-Uploaded Images (e.g. "img-1")' },
              targetIntent: {
                type: 'STRING',
                enum: ['retail_sales', 'create_order', 'receive_payment', 'accounts_cash', 'create_client', 'general'],
                description: 'What the user wants extracted from that image now',
              },
              instructions: {
                type: 'STRING',
                description: 'Specific extraction instruction (e.g. "Extract customer, venue/address, and boxes to book an order instead of payment")',
              },
            },
            required: ['imageRefId', 'targetIntent'],
          },
        },
        {
          name: 'submit_ai_feedback',
          description:
            'Opens the AI Output Feedback form or submits improvement/bug feedback about Anjani AI responses into the AI feedback queue (e.g. "Can you add feedback?", "I want to give AI feedback", "Submit feedback: ..."). ALWAYS use this for AI feedback requests instead of customer profile notes.',
          parameters: {
            type: 'OBJECT',
            properties: {
              actionType: {
                type: 'STRING',
                enum: ['open_form', 'log_feedback', 'check_feedback'],
                description: '"open_form" when user asks how/whether to add AI feedback without providing details; "log_feedback" when user provides specific feedback text to save; "check_feedback" when user wants to check pending feedback status',
              },
              message: {
                type: 'STRING',
                description: 'Specific feedback text if provided by the user, else empty string',
              },
              category: {
                type: 'STRING',
                enum: ['general', 'bad_output', 'ui_fix', 'catering_sales'],
                description: 'Feedback category (defaults to "general")',
              },
              rating: {
                type: 'STRING',
                enum: ['positive', 'negative'],
                description: 'Whether this reports a bad output ("negative") or general suggestion ("positive")',
              },
            },
            required: ['actionType'],
          },
        },
        {
          name: 'update_draft',
          description:
            'Updates fields on the latest unconfirmed draft card in the chat (retail_sales batch, order_draft, create_client, receive_payment, accounts_cash, or staff_advance) when the user corrects a spelling, customer name, mobile, qty, rate, date, time, address, category, or amount BEFORE confirming/saving to Firestore (e.g. "I made spell error it\'s Utsavbhai Patel", "change qty to 50", "make it 4 PM").',
          parameters: {
            type: 'OBJECT',
            properties: {
              draftType: {
                type: 'STRING',
                enum: ['any', 'retail_sales', 'order_draft', 'create_client', 'receive_payment', 'accounts_cash', 'staff_advance'],
                description: 'Target draft card type, or "any" for the latest unconfirmed draft',
              },
              targetIndex: {
                type: 'NUMBER',
                description: 'Optional 0-based row index for multi-row batches; omit or -1 to update all rows in the draft',
              },
              updates: {
                type: 'OBJECT',
                description: 'Fields to update on the draft',
                properties: {
                  clientName: { type: 'STRING' },
                  name: { type: 'STRING' },
                  mobile: { type: 'STRING' },
                  address: { type: 'STRING' },
                  location: { type: 'STRING' },
                  deliveryContactPerson: { type: 'STRING' },
                  deliveryDate: { type: 'STRING' },
                  deliveryTime: { type: 'STRING' },
                  sku: { type: 'STRING' },
                  qty: { type: 'NUMBER' },
                  rate: { type: 'NUMBER' },
                  paymentMode: { type: 'STRING' },
                  amount: { type: 'NUMBER' },
                  category: { type: 'STRING' },
                  accountId: { type: 'STRING' },
                  staffName: { type: 'STRING' },
                  payeeName: { type: 'STRING' },
                  sourceAccountId: { type: 'STRING' },
                  date: { type: 'STRING' },
                  utr: { type: 'STRING' },
                  notes: { type: 'STRING' },
                  mapLink: { type: 'STRING' },
                },
              },
            },
            required: ['updates'],
          },
        }
      ]

      const safeHistory = Array.isArray(conversationHistory)
        ? conversationHistory
            .filter((m) => m && m.text && String(m.text).trim().length > 0)
            .slice(-4)
            .map((m) => ({
              role: m.sender === 'user' ? 'user' : 'model',
              parts: [{ text: capPromptSegment(String(m.text || ''), 280) }],
            }))
        : []

      // Stage 1: Ultra-lean ~220-token LLM Micro-Router (zero regex, pure Gemini intent routing)
      let totalUsage = { promptTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0 }
      let route = null
      try {
        route = await classifyIntentMicroRouter({
          generateWithGemini,
          modelName,
          rawText,
          safeHistory,
          istToday,
          hasRecentImages: recentImagesList.length > 0,
          parseStructuredJson,
        })
        if (route?.usage) {
          totalUsage = mergeUsageStats(totalUsage, route.usage)
        }
      } catch (routeErr) {
        logger.warn('Micro-router fallback to full agent:', routeErr.message)
      }

      // Fast-Path Direct Read Execution (~250-350 total tokens for the whole turn)
      if (route?.directCard) {
        try {
          const fastResult = await executeFastReadDomain({
            route,
            db,
            staffDirectory: resolvedStaffList,
            istToday,
            modelName,
          })
          if (fastResult) {
            const finalUsage = { ...totalUsage, routeMode: 'fast_read', domain: route.domain }
            recordUsageTelemetry(finalUsage, 'fast_read', route.domain)
            return {
              ...fastResult,
              followUps: sanitizeFollowUps(fastResult.followUps || []),
              tokenUsage: finalUsage,
            }
          }
        } catch (fastErr) {
          logger.warn('Fast-read execution fallback to scoped agent:', fastErr.message)
        }
      }

      // Stage 2: Domain-Scoped Tool Agent (only 2-7 tools + top 12 matched clients + 100% static cacheable prefix)
      const skillInstructions = getTextAgentSkillRules()
      const allToolDeclarations = [...READ_AGENT_TOOL_DECLARATIONS, ...ANJANI_FUNCTION_DECLARATIONS]
      const scopedRawDeclarations = route?.domain
        ? selectScopedDeclarations(allToolDeclarations, route.domain)
        : allToolDeclarations
      const enrichedDeclarations = compactToolDeclarations(scopedRawDeclarations)

      const needsClients = !route?.domain || CLIENT_CONTEXT_DOMAINS.has(route.domain)
      const scopedClientNames = needsClients
        ? (route?.domain
            ? filterRelevantClientNames(clientNames, route.entity, rawText, 12)
            : clientNames.slice(0, 25))
        : []
      const scopedClientsBlock = formatKnownClientsForPrompt(scopedClientNames)
      const includeSkuContext = !route?.domain || ['READ_ORDERS', 'WRITE_ORDER', 'READ_STOCK', 'WRITE_STOCK', 'WRITE_CLIENT', 'WRITE_PAYMENT', 'COMPOUND'].includes(route.domain)
      const includeExpenseCatsContext = !route?.domain || ['READ_EXPENSES', 'WRITE_EXPENSE', 'READ_ANALYTICS', 'COMPOUND'].includes(route.domain)
      const includeTasksContext = !route?.domain || ['READ_STAFF', 'WRITE_STAFF', 'READ_ORDERS', 'WRITE_ORDER'].includes(route.domain)
      const includeRecentImages = recentImagesList.length > 0 && (!route?.domain || ['PRIOR_IMAGE', 'WRITE_ORDER', 'WRITE_PAYMENT', 'WRITE_EXPENSE', 'COMPOUND'].includes(route.domain))
      const stage2OpsContextBlock = `${includeSkuContext ? activeSkuCatalogBlock : ''}\n- Active Staff Directory: ${staffSummaryText}\n- Active Custody & Cash Accounts: ${accountsSummaryText}${includeExpenseCatsContext ? `\n- Active Expense Categories: ${expenseCategoriesText}` : ''}`
      const boundedTurnContext = buildBoundedRuntimeContext({
        baseHeader: `[RUNTIME CONTEXT]\n- Current Date: ${istToday} (Today), Current Time: ${istTimeNow} (IST). Tomorrow: ${istTomorrow}. Day after: ${istDayAfter}.${stage2OpsContextBlock}`,
        recentImagesBlock: includeRecentImages ? recentImagesBlock : '',
        memoriesBlock,
        clientsBlock: scopedClientsBlock,
        tasksBlock: includeTasksContext ? tasksBlock : '',
        maxChars: 4200,
      })
      const dynamicRuntimeTurnContext = `${boundedTurnContext}${includeSkuContext ? skuSlangBlock : ''}`

      // Keep systemInstruction 100% static across turns (cache-friendly; dynamic SKU slang stays in turn context)
      const staticSystemInstruction = buildStaticSystemInstruction(skillInstructions)

      const rawTurns = [
        { role: 'user', parts: [{ text: dynamicRuntimeTurnContext }] },
        { role: 'model', parts: [{ text: 'Understood.' }] },
        ...safeHistory,
        { role: 'user', parts: [{ text: capPromptSegment(rawText, 1200) }] },
      ]
      const loopContents = []
      for (const turn of rawTurns) {
        const last = loopContents[loopContents.length - 1]
        if (last && last.role === turn.role) {
          last.parts.push(...turn.parts)
        } else {
          loopContents.push({ role: turn.role, parts: [...turn.parts] })
        }
      }

      let activeTurnModel = modelName
      let lastThinkingLevel = 'LOW'
      let candidate = null
      let candidateParts = []
      let funcCallParts = []
      let textPart = null
      let lastFinishReason = ''
      let stage2OutputTokens = 0

      const MAX_REACT_TURNS = 4
      for (let turnIdx = 0; turnIdx < MAX_REACT_TURNS; turnIdx++) {
        const hasTools = enrichedDeclarations.length > 0
        const remainingOutputBudget = Math.max(250, chatMaxTokens - stage2OutputTokens)
        const turnThinkingLevel = resolveAdaptiveThinkingLevel({
          domain: route?.domain || '',
          directCard: Boolean(route?.directCard),
          modelName: activeTurnModel,
          reactTurnIdx: turnIdx,
          rawText,
        })
        if (turnThinkingLevel) {
          lastThinkingLevel = turnThinkingLevel
        }
        const res = await generateWithGemini({
          model: activeTurnModel,
          contents: loopContents,
          systemInstruction: staticSystemInstruction,
          ...(hasTools ? { tools: [{ functionDeclarations: enrichedDeclarations }] } : {}),
          generationConfig: {
            maxOutputTokens: Math.min(remainingOutputBudget, hasTools ? chatMaxTokens : Math.min(chatMaxTokens, 600)),
            temperature: 0.1,
            ...(turnThinkingLevel ? { thinkingConfig: { thinkingLevel: turnThinkingLevel } } : {}),
          },
        })
        const stepUsage = extractUsageStats(res)
        stage2OutputTokens += Number(stepUsage.outputTokens || 0)
        totalUsage = mergeUsageStats(totalUsage, stepUsage)

        lastFinishReason = res.candidates?.[0]?.finishReason || ''
        candidate = res.candidates?.[0]?.content
        candidateParts = candidate?.parts || []
        funcCallParts = candidateParts.filter((p) => Boolean(p && p.functionCall))
        textPart = candidateParts.find((p) => Boolean(p && p.text && !p.thought))

        const allServerReads =
          funcCallParts.length > 0 &&
          funcCallParts.every((p) => SERVER_READ_TOOLS.has(p.functionCall?.name))

        if (allServerReads && turnIdx < MAX_REACT_TURNS - 1) {
          loopContents.push({ role: 'model', parts: candidateParts })
          const toolResponses = await Promise.all(
            funcCallParts.map(async (p) => {
              const fc = p.functionCall
              const activeDir =
                fc.name === 'search_entities'
                  ? (fullReconcileDirectory.length > 0 ? fullReconcileDirectory : await getKnownCustomerDirectory())
                  : fullReconcileDirectory
              const output = await executeServerReadTool(fc.name, fc.args || {}, {
                db,
                staffDirectory: resolvedStaffList,
                knownAccounts: resolvedAccountsList,
                clientDirectory: activeDir,
                istToday,
              })
              if (output?.ambiguous && fallbackModelName && activeTurnModel !== fallbackModelName) {
                activeTurnModel = fallbackModelName
              }
              return {
                functionResponse: {
                  ...(fc.id ? { id: fc.id } : {}),
                  name: fc.name,
                  response: { output },
                },
              }
            }),
          )
          loopContents.push({ role: 'user', parts: toolResponses })
          continue
        }
        break
      }

      if (funcCallParts.length > 0 && funcCallParts.every((p) => SERVER_READ_TOOLS.has(p.functionCall?.name))) {
        const fc = funcCallParts[0].functionCall
        const activeFinalDir =
          fc.name === 'search_entities'
            ? (fullReconcileDirectory.length > 0 ? fullReconcileDirectory : await getKnownCustomerDirectory())
            : fullReconcileDirectory
        const output = await executeServerReadTool(fc.name, fc.args || {}, {
          db,
          staffDirectory: resolvedStaffList,
          knownAccounts: resolvedAccountsList,
          clientDirectory: activeFinalDir,
          istToday,
        })
        const summary = output?.summary || {}
        const records = Array.isArray(output?.records) ? output.records.slice(0, 12) : []
        const matches = Array.isArray(output?.matches) ? output.matches.slice(0, 10) : []
        const metrics = Array.isArray(summary.metrics) ? [...summary.metrics] : []
        if (summary.totalBoxes !== undefined && metrics.length < 4) metrics.push({ label: 'Total Boxes', value: String(summary.totalBoxes), tone: 'info' })
        if (summary.totalAmount !== undefined && metrics.length < 4) metrics.push({ label: 'Total Amount', value: `₹${Number(summary.totalAmount || 0).toLocaleString('en-IN')}`, tone: 'positive' })
        if (summary.netDelta !== undefined && metrics.length < 4) metrics.push({ label: 'Net Delta', value: `₹${Number(summary.netDelta || 0).toLocaleString('en-IN')}`, tone: 'info' })
        if (summary.count !== undefined && metrics.length < 4) metrics.push({ label: 'Records', value: String(summary.count), tone: 'neutral' })
        const rows = records.length > 0
          ? records.map((r) => {
              const isIntelReport = Boolean(r.sales || r.topSkus || r.customerSegments)
              const intelSubtitle = isIntelReport && Array.isArray(r.topSkus) && r.topSkus.length > 0
                ? `Top SKUs: ${r.topSkus.slice(0, 3).map((s) => `${s.sku || s.name}: ${s.qty || s.boxes || 0}`).join(', ')}`
                : ''
              const intelAmount = isIntelReport && Number(r.sales?.month?.revenue || r.sales?.week?.revenue || 0) > 0
                ? `₹${Number(r.sales?.month?.revenue || r.sales?.week?.revenue || 0).toLocaleString('en-IN')}`
                : ''
              return {
                date: String(r.deliveryDate || r.date || '').slice(0, 10),
                badge: String(r.badge || r.status || r.type || r.category || r.role || (isIntelReport ? 'Report' : '')).slice(0, 18),
                title: String(r.title || r.clientName || r.name || r.narration || r.category || r.note || (isIntelReport ? `Intelligence Report (${r.date || r.id})` : r.id) || 'Record').slice(0, 60),
                subtitle: r.subtitle || intelSubtitle || (r.totalBoxes ? `${r.totalBoxes} boxes` : String(r.note || r.mobile || r.accountId || '').slice(0, 50)),
                amount: typeof r.amount === 'string'
                  ? r.amount
                  : (r.amount !== undefined ? `₹${Math.abs(Number(r.amount || 0)).toLocaleString('en-IN')}` : intelAmount),
                tone: r.tone || (Number(r.amount || 0) < 0 ? 'positive' : 'neutral'),
              }
            })
          : matches.map((m) => ({
              badge: m.entityType || 'Match',
              title: String(m.displayName || m.name || m.id || 'Match'),
              subtitle: m.mobile || '',
              amount: m.outstanding !== undefined ? `₹${Number(m.outstanding || 0).toLocaleString('en-IN')}` : '',
              tone: Number(m.outstanding || 0) > 0 ? 'negative' : 'positive',
            }))
        const routeModeTag = route?.domain ? 'scoped_domain' : 'full_agent'
        const finalUsage = { ...totalUsage, routeMode: routeModeTag, domain: route?.domain || 'ALL' }
        recordUsageTelemetry(finalUsage, routeModeTag, route?.domain || 'ALL')
        return {
          type: 'records_view',
          modelUsed: activeTurnModel,
          text: '',
          data: {
            title: fc.name === 'search_entities'
              ? `Matches (${matches.length})`
              : (output?.title || `${fc.args?.collection || 'Records'} (${summary.count ?? rows.length})`),
            subtitle: output?.subtitle || route?.entity || fc.args?.status || '',
            metrics,
            rows,
          },
          followUps: sanitizeFollowUps(records.length === 0 ? ['Check pending dues', "Today's orders"] : []),
          tokenUsage: finalUsage,
        }
      }

      if (funcCallParts.length > 0) {
        const resolveToolResult = () => {
        // 1. Direct compound action tool call: create_client_and_order
        const directCompound = funcCallParts.find((p) => p.functionCall?.name === 'create_client_and_order')
        if (directCompound && directCompound.functionCall) {
          const cArgs = directCompound.functionCall.args || {}
          const rawClient = cArgs.client || {}
          const rawOrder = cArgs.order || {}
          const clientData = ensureEnglishClient(rawClient)
          const extractedMap = extractMapLinkFromText(
            [
              rawClient.mapLink,
              rawClient.location,
              rawClient.address,
              rawOrder.mapLink,
              rawOrder.location,
              rawOrder.address,
              rawText,
            ]
              .filter(Boolean)
              .join(' '),
          )
          const resolvedMapLink = rawOrder.mapLink || clientData.mapLink || extractedMap || ''
          if (resolvedMapLink && !clientData.mapLink) {
            clientData.mapLink = resolvedMapLink
          }
          const orderRate = Number(rawOrder.rate) || Number(clientData.rate) || 130
          const orderQty = Number(rawOrder.qty) || 1
          const orderSku = rawOrder.sku && String(rawOrder.sku).trim() ? String(rawOrder.sku).trim() : 'Anjani 200ml'
          const totalAmount = Number(rawOrder.totalAmount) || (orderQty * orderRate)

          return {
            type: 'compound_action',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              client: clientData,
              order: {
                sku: orderSku,
                qty: orderQty,
                rate: orderRate,
                totalAmount,
                deliveryDate: normalizeDateStringHelper(rawOrder.deliveryDate || rawOrder.date) || rawOrder.deliveryDate || rawOrder.date || istToday,
                deliveryTime: normalizeDeliveryTimeHelper(rawOrder.deliveryTime || rawOrder.time || '11 AM'),
                time: normalizeDeliveryTimeHelper(rawOrder.deliveryTime || rawOrder.time || '11 AM'),
                location: rawOrder.location || rawOrder.address || clientData.address || '',
                address: rawOrder.address || clientData.address || '',
                deliveryContactPerson: rawOrder.deliveryContactPerson || clientData.contactPerson || '',
                mapLink: resolvedMapLink,
                notes: rawOrder.notes || '',
              },
              payment: null,
            },
          }
        }

        // 2. Dual tool calling combination (e.g. Gemini returned both create_client and create_order)
        const clientCall = funcCallParts.find((p) => p.functionCall?.name === 'create_client')
        const orderCall = funcCallParts.find((p) => p.functionCall?.name === 'create_order')
        if (clientCall && orderCall) {
          const clientArgs = clientCall.functionCall?.args || {}
          const orderArgs = orderCall.functionCall?.args || {}
          const clientData = ensureEnglishClient(clientArgs)
          const extractedMap = extractMapLinkFromText(
            [
              clientArgs.mapLink,
              clientArgs.location,
              clientArgs.address,
              orderArgs.mapLink,
              orderArgs.location,
              orderArgs.address,
              rawText,
            ]
              .filter(Boolean)
              .join(' '),
          )
          const resolvedMapLink = orderArgs.mapLink || clientData.mapLink || extractedMap || ''
          if (resolvedMapLink && !clientData.mapLink) {
            clientData.mapLink = resolvedMapLink
          }
          const firstItem = Array.isArray(orderArgs.items) && orderArgs.items.length > 0 ? orderArgs.items[0] : null
          const orderRate = Number(firstItem?.rate) || Number(clientData.rate) || 130
          const orderQty = Number(orderArgs.qty) || Number(firstItem?.qty) || 1
          const orderSku = firstItem?.sku && String(firstItem.sku).trim() ? String(firstItem.sku).trim() : 'Anjani 200ml'
          const totalAmount = orderQty * orderRate

          return {
            type: 'compound_action',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              client: clientData,
              order: {
                sku: orderSku,
                qty: orderQty,
                rate: orderRate,
                totalAmount,
                deliveryDate: normalizeDateStringHelper(orderArgs.deliveryDate || orderArgs.date) || orderArgs.deliveryDate || orderArgs.date || istToday,
                deliveryTime: normalizeDeliveryTimeHelper(orderArgs.deliveryTime || orderArgs.time || '11 AM'),
                time: normalizeDeliveryTimeHelper(orderArgs.deliveryTime || orderArgs.time || '11 AM'),
                location: orderArgs.location || clientData.address || '',
                address: orderArgs.address || orderArgs.location || clientData.address || '',
                deliveryContactPerson: orderArgs.deliveryContactPerson || clientData.contactPerson || '',
                mapLink: resolvedMapLink,
                notes: '',
              },
              payment: null,
            },
          }
        }

        const normalizeSingleToolCall = (funcCallPart) => {
        const fc = funcCallPart.functionCall
        let returnType = fc.name
        // Normalize tool names to client-expected action types
        if (returnType === 'create_order') returnType = 'order_create'
        if (returnType === 'send_client_message') returnType = 'client_message'
        if (returnType === 'query_accounts') returnType = 'accounts_query'
        if (returnType === 'query_stock') returnType = 'stock_query'
        if (returnType === 'query_dues') returnType = 'dues_query'
        if (returnType === 'query_transactions') returnType = 'transactions_query'
        if (returnType === 'present_records_view') returnType = 'records_view'
        if (returnType === 'query_tasks') returnType = 'tasks_query'
        if (returnType === 'query_orders') returnType = 'orders_query'
        if (returnType === 'query_clients') returnType = 'clients_list'
        if (returnType === 'record_vendor_bill') returnType = 'vendor_bill'

        const rawArgs = fc.args || {}
        const args = returnType === 'order_create'
          ? normalizeOrderCreateArgs(rawArgs, { fallbackNow: istTimeNow })
          : rawArgs
        const pickEntityArg = (primaryKeys = [], fallbackVal = '') => {
          for (const k of primaryKeys) {
            const v = args[k]
            if (typeof v === 'string' && v.trim()) return v.trim()
          }
          return typeof fallbackVal === 'string' ? fallbackVal.trim() : ''
        }

        // Populate items array and preserve mapLink if present on order_create
        if (returnType === 'order_create') {
          if (!args.clientName) {
            const resolvedOrderClient = pickEntityArg(['clientName', 'payerName', 'name', 'customerName'], route?.entity)
            if (resolvedOrderClient) args.clientName = resolvedOrderClient
          }
          if (!args.items || !Array.isArray(args.items) || args.items.length === 0) {
            const qty = Number(args.qty) || 0
            if (qty > 0) {
              const hasExplicitTopRate = args.isExplicitRate !== false && Number(args.rate) > 0
              args.items = [{
                sku: args.sku && String(args.sku).trim() ? String(args.sku).trim() : 'Anjani 200ml',
                qty,
                ...(hasExplicitTopRate ? { rate: Number(args.rate), isExplicitRate: true } : { rate: 0, isExplicitRate: false }),
              }]
            }
          } else {
            args.items = args.items.map((it) => {
              if (!it || typeof it !== 'object') return it
              const explicit = it.isExplicitRate !== false && Number(it.rate) > 0
              return {
                ...it,
                sku: it.sku && String(it.sku).trim() ? String(it.sku).trim() : 'Anjani 200ml',
                qty: Number(it.qty) || Number(args.qty) || 1,
                ...(explicit ? { rate: Number(it.rate), isExplicitRate: true } : { rate: 0, isExplicitRate: false }),
              }
            })
          }
          if (!args.mapLink) {
            const extractedMap = extractMapLinkFromText([args.location, args.address, rawText].filter(Boolean).join(' '))
            if (extractedMap) {
              args.mapLink = extractedMap
            }
          }
        }

        // Default mark_orders_delivered targetDate to istToday if unspecified
        if (returnType === 'mark_orders_delivered') {
          if (!args.targetDate) {
            args.targetDate = istToday
          }
          args.sequential = Boolean(args.sequential)
        }

        // Strict date isolation and range/status normalization for orders_query
        if (returnType === 'orders_query') {
          const rawQ = String(rawText || '').toLowerCase()
          const pastDaysMatch = rawQ.match(/\b(?:past|last)\s+(\d+)\s*days?\b/i)
          const parsedDays = Number(args.days) || (pastDaysMatch ? Number(pastDaysMatch[1]) : 0)

          if (parsedDays > 0) {
            args.days = parsedDays
            args.dateFilter = 'range'
            if (!args.startDate) {
              const startD = new Date(Date.parse(`${istToday}T00:00:00Z`) - (parsedDays - 1) * 86400000)
              args.startDate = startD.toISOString().slice(0, 10)
            }
            if (!args.endDate) args.endDate = istToday
          } else if (args.startDate) {
            args.dateFilter = 'range'
            if (!args.endDate) args.endDate = istToday
          } else if (/\b(?:last|previous)\s+month\b/i.test(rawQ)) {
            const [yr, mo] = istToday.split('-').map(Number)
            const prevStart = new Date(Date.UTC(yr, mo - 2, 1))
            const prevEnd = new Date(Date.UTC(yr, mo - 1, 0))
            args.dateFilter = 'range'
            args.startDate = prevStart.toISOString().slice(0, 10)
            args.endDate = prevEnd.toISOString().slice(0, 10)
          } else if (/\b(?:this|current)\s+month\b/i.test(rawQ)) {
            args.dateFilter = 'range'
            args.startDate = `${istToday.slice(0, 7)}-01`
            args.endDate = istToday
          } else if (args.dateFilter === 'tomorrow' || (!args.targetDate && !args.dateFilter && /tomorrow|kale|kal\b/i.test(rawQ))) {
            args.dateFilter = 'tomorrow'
            args.targetDate = istTomorrow
          } else if (args.dateFilter === 'today' || (!args.targetDate && !args.dateFilter && /today|aaje|aaj\b/i.test(rawQ))) {
            args.dateFilter = 'today'
            args.targetDate = istToday
          } else if (args.targetDate === istTomorrow) {
            args.dateFilter = 'tomorrow'
          } else if (args.targetDate === istToday) {
            args.dateFilter = 'today'
          }

          if (!args.status && /\bdelivered\b|\bcompleted\b/i.test(rawQ) && !/\bpending\b|\bopen\b|\bremaining\b|\bun\s*-?\s*delivered\b/i.test(rawQ)) {
            args.status = 'completed'
          }
        }

        if (returnType === 'create_client') {
          const clientPayload = {
            ...args,
            name: pickEntityArg(['name', 'clientName', 'displayName'], route?.entity),
          }
          if (!clientPayload.mapLink) {
            const extractedMap = extractMapLinkFromText([clientPayload.location, clientPayload.address, rawText].filter(Boolean).join(' '))
            if (extractedMap) clientPayload.mapLink = extractedMap
          }
          return {
            type: 'create_client',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: ensureEnglishClient(clientPayload),
          }
        }

        if (returnType === 'receive_payment') {
          const resolvedPayer = pickEntityArg(['payerName', 'clientName', 'customerName', 'name'], route?.entity)
          const cleanPayment = {
            ...args,
            payerName: isMerchantName(resolvedPayer) ? '' : resolvedPayer,
          }
          const resolvedAcc = resolveDynamicPaymentAccountId(
            cleanPayment.accountId || cleanPayment.receivedBy,
            `${rawText} ${cleanPayment.notes || ''}`,
            resolvedStaffList,
            cleanPayment.paymentMode,
          )
          if (resolvedAcc) {
            cleanPayment.accountId = resolvedAcc
          }
          return {
            type: 'receive_payment',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: cleanPayment,
          }
        }

        if (returnType === 'update_price') {
          return {
            type: 'update_price',
            modelUsed: modelName,
            text: textPart?.text || (args.rate ? `💰 Updated price to ₹${args.rate}` : ''),
            data: {
              clientName: pickEntityArg(['clientName', 'payerName', 'name', 'customerName'], route?.entity),
              rate: Number(args.rate) || 0,
              sku: args.sku || 'Anjani 200ml',
            },
          }
        }

        if (returnType === 'clients_list') {
          return {
            type: 'clients_list',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              searchTerm: args.searchTerm || '',
              status: args.status || 'active',
              ...(args.isRegular !== undefined ? { isRegular: Boolean(args.isRegular) } : {}),
              ...(args.isDefaulter !== undefined ? { isDefaulter: Boolean(args.isDefaulter) } : {}),
            },
          }
        }

        if (returnType === 'edit_client') {
          const isExplicitStatusTarget = args.fieldToUpdate === 'active' || args.fieldToUpdate === 'inactive'
          const safeActive = isExplicitStatusTarget ? args.active : undefined
          let safeUpdates = args.updates && typeof args.updates === 'object' ? { ...args.updates } : null
          if (safeUpdates && args.fieldToUpdate && !isExplicitStatusTarget) {
            delete safeUpdates.active
          }
          return {
            type: 'edit_client',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              clientName: pickEntityArg(['clientName', 'name', 'payerName', 'customerName'], route?.entity),
              fieldToUpdate: args.fieldToUpdate || '',
              newValue: args.newValue || '',
              active: safeActive,
              updates: safeUpdates,
            },
          }
        }

        if (returnType === 'edit_payment') {
          const effNewAmount = Number(args.newAmount) || Number(args.amount) || 0
          const resolvedEditAcc = resolveDynamicPaymentAccountId(
            args.accountId || args.receivedBy,
            `${rawText} ${args.changes || ''}`,
            resolvedStaffList,
            args.paymentMode,
          )
          return {
            type: 'edit_payment',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              clientName: pickEntityArg(['clientName', 'payerName', 'name', 'customerName'], route?.entity),
              amount: effNewAmount,
              newAmount: effNewAmount,
              oldAmount: Number(args.oldAmount) || 0,
              paymentMode: args.paymentMode || '',
              accountId: resolvedEditAcc || args.accountId || '',
              receivedBy: args.receivedBy || '',
              paymentId: args.paymentId || '',
              changes: args.changes || rawText || '',
            },
          }
        }

        if (returnType === 'cancel_payment') {
          return {
            type: 'cancel_payment',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              clientName: pickEntityArg(['clientName', 'payerName', 'name', 'customerName'], route?.entity),
              amount: Number(args.amount) || 0,
              paymentId: args.paymentId || '',
              reason: args.reason || '',
            },
          }
        }

        if (returnType === 'record_expense') {
          const accountId = args.accountId || (args.paymentMode === 'online' ? 'bank' : 'counter')
          return {
            type: 'record_expense',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              amount: Number(args.amount) || 0,
              category: args.category || 'Miscellaneous',
              note: args.note || '',
              accountId,
              paymentMode: args.paymentMode || (accountId === 'bank' ? 'online' : 'cash'),
              date: args.date || istToday,
              isRecurring: Boolean(args.isRecurring),
              frequency: args.frequency || 'monthly',
              nextOccurrenceDate: args.nextOccurrenceDate || istToday,
              ...(args.startKm !== undefined ? { startKm: Number(args.startKm) } : {}),
              ...(args.endKm !== undefined ? { endKm: Number(args.endKm) } : {}),
            },
          }
        }

        if (returnType === 'edit_expense') {
          const effNewAmount = Number(args.newAmount) || Number(args.amount) || 0
          return {
            type: 'edit_expense',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              amount: effNewAmount,
              newAmount: effNewAmount,
              oldAmount: Number(args.oldAmount) || 0,
              category: args.category || '',
              accountId: args.accountId || '',
              note: args.note || '',
              date: args.date || '',
              expenseId: args.expenseId || '',
              isRecurring: Boolean(args.isRecurring),
              changes: args.changes || rawText || '',
            },
          }
        }

        if (returnType === 'cancel_expense') {
          return {
            type: 'cancel_expense',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              amount: Number(args.amount) || 0,
              category: args.category || '',
              accountId: args.accountId || 'counter',
              expenseId: args.expenseId || '',
              isRecurring: Boolean(args.isRecurring),
              reason: args.reason || '',
            },
          }
        }

        if (returnType === 'records_view') {
          return {
            type: 'records_view',
            modelUsed: activeTurnModel,
            text: textPart?.text || '',
            data: {
              title: args.title || 'Results',
              subtitle: args.subtitle || '',
              clientId: args.clientId || '',
              clientName: args.clientName || '',
              clientMobile: args.clientMobile || '',
              currentDue: args.currentDue !== undefined ? Number(args.currentDue) : undefined,
              metrics: Array.isArray(args.metrics) ? args.metrics.slice(0, 4) : [],
              rows: Array.isArray(args.rows) ? args.rows.slice(0, 25) : [],
              shareText: args.shareText || '',
            },
          }
        }

        if (returnType === 'transactions_query') {
          const parsedLimit = Math.min(25, Math.max(1, Number(args.limitCount) || 5))
          return {
            type: 'transactions_query',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              clientName: args.clientName || '',
              limitCount: parsedLimit,
              dateRange: args.dateRange || 'all',
              startDate: args.startDate || '',
              endDate: args.endDate || '',
              txType: args.txType || 'all',
              channel: args.channel || 'view',
            },
          }
        }

        if (returnType === 'stock_query') {
          return {
            type: 'stock_query',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              sku: args.sku || 'all',
              movementType: args.movementType || '',
              limit: Number(args.limit) || (args.movementType ? 5 : 0),
              reconcile: Boolean(args.reconcile),
              statementMonth: args.statementMonth || '',
              exportPdf: Boolean(args.exportPdf),
            },
          }
        }

        if (returnType === 'query_expenses') {
          const dateFilter = args.startDate ? 'custom' : (args.dateFilter || 'today')
          const targetDate =
            dateFilter === 'custom'
              ? (args.targetDate || '')
              : dateFilter === 'today'
                ? (args.targetDate || istToday)
                : ''
          return {
            type: 'query_expenses',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              dateFilter,
              targetDate,
              startDate: args.startDate || '',
              endDate: args.endDate || (args.startDate ? istToday : ''),
              category: args.category || '',
              accountId: args.accountId ? String(args.accountId).toLowerCase().trim() : '',
              viewCategories: Boolean(args.viewCategories),
            },
          }
        }

        if (returnType === 'record_transfer') {
          return {
            type: 'record_transfer',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              action: args.action || 'transfer',
              accountId: args.accountId || '',
              targetBalance: args.targetBalance !== undefined ? Number(args.targetBalance) : undefined,
              fromAccountId: args.fromAccountId || resolvedStaffList[0]?.id || '',
              toAccountId: args.toAccountId || 'counter',
              amount: Number(args.amount) || 0,
              notes: args.notes || '',
              date: args.date || istToday,
            },
          }
        }

        if (returnType === 'add_stock') {
          return {
            type: 'add_stock',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              sku: args.sku || 'Anjani 200ml',
              qty: Number(args.qty) || 0,
              narration: args.narration || 'Stock Inward',
            },
          }
        }

        if (returnType === 'query_leads') {
          return {
            type: 'query_leads',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              area: args.area || '',
              business_type: args.business_type || '',
            },
          }
        }

        if (returnType === 'discover_leads') {
          const catList = Array.isArray(args.categories)
            ? args.categories.map((c) => String(c || '').trim()).filter(Boolean)
            : args.categories
              ? [String(args.categories).trim()].filter(Boolean)
              : []
          return {
            type: 'discover_leads',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              corridor: args.corridor || 'Vadodara',
              categories: catList,
            },
          }
        }

        if (returnType === 'record_stock_damage') {
          return {
            type: 'record_stock_damage',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              sku: args.sku || 'Anjani 200ml',
              qty: Number(args.qty) || 0,
              reason: args.reason || 'Damage / Leakage',
            },
          }
        }

        if (returnType === 'cancel_transfer') {
          return {
            type: 'cancel_transfer',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              amount: Number(args.amount) || 0,
              fromAccountId: args.fromAccountId || '',
              toAccountId: args.toAccountId || '',
              reason: args.reason || '',
            },
          }
        }

        if (returnType === 'convert_lead') {
          return {
            type: 'convert_lead',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              leadName: pickEntityArg(['leadName', 'name', 'clientName'], route?.entity),
              rate: Number(args.rate) || 130,
              mobile: args.mobile || '',
              address: args.address || '',
              notes: args.notes || '',
            },
          }
        }

        if (returnType === 'create_lead') {
          return {
            type: 'create_lead',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              name: pickEntityArg(['name', 'leadName', 'clientName'], route?.entity),
              phone: args.phone || '',
              area: args.area || '',
              businessType: args.businessType || 'Caterer',
              notes: args.notes || '',
            },
          }
        }

        if (returnType === 'add_celebration') {
          return {
            type: 'add_celebration',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              name: pickEntityArg(['name', 'contactName', 'clientName'], route?.entity),
              phone: args.phone || '',
              relation: args.relation || 'Client',
              celebrationType: args.celebrationType || 'anniversary',
              date: args.date || '',
              birthday: args.birthday || '',
              anniversary: args.anniversary || '',
            },
          }
        }

        if (returnType === 'update_celebration') {
          return {
            type: 'update_celebration',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              action: args.action || 'update',
              contactName: pickEntityArg(['contactName', 'name', 'clientName'], route?.entity),
              fieldToUpdate: args.fieldToUpdate || 'anniversary',
              newValue: args.newValue || '',
            },
          }
        }

        if (returnType === 'query_celebrations') {
          return {
            type: 'query_celebrations',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              period: args.period || 'today',
              contactName: pickEntityArg(['contactName', 'name', 'clientName'], route?.entity),
            },
          }
        }

        if (returnType === 'send_celebration_wish') {
          return {
            type: 'send_celebration_wish',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              contactName: pickEntityArg(['contactName', 'name', 'clientName'], route?.entity),
              type: args.type || 'birthday',
              customMessage: args.customMessage || '',
            },
          }
        }

        if (returnType === 'send_roster') {
          return {
            type: 'send_roster',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              targetDate: args.targetDate || istToday,
              staffName: args.staffName || '',
              phone: args.phone || '',
              channel: args.channel || 'whatsapp',
            },
          }
        }

        if (returnType === 'staff_reminder') {
          return {
            type: 'staff_reminder',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              staffName: args.staffName || '',
              message: args.message || '',
              phone: args.phone || '',
              channel: args.channel || 'auto',
              dueDate: args.dueDate || istToday,
            },
          }
        }

        if (returnType === 'generate_invoice') {
          return {
            type: 'generate_invoice',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              clientName: pickEntityArg(['clientName', 'payerName', 'name', 'customerName'], route?.entity),
              phone: args.phone || '',
              channel: args.channel || 'whatsapp',
            },
          }
        }

        if (returnType === 'generate_statement') {
          return {
            type: 'generate_statement',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              clientName: pickEntityArg(['clientName', 'staffName', 'accountName', 'name', 'payerName'], route?.entity),
              targetType: args.targetType || 'client',
              month: args.month || istToday.slice(0, 7),
              phone: args.phone || '',
              dateRange: args.dateRange || 'current-month',
              channel: args.channel || 'whatsapp',
            },
          }
        }

        if (returnType === 'navigate_ui') {
          return {
            type: 'navigate_ui',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              target: args.target || 'orders',
              clientName: pickEntityArg(['clientName', 'name'], route?.entity),
              accountId: args.accountId || '',
              settingsSubTab: args.settingsSubTab || '',
            },
          }
        }

        if (returnType === 'query_staff_balance') {
          return {
            type: 'query_staff_balance',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              staffName: args.staffName || 'all',
            },
          }
        }

        if (returnType === 'record_staff_advance') {
          return {
            type: 'record_staff_advance',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              staffName: args.staffName || '',
              amount: Number(args.amount) || 0,
              sourceAccountId: args.sourceAccountId || '',
              note: args.note || '',
              date: args.date || istToday,
              linkedExpenseId: args.linkedExpenseId || '',
              reclassifyExpense: Boolean(args.reclassifyExpense),
            },
          }
        }

        if (returnType === 'edit_staff_advance') {
          return {
            type: 'edit_staff_advance',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              staffName: args.staffName || '',
              transactionId: args.transactionId || '',
              oldAmount: Number(args.oldAmount) || 0,
              amount: args.amount !== undefined ? Number(args.amount) : undefined,
              sourceAccountId: args.sourceAccountId || '',
              date: args.date || '',
              note: args.note !== undefined ? args.note : undefined,
            },
          }
        }

        if (returnType === 'cancel_staff_advance') {
          return {
            type: 'cancel_staff_advance',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              staffName: args.staffName || '',
              amount: Number(args.amount) || 0,
              transactionId: args.transactionId || '',
              reason: args.reason || '',
            },
          }
        }

        if (returnType === 'settle_staff_salary') {
          return {
            type: 'settle_staff_salary',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              action: args.action || 'settle',
              staffName: args.staffName || '',
              month: args.month || istToday.slice(0, 7),
              settlementId: args.settlementId || '',
              restoreAmount: Number(args.restoreAmount) || 0,
              baseSalary: args.baseSalary !== undefined ? Number(args.baseSalary) : undefined,
              incentives: args.incentives !== undefined ? Number(args.incentives) : undefined,
              overtime: args.overtime !== undefined ? Number(args.overtime) : undefined,
              advancesDeducted: args.advancesDeducted !== undefined ? Number(args.advancesDeducted) : undefined,
              otherDeductions: args.otherDeductions !== undefined ? Number(args.otherDeductions) : undefined,
              sourceAccountId: args.sourceAccountId || '',
              note: args.note !== undefined ? args.note : undefined,
              confirmSettlement: Boolean(args.confirmSettlement),
            },
          }
        }

        if (returnType === 'update_staff_task') {
          return {
            type: 'update_staff_task',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              action: args.action || 'stage',
              staffName: args.staffName || '',
              taskText: args.taskText || '',
              taskId: args.taskId || '',
              stage: args.stage || 'complete',
              newText: args.newText || '',
              newDueDate: args.newDueDate || '',
              assignedTo: args.assignedTo || '',
            },
          }
        }

        if (returnType === 'manage_staff') {
          return {
            type: 'manage_staff',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              action: args.action || 'list',
              staffName: args.staffName || '',
              mobile: args.mobile || '',
              role: args.role || '',
              baseSalary: args.baseSalary !== undefined ? Number(args.baseSalary) || 0 : undefined,
              active: args.active !== undefined ? Boolean(args.active) : undefined,
            },
          }
        }

        if (returnType === 'edit_transfer') {
          return {
            type: 'edit_transfer',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              transferId: args.transferId || '',
              amount: Number(args.amount) || 0,
              oldAmount: Number(args.oldAmount) || 0,
              fromAccountId: args.fromAccountId || '',
              toAccountId: args.toAccountId || '',
              notes: args.notes || '',
              date: args.date || '',
            },
          }
        }

        if (returnType === 'cancel_stock_entry') {
          return {
            type: 'cancel_stock_entry',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              entryId: args.entryId || '',
              sku: args.sku || '',
              qty: Number(args.qty) || 0,
              reason: args.reason || '',
            },
          }
        }

        if (returnType === 'manage_ai_memory') {
          return {
            type: 'manage_ai_memory',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              action: args.action || 'list',
              rule: args.rule || '',
              category: args.category || 'general_rule',
              memoryId: args.memoryId || '',
            },
          }
        }

        if (returnType === 'update_lead') {
          return {
            type: 'update_lead',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              action: args.action || 'update',
              leadName: pickEntityArg(['leadName', 'name', 'clientName'], route?.entity),
              status: args.status || '',
              phone: args.phone || '',
              area: args.area || '',
              notes: args.notes || '',
              customMessage: args.customMessage || '',
            },
          }
        }

        if (returnType === 'vendor_bill') {
          return {
            type: 'vendor_bill',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              vendorName: pickEntityArg(['vendorName', 'supplierName', 'name'], route?.entity),
              billNumber: args.billNumber || 'N/A',
              billDate: args.billDate || istToday,
              items: Array.isArray(args.items) ? args.items : [],
              totalAmount: Number(args.totalAmount) || 0,
              notes: args.notes || '',
            },
          }
        }

        if (returnType === 'edit_order' || returnType === 'order_edit') {
          const updatesObj = args.updates && typeof args.updates === 'object' ? { ...args.updates } : {}
          const extractedMap = extractMapLinkFromText(
            [updatesObj.mapLink, updatesObj.location, updatesObj.address, args.newValue, args.changes, rawText]
              .filter(Boolean)
              .join(' '),
          )
          if (extractedMap && !updatesObj.mapLink) {
            updatesObj.mapLink = extractedMap
          }
          return {
            type: returnType,
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              ...args,
              clientName: pickEntityArg(['clientName', 'name', 'customerName'], route?.entity),
              updates: updatesObj,
            },
          }
        }

        if (returnType === 'submit_ai_feedback') {
          return {
            type: 'submit_ai_feedback',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              actionType: args.actionType || (args.message ? 'log_feedback' : 'open_form'),
              message: args.message || '',
              category: args.category || 'general',
              rating: args.rating || 'positive',
            },
          }
        }

        if (returnType === 'update_draft') {
          return {
            type: 'update_draft',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              draftType: args.draftType || 'any',
              targetIndex: typeof args.targetIndex === 'number' ? args.targetIndex : -1,
              updates: args.updates && typeof args.updates === 'object' ? args.updates : {},
            },
          }
        }

        const KNOWN_RETURN_TYPES = new Set([
          'compound_action', 'create_client', 'receive_payment', 'vendor_bill', 'retail_sales',
          'accounts_cash', 'clients_list', 'orders_query', 'orders_list', 'location_update',
          'update_price', 'edit_client', 'cancel_payment', 'edit_payment', 'record_expense',
          'edit_expense', 'cancel_expense', 'query_expenses', 'record_transfer', 'add_stock',
          'cancel_stock_entry', 'query_leads', 'discover_leads', 'record_stock_damage',
          'cancel_transfer', 'edit_transfer', 'convert_lead', 'update_lead', 'query_celebrations',
          'send_celebration_wish', 'add_celebration', 'update_celebration', 'create_lead',
          'generate_invoice', 'generate_statement', 'navigate_ui', 'send_roster',
          'query_staff_balance', 'staff_advance', 'record_staff_advance', 'edit_staff_advance',
          'cancel_staff_advance', 'settle_staff_salary', 'update_date', 'update_time',
          'edit_order', 'order_edit', 'mark_orders_delivered', 'order_create', 'order_draft',
          'client_message', 'staff_reminder', 'staff_task', 'update_staff_task', 'manage_staff',
          'manage_ai_memory', 'accounts_query', 'stock_query', 'dues_query', 'records_view',
          'transactions_query', 'tasks_query', 'inspect_prior_image', 'submit_ai_feedback',
          'update_draft', 'chat_reply',
        ])

        if (!KNOWN_RETURN_TYPES.has(returnType)) {
          return {
            type: 'beyond_capabilities',
            modelUsed: modelName,
            text: textPart?.text || '',
            data: {
              reason: `Unhandled tool "${returnType}"`,
              problemStatement: rawText,
            },
          }
        }

        return {
          type: returnType,
          modelUsed: modelName,
          text: textPart?.text || '',
          data: args,
        }
        }
        const actionCalls = funcCallParts.filter((p) => p?.functionCall && !SERVER_READ_TOOLS.has(p.functionCall.name))
        const partsToResolve = actionCalls.length > 0 ? actionCalls : [funcCallParts[0]]
        if (partsToResolve.length > 1) {
          const normalizedActions = partsToResolve.map((part) => normalizeSingleToolCall(part))
          const validActions = normalizedActions.filter((a) => a && a.type !== 'beyond_capabilities')
          if (validActions.length > 1) {
            return {
              type: 'batch_actions',
              modelUsed: activeTurnModel,
              text: textPart?.text || '',
              data: { actions: validActions },
            }
          }
          return normalizedActions[0]
        }
        return normalizeSingleToolCall(partsToResolve[0])
        }
        const toolResult = resolveToolResult()
        const primaryArgs = funcCallParts[0]?.functionCall?.args || {}
        const fallbackArgFollowUps = funcCallParts.find((p) => Array.isArray(p.functionCall?.args?.followUps))?.functionCall?.args?.followUps
        const rawToolFollowUps = Array.isArray(primaryArgs.followUps) ? primaryArgs.followUps : (fallbackArgFollowUps || [])
        const parsedTextMeta = extractTextAndFollowUps(toolResult?.text || '')
        const followUps = sanitizeFollowUps(rawToolFollowUps.length > 0 ? rawToolFollowUps : parsedTextMeta.followUps)
        if (toolResult && toolResult.data && typeof toolResult.data === 'object' && 'followUps' in toolResult.data) {
          const { followUps: _dropFollowUps, ...cleanData } = toolResult.data
          toolResult.data = cleanData
        }
        const routeModeTag = toolResult?.type === 'batch_actions' ? 'compound_batch' : (route?.domain ? 'scoped_domain' : 'full_agent')
        const finalUsage = { ...totalUsage, routeMode: routeModeTag, domain: route?.domain || 'ALL', thinkingLevel: lastThinkingLevel, modelUsed: activeTurnModel }
        recordUsageTelemetry(finalUsage, routeModeTag, route?.domain || 'ALL', { modelUsed: activeTurnModel, thinkingLevel: lastThinkingLevel })
        return {
          ...toolResult,
          text: parsedTextMeta.text,
          followUps,
          tokenUsage: finalUsage,
        }
      } else {
        const parsedChatMeta = extractTextAndFollowUps(textPart?.text || '')
        if (!parsedChatMeta.text) {
          if (activeTurnModel === primaryModelName && primaryModelName !== fallbackModelName) {
            throw new Error('Empty model response (no tool call and no text)')
          }
          const routeModeTag = route?.domain === 'CHAT' ? 'micro_chat' : (route?.domain ? 'scoped_domain' : 'full_agent')
          const finalUsage = { ...totalUsage, routeMode: routeModeTag, domain: route?.domain || 'CHAT' }
          recordUsageTelemetry(finalUsage, routeModeTag, route?.domain || 'CHAT')
          return {
            type: 'beyond_capabilities',
            modelUsed: activeTurnModel,
            text: '',
            data: {
              reason: `Empty response (${activeTurnModel}, domain: ${route?.domain || 'ALL'}, finishReason: ${lastFinishReason || 'UNKNOWN'})`,
              problemStatement: rawText,
            },
            tokenUsage: finalUsage,
          }
        }
        const routeModeTag = route?.domain === 'CHAT' ? 'micro_chat' : (route?.domain ? 'scoped_domain' : 'full_agent')
        const finalUsage = { ...totalUsage, routeMode: routeModeTag, domain: route?.domain || 'CHAT' }
        recordUsageTelemetry(finalUsage, routeModeTag, route?.domain || 'CHAT')
        return {
          type: 'chat_reply',
          modelUsed: activeTurnModel,
          text: parsedChatMeta.text,
          followUps: parsedChatMeta.followUps,
          data: {},
          tokenUsage: finalUsage,
        }
      }
    }
  }

  try {
    return await tryGenerate(primaryModelName)
  } catch (primaryError) {
    logger.warn(`Primary model ${primaryModelName} failed: ${primaryError.message}. Retrying fallback ${fallbackModelName}...`)
    try {
      return await tryGenerate(fallbackModelName)
    } catch (fallbackError) {
      logger.error('Both AI models failed:', fallbackError)
      throw new Error(`AI processing failed: ${fallbackError.message}`)
    }
  }
})

/**
 * Helper to check if a delivery time string is within the next 3.5 hours.
 * Uses IST for all comparisons to avoid UTC server issues.
 */
function isDeliverySoon(deliveryTimeStr, now) {
  if (!deliveryTimeStr || deliveryTimeStr === 'N/A') return false

  // Convert current time to IST string and back to Date to "shift" it
  const istString = now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })
  const nowIST = new Date(istString)

  // Attempt to parse common time formats like "14:30", "02:30 PM", "2 PM"
  const match = deliveryTimeStr.match(/(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?/i)
  if (!match) return true // Fallback

  let hours = parseInt(match[1])
  const minutes = parseInt(match[2]) || 0
  const ampm = match[3]

  if (ampm) {
    if (ampm.toUpperCase() === 'PM' && hours < 12) hours += 12
    if (ampm.toUpperCase() === 'AM' && hours === 12) hours = 0
  }

  // deliveryDateIST is based on the shifted nowIST
  const deliveryDateIST = new Date(nowIST)
  deliveryDateIST.setHours(hours, minutes, 0, 0)

  const diffMs = deliveryDateIST.getTime() - nowIST.getTime()
  const diffHours = diffMs / (1000 * 60 * 60)

  // Return true if delivery is in the next 3.5 hours (slight buffer) and not more than 30 mins past
  return diffHours > -0.5 && diffHours <= 3.5
}

/**
 * Hourly Delivery Reminders
 * Runs hourly from 7 AM to 9 PM IST to check for orders due soon.
 */
exports.hourlyDeliveryReminders = onSchedule(
  {
    schedule: '0 7-21 * * *',
    timeZone: 'Asia/Kolkata',
    retryCount: 1,
  },
  async (_event) => {
    logger.info('Starting optimized hourly delivery reminder job...')
    const db = admin.firestore()
    const now = new Date()
    const todayStr = exports.formatDate(now)

    try {
      // Fetch today's orders. We filter status and pushReminderSent in memory
      // to avoid complex index requirements for inequality filters.
      const snapshot = await db.collection('orders').where('date', '==', todayStr).get()

      if (snapshot.empty) {
        logger.info('No orders scheduled for today. Exiting.')
        return
      }

      const ordersToRemind = []
      snapshot.forEach((doc) => {
        const data = doc.data()

        // Data efficiency: Skip if already reminded, delivered, or cancelled
        if (data.pushReminderSent === true) return
        const status = (data.status || '').toLowerCase()
        if (status === 'delivered' || status === 'cancelled' || data.isCancelled === true) return

        const deliveryTime = data.time || data.deliveryTime

        // Only proceed if delivery is "soon" (within next ~3 hours)
        if (deliveryTime && isDeliverySoon(deliveryTime, now)) {
          ordersToRemind.push({ id: doc.id, ref: doc.ref, ...data })
        }
      })

      if (ordersToRemind.length > 0) {
        let summaryMessage = ''
        if (ordersToRemind.length === 1) {
          const data = ordersToRemind[0]
          const deliveryTime = data.time || data.deliveryTime
          const contactSuffix = data.deliveryContactPerson
            ? ` (Contact: ${sanitizeSmsField(data.deliveryContactPerson)})`
            : ''
          summaryMessage = `Upcoming Delivery: Order for ${data.clientName || data.name || 'Customer'}${contactSuffix} is scheduled for ${deliveryTime} today. Qty: ${data.qty || data.quantity}`
        } else {
          summaryMessage = `Upcoming Deliveries: You have ${ordersToRemind.length} orders due soon. Check the app for details.`
        }

        await broadcastNotification(summaryMessage, 'Delivery Reminder')

        const updatePromises = ordersToRemind.map((order) =>
          order.ref.update({ pushReminderSent: true }),
        )
        await Promise.all(updatePromises)

        logger.info(
          `Hourly delivery reminder job completed. Sent 1 summary push for ${ordersToRemind.length} orders.`,
        )
      } else {
        logger.info('No orders are due for reminder in this window.')
      }
    } catch (e) {
      logger.error('Hourly Delivery Reminder Job Error:', e.message)
    }
  },
)

// --- STAFF TASKS (JOBS) SYSTEM ---
// Reminders for staff tasks have been disabled per user request.


// --- DEFAULTER PAYMENT REMINDER SYSTEM ---
// Runs every hour and checks Firestore config/defaulterReminder for the configured send time.
// Sends an AI-generated payment reminder SMS to all clients tagged as isDefaulter: true.

async function generateDefaulterPaymentSmsTemplate() {
  const prompt = `Write an extremely polite, respectful, and gentle SMS reminder (max 150 chars) for a customer regarding their pending payment for "Anjani 200ml Packaged Drinking Water".
Tone: Very humble, respectful (like a family business talking to a respected elder), yet clear about the balance.
Language: Use a very natural mix of Hindi, Gujarati, and English (Hinglish/Gujarish). For example, use words like "Krupaya", "Vinti", "Namaste", "Kem cho".
Include placeholder {name} for customer name and {amount} for outstanding balance in rupees.
The message should feel personal and warm, not robotic or automated.
Output only the plain SMS text, no quotes or formatting.`

  try {
    const resp = await generateWithGemini({ contents: prompt })
    const text = (resp.candidates?.[0]?.content?.parts?.[0]?.text || resp.text || '').trim()
    return text
  } catch (error) {
    logger.error('Error generating defaulter SMS AI template:', error)
    return `Namaste {name} ji, Anjani Water ki taraf se payment reminder. Aapka ₹{amount} outstanding hai. Krupaya jaldi payment clear karein. WhatsApp ya cash — dono chalega. Dhanyavaad! 🙏`
  }
}


// --- AI GENERATIVE TEMPLATE HELPERS ---

/**
 * Uses Gemini to generate a single engaging, fresh SMS template for the week.
 */
async function generateWeeklySmsTemplate() {
  const prompt = `Write a very short, engaging, and friendly SMS reminder (max 140 chars) for a regular customer to order "Anjani 200ml Packaged Drinking Water". 
  The tone should be professional yet warm, extremely polite. 
  Use a mix of Hindi and Gujarati (Hinglish/Gujlish style). 
  Focus only on the 200ml bottles. 
  Include a placeholder {name} exactly where the customer's name should go.
  Include a call to action to reply or WhatsApp to order.
  Avoid complex formatting. Just the plain text of the SMS template.`;

  try {
    const resp = await generateWithGemini({ contents: prompt });
    const text = (resp.candidates?.[0]?.content?.parts?.[0]?.text || resp.text || '').trim();
    return text;
  } catch (error) {
    logger.error("Error generating weekly AI template:", error);
    return `Hello {name}, kem cho? Time for your weekly Anjani 200ml water refill! Message us to schedule delivery. 😊`;
  }
}


/**
 * Gets the current week's cached defaulter SMS template from Firestore, or generates a new one.
 */
async function getOrCreateDefaulterSmsTemplate() {
  const db = admin.firestore();
  const configRef = db.collection('config').doc('defaulterReminder');
  const configDoc = await configRef.get();
  
  let configData = configDoc.exists ? configDoc.data() : {};
  const now = new Date();
  
  // Helper to get week number (e.g. 2026-W22)
  const getWeekNumber = (d) => {
    const target = new Date(d.valueOf());
    const dayNr = (d.getDay() + 6) % 7;
    target.setDate(target.getDate() - dayNr + 3);
    const firstThursday = target.valueOf();
    target.setMonth(0, 1);
    if (target.getDay() !== 4) {
      target.setMonth(0, 1 + ((4 - target.getDay() + 7) % 7));
    }
    const weekNo = 1 + Math.ceil((firstThursday - target) / 604800000);
    return `${target.getFullYear()}-W${weekNo}`;
  };
  
  const currentWeekKey = getWeekNumber(now);
  
  if (configData.currentTemplate && configData.templateWeek === currentWeekKey) {
    logger.info("Reusing existing weekly template for week:", currentWeekKey);
    return configData.currentTemplate;
  }
  
  logger.info("Generating new weekly template for week:", currentWeekKey);
  const newTemplate = await generateDefaulterPaymentSmsTemplate();
  
  try {
    await configRef.set({
      currentTemplate: newTemplate,
      templateWeek: currentWeekKey
    }, { merge: true });
    logger.info("Stored new weekly template in config/defaulterReminder.");
  } catch (e) {
    logger.error("Failed to save weekly template in Firestore config:", e);
  }
  
  return newTemplate;
}

exports.sendOrderDeliveredSmsToClient = onDocumentWritten('orders/{docId}', async (event) => {
  const beforeData = event.data.before.exists ? event.data.before.data() : null
  const afterData = event.data.after.exists ? event.data.after.data() : null

  if (!afterData) {
    logger.info(`Order ${event.params.docId} deleted. Skipping client delivery SMS.`)
    return
  }

  const currentStatus = (afterData.status || '').toLowerCase()
  const previousStatus = beforeData ? (beforeData.status || '').toLowerCase() : null

  // We only want to send the SMS when status transitions to "delivered"
  const justDelivered = currentStatus === 'delivered' && previousStatus !== 'delivered'

  if (!justDelivered) {
    logger.info(`Order ${event.params.docId} status is ${currentStatus} (previous: ${previousStatus}). Skipping client delivery SMS.`)
    return
  }

  logger.info(`Sending Delivery SMS to client for order ${event.params.docId}`)

  try {
    // Resolve client details
    const resolved = await resolveOrderContext({ ...afterData, id: event.params.docId })
    
    // Client name and mobile number
    const clientName = sanitizeSmsField(resolved.name)
    const clientMobile = resolved.mobile

    if (!clientMobile || clientMobile === 'N/A') {
      logger.warn(`No mobile number found for order ${event.params.docId}. Cannot send client SMS.`)
      return
    }

    // Construct the template
    // "Thank You [Client Name] your order with Anjani water is delivered, Stay hydrated."
    const rawContactPerson = resolved.deliveryContactPerson ? sanitizeSmsField(resolved.deliveryContactPerson) : ''
    const contactSuffix =
      rawContactPerson && rawContactPerson !== 'N/A' ? ` (Delivery Contact: ${rawContactPerson})` : ''
    const message = `Thank You ${clientName} your order with Anjani water is delivered${contactSuffix}, Stay hydrated.`
    
    const cleanMobile = normalizeIndianPhone(clientMobile)
    const packet = `${cleanMobile}@@@${message}`

    const baseUrl = MACRODROID_URL
    const finalUrl = `${baseUrl}?data=${encodeURIComponent(packet)}`

    const response = await fetch(finalUrl)
    if (response.ok) {
      logger.info(`Delivery SMS Webhook Sent to Client (${clientName}) for order: ${event.params.docId}`)
    } else {
      logger.error('Client Delivery SMS webhook failed:', {
        orderId: event.params.docId,
        status: response.status,
      })
    }
  } catch (e) {
    logger.error('Client Delivery SMS Error:', { orderId: event.params.docId, error: e.message })
  }
})


// --- UNIFIED HOURLY SMS SCHEDULER SYSTEM ---

async function recordSchedulerRun(db, configDocId, { sentCount = 0, status = 'sent', extra = {} } = {}) {
  try {
    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
    await db.collection('config').doc(configDocId).set(
      {
        lastRunAt: admin.firestore.FieldValue.serverTimestamp(),
        lastRunDate: todayStr,
        lastRunSentCount: Number(sentCount) || 0,
        lastRunStatus: status,
        ...extra,
      },
      { merge: true },
    )
  } catch (err) {
    logger.warn(`Failed to record scheduler run for config/${configDocId}:`, err.message)
  }
}

/**
 * Helper to process Regular Client SMS Reminders
 */
async function processRegularClientReminders(db, currentHour, currentDayOfWeek) {
  try {
    const configRef = db.collection('config').doc('regularReminder');
    const configDoc = await configRef.get();

    if (!configDoc.exists) {
      logger.warn("regularReminder config document not found. Skipping.");
      return;
    }

    const configData = configDoc.data();
    if (!configData.enabled) {
      logger.info("Regular client reminders are disabled in config. Skipping.");
      return;
    }

    // Check if today matches configured weekdays
    if (Array.isArray(configData.days) && !configData.days.includes(currentDayOfWeek)) {
      logger.info(`Regular Reminders: Today (weekday ${currentDayOfWeek}) is not in the configured days [${configData.days.join(', ')}]. Skipping.`);
      return;
    }

    // Check if current hour matches configured hour
    const configHour = parseInt(configData.hour, 10);
    if (currentHour !== configHour) {
      logger.info(`Regular Reminders: Current hour (${currentHour}) does not match configured hour (${configHour}). Skipping.`);
      return;
    }

    const regularSnap = await db.collection('customers').where('isRegular', '==', true).get();
    
    if (regularSnap.empty) {
      logger.info("No regular customers found for reminder. Skipping.");
      await recordSchedulerRun(db, 'regularReminder', { sentCount: 0, status: 'no_recipients' });
      return;
    }

    // Generate ONE fresh message template for the entire week
    const weeklyTemplate = await generateWeeklySmsTemplate();
    logger.info("Weekly AI template generated:", weeklyTemplate);

    let regSentCount = 0;
    const promises = regularSnap.docs.map(async (doc) => {
      const customer = doc.data();
      const mobile = customer.mobile;
      const name = customer.name || "Customer";

      if (!mobile) return;

      const message = weeklyTemplate.replace("{name}", name);

      try {
        await sendBackgroundSms({
          macroUrl: MACRODROID_URL,
          phone: mobile,
          message,
        });
        regSentCount++;
        logger.info(`Weekly AI reminder sent to regular client: ${name} (${normalizeIndianPhone(mobile)})`);
      } catch (e) {
        logger.error(`Error calling AI webhook for regular client ${normalizeIndianPhone(mobile)}:`, { error: e.message });
      }
    });

    await Promise.all(promises);
    await recordSchedulerRun(db, 'regularReminder', { sentCount: regSentCount, status: regSentCount > 0 ? 'sent' : 'failed' });
    logger.info("Finished processing weekly AI reminders for regular clients.");
  } catch (error) {
    logger.error("Error processing weekly regular client AI reminders:", error);
  }
}

/**
 * Helper to process Defaulter Client Payment SMS Reminders
 */
async function processDefaulterPaymentReminders(db, currentHour, currentDayOfWeek) {
  try {
    const configRef = db.collection('config').doc('defaulterReminder');
    const configDoc = await configRef.get();

    if (!configDoc.exists) {
      logger.warn("defaulterReminder config document not found. Skipping.");
      return;
    }

    const configData = configDoc.data();
    if (!configData.enabled) {
      logger.info("Defaulter reminders are disabled in config. Skipping.");
      return;
    }

    // Check if today matches configured weekdays
    if (Array.isArray(configData.days) && !configData.days.includes(currentDayOfWeek)) {
      logger.info(`Defaulter Reminders: Today (weekday ${currentDayOfWeek}) is not in the configured days [${configData.days.join(', ')}]. Skipping.`);
      return;
    }

    // Check if current hour matches configured hour
    const configHour = parseInt(configData.hour, 10);
    if (currentHour !== configHour) {
      logger.info(`Defaulter Reminders: Current hour (${currentHour}) does not match configured hour (${configHour}). Skipping.`);
      return;
    }

    // Query customers where isDefaulter is true
    const defaultersSnapshot = await db.collection('customers').where('isDefaulter', '==', true).get();

    if (defaultersSnapshot.empty) {
      logger.info("No customers set as defaulter found. Skipping.");
      return;
    }

    // Generate or fetch the weekly template
    const template = await getOrCreateDefaulterSmsTemplate();
    logger.info("Defaulter weekly payment template:", template);

    let sentCount = 0;
    let failCount = 0;
    let skippedCount = 0;
    const sentDetails = [];

    const promises = defaultersSnapshot.docs.map(async (doc) => {
      const customerData = doc.data();
      const clientMobile = customerData.mobile || customerData.phone;
      const amountDue = customerData.outstanding || 0;
      const clientName = customerData.name || "Customer";

      if (amountDue <= 0) {
        logger.info(`Skipping defaulter customer ${clientName} because outstanding balance is <= 0.`);
        skippedCount++;
        return;
      }

      if (!clientMobile) {
        logger.warn(`Defaulter customer document ${doc.id} is missing a mobile number.`);
        skippedCount++;
        return;
      }
      
      const message = template
        .replace("{name}", clientName)
        .replace("{amount}", amountDue);

      try {
        await sendBackgroundSms({
          macroUrl: MACRODROID_URL,
          phone: clientMobile,
          message,
        });
        logger.info(`Defaulter payment reminder sent to ${clientName} (${normalizeIndianPhone(clientMobile)})`);
        await doc.ref.update({ 
          lastPaymentReminderSent: admin.firestore.FieldValue.serverTimestamp()
        });
        sentCount++;
        sentDetails.push(`${clientName} (₹${amountDue})`);
      } catch (e) {
        logger.error(`Error sending defaulter payment reminder to ${normalizeIndianPhone(clientMobile)}:`, { error: e.message });
        failCount++;
      }
    });

    await Promise.all(promises);
    await recordSchedulerRun(db, 'defaulterReminder', {
      sentCount,
      status: sentCount > 0 ? 'sent' : (failCount > 0 ? 'failed' : 'skipped'),
    });
    logger.info(`Finished processing defaulter payment reminders. Sent: ${sentCount}, Failed: ${failCount}, Skipped: ${skippedCount}`);

    // Alert: Send SMS summary to staff/admin mobile
    if (sentCount > 0 || failCount > 0) {
      const alertMessage = `Defaulter Reminders Job Run Summary:\n- Sent: ${sentCount} reminders [${sentDetails.join(', ')}]\n- Failed: ${failCount}\n- Skipped: ${skippedCount}`;
      try {
        await sendBackgroundSms({
          macroUrl: MACRODROID_URL,
          phone: "919925997750",
          message: alertMessage,
        });
        logger.info("Admin alert SMS sent successfully.");
      } catch (alertErr) {
        logger.error("Error sending admin alert SMS:", alertErr.message);
      }
    }
  } catch (error) {
    logger.error("Error processing weekly defaulter payment reminders:", error);
  }
}

/**
 * Helper to process automated background daytime follow-ups for staff tasks.
 * Evaluates pending/due tasks twice daily (e.g. at 11:00 AM and 4:00 PM / 16:00 IST),
 * strictly within safe daytime hours (9:00 AM – 8:00 PM IST).
 */
async function processStaffTasksBackgroundFollowUp(db, currentHour, currentDayOfWeek = null) {
  try {
    const configRef = db.collection('config').doc('staffTasksFollowUp')
    const configDoc = await configRef.get()
    const rawConfig = configDoc.exists ? configDoc.data() : {}
    const config = normalizeStaffTasksFollowUpConfig(rawConfig)

    const windowCheck = isStaffTaskReminderWindow(config, currentHour, currentDayOfWeek)
    if (!windowCheck.allowed) {
      logger.info(`Staff Tasks Follow-Up: Skipping (${windowCheck.reason}) at ${currentHour}:00 IST.`)
      return
    }

    // Fetch active tasks in 'Jobs'
    const jobsSnap = await db.collection('Jobs').where('stage', 'in', ['new', 'due']).get()
    if (jobsSnap.empty) {
      logger.info('Staff Tasks Follow-Up: No pending/due tasks found. Skipping.')
      return
    }

    const now = new Date()
    let followedUpCount = 0

    for (const jobDoc of jobsSnap.docs) {
      const job = jobDoc.data() || {}
      const { eligible, dueDateStr } = isStaffTaskEligibleForReminder(job, config, now)
      if (!eligible) continue

      const followUpCount = Number(job.followUpCount || 0)
      const message = buildStaffTaskFollowUpMessage(job, followUpCount, dueDateStr)
      const staffName = job.assignedStaffName || (job.assignedTo === 'hiteshbhai' ? 'Hiteshbhai' : 'Nilesh')
      const staffPhone = job.staffPhone || (job.assignedTo === 'hiteshbhai' ? '7778077617' : '7990943652')

      let appSent = false
      let smsSent = false
      try {
        if (config.channels === 'both' || config.channels === 'app') {
          const appRes = await dispatchStaffTaskAppNotification(db, admin.messaging(), admin, {
            jobId: jobDoc.id,
            job,
            title: followUpCount >= 2 ? 'Urgent Task Reminder' : 'Task Reminder',
            body: message,
            tag: 'staff-task',
          })
          appSent = (appRes.notificationDocIds?.length || 0) > 0 || (appRes.tokensNotified || 0) > 0
        }

        if (config.channels === 'both' || config.channels === 'sms') {
          await sendBackgroundSms({
            macroUrl: MACRODROID_URL,
            phone: staffPhone,
            message,
          })
          smsSent = true
        }

        if (!appSent && !smsSent) continue

        const newFollowCount = followUpCount + 1
        const channelTag =
          appSent && smsSent
            ? 'system_auto_app_and_sms'
            : appSent
              ? 'system_auto_app'
              : 'system_background_sms'

        await jobDoc.ref.update({
          followUpCount: admin.firestore.FieldValue.increment(1),
          lastFollowUpAt: admin.firestore.FieldValue.serverTimestamp(),
          lastFollowUpMessage: message,
          followUpHistory: admin.firestore.FieldValue.arrayUnion({
            timestamp: new Date().toISOString(),
            message,
            channel: channelTag,
            followUpNumber: newFollowCount,
            sentAt: `${currentHour}:00 IST`,
            sender: 'System Auto Reminder',
          }),
          stage: 'due',
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        })

        followedUpCount++
        logger.info(
          `Staff task auto reminder #${newFollowCount} (${channelTag}) sent to ${staffName}: "${message}"`,
        )
      } catch (err) {
        logger.error(`Error sending staff task follow-up for job ${jobDoc.id}:`, err)
      }
    }

    await recordSchedulerRun(db, 'staffTasksFollowUp', {
      sentCount: followedUpCount,
      status: followedUpCount > 0 ? 'sent' : 'no_due_tasks',
    })
    logger.info(`Staff Tasks Follow-Up completed: Sent ${followedUpCount} follow-up(s).`)
  } catch (error) {
    logger.error('Error in processStaffTasksBackgroundFollowUp:', error)
  }
}

exports.onStaffTaskCreated = onDocumentCreated(
  {
    document: 'Jobs/{jobId}',
    region: 'asia-south1',
  },
  async (event) => {
    const snap = event.data
    if (!snap) return
    const job = snap.data() || {}
    if (job.notifyViaApp === false || job.stage === 'complete' || job.stage === 'archived') {
      return
    }
    const db = admin.firestore()
    let dueDateStr = ''
    if (job.dueDate) {
      const due = job.dueDate.toDate ? job.dueDate.toDate() : new Date(job.dueDate)
      if (!Number.isNaN(due.getTime())) {
        dueDateStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(due)
      }
    }
    const body = buildStaffTaskAssignmentBody(job, dueDateStr)
    const result = await dispatchStaffTaskAppNotification(db, admin.messaging(), admin, {
      jobId: event.params.jobId,
      job,
      title: job.isFollowUp ? 'Follow-up Task Assigned' : 'New Task Assigned',
      body,
      tag: 'staff-task',
    })
    if (result?.targetInfo?.uids?.length > 0 && !job.assignedUserId) {
      await snap.ref.update({
        assignedUserId: result.targetInfo.uids[0],
        ...(result.targetInfo.email && !job.assignedLoginEmail
          ? { assignedLoginEmail: result.targetInfo.email }
          : {}),
      }).catch(() => {})
    }
  },
)

exports.onStaffTaskUpdated = onDocumentUpdated(
  {
    document: 'Jobs/{jobId}',
    region: 'asia-south1',
  },
  async (event) => {
    const before = event.data?.before?.data() || {}
    const after = event.data?.after?.data() || {}
    const db = admin.firestore()

    if (before.stage !== 'complete' && after.stage === 'complete') {
      const staffName = after.assignedStaffName || after.assignedTo || 'Staff'
      const taskText = String(after.text || '').trim()
      await sendNotificationToAdmins(
        `✅ Task completed by ${staffName}: ${taskText}`,
        'Staff Task Completed',
        `✅ ${staffName} completed task: ${taskText}`,
        'staff-task',
      )
      return
    }

    if (
      before.assignedTo !== after.assignedTo &&
      after.stage !== 'complete' &&
      after.stage !== 'archived' &&
      after.notifyViaApp !== false
    ) {
      let dueDateStr = ''
      if (after.dueDate) {
        const due = after.dueDate.toDate ? after.dueDate.toDate() : new Date(after.dueDate)
        if (!Number.isNaN(due.getTime())) {
          dueDateStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(due)
        }
      }
      const body = buildStaffTaskAssignmentBody(after, dueDateStr)
      await dispatchStaffTaskAppNotification(db, admin.messaging(), admin, {
        jobId: event.params.jobId,
        job: after,
        title: 'Task Assigned to You',
        body,
        tag: 'staff-task',
      })
    }
  },
)

/**
 * Unified Hourly SMS Scheduler
 * Runs hourly from 9 AM to 10 PM India Time (0 9-22 * * *).
 * Centralizes all background scheduled SMS notifications.
 */
exports.hourlySmsScheduler = onSchedule(
  {
    schedule: "0 8-22 * * *",
    region: "asia-south1",
    timeZone: "Asia/Kolkata",
    retryCount: 2,
  },
  async (_event) => {
    logger.info("Starting unified hourly SMS scheduler...");
    const db = admin.firestore();

    try {
      const now = new Date();
      
      const hourFormatter = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Kolkata",
        hour: "numeric",
        hour12: false
      });
      const currentHour = parseInt(hourFormatter.format(now), 10);

      const weekdayFormatter = new Intl.DateTimeFormat("en-US", {
        timeZone: "Asia/Kolkata",
        weekday: "short"
      });
      const dayName = weekdayFormatter.format(now);
      const dayMap = { "Sun": 0, "Mon": 1, "Tue": 2, "Wed": 3, "Thu": 4, "Fri": 5, "Sat": 6 };
      const currentDayOfWeek = dayMap[dayName];

      logger.info(`Current local time in India: Weekday ${currentDayOfWeek} (${dayName}), Hour ${currentHour}:00`);

      // Run active reminder checkers concurrently
      await Promise.all([
        processRegularClientReminders(db, currentHour, currentDayOfWeek),
        processDefaulterPaymentReminders(db, currentHour, currentDayOfWeek),
        processDailyStockReportToNilesh(db, currentHour, currentDayOfWeek),
        processDefaulterAlertToStaff(db, currentHour, currentDayOfWeek),
        processDailyGreetings(db, currentHour),
        processDailyExpenseReport(db, currentHour),
        processRecurringExpenses(db, currentHour),
        processDynamicLeadDiscovery(db, currentHour, currentDayOfWeek),
        processStaffTasksBackgroundFollowUp(db, currentHour, currentDayOfWeek)
      ]);

      logger.info("Unified hourly SMS scheduler completed.");
    } catch (error) {
      logger.error("Error running unified hourly SMS scheduler:", error);
    }
  }
);

const WATER_SKU_LABELS = [
  'Anjani 200ml',
  'Bailey 250ml',
  'Bailey 500ml',
  'Bailey 1 Liter',
  'Bailey 2 Liter',
  'Bisleri 200ml',
  'Bisleri 1 Liter',
  'Rushi 500ml',
  'Rushi 1 Liter',
];

function resolveSkuLabel(rawSku) {
  const norm = String(rawSku || '').trim().toLowerCase();
  if (!norm) return 'Anjani 200ml';

  for (const label of WATER_SKU_LABELS) {
    if (label.toLowerCase() === norm) return label;
  }

  if (norm.includes('bisleri')) {
    if (norm.includes('200')) return 'Bisleri 200ml';
    return 'Bisleri 1 Liter';
  }

  if (norm.includes('rushi')) {
    if (norm.includes('500') || norm.includes('half') || norm.includes('aadho')) return 'Rushi 500ml';
    return 'Rushi 1 Liter';
  }

  if (norm.includes('anjani') || norm.includes('petli') || norm.includes('patli')) {
    return 'Anjani 200ml';
  }

  if (norm.includes('bailey')) {
    if (norm.includes('250')) return 'Bailey 250ml';
    if (norm.includes('500')) return 'Bailey 500ml';
    if (norm.includes('2 l') || norm.includes('2l') || norm.includes('2 liter')) return 'Bailey 2 Liter';
    if (norm.includes('1 l') || norm.includes('1l') || norm.includes('1 liter')) return 'Bailey 1 Liter';
  }

  if (norm.includes('500')) return 'Bailey 500ml';
  if (norm.includes('250')) return 'Bailey 250ml';
  if (norm.includes('2 l') || norm.includes('2l')) return 'Bailey 2 Liter';
  if (norm.includes('1 l') || norm.includes('1l')) return 'Bailey 1 Liter';
  if (norm.includes('200')) return 'Anjani 200ml';

  return 'Anjani 200ml';
}

function getStockEntryTimestamp(raw) {
  const val = raw.createdAt || raw.date;
  if (!val) return 0;
  if (typeof val.toMillis === 'function') return val.toMillis();
  if (typeof val._seconds === 'number') return val._seconds * 1000;
  if (typeof val.seconds === 'number') return val.seconds * 1000;
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'string') {
    const ddmmyyyy = val.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (ddmmyyyy) {
      return new Date(`${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}T00:00:00+05:30`).getTime();
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
      return new Date(`${val}T00:00:00+05:30`).getTime();
    }
    const t = new Date(val).getTime();
    return isNaN(t) ? 0 : t;
  }
  return 0;
}

/**
 * Helper to process Daily Stock Report summary to Nilesh
 */
async function processDailyStockReportToNilesh(db, currentHour, currentDayOfWeek) {
  try {
    const configRef = db.collection('config').doc('stockReminder');
    const configDoc = await configRef.get();

    // Default configuration if document doesn't exist
    let enabled = true;
    let configHour = 21; // Default to 9:00 PM
    let days = [0, 1, 2, 3, 4, 5, 6]; // Every day

    if (configDoc.exists) {
      const configData = configDoc.data();
      enabled = !!configData.enabled;
      configHour = parseInt(configData.hour, 10);
      days = Array.isArray(configData.days) ? configData.days : days;
    }

    if (!enabled) {
      logger.info("Stock Summary: Daily stock summary is disabled in config. Skipping.");
      return;
    }

    // Check if today matches configured weekdays
    if (!days.includes(currentDayOfWeek)) {
      logger.info(`Stock Summary: Today (weekday ${currentDayOfWeek}) is not in the configured days [${days.join(', ')}]. Skipping.`);
      return;
    }

    // Check if current hour matches configured hour
    if (currentHour !== configHour) {
      logger.info(`Stock Summary: Current hour (${currentHour}) does not match configured hour (${configHour}). Skipping.`);
      return;
    }

    logger.info('Stock Summary: Generating daily stock report...');

    // Calculate start of today in India timezone (Asia/Kolkata)
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    });
    const parts = formatter.formatToParts(new Date());
    const year = parts.find((p) => p.type === 'year').value;
    const month = parts.find((p) => p.type === 'month').value.padStart(2, '0');
    const day = parts.find((p) => p.type === 'day').value.padStart(2, '0');

    const indiaDateStr = `${year}-${month}-${day}`;
    const startOfTodayIndia = new Date(`${indiaDateStr}T00:00:00.000+05:30`);
    const startOfTodayMs = startOfTodayIndia.getTime();
    const endOfTodayMs = startOfTodayMs + 24 * 60 * 60 * 1000;

    // 1. Fetch ALL stock entries to calculate true closing balance directly from ledger
    const allStockSnap = await db.collection('stock').get();

    const bySku = {};
    WATER_SKU_LABELS.forEach((label) => {
      bySku[label] = 0;
    });

    let closingStock = 0;
    let additions = 0;
    let dispatches = 0;
    const stockListToday = [];

    allStockSnap.forEach((doc) => {
      const raw = doc.data() || {};
      const hasLegacy = raw.produced !== undefined || raw.delivered !== undefined;
      let qty = 0;
      if (hasLegacy && raw.qty === undefined) {
        qty = (Number(raw.produced) || 0) - (Number(raw.delivered) || 0);
      } else {
        qty = Number(raw.qty || raw.boxes || raw.quantity) || 0;
      }

      closingStock += qty;

      const skuLabel = resolveSkuLabel(raw.sku || raw.product || 'Anjani 200ml');
      bySku[skuLabel] = (bySku[skuLabel] || 0) + qty;

      const entryTime = getStockEntryTimestamp(raw);
      const rawDateStr = typeof raw.date === 'string' ? raw.date : '';
      const isToday =
        (entryTime >= startOfTodayMs && entryTime < endOfTodayMs) ||
        rawDateStr === indiaDateStr ||
        rawDateStr.startsWith(indiaDateStr);

      if (isToday) {
        if (qty > 0) {
          additions += qty;
        } else if (qty < 0) {
          dispatches += Math.abs(qty);
        }
        stockListToday.push({
          id: doc.id,
          qty: Math.abs(qty),
          narration: String(raw.narration || ''),
        });
      }
    });

    // 2. Persist auto-reconciled stock summary so meta/stockSummary is 100% refreshed in Firestore
    await db.collection('meta').doc('stockSummary').set(
      {
        totalQty: closingStock,
        bySku,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        lastAutoSyncedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    logger.info(`Stock Summary: Auto-refreshed meta/stockSummary with totalQty=${closingStock}`);

    // 3. Exit early if there are no stock movements today (no movements)
    if (stockListToday.length === 0) {
      logger.info(`Stock Summary: No stock additions or dispatches found for today (${indiaDateStr}). meta/stockSummary refreshed. Skipping report SMS.`);
      return;
    }

    // 4. Calculate starting stock directly from reconciled closing stock
    const startingStock = closingStock - additions + dispatches;

    // 5. Difference analysis (filtered locally to bypass index requirements)
    const ordersSnap = await db
      .collection('orders')
      .where('date', '==', indiaDateStr)
      .get();

    const deliveredOrders = [];
    ordersSnap.forEach((doc) => {
      const data = doc.data();
      if ((data.status || '').toLowerCase() === 'delivered') {
        deliveredOrders.push({
          id: doc.id,
          orderId: data.orderId || doc.id,
          ...data,
        });
      }
    });

    let differencesCount = 0;
    deliveredOrders.forEach((order) => {
      const match = stockListToday.find(
        (se) => se.narration.includes(order.orderId) || se.narration.includes(order.id),
      );
      if (!match) {
        differencesCount++;
      }
    });

    // 6. Format SMS message (kept concise to remain under 160 character limit)
    const message = `Anjani Stock Report (${indiaDateStr}): Closing: ${closingStock} boxes. (Start: ${startingStock}, Add: +${additions}, Disp: -${dispatches}). Diff: ${differencesCount}.`;

    logger.info(`Stock Summary: Sending stock report to Nilesh: ${message}`);

    // 7. Send via Macrodroid webhook using standardized sendBackgroundSms helper
    try {
      await sendBackgroundSms({
        macroUrl: MACRODROID_URL,
        phone: STAFF_MOBILE,
        message,
      });
      await recordSchedulerRun(db, 'stockReminder', { sentCount: 1, status: 'sent' });
      logger.info(`Stock Summary: Stock report SMS successfully sent to Nilesh for ${indiaDateStr}.`);
    } catch (err) {
      await recordSchedulerRun(db, 'stockReminder', { sentCount: 0, status: 'failed' });
      logger.error(`Stock Summary: Failed to send stock report webhook: ${err.message}`);
    }
  } catch (error) {
    logger.error("Error processing daily stock report to Nilesh:", error);
  }
}

/**
 * Helper to process Defaulter Staff Alert to Nilesh (or staff)
 * Queries all defaulter customers with outstanding > 0, formats a list,
 * and sends an instruction SMS to STAFF_MOBILE.
 */
async function processDefaulterAlertToStaff(db, currentHour, currentDayOfWeek) {
  try {
    const configRef = db.collection('config').doc('defaulterStaffAlert');
    const configDoc = await configRef.get();

    // Default configuration if document doesn't exist
    let enabled = true;
    let configHour = 11; // Default to 11:00 AM
    let days = [6]; // Default to Saturday

    if (configDoc.exists) {
      const configData = configDoc.data();
      enabled = typeof configData.enabled === 'boolean' ? configData.enabled : enabled;
      configHour = configData.hour !== undefined ? parseInt(configData.hour, 10) : configHour;
      days = Array.isArray(configData.days) ? configData.days : days;
    }

    if (!enabled) {
      logger.info("Defaulter Staff Alert: Disabled in config. Skipping.");
      return;
    }

    // Check if today matches configured weekdays
    if (!days.includes(currentDayOfWeek)) {
      logger.info(`Defaulter Staff Alert: Today (weekday ${currentDayOfWeek}) is not in the configured days [${days.join(', ')}]. Skipping.`);
      return;
    }

    // Check if current hour matches configured hour
    if (currentHour !== configHour) {
      logger.info(`Defaulter Staff Alert: Current hour (${currentHour}) does not match configured hour (${configHour}). Skipping.`);
      return;
    }

    logger.info("Defaulter Staff Alert: Querying defaulter clients...");

    const snapshot = await db
      .collection('customers')
      .where('isDefaulter', '==', true)
      .get();

    if (snapshot.empty) {
      logger.info("Defaulter Staff Alert: No defaulters found. Skipping.");
      return;
    }

    const defaultersList = [];
    snapshot.forEach((doc) => {
      const data = doc.data();
      const name = data.name || "Customer";
      const outstanding = Number(data.outstanding || 0);
      if (outstanding > 0) {
        defaultersList.push({ name, outstanding });
      }
    });

    if (defaultersList.length === 0) {
      logger.info("Defaulter Staff Alert: No defaulters with outstanding balance > 0. Skipping.");
      return;
    }

    // Format list: "[Name]: Rs [Amount]"
    // Instruction: "Nilesh, call these defaulters to ask for payment & report back:\n[Name]: Rs [Amount]..."
    const listLines = defaultersList.map(c => `${c.name}: Rs ${c.outstanding}`).join('\n');
    const message = `Nilesh, call these defaulters to ask for payment & report back:\n${listLines}`;

    logger.info(`Defaulter Staff Alert: Sending SMS to Nilesh: ${message}`);

    try {
      await sendBackgroundSms({
        macroUrl: MACRODROID_URL,
        phone: STAFF_MOBILE,
        message,
      });
      await recordSchedulerRun(db, 'defaulterStaffAlert', { sentCount: defaultersList.length, status: 'sent' });
      logger.info("Defaulter Staff Alert: Message successfully sent to Nilesh.");
    } catch (err) {
      await recordSchedulerRun(db, 'defaulterStaffAlert', { sentCount: 0, status: 'failed' });
      logger.error(`Defaulter Staff Alert: Failed to send SMS to Nilesh: ${err.message}`);
    }
  } catch (error) {
    logger.error("Error processing defaulter alert to staff:", error);
  }
}

/**
 * Helper to process daily Birthday and Anniversary greetings.
 * Runs at the configured hour and sends messages if matches today's date in India.
 */
async function processDailyGreetings(db, currentHour) {
  try {
    const configRef = db.collection('config').doc('greetingsConfig');
    const configDoc = await configRef.get();

    // Default configuration if document doesn't exist
    let enabled = true;
    let configHour = 10; // Default to 10:00 AM
    let birthdayTemplate = "Happy Birthday {name}! Wishing you a wonderful day filled with joy, health, and success. - Anjani Water";
    let anniversaryTemplate = "Happy Wedding Anniversary {name}! Wishing you both a lifetime of love, happiness, and companionship. - Anjani Water";

    if (configDoc.exists) {
      const configData = configDoc.data();
      enabled = typeof configData.enabled === 'boolean' ? configData.enabled : enabled;
      configHour = configData.hour !== undefined ? parseInt(configData.hour, 10) : configHour;
      birthdayTemplate = configData.birthdayTemplate || birthdayTemplate;
      anniversaryTemplate = configData.anniversaryTemplate || anniversaryTemplate;
    }

    if (!enabled) {
      logger.info("Daily Greetings: Disabled in config. Skipping.");
      return;
    }

    // Check if current hour matches configured hour
    if (currentHour !== configHour) {
      logger.info(`Daily Greetings: Current hour (${currentHour}) does not match configured hour (${configHour}). Skipping.`);
      return;
    }

    logger.info("Daily Greetings: Checking birthdays and anniversaries...");

    // Get current date in India timezone (Asia/Kolkata)
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    });
    const parts = formatter.formatToParts(new Date());
    const currentYear = parseInt(parts.find(p => p.type === 'year').value, 10);
    const month = parts.find(p => p.type === 'month').value.padStart(2, '0');
    const day = parts.find(p => p.type === 'day').value.padStart(2, '0');
    const todayMonthDay = `${month}-${day}`; // e.g. "06-04"

    const snapshot = await db.collection('celebrations').get();
    if (snapshot.empty) {
      logger.info("Daily Greetings: No celebrators found. Exiting.");
      return;
    }

    let greetingsSentCount = 0;
    const promises = snapshot.docs.map(async (docSnap) => {
      const data = docSnap.data();
      const name = data.name || 'Friend';
      const phone = data.phone;
      const birthday = data.birthday || '';
      const anniversary = data.anniversary || '';
      const lastSentBirthdayYear = data.lastSentBirthdayYear || 0;
      const lastSentAnniversaryYear = data.lastSentAnniversaryYear || 0;

      if (!phone) return;

      const birthdayMD = birthday ? (birthday.length === 5 ? birthday : birthday.substring(5)) : '';
      const anniversaryMD = anniversary ? (anniversary.length === 5 ? anniversary : anniversary.substring(5)) : '';

      const updates = {};

      // Check Birthday
      if (birthdayMD === todayMonthDay && lastSentBirthdayYear !== currentYear) {
        const message = birthdayTemplate.replace('{name}', name);
        logger.info(`Daily Greetings: Sending Birthday greeting to ${name} (${phone}): ${message}`);
        try {
          await sendBackgroundSms({
            macroUrl: MACRODROID_URL,
            phone,
            message,
          });
          updates.lastSentBirthdayYear = currentYear;
          greetingsSentCount++;
        } catch (err) {
          logger.error(`Daily Greetings: Failed to send birthday greeting to ${name}: ${err.message}`);
        }
      }

      // Check Anniversary
      if (anniversaryMD === todayMonthDay && lastSentAnniversaryYear !== currentYear) {
        const message = anniversaryTemplate.replace('{name}', name);
        logger.info(`Daily Greetings: Sending Anniversary greeting to ${name} (${phone}): ${message}`);
        try {
          await sendBackgroundSms({
            macroUrl: MACRODROID_URL,
            phone,
            message,
          });
          updates.lastSentAnniversaryYear = currentYear;
          greetingsSentCount++;
        } catch (err) {
          logger.error(`Daily Greetings: Failed to send anniversary greeting to ${name}: ${err.message}`);
        }
      }

      // If any greeting was sent, update the tracking years in database
      if (Object.keys(updates).length > 0) {
        await docSnap.ref.update(updates);
      }
    });

    await Promise.all(promises);
    await recordSchedulerRun(db, 'greetingsConfig', {
      sentCount: greetingsSentCount,
      status: greetingsSentCount > 0 ? 'sent' : 'no_celebrations_today',
    });
    logger.info("Daily Greetings processing completed.");
  } catch (error) {
    logger.error("Error processing daily greetings:", error);
  }
}

/**
 * Helper to process Daily Expense summary to Nilesh / Admin in the evening (9:00 PM IST)
 */
async function processDailyExpenseReport(db, currentHour) {
  if (currentHour !== 21) {
    return; // Only run at 9:00 PM local India Time
  }

  try {
    logger.info("Daily Expense Report: Processing evening expense summary...");
    const now = new Date();
    
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    });
    
    const parts = formatter.formatToParts(now);
    const year = parts.find(p => p.type === 'year').value;
    const month = parts.find(p => p.type === 'month').value;
    const day = parts.find(p => p.type === 'day').value;

    const istStartStr = `${year}-${month}-${day}T00:00:00+05:30`;
    const istEndStr = `${year}-${month}-${day}T23:59:59+05:30`;
    
    const startTimestamp = admin.firestore.Timestamp.fromDate(new Date(istStartStr));
    const endTimestamp = admin.firestore.Timestamp.fromDate(new Date(istEndStr));

    const expenseSnap = await db.collection('expenses')
      .where('date', '>=', startTimestamp)
      .where('date', '<=', endTimestamp)
      .get();

    if (expenseSnap.empty) {
      logger.info("Daily Expense Report: No expenses recorded today. Sending reminder to owner.");
      const ownerUid = '99sjK9Fgn4Y6jv4tZiIsTOoGVLm1';
      await sendNotificationToUser(
        ownerUid,
        "Reminder: You haven't recorded any expenses today. Please open the app and log them if any.",
        "Daily Expense Reminder",
        "expense-reminder"
      );
      return;
    }

    let totalAmount = 0;
    const categoryBreakdown = {};

    expenseSnap.forEach((doc) => {
      const exp = doc.data();
      const amt = Number(exp.amount || 0);
      totalAmount += amt;

      const cat = exp.category || 'Miscellaneous';
      categoryBreakdown[cat] = (categoryBreakdown[cat] || 0) + amt;
    });

    const breakdownStr = Object.entries(categoryBreakdown)
      .map(([cat, amt]) => `${cat}: ₹${amt}`)
      .join(', ');

    const notificationMessage = `Today's Expense Summary: Total: ₹${totalAmount}. Breakdown: ${breakdownStr}.`;

    // Broadcast push/in-app notification strictly to admins
    await sendNotificationToAdmins(notificationMessage, 'Daily Expense Summary', null, 'daily-expense-summary');
    logger.info("Daily Expense Report: FCM notification successfully sent to admin.");
  } catch (error) {
    logger.error("Error processing daily expense report:", error);
  }
}

/**
 * Helper to process recurring expenses daily at 9:00 AM IST
 */
async function processRecurringExpenses(db, currentHour) {
  if (currentHour !== 9) {
    return; // Only run at 9:00 AM local India Time
  }

  try {
    logger.info("Recurring Expenses: Processing daily templates...");
    const now = new Date();
    
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    });
    
    const parts = formatter.formatToParts(now);
    const year = parts.find(p => p.type === 'year').value;
    const month = parts.find(p => p.type === 'month').value;
    const day = parts.find(p => p.type === 'day').value;
    const todayStr = `${year}-${month}-${day}`;

    // Get all active templates
    const snapshot = await db.collection('recurringExpenses')
      .where('status', '==', 'active')
      .get();

    if (snapshot.empty) {
      logger.info("Recurring Expenses: No active templates found.");
      return;
    }

    const batch = db.batch();
    let generatedCount = 0;

    snapshot.forEach((doc) => {
      const template = doc.data();
      const templateId = doc.id;
      const occurrenceDateStr = template.nextOccurrenceDate;

      if (!occurrenceDateStr || occurrenceDateStr > todayStr) {
        return;
      }

      generatedCount++;

      // 1. Create the new expense entry
      const expenseRef = db.collection('expenses').doc();
      const expenseData = {
        amount: Number(template.amount),
        category: template.category,
        note: template.note || '',
        date: admin.firestore.Timestamp.fromDate(new Date(`${occurrenceDateStr}T10:00:00+05:30`)),
        recurringTemplateId: templateId,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      };
      
      batch.set(expenseRef, expenseData);

      // 2. Calculate the next occurrence date
      const occurrenceDate = new Date(`${occurrenceDateStr}T12:00:00`); // Use noon to avoid timezone shift
      let nextDate = new Date(occurrenceDate);

      if (template.frequency === 'weekly') {
        nextDate.setDate(nextDate.getDate() + 7);
      } else if (template.frequency === 'monthly') {
        nextDate.setMonth(nextDate.getMonth() + 1);
      } else if (template.frequency === 'yearly') {
        nextDate.setFullYear(nextDate.getFullYear() + 1);
      } else {
        nextDate.setMonth(nextDate.getMonth() + 1);
      }

      const nextYear = nextDate.getFullYear();
      const nextMonth = String(nextDate.getMonth() + 1).padStart(2, '0');
      const nextDay = String(nextDate.getDate()).padStart(2, '0');
      const nextOccurrenceStr = `${nextYear}-${nextMonth}-${nextDay}`;

      // 3. Update the template document
      const templateRef = db.collection('recurringExpenses').doc(templateId);
      batch.update(templateRef, {
        nextOccurrenceDate: nextOccurrenceStr,
        lastGeneratedDate: occurrenceDateStr,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      logger.info(`Recurring Expenses: Generated expense for template "${template.note}" (${templateId}) for date ${occurrenceDateStr}. Next: ${nextOccurrenceStr}`);
    });

    if (generatedCount > 0) {
      await batch.commit();
      logger.info(`Recurring Expenses: Successfully generated ${generatedCount} expenses.`);
    } else {
      logger.info("Recurring Expenses: No pending occurrences due today.");
    }
  } catch (error) {
    logger.error("Error processing recurring expenses:", error);
  }
}

/**
 * Helper to dynamically discover new B2B leads using targeted Bailey Water key customer
 * corridors (Ajwa Road, Waghodia Road, Kapurai, Parivar Char Rasta, Mahavir Char Rasta -
 * Restaurants, Dhabas & Snacks outlets).
 */
async function processDynamicLeadDiscovery(
  db,
  currentHour,
  currentDayOfWeek,
  bypassScheduleCheck = false,
  runtimeConfig = null,
) {
  try {
    const configRef = db.collection('config').doc('leadDiscoveryConfig');
    const configDoc = await configRef.get();

    let config = {
      enabled: true,
      hour: 9,
      days: [1], // Monday default
      mode: 'auto',
      targetProduct: 'Anjani 200ml Packaged Drinking Water',
      cities: ['Vadodara'],
      corridors: [
        'Alkapuri & Race Course',
        'Gotri & Sevasi',
        'Manjalpur & Makarpura',
        'Sama & Karelibaug',
        'Ajwa Road',
        'Waghodia Road',
      ],
      categories: [
        'Caterers & Wedding Event Planners',
        'Banquet Halls & Party Plots',
        'Restaurants & Dining',
        'Snacks & Farsan Outlets',
      ],
      searchKeywords: [],
    };

    if (configDoc.exists) {
      config = Object.assign(config, configDoc.data());
    }

    if (runtimeConfig && typeof runtimeConfig === 'object') {
      config = Object.assign(config, runtimeConfig);
    }

    if (!config.enabled && !bypassScheduleCheck) {
      return { skipped: true, reason: 'disabled' };
    }

    // Determine current local time in India (Asia/Kolkata)
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "numeric",
      day: "2-digit",
    });
    const parts = formatter.formatToParts(now);
    const currentMonth = parseInt(parts.find((p) => p.type === 'month').value, 10);
    const year = parts.find((p) => p.type === 'year').value;
    const monthStr = String(currentMonth).padStart(2, '0');
    const day = parts.find((p) => p.type === 'day').value;
    const todayStr = `${year}-${monthStr}-${day}`;

    if (!bypassScheduleCheck) {
      // Check hour
      if (currentHour !== Number(config.hour)) {
        return { skipped: true, reason: 'hour_mismatch' };
      }

      // Avoid running multiple times on the same date unless bypassed
      if (config.lastRunDate === todayStr) {
        logger.info(`Dynamic Lead Discovery: Already executed today (${todayStr}). Skipping.`);
        return { skipped: true, reason: 'already_run_today' };
      }
    }

    let activeDays = Array.isArray(config.days) ? config.days : [1];
    if (!bypassScheduleCheck && !activeDays.includes(currentDayOfWeek)) {
      return { skipped: true, reason: 'day_not_active' };
    }

    let targetCount = 8;
    if (config.mode === 'aggressive') {
      targetCount = 12;
    } else if (config.mode === 'normal') {
      targetCount = 5;
    }

    const targetProduct =
      config.targetProduct === 'Bailey Packaged Drinking Water'
        ? 'Bailey Packaged Drinking Water'
        : 'Anjani 200ml Packaged Drinking Water';
    const isBaileyRadar = targetProduct.toLowerCase().includes('bailey');
    const isMarriageSeason = [11, 12, 1, 2, 4, 5, 6].includes(currentMonth);
    const defaultVadodaraCorridors = [
      'Alkapuri & Race Course',
      'Gotri & Sevasi',
      'Manjalpur & Makarpura',
      'Sama & Karelibaug',
      'Ajwa Road',
      'Waghodia Road',
    ];
    const requestedCorridor =
      runtimeConfig && typeof runtimeConfig.corridor === 'string'
        ? runtimeConfig.corridor.trim()
        : '';
    const requestedCorridorLower = requestedCorridor.toLowerCase();

    const cities = Array.isArray(config.cities)
      ? [
          ...new Set(
            config.cities
              .map((city) => String(city || '').trim().slice(0, 60))
              .filter(Boolean),
          ),
        ].slice(0, 20)
      : ['Vadodara'];
    if (cities.length === 0) cities.push('Vadodara');

    let corridors =
      Array.isArray(config.corridors) && config.corridors.length > 0
        ? config.corridors
        : defaultVadodaraCorridors;
    if (requestedCorridor && requestedCorridorLower !== 'all' && requestedCorridorLower !== 'vadodara') {
      corridors = [requestedCorridor];
    } else if (requestedCorridorLower === 'vadodara') {
      corridors = defaultVadodaraCorridors;
    }
    const vadodaraAreas = cities.some((city) => city.toLowerCase() === 'vadodara')
      ? corridors
      : [];

    const marriageCategories = [
      'Caterers & Wedding Event Planners',
      'Banquet Halls & Party Plots',
    ];
    let categories =
      Array.isArray(config.categories) && config.categories.length > 0
        ? config.categories
            .map((category) => String(category || '').trim().slice(0, 100))
            .filter(Boolean)
            .slice(0, 30)
        : [...marriageCategories, 'Restaurants & Dining', 'Snacks & Farsan Outlets'];
    if (runtimeConfig && Array.isArray(runtimeConfig.categories) && runtimeConfig.categories.length > 0) {
      categories = runtimeConfig.categories
        .map((category) => String(category || '').trim().slice(0, 100))
        .filter(Boolean)
        .slice(0, 30);
    } else if (runtimeConfig && typeof runtimeConfig.categories === 'string' && runtimeConfig.categories.trim()) {
      categories = runtimeConfig.categories
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
    } else if (isMarriageSeason) {
      // Prioritize selected event categories without restoring categories the owner removed.
      categories = [
        ...categories.filter((category) => marriageCategories.includes(category)),
        ...categories.filter((category) => !marriageCategories.includes(category)),
      ];
    }
    const searchKeywords = Array.isArray(config.searchKeywords)
      ? config.searchKeywords
          .map((keyword) => String(keyword || '').trim())
          .filter(Boolean)
          .slice(0, 20)
      : []

    const seasonName = isMarriageSeason
      ? `Marriage Season Event Water Buyers Radar (${cities.join(', ')})`
      : `${targetProduct} Lead Radar (${cities.join(', ')})`;
    const corridorsStr = vadodaraAreas.join(', ');
    const citiesStr = cities.join(', ');
    const categoriesStr = categories.join(', ');

    logger.info(`Dynamic Lead Discovery: Starting ${seasonName} (Target: ${targetCount} leads)...`);

    const prompt = `
Search Google for real, verified businesses in categories: "${categoriesStr}" located in these cities in India: ${citiesStr}.${corridorsStr ? ` For Vadodara, prioritize these selected areas: ${corridorsStr}.` : ''}
${searchKeywords.length ? `Also search for businesses matching each of these owner-configured category/location phrases: ${searchKeywords.map((keyword) => `"${keyword}"`).join(', ')}. Treat each phrase as an additional independent search target; use the location in that phrase even when it differs from the selected corridors.\n` : ''}
${isMarriageSeason ? 'PRIORITIZE Wedding/Marriage Caterers, Banquet Halls, and Party Plots that book bulk packaged water for events.\n' : ''}Find suitable buyers for ${targetProduct}.
Extract their verified 10-digit Indian mobile numbers (do NOT include landline numbers starting with 0265 or +91-265).
Return ONLY a raw JSON array containing up to ${targetCount} objects with the keys:
'name': Business, caterer, banquet hall, or venue name,
'mobile': clean 10-digit mobile number as a string,
'business_type': category (e.g. 'Caterer', 'Banquet Hall', 'Party Plot', 'Restaurant'),
'city': city from the requested city list,
'area': specific local area or corridor when available,
'notes': brief note mentioning suitability for ${targetProduct},
'relevance_score': number 1-10.
Do not include markdown codeblocks like \`\`\`json or backticks. Just the raw JSON array.`;

    let aiResponseText = '';
    try {
      const result = await generateWithGemini({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        tools: [{ googleSearch: {} }],
        generationConfig: {
          maxOutputTokens: 2000,
          temperature: 0.1,
        },
      });
      aiResponseText = result.candidates?.[0]?.content?.parts?.[0]?.text || result.text || '';
    } catch (toolErr) {
      logger.warn('Google Search tool failed, falling back to direct generateWithGemini:', toolErr);
      const fallbackResult = await generateWithGemini({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          maxOutputTokens: 2000,
          temperature: 0.2,
        },
      });
      aiResponseText = fallbackResult.candidates?.[0]?.content?.parts?.[0]?.text || fallbackResult.text || '';
    }

    let leads = [];
    try {
      let cleanedText = aiResponseText.trim();
      if (cleanedText.startsWith('```json')) cleanedText = cleanedText.substring(7);
      if (cleanedText.startsWith('```')) cleanedText = cleanedText.substring(3);
      if (cleanedText.endsWith('```')) cleanedText = cleanedText.substring(0, cleanedText.length - 3);
      leads = JSON.parse(cleanedText.trim());
    } catch (parseErr) {
      logger.error('Dynamic Lead Discovery: Failed to parse AI response into JSON:', aiResponseText, parseErr);
      return { success: false, error: 'Failed to parse AI response' };
    }

    if (!Array.isArray(leads)) {
      logger.warn('Dynamic Lead Discovery: AI response was not an array.', leads);
      return { success: false, error: 'AI response was not an array' };
    }

    logger.info(`Dynamic Lead Discovery: AI found ${leads.length} candidates.`);

    let addedCount = 0;
    const addedLeads = [];

    for (const lead of leads) {
      if (addedCount >= targetCount) break;

      if (lead.mobile && String(lead.mobile).length >= 10) {
        const cleanPhone = String(lead.mobile).replace(/\D/g, '');
        const last10 = cleanPhone.slice(-10);

        // Deduplication across leads, clients, and customers
        const [l1, l2, c1, c2, cust1, cust2] = await Promise.all([
          db.collection('leads').where('mobile', '==', last10).limit(1).get(),
          db.collection('leads').where('mobile', '==', '91' + last10).limit(1).get(),
          db.collection('clients').where('mobile', '==', last10).limit(1).get(),
          db.collection('clients').where('mobile', '==', '91' + last10).limit(1).get(),
          db.collection('customers').where('mobile', '==', last10).limit(1).get(),
          db.collection('customers').where('mobile', '==', '91' + last10).limit(1).get(),
        ]);

        if (l1.empty && l2.empty && c1.empty && c2.empty && cust1.empty && cust2.empty) {
          const leadDoc = {
            name: lead.name || 'Unknown Business',
            mobile: last10,
            business_type: lead.business_type || 'Restaurant / Snacks Outlet',
            city: lead.city || cities[addedCount % cities.length],
            area:
              lead.area ||
              (vadodaraAreas.length
                ? vadodaraAreas[addedCount % vadodaraAreas.length]
                : lead.city || cities[addedCount % cities.length]),
            target_product: targetProduct,
            source: isBaileyRadar ? 'Bailey_Water_Radar' : 'Anjani_Water_Radar',
            season: seasonName,
            notes:
              lead.notes ||
              `Potential buyer for ${targetProduct} at ${lead.area || lead.city || cities[0]}`,
            createdAt: new Date().toISOString(),
            Tag: null,
            relevance_score: lead.relevance_score || 9,
          };

          const returnedCity = String(lead.city || '').trim().toLowerCase();
          leadDoc.city = cities.find((city) => city.toLowerCase() === returnedCity) || cities[addedCount % cities.length];
          await db.collection('leads').add(leadDoc);
          addedCount++;
          addedLeads.push(leadDoc);
          logger.info(
            `Dynamic Lead Discovery: Added ${targetProduct} lead: ${lead.name} (${last10}) in ${lead.city || cities[0]}`,
          );
        } else {
          logger.info(`Dynamic Lead Discovery: Duplicate lead/client found for ${last10}. Skipping.`);
        }
      }
    }

    // Record the date so the hourly trigger does not repeat a completed run.
    await configRef.set(
      {
        lastRunDate: todayStr,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true },
    );

    return {
      success: true,
      addedCount,
      totalCandidates: leads.length,
      corridors,
      cities,
      leads: addedLeads,
    };
  } catch (error) {
    logger.error('Dynamic Lead Discovery: Error executing job:', error);
    return { success: false, error: error.message };
  }
}

// ============================================================================
// 🧠 AUTONOMOUS 24/7 AI FEEDBACK PROCESSOR & CONTINUOUS LEARNING ENGINE
// ============================================================================

/**
 * Autonomous Feedback Processor helper:
 * Evaluates owner feedback, attached screenshot (base64/dataUrl), and chat context
 * using Gemini 2.5 Flash via Vertex AI.
 * - Extracts persistent operational, slang, and error-correction rules into `aiMemories`.
 * - Executes direct database updates (e.g. marking client regular, adjusting rates).
 * - Records UI/card code blueprints for developer roadmap review.
 * - Updates `ai_feedbacks/{docId}` to 'completed'.
 * - Dispatches push & in-app notifications to owner.
 */
async function _processSingleFeedbackWithGemini(feedbackData, docId, db = admin.firestore()) {
  logger.info(`Autonomous AI: Starting processing for feedback ${docId}...`)

  const textMessage = feedbackData.message || ''
  const rawSnippet = feedbackData.rawSnippet || ''
  const feedbackType = feedbackData.type || 'general'
  const rating = feedbackData.rating || 'neutral'

  // Extract screenshot if provided (support base64 string or data URL)
  let imageBase64 = feedbackData.screenshotBase64 || ''
  let mimeType = 'image/jpeg'
  const urlCandidate = feedbackData.screenshotDataUrl || feedbackData.attachmentUrl || ''
  if (urlCandidate && typeof urlCandidate === 'string' && urlCandidate.startsWith('data:')) {
    const match = urlCandidate.match(/^data:([^;]+);base64,(.+)$/)
    if (match) {
      mimeType = match[1]
      imageBase64 = match[2]
    }
  } else if (typeof imageBase64 === 'string' && imageBase64.startsWith('data:')) {
    const match = imageBase64.match(/^data:([^;]+);base64,(.+)$/)
    if (match) {
      mimeType = match[1]
      imageBase64 = match[2]
    }
  }

  // Fetch contextual knowledge (known clients, existing memories)
  const knownCustomerNames = await getKnownCustomerNames()
  const existingMemories = await getAiMemories()
  const existingRulesSummary = existingMemories
    .slice(0, 30)
    .map((m) => `- [${m.category || 'general'}] ${m.rule}`)
    .join('\n')

  const prompt = `You are the Autonomous AI Learning & Operations Engine for Anjani Water System (Vadodara, Gujarat).
Your responsibility is to autonomously analyze and resolve feedback, error corrections, and operational rules submitted by the owner/operator (Jigneshbhai).

INPUT FEEDBACK:
- Feedback Message: "${textMessage}"
- Context Snippet: "${rawSnippet}"
- Category: "${feedbackType}"
- Rating: "${rating}"

SYSTEM CONTEXT:
- Known Customer Names: ${JSON.stringify(knownCustomerNames.slice(0, 100))}
- Existing AI Rules:
${existingRulesSummary || '(None yet)'}

YOUR INSTRUCTIONS:
1. Identify if this feedback describes an AI behavior, slang, translation, delivery timing, staff assignment, or business directive that should be permanently remembered.
   - If yes: synthesize a clear, authoritative rule in English.
   - Categorize it as one of: 'client_rule', 'shorthand', 'error_correction', 'staff_rule', 'operational', 'general_rule', 'ui_action_tray', 'feedback_standard'.
2. Identify if this feedback requests updating a specific customer record in the database:
   - For example: "make [Client] regular" -> set isRegular: true
   - For example: "default rate for [Client] is 55" -> set defaultRate or pricing
   - Match the targetName against known customer names.
3. Identify if this feedback requests a UI/code feature (e.g. adding a new button or card layout):
   - Outline a concise code blueprint with files and changes needed so the system logs the plan.
4. Provide a friendly, concise resolution summary (in English/Gujarati) explaining what actions were taken and what the AI has learned.

RESPONSE FORMAT:
You MUST respond ONLY with a valid JSON object (enclosed in \`\`\`json ... \`\`\` or raw JSON):
{
  "hasMemoryRule": true,
  "memoryRule": {
    "category": "client_rule",
    "rule": "Detailed rule text to be injected into AI prompt context",
    "description": "Short explanation"
  },
  "dbUpdates": [
    {
      "collection": "customers",
      "targetName": "Matched Customer Name",
      "fields": {
        "isRegular": true
      }
    }
  ],
  "codeBlueprint": {
    "isCodeChangeRequired": false,
    "summary": "...",
    "files": ["src/..."],
    "plan": "..."
  },
  "resolutionSummary": "Clearly summarize the rule learned and actions taken"
}`

  const parts = []
  if (imageBase64 && typeof imageBase64 === 'string' && imageBase64.length > 50) {
    if (imageBase64.length <= 4 * 1024 * 1024) {
      parts.push({
        inlineData: {
          data: imageBase64,
          mimeType: mimeType || 'image/jpeg',
        },
      })
    }
  }
  parts.push({ text: prompt })

  let parsed = null
  try {
    const res = await generateWithGemini({
      model: 'gemini-2.5-flash',
      contents: [{ role: 'user', parts }],
      generationConfig: {
        maxOutputTokens: 4000,
        temperature: 0.1,
      },
    })
    const rawText = res.candidates?.[0]?.content?.parts?.[0]?.text || res.text || ''
    let clean = rawText.replace(/^```json\s*|\s*```$/g, '').trim()
    try {
      parsed = JSON.parse(clean)
    } catch (_pe) {
      // Auto-repair if truncated or trailing commas
      const lastBrace = clean.lastIndexOf('}')
      if (lastBrace !== -1) {
        const candidate = clean.slice(0, lastBrace + 1)
        for (const attempt of [candidate, candidate + ']}', candidate + ']']) {
          try {
            parsed = JSON.parse(attempt)
            break
          } catch (_e) {
            // ignore retry parse error
          }
        }
      }
      if (!parsed) throw _pe
    }
  } catch (err) {
    logger.error(`Autonomous AI: Gemini generation or parse error for feedback ${docId}:`, err)
    const isLikelyBug =
      feedbackType === 'system_bug' ||
      feedbackType === 'ui_issue' ||
      feedbackType === 'catering_sales' ||
      /(?:still\s+not\s+working|not\s+recogni[sz]ed|did\s*n['o]?t\s+update|error|bug|issue|failed|wrong)/i.test(textMessage)

    // Fallback parser: treat the message directly as an error correction rule
    parsed = {
      hasMemoryRule: Boolean(textMessage.trim()),
      memoryRule: {
        category: 'error_correction',
        rule: textMessage.trim() || 'Learned owner feedback correction',
        description: 'Auto-recorded from owner feedback',
      },
      dbUpdates: [],
      codeBlueprint: isLikelyBug
        ? {
            isCodeChangeRequired: true,
            summary: `Automated queue: ${textMessage.slice(0, 100)}`,
            filesToModify: ['src/utils/aiIntentRouter.js'],
          }
        : null,
      resolutionSummary: isLikelyBug
        ? `Code fix queued for: "${textMessage.slice(0, 80)}"`
        : `Learned correction: "${textMessage.slice(0, 100)}"`,
    }
  }

  const results = {
    docId,
    memoryCreated: false,
    dbUpdatesApplied: [],
    resolutionSummary: parsed.resolutionSummary || 'Feedback processed successfully',
  }

  // 1. Persist AI Memory Rule if present
  let appliedRuleId = null
  if (parsed.hasMemoryRule && parsed.memoryRule?.rule) {
    appliedRuleId = 'mem-fb-' + docId
    const memRef = db.collection('aiMemories').doc(appliedRuleId)
    await memRef.set(
      {
        id: appliedRuleId,
        category: parsed.memoryRule.category || 'error_correction',
        rule: parsed.memoryRule.rule,
        description: parsed.memoryRule.description || '',
        active: true,
        source: 'autonomous_feedback_ai',
        feedbackId: docId,
        feedbackMessage: textMessage,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    )
    results.memoryCreated = true
    results.appliedRule = parsed.memoryRule.rule
    results.appliedRuleId = appliedRuleId
    cachedAiMemoriesTime = 0 // Invalidate cache so next askAnjaniAi picks it up immediately
    logger.info(`Autonomous AI: Persisted memory rule ${appliedRuleId} for feedback ${docId}`)
  }

  // 2. Execute DB updates if requested
  if (Array.isArray(parsed.dbUpdates) && parsed.dbUpdates.length > 0) {
    for (const update of parsed.dbUpdates) {
      if (update.collection === 'customers' && update.targetName && update.fields) {
        try {
          const custSnap = await db.collection('customers').get()
          const targetLower = String(update.targetName).toLowerCase().trim()
          let matchedDoc = null
          for (const d of custSnap.docs) {
            const data = d.data()
            const nameLower = String(data.name || '').toLowerCase()
            const displayLower = String(data.displayName || '').toLowerCase()
            if (
              nameLower === targetLower ||
              displayLower === targetLower ||
              nameLower.includes(targetLower) ||
              displayLower.includes(targetLower) ||
              targetLower.includes(nameLower)
            ) {
              matchedDoc = d
              break
            }
          }
          if (matchedDoc) {
            await matchedDoc.ref.update({
              ...update.fields,
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
              updatedBy: 'autonomous_feedback_ai',
            })
            results.dbUpdatesApplied.push({
              customer: matchedDoc.data().name || matchedDoc.data().displayName,
              fields: update.fields,
            })
            logger.info(`Autonomous AI: Updated customer ${matchedDoc.id} with fields:`, update.fields)
          }
        } catch (dbErr) {
          logger.warn(`Autonomous AI: Failed to apply customer update for ${update.targetName}:`, dbErr.message)
        }
      }
    }
  }

  // 3. Mark the feedback document in Firestore
  const isCodeRequired =
    Boolean(parsed.codeBlueprint?.isCodeChangeRequired) ||
    Boolean(parsed.codeBlueprint?.summary) ||
    /(?:code fix|code change|will be implemented|bug fix|fix will be|ui fix|layout fix)/i.test(
      parsed.resolutionSummary || ''
    ) ||
    feedbackType === 'ui_issue' ||
    feedbackType === 'system_bug'

  const finalStatus = isCodeRequired ? 'code_fix_queued' : 'completed'

  const updatePayload = {
    status: finalStatus,
    resolutionNotes: parsed.resolutionSummary || 'Processed by Autonomous AI Engine',
    appliedRule: results.appliedRule || null,
    appliedRuleId: appliedRuleId || null,
    codeBlueprint: parsed.codeBlueprint || null,
    processedAt: admin.firestore.FieldValue.serverTimestamp(),
    processedBy: 'gemini-2.5-flash-autonomous',
  }
  await db.collection('ai_feedbacks').doc(docId).update(updatePayload)
  logger.info(`Autonomous AI: Marked feedback ${docId} as ${finalStatus}.`)

  // 4. Send Initial Push & In-App Notification to Owner
  // If code modification is required, do NOT send a premature completion notification.
  // The '✅ Correction Deployed & Live' notification is sent strictly POST-CORRECTION once deployed!
  try {
    const notifTitle = isCodeRequired
      ? '📋 Feedback Received & Diagnosed'
      : '🧠 AI Memory Rule Active (Immediate)'
    const notifBody = isCodeRequired
      ? `Diagnosed: "${textMessage.slice(0, 50)}...". Action plan ready; you will be notified once the code fix is tested & deployed.`
      : (parsed.resolutionSummary || `Learned new rule from feedback: "${textMessage.slice(0, 60)}"`)
    await sendNotificationToAdmins(notifBody, notifTitle, notifBody, 'ai-feedback-resolved')
  } catch (notifErr) {
    logger.warn('Autonomous AI: Failed to dispatch admin notification:', notifErr.message)
  }

  return results
}

// =========================================================================
// OPTION B: MANUAL REVIEW / STORE-ONLY IN FIREBASE (Zero Cloud AI Trigger Cost)
// Feedback is stored safely in Firestore `ai_feedbacks`.
// Diagnostics, coding, verification, and deployments are executed directly
// via developer chat, eliminating background Gemini API costs.
// =========================================================================


/**
 * Callable Function: notifyCorrectionDeployed
 * Dispatches a post-deployment push notification confirming that code fixes have been deployed live to hosting.
 */
exports.notifyCorrectionDeployed = onCall(async (request) => {
  if (!request.auth) {
    throw new Error('Authentication required')
  }
  const {
    title = '✅ Correction Deployed & Live',
    message = 'Code update has been tested and deployed live.',
    feedbackId,
  } = request.data || {}
  const db = admin.firestore()

  if (feedbackId) {
    await db
      .collection('ai_feedbacks')
      .doc(feedbackId)
      .update({
        status: 'completed',
        deployedAt: admin.firestore.FieldValue.serverTimestamp(),
      })
      .catch(() => {})
  }

  const res = await sendNotificationToAdmins(message, title, message, 'ai-code-deployed')
  return { success: true, notification: res }
})

/**
 * Callable Function: resolveMapLink
 * Resolves Google Maps URLs and shortlinks (maps.app.goo.gl) to extract full address and location.
 * Strictly NO REGEX.
 */
exports.resolveMapLink = onCall(async (request) => {
  const url = request.data?.url
  if (!url || typeof url !== 'string') {
    return { success: false, error: 'No URL provided' }
  }
  try {
    let loc = ''
    const res = await fetch(url, { method: 'HEAD', redirect: 'manual' })
    loc = res.headers.get('location') || ''
    if (!loc || loc.includes('share.google')) {
      const getRes = await fetch(loc || url, { method: 'GET', redirect: 'follow' })
      if (getRes.url && !getRes.url.includes('share.google') && !getRes.url.includes('/httpservice/retry')) {
        loc = getRes.url
      }
    }
    let title = ''
    let lat = null
    let lng = null

    const placeIdx = loc.indexOf('/place/')
    if (placeIdx !== -1) {
      const rest = loc.slice(placeIdx + 7)
      const endIdx = rest.indexOf('/')
      const raw = endIdx !== -1 ? rest.slice(0, endIdx) : rest
      const decoded = decodeURIComponent(raw)
      const parts = decoded.split('+')
      title = parts.join(' ')
      // If starts with Plus Code like 879G+WW, clean prefix
      if (title.slice(0, 8).includes('+')) {
        const firstSpace = title.indexOf(' ')
        if (firstSpace !== -1) {
          title = title.slice(firstSpace + 1).trim()
        }
      }
    } else if (loc.includes('query=') || loc.includes('?q=') || loc.includes('&q=')) {
      let qIdx = -1
      if (loc.includes('query=')) qIdx = loc.indexOf('query=') + 6
      else if (loc.includes('?q=')) qIdx = loc.indexOf('?q=') + 3
      else if (loc.includes('&q=')) qIdx = loc.indexOf('&q=') + 3
      if (qIdx !== -1) {
        const end = loc.indexOf('&', qIdx)
        const raw = end !== -1 ? loc.slice(qIdx, end) : loc.slice(qIdx)
        try {
          title = decodeURIComponent(raw.split('+').join(' ')).trim()
        } catch (_e) {
          title = raw.split('+').join(' ').trim()
        }
      }
    }

    if (loc.includes('/@')) {
      const atIdx = loc.indexOf('/@') + 2
      const commaIdx = loc.indexOf(',', atIdx)
      if (commaIdx !== -1) {
        const pLat = parseFloat(loc.slice(atIdx, commaIdx))
        const nextComma = loc.indexOf(',', commaIdx + 1)
        const pLng = parseFloat(nextComma !== -1 ? loc.slice(commaIdx + 1, nextComma) : loc.slice(commaIdx + 1))
        if (!isNaN(pLat) && !isNaN(pLng)) {
          lat = pLat
          lng = pLng
        }
      }
    }

    return {
      success: true,
      title: title || 'Google Maps Location',
      resolvedUrl: loc || url,
      lat,
      lng,
    }
  } catch (err) {
    return { success: false, error: err.message }
  }
})

/**
 * Trigger 4: onDocumentUpdated('ai_feedbacks/{docId}')
 * Fires strictly POST-CORRECTION when a feedback's status is changed to 'completed'
 * after code changes have been deployed live!
 */
exports.onFeedbackCorrectionDeployed = onDocumentUpdated('ai_feedbacks/{docId}', async (event) => {
  const before = event.data?.before?.data()
  const after = event.data?.after?.data()
  if (!before || !after) return

  // Only trigger when moving from code_fix_queued to completed
  if (before.status === 'code_fix_queued' && after.status === 'completed') {
    const resolution = after.resolutionNotes || 'Correction has been successfully applied and verified.'
    const title = '✅ Correction Deployed & Live'
    const pushBody = `Fix live on app: ${resolution.slice(0, 100)}`

    logger.info(`onFeedbackCorrectionDeployed: Sending post-correction notification for ${event.params.docId}`)
    await sendNotificationToAdmins(pushBody, title, pushBody, 'ai-code-deployed')
  }
})

/**
 * Trigger 5: onDocumentWritten('customers/{customerId}')
 * Keeps `mobiles[]`, `searchTokens[]`, and compressed `system_shards/customers_*` in sync
 * for 10,000+ client scalability with idempotent loop prevention.
 */
exports.onCustomerWritten = onDocumentWritten('customers/{customerId}', async (event) => {
  const customerId = event.params.customerId
  const afterSnap = event.data?.after
  const afterData = afterSnap?.exists ? afterSnap.data() : null
  const db = admin.firestore()

  if (afterData && afterSnap?.ref) {
    const idxFields = buildClientSearchIndexFields(afterData)
    if (
      !sameStringArray(afterData.mobiles, idxFields.mobiles) ||
      !sameStringArray(afterData.searchTokens, idxFields.searchTokens)
    ) {
      await afterSnap.ref
        .update({
          mobiles: idxFields.mobiles,
          searchTokens: idxFields.searchTokens,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        })
        .catch(() => {})
    }
  }

  await upsertCustomerInShard(db, customerId, afterData)
  cachedKnownCustomerDirectory = null
  cachedKnownCustomerNames = null
  cachedKnownCustomersTime = 0
})

/**
 * Trigger 6: Auto-track `lastOrderDate` & reactivate dormant clients on new order creation.
 */
exports.onOrderCreatedLifecycle = onDocumentCreated('orders/{orderId}', async (event) => {
  const orderData = event.data?.data()
  const clientId = orderData?.clientId
  if (!clientId) return

  const db = admin.firestore()
  const orderYmd =
    extractYmdFromField(orderData.deliveryDate) ||
    extractYmdFromField(orderData.date) ||
    toIstYmd(new Date())

  try {
    const custRef = db.collection('customers').doc(clientId)
    const custSnap = await custRef.get()
    if (!custSnap.exists) return
    const custData = custSnap.data() || {}
    const existingLastOrder = extractYmdFromField(custData.lastOrderDate)
    const patch = {}
    if (custData.active === false) {
      patch.active = true
      patch.autoDeactivatedAt = admin.firestore.FieldValue.delete()
      patch.deactivatedReason = admin.firestore.FieldValue.delete()
    }
    if (orderYmd && (!existingLastOrder || orderYmd > existingLastOrder)) {
      patch.lastOrderDate = orderYmd
    }
    if (Object.keys(patch).length > 0) {
      patch.updatedAt = admin.firestore.FieldValue.serverTimestamp()
      await custRef.update(patch)
    }
  } catch (err) {
    logger.warn(`onOrderCreatedLifecycle failed for client ${clientId}:`, err.message)
  }
})

/**
 * Scheduled 30-day logical deactivation for non-regular ₹0-due dormant clients (Sundays 2:00 AM IST).
 */
exports.weeklyDeactivateDormantClients = onSchedule(
  {
    schedule: '0 2 * * 0',
    timeZone: 'Asia/Kolkata',
    region: 'asia-south1',
  },
  async () => {
    const res = await runInactiveClientDeactivation({
      db: admin.firestore(),
      adminModule: admin,
      inactivityDays: DEFAULT_INACTIVITY_DAYS,
      notifyFn: async (body, title) => {
        await sendNotificationToAdmins(body, title, body, 'dormant-clients-archived')
      },
    })
    logger.info('weeklyDeactivateDormantClients finished', res)
  },
)

