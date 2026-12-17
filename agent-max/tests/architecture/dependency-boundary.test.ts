/**
 * Architecture tests (spec 6, 13): the Agent Max module is an isolated
 * engine. These tests fail the build on any dependency that escapes the
 * module or violates the layer boundaries.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const MODULE_ROOT = fileURLToPath(new URL('../..', import.meta.url))

const FORBIDDEN_SYSTEM_PATTERN = /neuromesh|agent[-_]?pro|agent[-_]?lite|freellmapi|storm[-_]?agent|stormagent/i

const LAYER_RULES: { layer: string; prefix: string; forbidden: string[] }[] = [
  { layer: 'domain', prefix: 'domain/', forbidden: ['engine/', 'infrastructure/', 'application/'] },
  { layer: 'engine', prefix: 'engine/', forbidden: ['infrastructure/', 'application/'] },
  { layer: 'infrastructure', prefix: 'infrastructure/', forbidden: ['application/'] },
]

function listFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...listFiles(full))
    else if (entry.endsWith('.ts')) out.push(full)
  }
  return out
}

interface ImportRef {
  readonly file: string
  readonly specifier: string
}

function importsOf(file: string, source: string): ImportRef[] {
  const refs: ImportRef[] = []
  const patterns = [/from\s+['"]([^'"]+)['"]/g, /import\s+['"]([^'"]+)['"]/g, /import\(\s*['"]([^'"]+)['"]\s*\)/g]
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      refs.push({ file, specifier: match[1] ?? '' })
    }
  }
  return refs
}

const files = listFiles(MODULE_ROOT)
const allImports = files.flatMap((file) => importsOf(file, readFileSync(file, 'utf8')))

function relativeToModule(file: string): string {
  return file.slice(MODULE_ROOT.length).replaceAll('\\', '/')
}

function resolvesInsideModule(specifier: string): string | null {
  if (!specifier.startsWith('.')) return null
  return resolve(MODULE_ROOT, specifier).replaceAll('\\', '/')
}

describe('Agent Max module isolation', () => {
  it('contains source files', () => {
    expect(files.length).toBeGreaterThan(10)
  })

  it('imports nothing from the surrounding Storm systems or other agent engines', () => {
    const offenders = allImports.filter((ref) => FORBIDDEN_SYSTEM_PATTERN.test(ref.specifier))
    expect(offenders, offenders.map((o) => `${o.file}: ${o.specifier}`).join('\n')).toEqual([])
  })

  it('does not import outside the agent-max module boundary', () => {
    const offenders = allImports
      .filter((ref) => ref.specifier.startsWith('.'))
      .filter((ref) => {
        const target = resolve(resolve(ref.file, '..'), ref.specifier).replaceAll('\\', '/')
        return !target.startsWith(MODULE_ROOT)
      })
    expect(offenders, offenders.map((o) => `${o.file}: ${o.specifier}`).join('\n')).toEqual([])
  })

  it('only uses node builtins and vitest as external packages', () => {
    const allowed = /^(node:|vitest)/
    const offenders = allImports.filter((ref) => !ref.specifier.startsWith('.') && !allowed.test(ref.specifier))
    expect(offenders, offenders.map((o) => `${o.file}: ${o.specifier}`).join('\n')).toEqual([])
  })
})

describe('Agent Max layer boundaries', () => {
  for (const rule of LAYER_RULES) {
    it(`the ${rule.layer} layer never imports ${rule.forbidden.join(', ')}`, () => {
      const offenders = allImports.filter((ref) => {
        const from = relativeToModule(ref.file)
        if (!from.startsWith(rule.prefix)) return false
        const target = resolvesInsideModule(ref.specifier)
        if (target === null) return false
        const targetRel = target.slice(MODULE_ROOT.length)
        return rule.forbidden.some((forbidden) => targetRel.startsWith(forbidden))
      })
      expect(offenders, offenders.map((o) => `${o.file}: ${o.specifier}`).join('\n')).toEqual([])
    })
  }
})
