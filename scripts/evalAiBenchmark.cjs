#!/usr/bin/env node
/**
 * Golden-Prompt Eval & meta/aiUsage_* Cached-Token Telemetry Benchmark CLI.
 *
 * Usage:
 *   node scripts/evalAiBenchmark.cjs --offline
 *   node scripts/evalAiBenchmark.cjs --telemetry [--days 7]
 *   node scripts/evalAiBenchmark.cjs --live [--limit 5]
 *
 * Notes:
 * - --offline (default) runs zero-network deterministic routing, tool-scoping,
 *   SKILL.md budget, static cacheability, and Stage 2 query_records verification.
 * - --telemetry reads Firestore meta/aiUsage_* via Firebase CLI credentials
 *   (or FIREBASE_ACCESS_TOKEN) and reports prompt/cached/output token KPIs.
 * - --live calls the deployed askAnjaniAi callable endpoint (requires FIREBASE_ID_TOKEN)
 *   on golden prompts and prints per-turn tokenUsage + meta/aiUsage_* delta.
 */

const fs = require('fs')
const path = require('path')
const https = require('https')
const {
  GOLDEN_EVAL_PROMPTS,
  evaluateOfflineGoldenSuite,
  summarizeAiUsageTelemetry,
  formatEvalReport,
  formatTelemetryReport,
} = require('../functions/aiEvalBenchmark')

function parseCliArgs(argv = []) {
  const args = new Set(argv)
  const getVal = (flag, fallback) => {
    const idx = argv.indexOf(flag)
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : fallback
  }
  return {
    offline: args.has('--offline') || (!args.has('--telemetry') && !args.has('--live')),
    telemetry: args.has('--telemetry'),
    live: args.has('--live'),
    days: Number(getVal('--days', '7')) || 7,
    limit: Number(getVal('--limit', String(GOLDEN_EVAL_PROMPTS.length))) || GOLDEN_EVAL_PROMPTS.length,
    endpoint: getVal('--url', 'https://asia-south1-anjaniappnew.cloudfunctions.net/askAnjaniAi'),
  }
}

function getFirebaseCliToken() {
  const cfgPath = path.join(process.env.HOME || '', '.config/configstore/firebase-tools.json')
  if (!fs.existsSync(cfgPath)) return ''
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  return cfg?.tokens?.access_token || ''
}

function fetchJsonHttps(url, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const req = https.request(
      {
        hostname: u.hostname,
        path: `${u.pathname}${u.search}`,
        method,
        headers,
      },
      (res) => {
        let raw = ''
        res.on('data', (chunk) => { raw += chunk })
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw || '{}')
            if (res.statusCode >= 400) {
              reject(new Error(`HTTP ${res.statusCode}: ${raw.slice(0, 300)}`))
              return
            }
            resolve(parsed)
          } catch (err) {
            reject(err)
          }
        })
      },
    )
    req.on('error', reject)
    if (body) req.write(typeof body === 'string' ? body : JSON.stringify(body))
    req.end()
  })
}

function decodeFirestoreValue(v) {
  if (!v || typeof v !== 'object') return undefined
  if ('stringValue' in v) return v.stringValue
  if ('integerValue' in v) return Number(v.integerValue)
  if ('doubleValue' in v) return Number(v.doubleValue)
  if ('booleanValue' in v) return Boolean(v.booleanValue)
  if ('mapValue' in v) {
    const out = {}
    for (const [k, fv] of Object.entries(v.mapValue?.fields || {})) {
      out[k] = decodeFirestoreValue(fv)
    }
    return out
  }
  return undefined
}

async function fetchAiUsageDocs(days = 7) {
  const token = process.env.FIREBASE_ACCESS_TOKEN || getFirebaseCliToken()
  if (!token) {
    throw new Error('No Firebase CLI access token found; set FIREBASE_ACCESS_TOKEN or run `firebase login`.')
  }
  const url = 'https://firestore.googleapis.com/v1/projects/anjaniappnew/databases/(default)/documents/meta?pageSize=60'
  const data = await fetchJsonHttps(url, {
    headers: { Authorization: `Bearer ${token}` },
  })
  const docs = (data.documents || [])
    .filter((d) => /\/aiUsage_\d{4}-\d{2}-\d{2}$/.test(d.name || ''))
    .map((d) => {
      const id = d.name.split('/').pop()
      const decoded = {}
      for (const [k, v] of Object.entries(d.fields || {})) {
        decoded[k] = decodeFirestoreValue(v)
      }
      return { id, ...decoded }
    })
    .sort((a, b) => String(a.date || a.id).localeCompare(String(b.date || b.id)))
    .slice(-Math.max(1, days))

  return docs
}

async function runLiveEval({ limit, endpoint }) {
  const idToken = process.env.FIREBASE_ID_TOKEN || ''
  if (!idToken) {
    throw new Error('Live eval requires FIREBASE_ID_TOKEN env var for authenticated askAnjaniAi calls.')
  }
  const subset = GOLDEN_EVAL_PROMPTS.slice(0, limit)
  const results = []
  for (const item of subset) {
    const t0 = Date.now()
    const resp = await fetchJsonHttps(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: {
        data: {
          text: item.prompt,
          mode: 'auto',
          ...(Array.isArray(item.conversationHistory) ? { conversationHistory: item.conversationHistory } : {}),
        },
      },
    })
    const payload = resp.result || resp
    const u = payload.tokenUsage || {}
    results.push({
      id: item.id,
      type: payload.type,
      modelUsed: payload.modelUsed,
      routeMode: u.routeMode || 'unknown',
      domain: u.domain || 'unknown',
      promptTokens: u.promptTokens || 0,
      cachedTokens: u.cachedTokens || 0,
      outputTokens: u.outputTokens || 0,
      latencyMs: Date.now() - t0,
    })
  }
  console.log('=== Live askAnjaniAi Golden Benchmark ===')
  console.table(results)
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2))

  if (opts.offline) {
    const evalRes = await evaluateOfflineGoldenSuite()
    console.log(formatEvalReport(evalRes))
    const b = evalRes.budgetAudit
    const budgetOk =
      b.coreHasNoToolOrUiLeak &&
      b.textExcludesVisionSection &&
      b.visionExcludesAgentAndTools &&
      b.skuSlangCoversAll9Skus &&
      b.staticSystemInstructionStable &&
      b.boundedContextWithinLimit &&
      b.clientsPreservedInBoundedContext
    if (evalRes.failed > 0 || !budgetOk) {
      process.exitCode = 1
    }
  }

  if (opts.telemetry) {
    const docs = await fetchAiUsageDocs(opts.days)
    const summary = summarizeAiUsageTelemetry(docs)
    console.log('\n' + formatTelemetryReport(summary))
  }

  if (opts.live) {
    await runLiveEval(opts)
  }
}

main().catch((err) => {
  console.error('Benchmark error:', err.message)
  process.exit(1)
})
