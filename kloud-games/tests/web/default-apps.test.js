import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const testDir = dirname(fileURLToPath(import.meta.url))
const appsPath = resolve(testDir, '../../src_assets/windows/assets/apps.json')
const coverPath = resolve(testDir, '../../src_assets/common/assets/kolnd-hub.png')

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

  it('ships Kolnd Hub Big Picture as the first app', () => {
    const [first] = readAppsConfig().apps
    expect(first).toEqual({
      name: 'Kolnd Hub Big Picture',
      cmd: 'kolnd-hub://big-picture',
      'auto-detach': true,
      'wait-all': true,
      'image-path': 'kolnd-hub.png'
    })
  })

  it('keeps the Desktop and Steam Big Picture entries', () => {
    const names = readAppsConfig().apps.map((app) => app.name)
    expect(names).toContain('Desktop')
    expect(names).toContain('Steam Big Picture')
  })

  it('ships a 600x800 PNG cover', () => {
    const cover = readFileSync(coverPath)
    expect(cover.subarray(1, 4).toString('ascii')).toBe('PNG')
    expect(cover.readUInt32BE(16)).toBe(600)
    expect(cover.readUInt32BE(20)).toBe(800)
  })
})
