# Anjani Water ERP — UI & State Architecture Rules

These frontend engineering rules live here (separate from [SKILL.md](../src/skills/anjani-operations/SKILL.md)) so the LLM system prompt stays focused exclusively on model-actionable behavior.

## 1. Two-Layer Card & Action Harmony
- **Self-Contained Interactive Cards**: Never duplicate the card header or summary prose above interactive cards (`retail_sales`, `accounts_cash`, `order_draft`, `create_client`, `vendor_bill`, `compound_action`, `receive_payment`, `dispatch_roster`, `invoice_ready`, `statement_ready`), and always suppress floating action chips on self-contained cards even when `flowState` is attached (so obsolete `Confirm & Book Order` / `Edit Draft` buttons never duplicate card CTAs).
- **Single Primary CTA per State & Synchronous Idempotency**: Never render duplicate `Confirm Now` / `Confirm & Log ...` or duplicate `View in ...` action buttons inside the top header and bottom footer of the same card. Use static status pills (`Ready`, `Confirmed`, `Logged`) in card headers, and gate every async card confirm handler through a synchronous mutex + completion latch (`runIdempotentAction`) so accidental double-taps cannot commit duplicate Firestore records.
- **Imperative Chip Preservation Alongside `followUps`**: Always preserve imperative/direct-action chips alongside `What would you like to do next?` follow-up suggestions via `isImperativeChip(chip)`:
  - Declarative flags: `chip.isPrimary === true || chip.isImperative === true`
  - Dynamic action prefixes (`IMPERATIVE_CHIP_PREFIXES`): `open_url:`, `create_order:`, `share_invoice:`
  - Direct actions (`IMPERATIVE_CHIP_ACTIONS`): contact pickers (`pick_phone_contact`, `pick_contact_celebration`, `pick_contact_lead`), confirm actions (`confirm_latest_payment`, `confirm_latest_expense`, `save_celebration_now`), modal/draft/PDF actions (`open_order_modal`, `open_add_client_modal`, `book_order`, `download_invoice_pdf`), and feedback queue actions.
- **Suppress Redundant Tab Navigation Chips**: Once `followUps` are attached to a message (active or prior turn), suppress pure tab-navigation/query chips (`view_celebrations`, `view_leads`, `view_ledger`, etc.) so cards never grow redundant navigation buttons across turns.

## 2. Store-First Shared Collections & Maps Persistence
- Keep shared dashboard collections in centralized ref-counted subscriptions in `src/store/clientStore.js` (zero per-tab `"Loading..."` re-fetches), drive toolbar priorities declaratively, and remove redundant floating buttons once promoted to dedicated nav pages.
- Preserve extracted Google Maps URLs (`mapLink`) and coordinates (`locationLat`, `locationLng`) through `consolidateRetailSales` (`src/utils/salesBatchUtils.js`) and `createBatchSales` (`src/store/clientStore.js`) onto both customer and confirmed order documents, rendering an interactive `📍 Map` pin badge directly on draft cards.

## 3. Non-Intrusive PWA Update Guard (`src/utils/pwaUpdate.js`)
- Actively check `reg.update()` on `sw.ready` and throttled `visibilitychange` (when `visible`), `focus`, and `online` events, and inspect `reg.waiting`, `reg.installing`, and `updatefound` (handling workers already in `'installed'`) so post-deploy updates reliably surface the `"New app update ready"` / `"Refresh"` pill.
- Keep `skipWaiting: false` and `clientsClaim: false` in `vite.config.js`, and keep `controllerchange` reloads strictly gated behind `userRequestedReload` (`applyPendingPwaUpdate()`) so background updates or tab switches never auto-reload an active session.
