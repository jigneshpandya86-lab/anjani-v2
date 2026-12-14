import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import {
  REPO_ROOT,
  APP_INDEX_PATH,
  collectIndexedEntries,
} from '../../scripts/generate-app-map.mjs'

describe('Application routing map & auto-generated symbol index contract', () => {
  it('verifies every file path referenced in docs/APP_MAP.md exists on disk', () => {
    const appMapPath = path.join(REPO_ROOT, 'docs', 'APP_MAP.md')
    expect(fs.existsSync(appMapPath)).toBe(true)

    const content = fs.readFileSync(appMapPath, 'utf8')
    const backtickPaths = Array.from(content.matchAll(/`([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+)`/g)).map(
      (m) => m[1],
    )

    const missing = []
    for (const rel of backtickPaths) {
      // Test suite shorthand names live inside src/test/
      const candidate =
        rel.includes('.test.') && !rel.startsWith('src/test/')
          ? path.join(REPO_ROOT, 'src', 'test', rel)
          : path.join(REPO_ROOT, rel)
      if (!fs.existsSync(candidate)) {
        missing.push(rel)
      }
    }

    expect(missing).toEqual([])
  })

  it('verifies docs/APP_INDEX.md covers every source file and stays synced with npm run map', () => {
    expect(fs.existsSync(APP_INDEX_PATH)).toBe(true)
    const indexContent = fs.readFileSync(APP_INDEX_PATH, 'utf8')
    const liveEntries = collectIndexedEntries(REPO_ROOT)

    const missingFiles = liveEntries
      .map((entry) => entry.relPath)
      .filter((relPath) => !indexContent.includes(`\`${relPath}\``))

    expect(missingFiles).toEqual([])
  })
})
