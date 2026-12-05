import { describe, expect, it } from 'vitest'
import {
  defaultGameSuspensionPrefs,
  defaultGameSuspensionSkipped,
  isGameSuspensionStatus,
  normalizeGameSuspensionPrefs,
  type GameSuspensionStatus
} from './gameSuspension'

function validStatus(): GameSuspensionStatus {
  return {
    prefs: { enabled: true, notifyOnEnter: false },
    suspended: false,
    since: null,
    gameCount: 0,
    skipped: { 'ram-auto': 0, saude: 0 },
    lastSession: null
  }
}

describe('normalizeGameSuspensionPrefs', () => {
  it('default desligado (opt-in)', () => {
    expect(defaultGameSuspensionPrefs()).toEqual({ enabled: false, notifyOnEnter: false })
    expect(normalizeGameSuspensionPrefs(undefined)).toEqual({
      enabled: false,
      notifyOnEnter: false
    })
  })

  it('objeto válido preserva os booleanos', () => {
    expect(normalizeGameSuspensionPrefs({ enabled: true, notifyOnEnter: true })).toEqual({
      enabled: true,
      notifyOnEnter: true
    })
  })

  it('só === true liga; texto/1/ausente viram false', () => {
    expect(normalizeGameSuspensionPrefs({ enabled: 'sim', notifyOnEnter: 1 })).toEqual({
      enabled: false,
      notifyOnEnter: false
    })
    expect(normalizeGameSuspensionPrefs({ enabled: true })).toEqual({
      enabled: true,
      notifyOnEnter: false
    })
  })

  it('lixo (null, array, texto, {}) volta ao default', () => {
    for (const input of [null, [], 'ligado', 42, {}]) {
      expect(normalizeGameSuspensionPrefs(input)).toEqual({
        enabled: false,
        notifyOnEnter: false
      })
    }
  })
})

describe('defaultGameSuspensionSkipped', () => {
  it('zera as duas origens e devolve um objeto novo', () => {
    const first = defaultGameSuspensionSkipped()
    const second = defaultGameSuspensionSkipped()
    expect(first).toEqual({ 'ram-auto': 0, saude: 0 })
    expect(first).not.toBe(second)
  })
})

describe('isGameSuspensionStatus', () => {
  it('aceita um status completo e a última sessão', () => {
    expect(isGameSuspensionStatus(validStatus())).toBe(true)
    expect(
      isGameSuspensionStatus({
        ...validStatus(),
        suspended: true,
        since: '2026-12-04T10:00:00.000Z',
        gameCount: 1,
        skipped: { 'ram-auto': 2, saude: 3 },
        lastSession: {
          startedAt: '2026-12-04T09:00:00.000Z',
          endedAt: '2026-12-04T09:30:00.000Z',
          skipped: { 'ram-auto': 1, saude: 0 }
        }
      })
    ).toBe(true)
  })

  it('rejeita formas erradas nos campos principais', () => {
    expect(isGameSuspensionStatus(null)).toBe(false)
    expect(isGameSuspensionStatus([])).toBe(false)
    expect(isGameSuspensionStatus('status')).toBe(false)

    const missingPrefs = { ...validStatus(), prefs: undefined }
    expect(isGameSuspensionStatus(missingPrefs)).toBe(false)

    const badPrefs = { ...validStatus(), prefs: { enabled: 'sim', notifyOnEnter: false } }
    expect(isGameSuspensionStatus(badPrefs)).toBe(false)

    const badSuspended = { ...validStatus(), suspended: 'sim' }
    expect(isGameSuspensionStatus(badSuspended)).toBe(false)

    const badSince = { ...validStatus(), since: 42 }
    expect(isGameSuspensionStatus(badSince)).toBe(false)

    const badCount = { ...validStatus(), gameCount: -1 }
    expect(isGameSuspensionStatus(badCount)).toBe(false)
    expect(isGameSuspensionStatus({ ...validStatus(), gameCount: 1.5 })).toBe(false)

    expect(
      isGameSuspensionStatus({ ...validStatus(), skipped: { 'ram-auto': -1, saude: 0 } })
    ).toBe(false)
    expect(isGameSuspensionStatus({ ...validStatus(), skipped: { 'ram-auto': 0 } })).toBe(false)
  })

  it('rejeita lastSession inválida (datas/contadores)', () => {
    expect(
      isGameSuspensionStatus({
        ...validStatus(),
        lastSession: { startedAt: 1, endedAt: 'x', skipped: { 'ram-auto': 0, saude: 0 } }
      })
    ).toBe(false)
    expect(
      isGameSuspensionStatus({
        ...validStatus(),
        lastSession: {
          startedAt: 'a',
          endedAt: 'b',
          skipped: { 'ram-auto': Number.NaN, saude: 0 }
        }
      })
    ).toBe(false)
    expect(isGameSuspensionStatus({ ...validStatus(), lastSession: 'x' })).toBe(false)
  })
})
