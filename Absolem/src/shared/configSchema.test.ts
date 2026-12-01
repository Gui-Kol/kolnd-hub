import { describe, expect, expectTypeOf, it } from 'vitest'
import { STORE_KEYS, type AbsolemConfig } from './config'
import {
  CONFIG_KEYS,
  CONFIG_SCHEMA,
  CONFIG_SCHEMA_COVERS_STORE_KEYS,
  SCHEMA_VERSIONS,
  STORE_SCHEMA_VERSION,
  matchesSchemaShape,
  type ConfigSchemaKey
} from './configSchema'

describe('schema declarativo do config', () => {
  it('as chaves do schema são exatamente as de AbsolemConfig (compilação)', () => {
    expectTypeOf<ConfigSchemaKey>().toEqualTypeOf<keyof AbsolemConfig>()
    expect(CONFIG_SCHEMA_COVERS_STORE_KEYS).toBe(true)
    expect([...CONFIG_KEYS].sort()).toEqual([...STORE_KEYS, 'routines'].sort())
    expect(new Set(CONFIG_KEYS).size).toBe(CONFIG_KEYS.length)
  })

  it('toda chave referencia o normalizador de mesmo nome e uma versão conhecida', () => {
    for (const key of CONFIG_KEYS) {
      const entry = CONFIG_SCHEMA[key]
      expect(entry.normalize).toBe(key)
      expect(SCHEMA_VERSIONS).toContain(entry.since)
      expect(entry.shape.type).toBeDefined()
    }
  })

  it('a versão corrente é a última declarada', () => {
    expect(STORE_SCHEMA_VERSION).toBe(SCHEMA_VERSIONS[SCHEMA_VERSIONS.length - 1])
    expect(STORE_SCHEMA_VERSION).toBe('1.17.0')
  })

  it('valida tipo, propriedades e additionalProperties', () => {
    const overlay = CONFIG_SCHEMA.overlay.shape
    expect(matchesSchemaShape(overlay, { visible: true, position: 'top-left' })).toBe(true)
    expect(matchesSchemaShape(overlay, {})).toBe(true)
    expect(matchesSchemaShape(overlay, { visible: 'sim' })).toBe(false)
    expect(matchesSchemaShape(overlay, { desconhecido: 1 })).toBe(false)

    const voice = CONFIG_SCHEMA.voice.shape
    expect(matchesSchemaShape(voice, { inputDeviceId: null })).toBe(true)
    expect(matchesSchemaShape(voice, { inputDeviceId: 1 })).toBe(false)

    const routines = CONFIG_SCHEMA.routines.shape
    expect(matchesSchemaShape(routines, [])).toBe(true)
    expect(matchesSchemaShape(routines, {})).toBe(false)
  })
})
