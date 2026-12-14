import fs from 'fs'
import path from 'path'
import { Buffer } from 'node:buffer'
import { fileURLToPath } from 'url'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  CANONICAL_SKUS_FALLBACK,
  getCoreSkillRules,
  getTextAgentSkillRules,
  getVisionSkillRules,
  formatSkuSlangForPrompt,
  buildStaticSystemInstruction,
} = require('../../functions/aiSkillPrompt')

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '../..')

describe('Anjani Operations Skill Contract', () => {
  const srcSkillPath = path.join(repoRoot, 'src/skills/anjani-operations/SKILL.md')
  const fnSkillPath = path.join(repoRoot, 'functions/skills/anjani-operations/SKILL.md')

  it('keeps client and Cloud Functions SKILL.md copies byte-for-byte synchronized and within the v5.8 size budget', () => {
    const srcSkill = fs.readFileSync(srcSkillPath, 'utf8')
    const fnSkill = fs.readFileSync(fnSkillPath, 'utf8')
    expect(srcSkill).toBe(fnSkill)
    expect(Buffer.byteLength(fnSkill, 'utf8')).toBeLessThanOrEqual(7200)
  })

  it('documents single-model Hydrogen 4 orchestration, explicit context caching, and production latency measurement', () => {
    const urs = fs.readFileSync(path.join(repoRoot, 'docs/Anjani-AI-URS.md'), 'utf8')
    expect(urs).toContain('Do not add a separate')
    expect(urs).toContain('generative intent-router call')
    expect(urs).toContain('measure end-to-end')
    expect(urs).toContain('explicit Vertex AI context caching')
  })

  it('enforces best-practice operational rules including two-layer UI harmony, draft mutability, WhatsApp ownership, prior image references, surname conflict guard, deliveryContactPerson, and zero hardwiring', () => {
    const skill = fs.readFileSync(fnSkillPath, 'utf8')
    const uiDoc = fs.readFileSync(path.join(repoRoot, 'docs/ui-architecture.md'), 'utf8')
    const archSkill = fs.readFileSync(
      path.join(repoRoot, '.agents/skills/anjani-ai-architecture/SKILL.md'),
      'utf8',
    )
    expect(skill).toContain('version: 5.8.0')
    expect(skill).toContain('Active Expense Categories')
    expect(skill).toContain('visualActionText')
    expect(skill).toContain('fromParty')
    expect(skill).toContain('toParty')
    expect(skill.toLowerCase()).not.toContain('shree sai petroleum')
    expect(skill.toLowerCase()).not.toContain('petroleum')
    const fnIndex = fs.readFileSync(path.join(repoRoot, 'functions/index.js'), 'utf8')
    expect(fnIndex).not.toContain('Shree Sai Petroleum')
    expect(fnIndex).not.toContain('Dievera')
    expect(fnIndex).not.toContain('Ankush Namdev')
    expect(fnIndex).not.toContain('Utsavbhai Patel')
    expect(skill).toContain('\n## 2.')
    expect(skill).toContain('\n## 3.')
    expect(skill).toContain('\n## 4.')
    expect(skill).toContain('manage_staff')
    expect(skill).toContain('isExplicitRate')
    expect(skill).toContain('edit_staff_advance')
    expect(skill).toContain('staff_advance')
    expect(skill).toContain('salary_settlements')
    expect(skill).toContain('intelligence_reports')
    expect(skill).toContain('sms_schedules')
    expect(skill).toContain('expense_categories')
    expect(skill).toContain('deletePermanent: true')
    expect(skill).toContain('reconcile: true')
    expect(skill).toContain("days`/`startDate`/`endDate` + `status: 'completed'")
    expect(skill).toContain('istToday')
    expect(skill).toContain('Two-Layer UI Harmony')
    expect(skill).toContain('Draft Mutability Guard')
    expect(skill).toContain('WhatsApp / Chat Screenshot Ownership')
    expect(skill).toContain('Prior Image & Thread References')
    expect(skill).toContain('inspect_prior_image')
    expect(skill).toContain('submit_ai_feedback')
    expect(skill).toContain('This is beyond my current AI capabilities')
    expect(skill).toContain('Submit improvement feedback')
    expect(skill).toContain('record_staff_advance')
    expect(skill).toContain('cancel_staff_advance')
    expect(skill).toContain('settle_staff_salary')
    expect(skill).toContain('update_staff_task')
    expect(skill).toContain('edit_transfer')
    expect(skill).toContain('cancel_stock_entry')
    expect(skill).toContain('manage_ai_memory')
    expect(skill).toContain('update_lead')
    expect(skill).toContain('record_vendor_bill')
    expect(skill).toContain('linkedExpenseId')
    expect(skill).toContain('Active SKU Catalog')
    expect(skill).toContain('Zero Hardwiring & Surname Conflict Guard')
    expect(skill).toContain('senderName')
    expect(skill).toContain('deliveryContactPerson')
    expect(skill).toContain('sequential: true')
    expect(skill).toContain('Finance Direction Split')
    expect(skill).toContain('vendorName,billNumber,billDate')
    expect(skill).toContain('amountCollected')
    expect(skill).toContain('sourceAccountId:"bank"|"counter"|"<staffId>"')
    expect(skill).toContain('staffName,payeeName,mobile,amount')
    expect(skill).toContain('This is beyond my current AI capabilities')
    expect(skill).toContain('intelligence_reports')
    expect(skill).not.toContain('supplierName')
    expect(skill).not.toContain('invoiceNumber')
    expect(skill).not.toContain('Bailey 1 Liter')
    expect(skill).not.toContain('Bailey 2 Liter')
    expect(skill).not.toContain('Bisleri 1 Liter')
    expect(skill).not.toContain('Rushi 1 Liter')
    expect(skill).not.toContain('update_time')
    expect(skill).not.toContain('update_date')
    expect(skill).not.toContain('cap ₹250')
    expect(skill).toContain('alternateMobile')
    expect(skill).toContain('mapLink')
    expect(skill).toContain('cheque')
    expect(skill).toContain('---NEXT---')
    expect(skill).toContain('clientName')
    expect(skill).toContain('payer on outgoing payouts')
    expect(skill.toLowerCase()).not.toContain('nilesh')
    expect(skill.toLowerCase()).not.toContain('hiteshbhai')
    expect(skill).not.toContain('centralized ref-counted')
    expect(uiDoc).toContain('open_url:')
    expect(uiDoc).toContain('Single Primary CTA per State')
    expect(uiDoc).toContain('runIdempotentAction')
    expect(archSkill).toContain('gemini-3.5-flash-lite')
    expect(archSkill).toContain('Idempotent Confirm Actions')
    expect(archSkill).toContain('9 canonical SKUs')
    expect(archSkill).toContain('edit_order')
    expect(archSkill).not.toContain('update_date')
    expect(archSkill).not.toContain('update_time')
    expect(archSkill).not.toContain('all 5 SKUs')
    expect(archSkill).not.toContain('all 5 canonical SKUs')
  })

  it('slices SKILL.md cleanly per mode and covers all 9 canonical SKUs dynamically in formatSkuSlangForPrompt', () => {
    const skill = fs.readFileSync(fnSkillPath, 'utf8')
    const core = getCoreSkillRules(skill)
    const textAgent = getTextAgentSkillRules(skill)
    const vision = getVisionSkillRules(skill)

    // Zero-tool JSON extractors never ingest tool/UI rules
    expect(core).toContain('Core Grounding & Guardrails')
    expect(core).not.toContain('update_draft')
    expect(core).not.toContain('edit_order')
    expect(core).not.toContain('---NEXT---')
    expect(core).not.toContain('inspect_prior_image')
    expect(core).not.toContain('submit_ai_feedback')
    expect(core).not.toContain('\n## 2.')
    expect(core).not.toContain('\n## 3.')
    expect(core).not.toContain('\n## 4.')

    // Stage 2 text agent includes ## 1-3 and excludes Vision ## 4
    expect(textAgent).toContain('\n## 2.')
    expect(textAgent).toContain('\n## 3.')
    expect(textAgent).not.toContain('\n## 4.')
    expect(buildStaticSystemInstruction(skill)).toBe(textAgent)

    // Vision OCR includes ## 1 + ## 4 and excludes agent/tool sections ## 2-3
    expect(vision).toContain('Core Grounding & Guardrails')
    expect(vision).toContain('Multimodal Vision OCR')
    expect(vision).not.toContain('\n## 2.')
    expect(vision).not.toContain('\n## 3.')

    // Dynamic 9-SKU coverage in formatSkuSlangForPrompt
    const slangDefault = formatSkuSlangForPrompt()
    expect(CANONICAL_SKUS_FALLBACK).toHaveLength(9)
    for (const sku of CANONICAL_SKUS_FALLBACK) {
      expect(slangDefault).toContain(sku.label)
    }

    const slangCustom = formatSkuSlangForPrompt([
      { id: 'anjani_200ml', label: 'Anjani 200ml', unit: 'Box', piecesPerBox: 48 },
      { id: 'bisleri_1l', label: 'Bisleri 1 Liter', unit: 'Case / Box' },
    ])
    expect(slangCustom).toContain('Bisleri 1 Liter')
    expect(slangCustom).not.toContain('Rushi 500ml')
  })
})
