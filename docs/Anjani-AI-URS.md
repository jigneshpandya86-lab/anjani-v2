# Anjani AI — User Requirement Specification (Anjani-AI-URS)
Last Updated: 2026-12-14

Purpose: Living, module-wise functional specification for Anjani AI (Cloud Functions
`askAnjaniAi`, `aiRouter.js`, `aiReadTools.js`, `aiSkillPrompt.js`,
`aiEvalBenchmark.js`, `hourlySmsScheduler`, and UI `AiAssistantDrawer.jsx`),
maintained separately from runtime `SKILL.md` so production token usage stays
compact.

Post-Feedback Completion Workflow (Living URS Rule):
- Whenever pending `ai_feedbacks` entries in Firestore are fixed, verified, deployed,
  and marked `completed`, smartly update this `docs/Anjani-AI-URS.md` file by refining
  or adding module-wise functional points and architectural rules here.
- Never dump feedback history into runtime `SKILL.md`; keep `src/skills/anjani-operations/SKILL.md`
  and `functions/skills/anjani-operations/SKILL.md` byte-for-byte identical, compact, and
  free of static hard-wiring.
- Purely UI/ERP-shell feedbacks resolved outside AI should be removed from Firestore
  `ai_feedbacks` rather than added to `Anjani-AI-URS.md`.

================================================================================
1. CORE ARCHITECTURE, ZERO HARD-WIRING, TOKEN BUDGET & CHAT UX
================================================================================

1.1 Zero Static Hard-Wiring & Dynamic Grounding
- Never hardcode customer lists, staff names, mobile numbers, bank/cash accounts,
  or SKU catalogs inside AI prompts, intent rules, or tool descriptions.
- Derive active clients, `staffDirectory`, `Active Custody & Cash Accounts`, and
  `Active SKU Catalog` rates/units dynamically from Firestore and runtime context.
- Resolve entity names across primary and alias parameter keys (`payerName`,
  `clientName`, `customerName`, `partyName`, `entityName`, `name`) so valid entities
  are never dropped when emitted under an alternate key.
- Enforce Surname Conflict Guard: match multi-token names by prioritizing given
  names; never swap customers solely for sharing a surname, and keep unknown
  names verbatim in English Title Case.
- Convert regional numerals (`૦-૯`, `०-९`) to ASCII digits (`0-9`) cleanly.

1.2 Honest Capability Boundary & Feedback Loop
- When a user requests an action or capability outside registered AI tools or ERP
  data (`CHAT: []` zero-tool domain), never guess or fabricate random answers.
- Explicitly respond `"This is beyond my current AI capabilities"` with a 1-line
  reason and append `---NEXT---` with `- Submit improvement feedback` so the user
  can trigger feedback in one tap (calling `submit_ai_feedback` when bound for
  explicit feedback/queue requests).
- Route all AI bug reports, improvement suggestions, and feedback checks directly to
  `submit_ai_feedback` (`open_form`, `log_feedback`, `check_feedback`) — never to
  customer profile notes.
- Persist user-taught operational rules dynamically via `manage_ai_memory` (`add`,
  `list`, `delete`) in `ai_memories`.

1.3 Response Clarity, Single-Model Tool Orchestration, Telemetry & Follow-Ups
- Keep two-layer UI harmony: never echo card details or action button labels in
  duplicate prose, and suppress redundant chips alongside self-contained cards.
- Protect every AI confirm/save button against accidental double-taps using
  synchronous `useRef` locks and completion state tracking (`runIdempotentAction`).
- Post-action and flow-cancellation replies never inject legacy static main-menu chip
  grids (`MAIN_MENU_CHIPS`); render contextual `followUps` (`What would you like to do
  next?`) exclusively alongside any imperative card action buttons.
- Parse and strip trailing follow-up markers (`---NEXT---`, `DEFAULT-NEXT`, `NEXT`,
  `NEXT STEPS`, etc.) from plain-text replies and render them exclusively as
  clickable follow-up pills grounded in the current turn's active entity/date.
- Keep `SKILL.md` compact and cleanly sliced (`aiSkillPrompt.js`):
  `getCoreSkillRules()` (`## 1.` only) for zero-tool JSON extractors,
  `getTextAgentSkillRules()` (`## 1.–3.`) for the text tool agent as a 100% static
  `staticSystemInstruction` (maximizing Vertex AI prompt cache hits), and
  `getVisionSkillRules()` (`## 1. + ## 4.`) for Vision OCR; inject dynamic 9-SKU
  `formatSkuSlangForPrompt()` outside `staticSystemInstruction` and outside
  `buildBoundedRuntimeContext`'s 4,200-char client/memory budget.
- Use one configured model for request understanding, tool selection, chat, and
  OCR. Current production model: `gemini-4-hydrogen`. Do not add a separate
  generative intent-router call or hidden alternate-model fallback; model choice
  must not change mid-request. A model change requires measurement and an
  intentional configuration update.
- Eliminate sequential pre-call overhead within the single-model pipeline at $0
  idle cost: keep `askAnjaniAi` scaled to zero when idle (`minInstances: 0`,
  `512MiB`), parallelize user authorization and Firestore context warmups in one `Promise.all`, hoist
  compacted tool schemas at module load without hardcoded business/customer/vendor
  examples, and warm explicit Vertex AI context caching (`cachedContents`)
  asynchronously with automatic inline fallback.
- Give the model the recent user/assistant context and registered tool catalog in
  the same request. Do not add phrase-by-phrase intent mappings. The model selects
  tools from their reusable descriptions; code remains responsible for schema and
  business validation, authorization, and idempotent writes.
- Treat corrections, repetitions, and “not completed” messages as continuation of
  the current task. Resume from conversation context and complete the supported
  action in the current turn, or ask only for information genuinely missing.
  Batch independent reads and make additional model turns only when a tool result
  is needed to proceed; keep the ReAct loop bounded.
- For payments, use live ledger data to resolve an explicitly stated full-balance
  receipt when its amount is omitted, prepare it as a draft, and retain the normal
  confirmation/idempotency checks. Never claim the ledger write succeeded before
  confirmation and successful persistence.
- Record total callable latency, each model-call latency, and server-tool latency
  without logging user prompt contents. Review p50/p95 and outliers after AI or
  skill changes so routing, model, tool, and client delays can be distinguished.
- Respect the configurable per-chat output token budget (`aiSettings.maxOutputTokens`,
  default 1200 tokens; `2500+` for JSON extraction), log prompt/output/`cachedTokens`
  per request in `meta/aiUsage_{YYYY-MM-DD}` across text and Vision turns. Validate
  tool contracts and business invariants with regression tests; measure end-to-end
  model, tool, and callable latency in production. Router-only benchmark results do
  not represent the production single-model agent.
- Ensure ReAct read loops (`search_entities`, `query_records` across `orders`,
  `payments`, `expenses`, `account_transfers`, `stock`, `staff_transactions`,
  `salary_settlements`, `staff`, `recurringExpenses`, `intelligence_reports`,
  `sms_schedules`, and `expense_categories`) never leak raw tool names or generic
  fallback text to the UI; convert tail reads into `records_view`.

================================================================================
2. ORDERS & DISPATCH MODULE
================================================================================

2.1 Order Creation & Dynamic Rate Calculation
- Support creating single-SKU and multi-SKU delivery orders (`create_order`) as
  well as atomic new-client + order creation (`create_client_and_order`) without
  bundling payments.
- Resolve unit rates dynamically across both `retail_sales` and `create_order`
  (explicit user rate when `isExplicitRate: true` -> client per-SKU `skuRates` ->
  client default `rate` -> learned memory -> recent order rate -> active catalog
  default); when no price is written in text or images, emit `rate: 0` with
  `isExplicitRate: false` so Client Master rates apply first rather than
  overwriting with catalog defaults. Compute `totalAmount` automatically and convert
  loose piece counts to boxes using `piecesPerBox` rounding up (`Math.ceil`).
- Support delivery dates (defaulting undated orders to today IST), times
  (`"Now"` / `"Abhi"` / `"Urgent"` / `"Immediately"` / `"અત્યારે"` -> current IST
  clock time via `istTimeNow`, Morning 9 AM, Afternoon 1 PM, Evening 4 PM, and
  unspecified -> `"11 AM"` consistently across `create_order`, `textSalesPrompt`, and
  Vision `retail_sales`), delivery addresses, Google Maps URLs (`mapLink`), and
  separate `deliveryContactPerson` (leaving customer billing `contactPerson` untouched).

2.2 Order Editing, Draft Mutability & Cancellation
- Edit any unconfirmed draft card (`retail_sales`, `order_draft`, `create_client`,
  `receive_payment`, `accounts_cash`, `staff_advance`) in place via `update_draft`
  (supporting `clientName`, `qty`, `rate`, `sku`, `deliveryDate`, `deliveryTime`,
  `address`/`location`, `deliveryContactPerson`, `paymentMode`, `staffName`,
  `payeeName`, `sourceAccountId`, `date`, `utr`, `notes`, `mapLink`) without writing
  to Firestore; use `edit_order` for saved Firestore orders or when explicitly
  confirming/cancelling unconfirmed order drafts (`fieldToUpdate: 'confirm'`).
- Confirming multiple unconfirmed `order_draft` cards (`batch_actions` with separate
  `edit_order` calls or `edit_order` with `confirmAll: true`) synchronizes placed
  draft state immediately via `placedOrdersRef` + `runIdempotentAction`, matches
  optional `targetDate`/qty/location hints, and preserves multi-SKU items so each
  distinct draft is created exactly once.
- Edit saved orders directly for rate, time, date, quantity, SKU, address, Google
  Map location (`mapLink`), delivery contact, payment mode, notes, and status.
- Support both cancelling an order (`status: 'Cancelled'`) and permanent order
  deletion (`deletePermanent: true` with explicit confirmation and automatic stock
  reversal if already delivered).

2.3 Order Queries, Quantities, Sequential Delivery, Roster & Invoices
- Query open vs. completed/delivered orders (`query_orders`) with strict date
  isolation (today, tomorrow, specific date, N-day windows like past 60 days,
  this month, last month), fetching full history beyond the UI cache so client
  order-related box quantities and SKU breakdowns are accurate.
- Mark deliveries completed for specific customers or sequentially one-by-one
  (`mark_orders_delivered` with `sequential: true`), advancing through remaining
  open orders cleanly one at a time.
- Generate and share delivery dispatch rosters (`send_roster`) for staff via
  WhatsApp or SMS, generate/share customer PDF invoices (`generate_invoice`),
  and update/fetch delivery map locations (`location_update`).

================================================================================
3. CLIENTS & RECEIVABLES MODULE
================================================================================

3.1 Client Directory & Profile Lifecycle
- View, search, filter, and list customers (`query_clients`, `READ_CLIENTS`) by name,
  area/location, mobile, active status, regular flag, or defaulter flag.
- Create new clients (`create_client`) with mobile, alternate mobile, contact
  person, address, Google Map URL (`mapLink`), base rate, per-SKU `skuRates`,
  regular/defaulter flags, and notes.
- Edit any existing client attribute (`edit_client`) including editing client `name`
  (syncing `displayName` when it previously matched `name`), setting alternate business
  names/aliases (`displayName`), updating base/per-SKU rates (`update_price` &
  `edit_client`), updating address/location/`mapLink`, marking `isRegular`, and
  flagging/clearing defaulter status (`isDefaulter`), while never setting
  `active: false` unless explicitly instructed.

3.2 Outstanding Dues, Unpaid Bill Boxes & Statements
- Query total and customer-wise outstanding balances (`query_dues`) with multi-match
  disambiguation chips when multiple customers match a search name.
- Answer follow-ups about boxes behind an outstanding balance (`"Related to outstanding?"`,
  `"For how many boxes?"`) using FIFO unpaid delivered-bill box allocation breakdowns.
- Generate and share Customer Ledger Statement PDFs (`generate_statement`
  `targetType: 'client'`) and outbound WhatsApp/SMS client messages
  (`send_client_message`).

================================================================================
4. PAYMENTS & ACCOUNTS / CASH CUSTODY MODULE
================================================================================

4.1 Incoming Payment Receipts & Strict Direction Split
- Treat all incoming customer receipts in English, Hindi, or Gujarati (including
  Gujlish phrases such as `<party> na <amt> avya che` and partial receipts with
  promises to pay the balance later) strictly as `receive_payment` — never as
  orders or `send_client_message`.
- Never misclassify the business/owner as `payerName` or `clientName` on incoming
  receipts, and never route outgoing vendor/supplier/fuel payments into
  `receive_payment`.
- Bind payment receipts dynamically to the named staff member custody `accountId`,
  bank account, or counter cash, and default mode-to-account cleanly.

4.2 Payment History, Editing, Cancellation & Accounts Ledger
- Query recent ledger transactions, payments, invoices, and reversals
  (`query_transactions` / `READ_LEDGER`) with accurate net deltas and customer
  disambiguation chips — never confusing payment history with `query_orders`.
- Edit existing payments (`edit_payment`) across amount, mode, collector/custody
  account (`accountId`/`receivedBy`, including account-only changes when amount stays
  the same), notes, and date, and cancel/reverse payments (`cancel_payment`).
- View live counter, bank, and staff custody balances (`query_accounts`), record/edit/
  cancel internal cash transfers & staff handovers (`record_transfer`, `edit_transfer`,
  `cancel_transfer`), adjust account balances directly (`adjust_balance`), and generate
  Cash/Bank/Custody Accounts Passbook PDFs (`generate_statement` `targetType: 'account'`).

================================================================================
5. EXPENSES, CATEGORIES & P&L ANALYTICS MODULE
================================================================================

5.1 Expense Lifecycle, Categories, "Done By" & Recurring/KM Tracking
- Record operational and supplier/vendor bill payouts (`record_expense`) across cash,
  bank, or staff custody (`accountId`), including fuel odometer readings (`startKm`
  and `endKm` -> `totalKm`) and recurring expense templates (`isRecurring`,
  `frequency`, `nextOccurrenceDate`).
- Edit recorded expenses (`edit_expense`) and recurring templates across amount,
  expense `category`, "done by" (`accountId`), `note`, and `date` — including
  category-only, account-only, note-only, or date-only updates where amount is
  unchanged, synchronizing old and new account balances automatically.
- Delete/cancel expenses or recurring templates (`cancel_expense`) with automatic
  account balance refund.

5.2 Expense Queries, Category Views & Business Analytics
- View configured expense categories (`expense_categories` from
  `config/expenseCategories`).
- Query expenses (`query_expenses` / `READ_EXPENSES`) by period (today, yesterday,
  this week, this month, last month, custom `startDate`/`endDate`, all time), by
  expense category, and by "done by" staff member / custody account (including
  combined staff + category filters).
- Compute Profit & Loss summaries (`pnl`), Intelligence Hub metrics/7-day forecasts/RFM
  customer segments (`intelligence`, `segments`), and recurring expense summaries via
  `READ_ANALYTICS`.

================================================================================
6. STOCK & VENDOR BILLS MODULE
================================================================================

- View live stock balances across active SKUs via `query_stock`; default checks such
  as *"Check stock"* keep output strictly concise (total stock summary plus active/
  non-zero SKU tiles without appending unrequested recent stock movements), while
  explicit movement queries (`movementType` = `'inward' | 'outward' | 'all'`, `limit`)
  display filtered movement entries.
- Reconcile stock totals from full ledger entries (`query_stock` `reconcile: true`).
- Record warehouse inward additions (`add_stock`), damage/leakage write-offs
  (`record_stock_damage`), supplier purchase bills (`record_vendor_bill`), and stock
  entry cancellations (`cancel_stock_entry`).
- Generate Monthly Stock Statement PDFs (`query_stock` `statementMonth` / `exportPdf`)
  or open the Stock Statement options modal (`navigate_ui` `stock_report_modal`).

================================================================================
7. STAFF, ADVANCES, SALARIES & TASKS MODULE
================================================================================

- List, add, update (mobile, role, base salary, active flag), deactivate, and delete
  staff profiles dynamically (`manage_staff`), and check driver cash custody, detailed
  active salary advances taken and pending, settled advance totals, and latest salary
  settlement (`query_staff_balance` and `query_records` on `staff_transactions`,
  `salary_settlements`, and `staff`).
- Record staff salary advances from text (`record_staff_advance`) or uploaded payment
  screenshots (`staff_advance` interactive confirmation card) without confusing them
  with operating expenses or incoming customer receipts; support reclassifying a prior
  Salary expense into a salary advance (`linkedExpenseId` + `reclassifyExpense: true`)
  with zero double cash debit; edit existing advance amounts, source accounts, dates,
  or notes (`edit_staff_advance`) with atomic `advanceBalance` and account
  reconciliation; and void advances (`cancel_staff_advance`).
- Preview and settle monthly salaries (`settle_staff_salary`), edit settled salary
  records (`action: 'edit_settlement'` updating base salary, incentives, overtime,
  deductions, payout account, or notes and syncing linked expenses/balances), undo/
  delete settlements with advance restoration (`delete_settlement`), restore excess
  carried-forward advances (`restore_excess_advance`), and generate both Staff Advance
  Statement PDFs (`targetType: 'staff'`) and Monthly Salary Slip PDFs
  (`targetType: 'salary_slip'`).
- Assign staff reminders/tasks (`staff_reminder`), list pending/completed tasks
  (`query_tasks`), and update task stage, details, due date, assignee, or archive
  state (`update_staff_task`).
- **Staff App-Notification Assignment & Auto-Reminders:**
  - Staff profiles support an optional `loginEmail` (e.g. `nilesh@gmail.com`) and
    `authUid` in [StaffSettingsSection.jsx](file:///home/jigneshpandya86/anjani-v2/src/components/StaffSettingsSection.jsx)
    so `functions/taskNotifications.js` dynamically resolves Firebase Auth UIDs and
    active FCM device tokens (`userDevices/{uid}/tokens`).
  - Creating or reassigning a task in `Jobs` triggers `onStaffTaskCreated` /
    `onStaffTaskUpdated` to send an automatic FCM push + targeted `notifications`
    document (`targetRole: 'staff'`, `targetUserId`, `targetTab: 'tasks'`, `taskId`)
    while keeping `targetRole: 'admin'` alerts isolated from staff.
  - Background auto-reminders (`processStaffTasksBackgroundFollowUp`) are purely
    automatic (no manual app-remind button on task cards), respect daytime bounds
    (9 AM – 8 PM IST), have no fixed count cap so pending/due tasks keep reminding
    until marked complete (or until an optional per-task `remindUntilDate` cutoff
    set in `TasksPage.tsx`), and read configurable **frequency preset / custom
    daytime hours**, **active weekdays**, and **delivery channels** (`both`: App
    Notification + SMS, `app`, or `sms`) from `config/staffTasksFollowUp`
    configured in Settings (`SettingsTab.jsx`).
  - Staff logins (`staff` / `driver` roles) have scoped access to `orders` and
    `tasks` (`STAFF_ALLOWED_TABS`), see only their assigned tasks in `TasksPage.tsx`,
    and can mark tasks **Done** (`stage: 'complete'`), which notifies admins via
    `sendNotificationToAdmins`.

================================================================================
8. LEADS & CELEBRATIONS MODULE
================================================================================

- Create, query, update, convert to customer, and delete B2B leads (`create_lead`,
  `query_leads`, `update_lead`, `convert_lead`), send direct lead WhatsApp or SMS
  outreach (`update_lead` `action: 'whatsapp' | 'sms'`), and run corridor/category
  seasonal lead discovery (`discover_leads`).
- Add, edit, and delete celebration contacts (`add_celebration`, `update_celebration`),
  query celebrations for today, upcoming 14 days, or current month, check whether a
  specific person is already saved in celebrations (`query_celebrations`), and prepare
  birthday/anniversary/festival WhatsApp wishes (`send_celebration_wish`) with a clean
  clarifying prompt if no target contact is specified.

================================================================================
9. SMS SCHEDULES & UI NAVIGATION MODULE
================================================================================

- Persist scheduler run telemetry (`lastRunAt`, `lastRunDate`, `lastRunSentCount`,
  `lastRunStatus`) across background schedulers (`regularReminder`, `defaulterReminder`,
  `stockReminder`, `defaulterStaffAlert`, `greetingsConfig`, `staffTasksFollowUp`,
  `leadDiscoveryConfig`) and let AI display active schedules, timings, weekdays, and
  last run results (`READ_ANALYTICS` `sms_schedules`).
- Navigate directly via AI (`navigate_ui`) to any ERP tab (`orders`, `clients`,
  `payments`, `stock`, `tasks`, `accounts`, `staff`, `intelligence`, `celebrations`,
  `expenses`, `leads`, `settings`) or action modal (`new_order_modal`,
  `new_client_modal`, `new_payment_modal`, `new_expense_modal`,
  `customer_ledger_modal`, `accounts_ledger_modal`, `stock_report_modal`).

================================================================================
10. VISION OCR & MULTI-TURN IMAGE THREADING
================================================================================

- Process uploaded receipts, purchase bills, handwritten notes, contact cards, and
  chat screenshots automatically without pre-filled manual mode instructions across
  `receive_payment`, `accounts_cash`, `staff_advance` (`sourceAccountId` across
  `bank`/`counter`/staff custody IDs + `mobile` matching), `retail_sales` (with
  per-sale `date`, `deliveryDate`, `isExplicitRate`, `amountCollected`, and
  `piecesPerBox` conversion parity), `create_client`, `compound_action`, and
  `vendor_bill`.
- Enforce UPI & Payment Receipt Direction (`From` vs `To`): first extract ordered
  visual fields (`visualActionText`, `fromParty`, `toParty`, `transactionDirection`,
  `suggestedCategory` grounded against `Active Expense Categories` from
  `config/expenseCategories`) before classifying `docType`. Reconcile receipts at
  zero extra token cost in Node.js against cached `expenses` ledger payees, live
  `aiMemories` / learned feedback rules, `Known Active Clients`, and
  `Active Staff Directory`; never leave `payerName` / `payeeName` blank and allow
  1-tap UI conversion from `receive_payment` to `accounts_cash` (`Switch to Expense` /
  `Expense & Remember` saving a structured `expense_payee_rule` memory without
  re-uploading or hardwiring vendor keywords).
- Enforce WhatsApp Screenshot Ownership: read customer name (`senderName`) and mobile
  (`senderMobile`) from the top chat header bar matched to active clients; map venue/
  party-plot text inside messages to delivery address (`isVenueOnly: true`).
- Preserve uploaded images across conversation turns in `Recent User-Uploaded Images`
  and re-analyze prior uploads on follow-up instructions (e.g., *"Take from above
  image"*, *"That screenshot is for order, not payment"*) via `inspect_prior_image`
  without confusing generated UI cards/rosters with user-uploaded photos.
- Route Android Web Share Target Level 2 media shares (GPay image/PDF receipts)
  reliably into Anjani AI (`#ai`): materialize shared `Blob` bytes in
  `sw-share-target.js` without cross-window `postMessage` races, peek IndexedDB
  non-destructively until auth + `userRole` resolve, route to the AI tab with
  `setAiPrefill` + `clearAiPrefill` before clearing IndexedDB and displaying the
  confirmation toast, and render a dedicated PDF Receipt preview pill alongside
  image previews.

================================================================================
11. PWA UPDATE, REFRESH & DEPLOYMENT CONFIGURATION CONTRACT
================================================================================

- Keep non-intrusive prompt-based Service Worker lifecycle in `vite.config.js`:
  `registerType: 'prompt'`, `skipWaiting: false`, `clientsClaim: false`, and
  `navigateFallback: '/index.html'`, paired with `no-cache, no-store,
  must-revalidate` for `**` in `firebase.json` so `/sw.js` and `/index.html`
  always reflect newly deployed builds.
- `src/main.jsx` initializes `initServiceWorkerUpdateGuard()` (`src/utils/pwaUpdate.js`),
  which actively invokes `reg.update()` on `sw.ready` and throttled
  `visibilitychange` (`visible`), `focus`, and `online` events, inspects
  `reg.waiting`, `reg.installing`, and `updatefound` (including already-`installed`
  workers), and gates `controllerchange` reloads strictly behind
  `userRequestedReload` (`applyPendingPwaUpdate()`).
- `src/App.jsx` subscribes via `subscribePwaUpdate` to display the `"New app update
  ready"` banner with a 1-tap `"Refresh"` button (`applyPendingPwaUpdate()`), while
  retaining the manual `"Update / Reload Latest App"` menu action.
- **Mandatory Configuration & Deploy Regression Gate:** For any configuration or
  app-shell deployment change (`vite.config.js`, `firebase.json`, service workers,
  `src/utils/pwaUpdate.js`, `src/main.jsx`, `src/App.jsx`), `src/test/pwaUpdate.test.js`
  (covering both SW update detection/refresh behavior and config contracts) plus
  `npm test`, `npm run lint`, and `npm run build` MUST pass before deploying.
