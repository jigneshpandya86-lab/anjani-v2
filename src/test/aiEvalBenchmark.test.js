import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  auditPromptTokenBudget,
  summarizeAiUsageTelemetry,
  evaluateOfflineGoldenSuite,
  formatTelemetryReport,
  formatEvalReport,
} = require('../../functions/aiEvalBenchmark')

describe('functions/aiEvalBenchmark (Golden Eval & Cached-Token Telemetry)', () => {
  it('audits prompt token budgets, skill slicing, 9-SKU coverage, static cacheability, and 4200-char client protection', () => {
    const audit = auditPromptTokenBudget()
    expect(audit.skillBytes).toBeLessThanOrEqual(7200)
    expect(audit.coreHasNoToolOrUiLeak).toBe(true)
    expect(audit.textExcludesVisionSection).toBe(true)
    expect(audit.visionExcludesAgentAndTools).toBe(true)
    expect(audit.skuSlangCoversAll9Skus).toBe(true)
    expect(audit.staticSystemInstructionStable).toBe(true)
    expect(audit.boundedContextWithinLimit).toBe(true)
    expect(audit.clientsPreservedInBoundedContext).toBe(true)

    const starvedAudit = auditPromptTokenBudget({
      memoriesBlock: `\n\n## MEMORIES:\n${'Rule line '.repeat(410)}`,
      clientsBlock: '\n\n## KNOWN EXISTING CUSTOMERS:\n• "Last Preserved Client [9800000099]"',
    })
    expect(starvedAudit.clientsPreservedInBoundedContext).toBe(false)
  })

  it('aggregates meta/aiUsage_* docs and computes cached-token hit rate and per-model breakdown', () => {
    const summary = summarizeAiUsageTelemetry([
      {
        id: 'aiUsage_2026-12-11',
        date: '2026-12-11',
        requests: 10,
        promptTokens: 20000,
        cachedTokens: 12000,
        outputTokens: 1500,
        totalTokens: 21500,
        models: {
          'gemini-4-hydrogen': { requests: 8, promptTokens: 16000, cachedTokens: 10000, outputTokens: 1200, totalTokens: 17200 },
          'gemini-3_6-flash': { requests: 2, promptTokens: 4000, cachedTokens: 2000, outputTokens: 300, totalTokens: 4300 },
        },
      },
      {
        id: 'aiUsage_2026-12-12',
        date: '2026-12-12',
        requests: 5,
        promptTokens: 10000,
        cachedTokens: 6000,
        outputTokens: 750,
        totalTokens: 10750,
        models: {
          'gemini-4-hydrogen': { requests: 5, promptTokens: 10000, cachedTokens: 6000, outputTokens: 750, totalTokens: 10750 },
        },
      },
    ])

    expect(summary.days).toBe(2)
    expect(summary.totalRequests).toBe(15)
    expect(summary.promptTokens).toBe(30000)
    expect(summary.cachedTokens).toBe(18000)
    expect(summary.cacheHitRatePct).toBe(60)
    expect(summary.avgPromptTokens).toBe(2000)
    expect(summary.models['gemini-4-hydrogen'].cacheHitRatePct).toBe(61.54)

    const report = formatTelemetryReport(summary)
    expect(report).toContain('60% cache hit rate')
    expect(report).toContain('gemini-4-hydrogen')
  })

  it('passes 100% of offline golden eval cases across fast_read, Stage 2 scoping, deliveryTime, and query_records', async () => {
    const res = await evaluateOfflineGoldenSuite()
    expect(res.failed).toBe(0)
    expect(res.passRatePct).toBe(100)
    const formatted = formatEvalReport(res)
    expect(formatted).toContain('17/17 passed (100%)')
  })
})
