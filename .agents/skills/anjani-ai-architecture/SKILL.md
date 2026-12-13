---
name: anjani-ai-architecture
description: >-
  Enforces the industry-standard Gemini Tool Calling AI architecture for Anjani AI.
  Prohibits client-side regex for natural language interpretation, defines the
  structured intent pipeline between functions/index.js (askAnjaniAi) and
  AiAssistantDrawer.jsx, and outlines deterministic UI chip workflows.
---

# Anjani AI Architecture & Natural Language Rules

## 1. Absolute Rule: Never Use Regex for Natural Language & Never Hardwire
- **Zero Regex Interceptors:** Never add client-side or server-side regular expressions or regex keyword matchers to intercept or route natural language user prompts in `AiAssistantDrawer.jsx`, `functions/aiRouter.js`, or utilities.
- **Zero Hardwiring:** Never hardwire specific customer names, staff names, phone numbers, vendor names, expense categories, SKU lists, or one-off request templates in prompts, routers, or UI code. Always derive entities dynamically from Firestore / `RUNTIME CONTEXT` and teach general semantic rules to the LLM.
- **Why:** Regex and hardwired rules cause keyword collision, break on natural Gujarati/Hindi/form variations, and force one-off fixes for every new request.
- **Sanctioned Architecture:** ALL conversational text typed or dictated by the user MUST flow directly to the backend Cloud Function `askAnjaniAi` (Gemini Tool Calling Agent).

---

## 2. Gemini Tool Calling Agent (`functions/index.js` -> `askAnjaniAi`)
- **Location & Region:** Firebase 2nd Gen Cloud Function in `asia-south1`, routing Gemini 4 models (`gemini-4-hydrogen`) via Vertex AI `global` (`thinkingLevel: 'LOW'` / adaptive `MEDIUM`) and regional models (`gemini-3.6-flash`, `gemini-3.5-flash-lite`) via `asia-south1`.
- **Model:** Primary `gemini-4-hydrogen` (`global`, `LOW` thinking), regional fallback `gemini-3.6-flash` (with `gemini-3.5-flash-lite` available as budget option, hot-swappable via `config/aiSettings`).
- **Prompt Caching, Slicing & Budget Guardrails (`functions/aiSkillPrompt.js`, `functions/aiRouter.js`):**
  - Daily per-user rate/voice caps enforced in IST (defaults: 300 requests/day, dynamic voice cap).
  - Compact runtime `SKILL.md` (~6.8 KB, byte-for-byte synced between `src/skills/anjani-operations/SKILL.md` and `functions/skills/anjani-operations/SKILL.md`): `getCoreSkillRules()` (`## 1.` only) feeds zero-tool JSON extractors without tool/UI noise; `getTextAgentSkillRules()` (`## 1.–3.`) feeds Stage 2 text turns as a 100% static `staticSystemInstruction` for prompt caching; `getVisionSkillRules()` (`## 1. + ## 4.`) feeds Vision OCR.
  - Bounded runtime context (`<= 4,200` chars) protects memories, matched clients, and tasks; dynamic 9-SKU `formatSkuSlangForPrompt()` is injected into turn context *outside* both `staticSystemInstruction` and the 4,200-char client/memory budget so `clientsBlock` is never truncated.
  - Configurable `maxOutputTokens: 1200` (default) for operational tool calls/thinking and `2500+` for structured JSON extraction; real-time IST timestamps (`istToday`, `istTomorrow`, `istDayAfter`, `istTimeNow`) injected dynamically; `meta/aiUsage_{YYYY-MM-DD}` logs per-model prompt, output, and `cachedTokens` telemetry (auditable via `functions/aiEvalBenchmark.js` & `scripts/evalAiBenchmark.cjs`).
- **Function Declarations (`ANJANI_FUNCTION_DECLARATIONS` & `READ_AGENT_TOOL_DECLARATIONS`):**
  - **Composable ReAct Reads & UI:** `search_entities`, `query_records` (`orders`, `payments`, `expenses`, `account_transfers`, `stock`, `staff_transactions`, `salary_settlements`, `staff`, `recurringExpenses`, `intelligence_reports`, `sms_schedules`, `expense_categories`), `present_records_view`, `navigate_ui`.
  - **Orders & Dispatch:** `query_orders`, `create_order` (normalized to `order_create`, `isExplicitRate` on items, `"11 AM"` default when time unspecified and `istTimeNow` for immediate/now), `edit_order` (saved orders or confirming/cancelling order drafts via `confirm`/`confirmAll`), `update_draft` (in-place edits on unconfirmed `retail_sales`, `order_draft`, `create_client`, `receive_payment`, `accounts_cash`, `staff_advance` cards), `mark_orders_delivered` (`sequential: true` supported), `location_update`, `send_roster`.
  - **Clients & Pricing:** `create_client`, `edit_client`, `query_clients`, `update_price`, `create_client_and_order`.
  - **Payments, Dues & Documents:** `receive_payment`, `edit_payment`, `cancel_payment`, `query_transactions`, `query_dues`, `generate_invoice`, `generate_statement`.
  - **Expenses, Staff Advances, Salary & Cash Custody:** `record_expense`, `edit_expense`, `cancel_expense`, `query_expenses`, `query_accounts`, `record_transfer`, `edit_transfer`, `cancel_transfer`, `manage_staff`, `query_staff_balance`, `record_staff_advance`, `edit_staff_advance`, `cancel_staff_advance`, `settle_staff_salary`, `staff_reminder`, `update_staff_task`, `query_tasks` (internal accounts `counter`, `bank`, plus active staff custody from `staffList`).
  - **Stock & Vendor Bills:** `query_stock`, `add_stock`, `cancel_stock_entry`, `record_stock_damage`, `record_vendor_bill` across all 9 canonical SKUs (`Anjani 200ml`, `Bailey 250ml`, `Bailey 500ml`, `Bailey 1 Liter`, `Bailey 2 Liter`, `Bisleri 200ml`, `Bisleri 1 Liter`, `Rushi 500ml`, `Rushi 1 Liter`).
  - **Leads, Celebrations, Memory & Vision:** `create_lead`, `update_lead`, `query_leads`, `discover_leads`, `convert_lead`, `send_client_message`, `add_celebration`, `update_celebration`, `query_celebrations`, `send_celebration_wish`, `inspect_prior_image`, `manage_ai_memory`, `submit_ai_feedback`.
  - **Plain-Text & Capability Boundary (`CHAT: []`):** Zero-tool domain for greetings, general questions, and unsupported requests (`"This is beyond my current AI capabilities"` + 1-line reason + `---NEXT---` `- Submit improvement feedback`).

---

## 3. Client-Side Execution Boundaries (`src/components/AiAssistantDrawer.jsx`)
Client-side deterministic logic is strictly reserved for:
1. **Interactive Chatbot Guided Flows (`src/utils/chatbotFlowEngine.js`):**
   - Clickable multi-step chip flows for `flow_order`, `flow_task`, `flow_payment`, `flow_expense`, `flow_cash`, `flow_staff`.
2. **`menu` / `bot` Command & Guided Flow Chips (`getMainMenuMessage`):**
   - The empty drawer state is intentionally minimal (`Anjani AI`) with no upfront quick-action chip grid.
   - Typing `menu` / `bot` / `main menu` (or tapping a `main_menu` chip) invokes `getMainMenuMessage()`, rendering `MAIN_MENU_CHIPS` (organized into 5 domain groups in `MAIN_MENU_GROUPS`) for instant 0ms queries from `clientStore` (`query_orders`, `query_tasks`, `query_dues`, `query_stock`) or launching guided flows.
3. **Card Action Numeric Select:**
   - When an interactive card sheet has numbered options (`[1] Confirm [2] Reschedule [3] Cancel`), typing `1`, `2`, or `3` triggers that button.
4. **Autocomplete Menus:**
   - Typing `/` triggers the SKU rate helper.
   - Typing `@` triggers customer selection.

---

## 4. How to Add New AI Capabilities
When adding or improving AI behavior:
1. **Declare Tool & Domain Route:** Add the function declaration in `functions/index.js` under `ANJANI_FUNCTION_DECLARATIONS` (or `READ_AGENT_TOOL_DECLARATIONS`) and map it in `functions/aiRouter.js` (`DOMAIN_TOOL_MAP` and Stage 1 classification if needed).
2. **Update Runtime Skill Rules:** Add concise, zero-hardwiring behavioral/routing rules in `src/skills/anjani-operations/SKILL.md` and keep `functions/skills/anjani-operations/SKILL.md` byte-for-byte identical (`<= 7200` bytes).
3. **Update Client Response Handler:** In `src/components/AiAssistantDrawer.jsx`, add `else if (resData.type === 'your_intent')` to render the interactive UI card or trigger store updates.
4. **Never add a regex in the client to bypass Gemini.**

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
- **Pure Auto Mode Everywhere (No Mode-Chip Bar):** There is no manual mode-chip bar in the drawer composer. Whenever any document, photo, audio, or screenshot is shared or attached, the AI drawer resets internal mode flags (`isClientMode`, `isSalesMode`, `isPaymentMode`, `isAccountsMode`) and defaults to **Pure Auto** (`apiMode: 'auto'`).
- **Optional Programmatic `initialMode` Prop:** Callers may still pass `initialMode` (`retail_sales`, `receive_payment`, `create_client`, `accounts_cash`) when launching the drawer from a specific workflow; this hint clears automatically on send or attachment change and never overrides visual reality.
- **Visual Ground Truth Primacy:** Multimodal visual evidence takes precedence over any `initialMode` hint or text bias. If an attached image is a GPay/UPI payment receipt, the system autonomously classifies it as `receive_payment` with 100% visual fidelity, preventing mode hints from creating garbage records.
- **On-Demand Compound Actions Only:** Compound multi-entity flows combining client, order, and payment (`compound_action`) trigger **ONLY** if:
  1. The user explicitly requests combination in natural language (*"client + order + payment"*, *"add client and book order with payment"*), or
  2. Multiple programmatic mode hints (`activeModes.length >= 2`) are active simultaneously.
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
