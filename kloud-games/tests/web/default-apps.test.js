import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const testDir = dirname(fileURLToPath(import.meta.url))
const appsPath = resolve(testDir, '../../src_assets/windows/assets/apps.json')

function readAppsConfig() {
  return JSON.parse(readFileSync(appsPath, 'utf8'))
}

describe('default Windows apps', () => {
  it('parses as an object with an apps array', () => {
    const config = readAppsConfig()
    expect(config).toBeTypeOf('object')
    expect(Array.isArray(config.apps)).toBe(true)
    expect(config.apps.length).toBeGreaterThan(0)
  })

  it('starts with the Desktop entry', () => {
    const [first] = readAppsConfig().apps
    expect(first).toEqual({
      name: 'Desktop',
      'image-path': 'desktop.png'
    })
  })

  it('keeps the Desktop and Steam Big Picture entries', () => {
    const names = readAppsConfig().apps.map((app) => app.name)
    expect(names).toContain('Desktop')
    expect(names).toContain('Steam Big Picture')
  })
})
