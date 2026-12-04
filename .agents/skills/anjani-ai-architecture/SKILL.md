---
name: anjani-ai-architecture
description: >-
  Enforces the industry-standard Gemini Tool Calling AI architecture for Anjani AI.
  Prohibits client-side regex for natural language interpretation, defines the
  structured intent pipeline between functions/index.js (askAnjaniAi) and
  AiAssistantDrawer.jsx, and outlines deterministic UI chip workflows.
---

# Anjani AI Architecture & Natural Language Rules

## 1. Absolute Rule: Never Use Regex for Natural Language
- **Zero Regex Interceptors:** Never add client-side regular expressions or regex keyword matchers to intercept natural language user prompts in `AiAssistantDrawer.jsx` or client utilities.
- **Why:** Regex rules cause endless keyword collision, hijack intent (e.g. matching "Nilesh" in *"Ask Nilesh to call Bhavesh"* as a cash custody balance check), and cannot handle natural Gujarati/Hindi variations.
- **Sanctioned Architecture:** ALL conversational text typed or dictated by the user MUST flow directly to the backend Cloud Function `askAnjaniAi` (Gemini Tool Calling Agent).

---

## 2. Gemini Tool Calling Agent (`functions/index.js` -> `askAnjaniAi`)
- **Location & Region:** Firebase 2nd Gen Cloud Function in `asia-south1`.
- **Model:** Primary `gemini-3.5-flash-lite`, fallback `gemini-2.5-flash` (hot-swappable via `config/aiSettings`).
- **Budget & Guardrails:**
  - Daily per-user rate/voice caps enforced in IST (defaults: 300 requests/day, dynamic voice cap).
  - Output token budgets: `maxOutputTokens: 1200` for operational agent tool calls (500 chat cap) and `3500` for structured JSON extraction.
  - Real-time IST timestamps (`istToday`, `istTomorrow`, `istDayAfter`) injected dynamically.
- **Function Declarations (`ANJANI_FUNCTION_DECLARATIONS`):**
  - **Orders & Dispatch:** `query_orders`, `create_order` (normalized to `order_create`), `edit_order` (reschedules date/time and updates qty, rate, location, `deliveryContactPerson`, SKU, paymentMode, notes, or status in place), `mark_orders_delivered` (`sequential: true` supported), `location_update`, `send_roster`.
  - **Clients & Pricing:** `create_client`, `edit_client`, `query_clients`, `update_price`, `create_client_and_order`.
  - **Payments, Dues & Documents:** `receive_payment`, `edit_payment`, `cancel_payment`, `query_dues`, `generate_invoice`, `generate_statement`.
  - **Expenses & Cash Custody:** `record_expense`, `edit_expense`, `cancel_expense`, `query_expenses`, `query_accounts`, `record_transfer`, `cancel_transfer` (internal accounts `counter`, `bank`, plus active staff custody from `staffList`).
  - **Stock Inventory:** `query_stock`, `add_stock`, `record_stock_damage` across all 9 canonical SKUs (`Anjani 200ml`, `Bailey 250ml`, `Bailey 500ml`, `Bailey 1 Liter`, `Bailey 2 Liter`, `Bisleri 200ml`, `Bisleri 1 Liter`, `Rushi 500ml`, `Rushi 1 Liter`).
  - **Staff, Leads, Celebrations & Prior Images:** `staff_reminder`, `query_tasks`, `query_staff_balance`, `create_lead`, `query_leads`, `discover_leads`, `convert_lead`, `send_client_message`, `add_celebration`, `update_celebration`, `query_celebrations`, `send_celebration_wish`, `inspect_prior_image`.
  - **Plain-Text Replies (`chat_reply`):** General questions and business inquiries under 40 words, with optional `---NEXT---` follow-up prompts.

---

## 3. Client-Side Execution Boundaries (`src/components/AiAssistantDrawer.jsx`)
Client-side deterministic logic is strictly reserved for:
1. **Interactive Chatbot Guided Flows (`src/utils/chatbotFlowEngine.js`):**
   - Clickable multi-step chip flows for `flow_order`, `flow_task`, `flow_payment`, `flow_expense`, `flow_cash`, `flow_staff`.
2. **Main Menu Quick Action Chips:**
   - Categorized into 5 domain sections (Orders & Dispatch, Staff Tasks & Operations, Payments & Expenses, Cash & Staff Advances, Reports & Balances).
   - Direct button clicks execute instant 0ms queries from local store (`clientStore`).
3. **Card Action Numeric Select:**
   - When an interactive card sheet has numbered options (`[1] Confirm [2] Reschedule [3] Cancel`), typing `1`, `2`, or `3` triggers that button.
4. **Autocomplete Menus:**
   - Typing `/` triggers the SKU rate helper.
   - Typing `@` triggers customer selection.

---

## 4. How to Add New AI Capabilities
When adding or improving AI behavior:
1. **Update Cloud Function Prompt:** Add the new structured intent in `functions/index.js` under `operationalAgentPrompt` with examples in English, Gujarati, and Hinglish.
2. **Update Client Response Handler:** In `src/components/AiAssistantDrawer.jsx`, add `else if (resData.type === 'your_intent')` to render the interactive UI card or trigger store updates.
3. **Never add a regex in the client to bypass Gemini.**

---

## 5. Strict Date Isolation for Order Queries (`orders_query`)
- **Strict Matching Mandatory:** When user asks for tomorrow's or today's orders (`dateFilter === 'tomorrow'` or `'today'`), both backend and client MUST strictly isolate orders matching that exact target date (`YYYY-MM-DD` in IST).
- **Zero Fallthrough / Leakage:** If no orders exist for tomorrow or today, the system MUST show an empty state (*"No delivery orders scheduled for tomorrow"*). It must NEVER fall through to display all active/open orders across other dates.
- **Backend Normalization:** `functions/index.js` injects IST dates into the system prompt and normalizes `args.targetDate` and `args.dateFilter` so the client receives the exact date.
- **Client Defense-in-Depth:** In `AiAssistantDrawer.jsx`, if `effectiveTargetDate` is set, `od.startsWith(effectiveTargetDate)` is required; if `dateFilter === 'tomorrow' || dateFilter === 'today'`, any order missing that date returns `false` (no fallthrough).

---

## 6. Universal Multi-Field Order & Entity Mutator (`edit_order`, `edit_client`, `location_update`)
- **Conversational Follow-ups:** When an order is displayed in chat (e.g. from `orders_query`) and the user immediately issues an update command without repeating the customer name (e.g. *"Update location as P G Party Plot Harni"*, *"Change time to 4 PM"*), the model infers the active customer and passes `clientName`.
- **Universal Multi-Field Patch Engine:** `edit_order` supports updating ANY order property (`qty`, `rate`, `date`, `time`, `location`, `sku`, `paymentMode`, `notes`, `status`) or MULTIPLE properties simultaneously via `updates: { ... }` or `fieldToUpdate`/`newValue`.
- **Zero Fallthrough Dropouts:** All incoming fields are normalized and applied directly to Firestore via `updateOrder(targetOrder.id, patch)`. The client NEVER asks *"What would you like to update?"* when any field modification was specified.
- **Support Both GPS Links and Text Venues:** Location updates accept both full Google Maps navigation URLs and text venues / party plot names (e.g. *"P G Party Plot Harni"*).

---

## 7. Universal Payment Lifecycle Engine A to Z (`receive_payment`, `edit_payment`, `cancel_payment`)
- **End-to-End Coverage:** Supports receiving collections (`receive_payment`), draft editing before confirmation (`edit_payment`), recorded payment modification in Firestore (`edit_payment`), payment cancellation and ledger reversal (`cancel_payment`), 1-tap/typed confirmation (`confirm_latest_payment`), dues inquiries (`query_dues`), and staff route cash balances (`query_accounts`).
- **Conversational Draft Modification:** When a pending payment receipt card is shown in chat and user issues a follow-up correction (e.g. *"Edit to 2"*, *"Make it 5000"*, *"Change mode to cash"*), `edit_payment` infers the active customer and active draft from recent messages, modifies the in-memory draft card in place, and awaits user confirmation without failing or requiring re-entry.
- **Ledger Synchronization:** Deleting or editing recorded payments automatically reverses or recalculates the customer's outstanding balance and account ledger.
- **Typed & 1-Tap Confirmation:** Unconfirmed drafts can be committed with a single tap on the "Confirm & Record Payment" chip or by typing *"Confirm"*, *"Confirm payment"*, *"Record payment"*, or *"Haan"*.

---

## 8. Universal Expense Lifecycle Engine A to Z (`record_expense`, `edit_expense`, `cancel_expense`, `query_expenses`)
- **Complete End-to-End Coverage:** Supports direct expense recording (`record_expense`), draft and recorded expense editing (`edit_expense`), expense cancellation and account balance refunding (`cancel_expense`), 1-tap/typed confirmation (`confirm_latest_expense`), and expense telemetry / summary reporting (`query_expenses`).
- **Anti-Confusion Order Guard:** When the user specifies an expense, petty cash, or labor note (e.g. *"Record Expense of 500 Rs for Loader"*, *"Petrol kharch 300"*, *"Chai pani 120"*), the AI strictly prevents invoking `create_order` and never creates an order draft for words like "Loader", "Petrol", or "Labor".
- **Dynamic Account Balance Synchronization:** Adding an expense debits the selected account (`counter`, `bank`, or active staff custody account from `staffList`) in `accounts_summary`. Editing an expense recalculates the deltas and adjusts account balances accordingly. Deleting or cancelling an expense automatically credits back the debited amount to restore the account balance.
- **Reporting & Telemetry (`query_expenses`):** Calculates real-time totals, category breakdowns, and individual expense logs for today, yesterday, this week, or this month.

---

## 9. Universal Cash Handover & Account Transfers A to Z (`record_transfer`, `query_accounts`)
- **Direct Handover Logging:** Supports natural language commands for staff driver cash handovers and internal account deposits (e.g. *"<Driver> handed over 5000 cash to counter"*, *"Transfer 10000 from counter to bank"*).
- **Balance Synchronization:** Invokes `recordAccountTransfer`, debiting the source account (e.g. driver custody) and crediting the target account (e.g. `counter` cash drawer) in real time.
- **Custody Telemetry:** `query_accounts` inspects current cash in transit with drivers.

---

## 10. Universal Stock Inventory Engine A to Z (`add_stock`, `query_stock`)
- **Inward Stock Receiving:** Supports recording inward stock batches from plant or factory (e.g. *"Add stock 200 boxes Anjani 200ml from factory"*, *"Inward 100 boxes Bailey 500ml"*).
- **Warehouse Synchronization:** Invokes `addStockBatch`, incrementing live SKU balances and total warehouse units in `meta/stockSummary`.
- **Live Inventory Telemetry:** `query_stock` reports current stock on hand across all 9 canonical SKUs.

---

## 11. Prospective B2B Leads Engine A to Z (`query_leads`, `discover_leads`)
- **Lead Exploration (`query_leads`):** Allows users to search and list commercial leads discovered by AI radar (*"Show leads"*, *"Prospective clients in Manjalpur"*).
- **AI Radar Discovery (`discover_leads`):** Triggers Vertex AI Gemini radar on Google Cloud (`triggerBaileyLeadDiscovery`) directly from chat to scan corridors in Vadodara and onboard verified leads with deduplication against existing clients.

---

## 12. Full Auto Multimodal OCR & Pure Auto Document Classification
- **Pure Auto Mode Everywhere**: When any document, photo, or screenshot is shared or attached, the AI drawer defaults to Pure Auto mode.
- **UI Chip Architecture (`[✨ Auto] [👤 Client] [🛒 Order] [💰 Payment]`):**
  - The `[✨ Auto]` chip is active by default whenever no specific mode is selected.
  - Tapping any mode chip provides optional user focus guidance, but never overrides visual reality.
  - Tapping `[✨ Auto]` instantly resets all modes and returns to pure auto.
- **Visual Ground Truth Primacy:** Multimodal visual evidence takes precedence over any single selected mode chip. If an attached image is a GPay/UPI payment receipt, the system autonomously classifies it as `receive_payment` with 100% visual fidelity, preventing accidental misclicks on the "Order" or "Client" chip from creating garbage records.
- **On-Demand Compound Actions Only:** Compound multi-entity flows combining client, order, and payment (`compound_action`) trigger **ONLY** if:
  1. The user explicitly requests combination in natural language (*"client + order + payment"*, *"add client and book order with payment"*), or
  2. The user explicitly selects $\ge 2$ chips simultaneously.
  Standalone payment receipts or single documents never trigger unprompted compound actions or hallucinate orders.
- **Zero Hardwiring & Candidate Coverage Resolution:**
  - Prohibits static surname databases or artificial typo keyword mappings (`plyus`).
  - Resolves Indian names (`[SURNAME] [GIVEN] [FATHER]`) against client master using mathematical candidate token coverage:
    $$\text{Coverage}(C, T) = \frac{|C \cap T|}{|C|}$$
  - Suffix and honorific stripping (`bhai`, `ben`, `kumar`, `singh`, `seth`, etc.) handles attached and detached tokens.

---

## 13. Dynamic Contact & Lead Messaging Engine (`send_client_message`)
- **Direct Lead & Contact Messaging:** Supports sending direct WhatsApp and SMS communication to external clients, prospective leads, and staff members.
- **Zero Hardwired Phone Numbers:** Phone numbers are NEVER hardcoded into UI strings or component logic. They are resolved dynamically via:
  1. Tool arguments (`phone` / `clientPhone`).
  2. Client master (`clients`).
  3. Prospective leads list (`leads`).
  4. Staff roster (`staffList`).
  5. Dynamic extraction from recent chat messages (e.g. `📞 7984875717` in leads summary).
- **Multi-Recipient Batch Messaging:** When user asks to message multiple contacts (e.g. *"Send message for google map review to first 2"*), the model provides a `recipients` array, and the UI generates dedicated 1-tap dispatch cards for each contact.
- **Zero Fake Cards on Incomplete Queries:** When user enters generic combination phrases (*"client plus order plus payment"*, *"book order"*) without customer details or quantities, the system never synthesizes empty client or dummy order cards; it conversationally prompts for the necessary details.

---

## 14. Interactive Document & Operational Dispatch Engine (`generate_invoice`, `send_roster`, `generate_statement`, `staff_reminder`)
- **Delivery Invoice PDF & Dispatch (`generate_invoice`):**
  - Generates itemized delivery invoice with vector QR payment code, SKU details, and rates.
  - Interactive card provides 1-tap **PDF** (via `shareOrDownloadPdf` using native Web Share or desktop download), 1-tap **WhatsApp Invoice** directly to the customer's phone, and 1-tap **SMS Invoice**.
- **Delivery Dispatch Roster (`send_roster`):**
  - Compiles scheduled stops, total cartons/boxes, delivery addresses, customer phones, and Google Maps links for today or a target date.
  - Interactive card provides 1-tap **WhatsApp Roster** to driver, 1-tap **SMS Roster**, and 1-tap **Copy Roster**.
- **Customer Ledger Statement PDF (`generate_statement`):**
  - Generates official multi-page customer statement with opening balance, order debits, payment credits, and running balance.
  - Interactive card provides 1-tap **Statement PDF** download and 1-tap **WhatsApp Statement**.
- **Dynamic Staff Reminders & Tasks (`staff_reminder`):**
  - Assigns route tasks, collection errands, or reminders to any staff member in `staffList`.
  - Zero hardwiring: staff phone numbers resolved dynamically; interactive cards offer 1-tap WhatsApp and 1-tap SMS with daytime boundary protection.

---

## 15. Store-First Caching, Data-Driven UI & Single-Surface Navigation
- **Centralized Ref-Counted Store Subscriptions (`src/store/clientStore.js`):**
  - Dashboard tabs (`OrdersDashboard`, `ClientList`, `ExpensesDashboard`, etc.) MUST consume centralized, ref-counted `onSnapshot` subscriptions pre-warmed at auth/role level in `App.jsx` rather than mounting/unmounting local Firestore listeners per tab.
  - Retain `loaded` flags (`expensesLoaded`, `recurringExpensesLoaded`, `expenseCategoriesLoaded`, `expenseFinanceLoaded`) so switching tabs renders cached data in **0ms** without recurring `"Loading..."` spinners or redundant full-collection Firestore reads.
- **Data-Driven Configuration & Zero Hardwiring:**
  - Filter strips, quick actions, categories (`DEFAULT_EXPENSE_CATEGORIES`), accounts, staff rosters, and SKUs must be driven from shared constants, Firestore config, or declarative arrays rather than scattered inline conditionals or duplicated JSX blocks.
- **Mobile-First Action Priority & Single-Surface Navigation:**
  - High-frequency mobile controls (e.g., `Open / Confirm`, `Delivered`, `Roster` on Orders) belong in the leading visible slots (`1st`, `2nd`, `3rd`) so they fit within ~390px viewports without horizontal scrolling.
  - Once a feature is promoted to a dedicated bottom-navigation page (like `#ai`), remove redundant floating action buttons that overlap cards.

---

## 16. Idempotent Confirm Actions & Self-Contained Card Harmony
- **Synchronous Double-Tap Mutation Locks (`runIdempotentAction`):**
  - React `setState` is asynchronous—checking only `recordedPayments[id]` or `placedOrders[id]` inside `disabled` allows rapid double-taps on slow networks to fire duplicate Firestore writes before re-render.
  - ALL async confirm buttons (`receive_payment`, `order_draft`, `create_client`, `compound_action`, `vendor_bill`, `retail_sales`, `accounts_cash`, `record_expense`, and chatbot `save` flows) MUST execute through a synchronous `useRef` mutex + completion latch (`inFlightActionsRef` + `completedActionsRef`) AND expose an immediate `inFlightActions[key]` UI disabled/busy state so each card can commit at most once.
- **Unconditional Duplicate Chip Suppression on Self-Contained Cards:**
  - Any message in `SELF_CONTAINED_ACTION_CARDS` (`order_draft`, `receive_payment`, `create_client`, `invoice_ready`, `statement_ready`, `dispatch_roster`) renders its own interactive buttons directly inside the card and MUST always return `[]` from `getVisibleMessageChips`, regardless of whether `msg.flowState` is present. Never attach orphaned chips (e.g., `Confirm & Book Order` / `Edit Draft`) without a working handler above a card that already has `Confirm Order Now` / `Open Form`.
