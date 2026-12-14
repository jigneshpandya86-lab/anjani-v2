import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(__dirname, '..')
export const APP_INDEX_PATH = path.join(REPO_ROOT, 'docs', 'APP_INDEX.md')

const SOURCE_EXTENSIONS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'])
const SCAN_TARGETS = [
  { dir: 'src', excludeDirs: new Set(['test', 'shims']) },
  { dir: 'functions', excludeDirs: new Set(['node_modules', 'skills']) },
  { dir: 'public', excludeDirs: new Set(), extensions: new Set(['.js']) },
  { dir: 'scripts', excludeDirs: new Set() },
]

function walkFiles(absDir, excludeDirs, extensions = SOURCE_EXTENSIONS) {
  if (!fs.existsSync(absDir)) return []
  const out = []
  const entries = fs.readdirSync(absDir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const fullPath = path.join(absDir, entry.name)
    if (entry.isDirectory()) {
      if (excludeDirs.has(entry.name)) continue
      out.push(...walkFiles(fullPath, excludeDirs, extensions))
    } else if (entry.isFile() && extensions.has(path.extname(entry.name))) {
      out.push(fullPath)
    }
  }
  return out.sort()
}

/**
 * Extracts top-level exported/key symbol names with 1-based line numbers.
 */
export function extractSymbolsFromSource(content) {
  const lines = String(content || '').split(/\r?\n/)
  const seen = new Set()
  const symbols = []

  const addSymbol = (name, line) => {
    if (!name || seen.has(name)) return
    seen.add(name)
    symbols.push({ name, line })
  }

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1
    const line = lines[i]

    // 1. Named ESM exports
    let match = line.match(
      /^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
    )
    if (match) {
      addSymbol(match[1], lineNum)
      continue
    }

    // 2. Cloud Functions / CommonJS named exports (`exports.foo = ...`)
    match = line.match(/^exports\.([A-Za-z_$][A-Za-z0-9_$]*)\s*=/)
    if (match) {
      addSymbol(match[1], lineNum)
      continue
    }

    // 3. Top-level column-0 declarations (React components or core Node functions)
    match = line.match(/^(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/)
    if (match) {
      addSymbol(match[1], lineNum)
      continue
    }

    // 4. Column-0 PascalCase React components or top-level UPPER_SNAKE constants
    match = line.match(/^const\s+([A-Z][A-Za-z0-9_]*)\s*=/)
    if (match) {
      addSymbol(match[1], lineNum)
    }
  }

  return {
    lineCount: lines.length,
    symbols,
  }
}

export function collectIndexedEntries(rootDir = REPO_ROOT) {
  const entries = []
  for (const target of SCAN_TARGETS) {
    const absTarget = path.join(rootDir, target.dir)
    const files = walkFiles(absTarget, target.excludeDirs, target.extensions || SOURCE_EXTENSIONS)
    for (const filePath of files) {
      const relPath = path.relative(rootDir, filePath).split(path.sep).join('/')
      const raw = fs.readFileSync(filePath, 'utf8')
      const { lineCount, symbols } = extractSymbolsFromSource(raw)
      entries.push({
        relPath,
        section: target.dir,
        lineCount,
        symbols,
      })
    }
  }
  return entries
}

export function buildAppIndex(rootDir = REPO_ROOT) {
  const entries = collectIndexedEntries(rootDir)
  const testDir = path.join(rootDir, 'src', 'test')
  const testFiles = fs.existsSync(testDir)
    ? fs
        .readdirSync(testDir)
        .filter((f) => /\.(test|spec)\.[jt]sx?$/.test(f))
        .sort()
    : []

  const grouped = new Map()
  for (const entry of entries) {
    const parts = entry.relPath.split('/')
    const groupKey = parts.length >= 2 && parts[0] === 'src' ? `${parts[0]}/${parts[1]}` : parts[0]
    if (!grouped.has(groupKey)) grouped.set(groupKey, [])
    grouped.get(groupKey).push(entry)
  }

  const lines = [
    '# Anjani V2 — Auto-Generated Symbol & File Index',
    '',
    '> **Do not edit manually.** Regenerate after code changes with `npm run map`.',
    '> For feature/module routing, read [APP_MAP.md](./APP_MAP.md) first.',
    '',
  ]

  for (const [groupKey, groupEntries] of grouped.entries()) {
    lines.push(`## ${groupKey}`)
    lines.push('')
    lines.push('| File | Lines | Key & Exported Symbols (`symbol@line`) |')
    lines.push('| :--- | ---: | :--- |')
    for (const item of groupEntries) {
      const symSummary =
        item.symbols.length > 0
          ? item.symbols
              .slice(0, 18)
              .map((s) => `\`${s.name}@${s.line}\``)
              .join(', ') +
            (item.symbols.length > 18 ? `, … (+${item.symbols.length - 18} more)` : '')
          : '_default / config_'
      lines.push(`| \`${item.relPath}\` | ${item.lineCount} | ${symSummary} |`)
    }
    lines.push('')
  }

  lines.push(`## src/test (${testFiles.length} suites)`)
  lines.push('')
  lines.push(testFiles.map((f) => `\`${f}\``).join(' · '))
  lines.push('')

  return lines.join('\n')
}

export function writeAppIndex(rootDir = REPO_ROOT) {
  const content = buildAppIndex(rootDir)
  const outPath = path.join(rootDir, 'docs', 'APP_INDEX.md')
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, content, 'utf8')
  return outPath
}

const isCli =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isCli) {
  const outPath = writeAppIndex()
  console.log(`Generated ${path.relative(REPO_ROOT, outPath)}`)
}
