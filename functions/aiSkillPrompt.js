const fs = require('fs')
const path = require('path')

const CANONICAL_SKUS_FALLBACK = [
  { id: 'anjani_200ml', label: 'Anjani 200ml', unit: 'Box', piecesPerBox: 48 },
  { id: 'bailey_250ml', label: 'Bailey 250ml', unit: 'Case / Box' },
  { id: 'bailey_500ml', label: 'Bailey 500ml', unit: 'Case / Box' },
  { id: 'bailey_1l', label: 'Bailey 1 Liter', unit: 'Case / Box' },
  { id: 'bailey_2l', label: 'Bailey 2 Liter', unit: 'Case / Box' },
  { id: 'bisleri_200ml', label: 'Bisleri 200ml', unit: 'Case / Box' },
  { id: 'bisleri_1l', label: 'Bisleri 1 Liter', unit: 'Case / Box' },
  { id: 'rushi_500ml', label: 'Rushi 500ml', unit: 'Case / Box' },
  { id: 'rushi_1l', label: 'Rushi 1 Liter', unit: 'Case / Box' },
]

let cachedSkillInstructions = null

function getCachedSkillInstructions(customPath) {
  if (!customPath && cachedSkillInstructions !== null) return cachedSkillInstructions
  try {
    const skillPath = customPath || path.join(__dirname, 'skills/anjani-operations/SKILL.md')
    const raw = fs.readFileSync(skillPath, 'utf8')
    if (!customPath) cachedSkillInstructions = raw
    return raw
  } catch {
    if (!customPath) cachedSkillInstructions = ''
    return ''
  }
}

function clearSkillCache() {
  cachedSkillInstructions = null
}

function stripSkillFrontmatter(text) {
  if (!text) return ''
  const trimmed = String(text).trim()
  if (!trimmed.startsWith('---')) return trimmed
  const closeIdx = trimmed.indexOf('\n---', 3)
  if (closeIdx === -1) return trimmed
  return trimmed.slice(closeIdx + 4).trim()
}

function getCoreSkillRules(rawSkillText) {
  const full = stripSkillFrontmatter(rawSkillText !== undefined ? rawSkillText : getCachedSkillInstructions())
  if (!full) return ''
  const idx = full.indexOf('\n## 2.')
  if (idx > 0) return full.slice(0, idx).trim()
  const idx3 = full.indexOf('\n## 3.')
  return (idx3 > 0 ? full.slice(0, idx3) : full).trim()
}

function getTextAgentSkillRules(rawSkillText) {
  const full = stripSkillFrontmatter(rawSkillText !== undefined ? rawSkillText : getCachedSkillInstructions())
  if (!full) return ''
  const idxVision = full.indexOf('\n## 4.')
  return (idxVision > 0 ? full.slice(0, idxVision) : full).trim()
}

function getVisionSkillRules(rawSkillText) {
  const full = stripSkillFrontmatter(rawSkillText !== undefined ? rawSkillText : getCachedSkillInstructions())
  if (!full) return ''
  const idxSec2 = full.indexOf('\n## 2.')
  const idxSec3 = full.indexOf('\n## 3.')
  const idxVision = full.indexOf('\n## 4.')
  const cutStart = idxSec2 > 0 ? idxSec2 : idxSec3
  if (cutStart > 0 && idxVision > cutStart) {
    return `${full.slice(0, cutStart).trim()}\n\n${full.slice(idxVision + 1).trim()}`
  }
  return full.trim()
}

function buildSkuSlangEntry(sku) {
  const label = String(sku?.label || sku?.name || '').trim()
  if (!label) return ''
  const lower = label.toLowerCase()
  const unit = sku?.unit || 'Case / Box'
  const ppb = Number(sku?.piecesPerBox) > 0 ? `, ${sku.piecesPerBox} pcs/box` : ''
  const aliases = []

  if (lower.includes('anjani') && lower.includes('200')) {
    aliases.push('"petli"', '"petly"', '"patli"', 'default 200ml when brand omitted')
  } else if (lower.includes('bisleri') && lower.includes('200')) {
    aliases.push('"bisleri 200"', '"bisleri 200ml"', '"bisleri small"')
  } else if (lower.includes('bailey') && lower.includes('250')) {
    aliases.push('"chhota botal"', '"chhoti"', '"mini"', '"250ml"')
  } else if (lower.includes('rushi') && lower.includes('500')) {
    aliases.push('"rushi 500"', '"rushi 500ml"', '"rushi half"')
  } else if (lower.includes('bailey') && lower.includes('500')) {
    aliases.push('"500ml"', '"aadho liter"', '"half liter"', '"500"')
  } else if (lower.includes('bisleri') && (lower.includes('1 l') || lower.includes('1l'))) {
    aliases.push('"bisleri 1L"', '"bisleri 1 liter"', '"bisleri badi"')
  } else if (lower.includes('rushi') && (lower.includes('1 l') || lower.includes('1l'))) {
    aliases.push('"rushi 1L"', '"rushi 1 liter"')
  } else if (lower.includes('bailey') && (lower.includes('1 l') || lower.includes('1l'))) {
    aliases.push('"1 liter"', '"1L"', '"ek liter"', '"badi botal"')
  } else if (lower.includes('2 l') || lower.includes('2l')) {
    aliases.push('"2 liter"', '"2L"', '"jumbo"', '"family pack"')
  }

  const aliasText = aliases.length > 0 ? ` <- ${aliases.join(', ')}` : ''
  return `- ${label} (${unit}${ppb})${aliasText}`
}

function formatSkuSlangForPrompt(resolvedSkus = []) {
  const skus =
    Array.isArray(resolvedSkus) && resolvedSkus.length > 0
      ? resolvedSkus.filter((s) => s && (s.label || s.name))
      : CANONICAL_SKUS_FALLBACK

  const defaultSku = skus[0] || CANONICAL_SKUS_FALLBACK[0]
  const defaultLabel = defaultSku.label || defaultSku.name || 'Anjani 200ml'
  const defaultPpb = Number(defaultSku.piecesPerBox) > 0 ? Number(defaultSku.piecesPerBox) : 48
  const skuLines = skus.map(buildSkuSlangEntry).filter(Boolean).join('\n')

  return `\n\n## PRODUCT SLANG & UNIT DICTIONARY:
${skuLines}
- Units: "kedi"/"crate"/"khokhu"/"case"/"peti"/"box" = Box/Case. "nung"/"nang"/"નંગ"/"piece"/"pcs"/"bottle"/"બોટલ" = individual pieces; convert to whole boxes via Math.ceil(pieces / ${defaultPpb}) for ${defaultLabel} (e.g. 48 nung = 1 box, 1000 nung = 21 boxes).
- "hajar"/"હજાર" = 1000 (if number >= 100 like "4000 hajar nung", treat as 4,000, NOT 4,000,000).
- Shifts & Venues: "savare"/"સવારે" = morning, "bapore"/"બપોરે" = afternoon, "sanje"/"સાંજે" = evening; "party plot"/"wadi"/"hall" = delivery venue; "caterers"/"કેટરર્સ" = catering client.\n`
}

function buildStaticSystemInstruction(rawSkillText) {
  return getTextAgentSkillRules(rawSkillText)
}

module.exports = {
  CANONICAL_SKUS_FALLBACK,
  getCachedSkillInstructions,
  clearSkillCache,
  stripSkillFrontmatter,
  getCoreSkillRules,
  getTextAgentSkillRules,
  getVisionSkillRules,
  formatSkuSlangForPrompt,
  buildStaticSystemInstruction,
}
