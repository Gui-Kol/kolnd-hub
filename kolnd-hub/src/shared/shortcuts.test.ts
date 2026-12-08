import { describe, expect, it } from 'vitest'
import {
  DEFAULT_FOCUS_MODE,
  DEFAULT_SHORTCUT_PREFS,
  findShortcutConflict,
  isShortcutAction,
  isShortcutPrefKey,
  normalizeFocusModeConfig,
  normalizeShortcutPrefs,
  parseShortcutInput,
  SHORTCUT_ACTIONS
} from './shortcuts'

describe('constantes e whitelists', () => {
  it('as três ações são estáveis', () => {
    expect(SHORTCUT_ACTIONS).toEqual(['hud', 'bigPicture', 'focus'])
    expect(isShortcutAction('hud')).toBe(true)
    expect(isShortcutAction('bigPicture')).toBe(true)
    expect(isShortcutAction('focus')).toBe(true)
    expect(isShortcutAction('atualizar')).toBe(false)
    expect(isShortcutAction(null)).toBe(false)
    expect(isShortcutPrefKey('bigPicture')).toBe(true)
    expect(isShortcutPrefKey('modoFoco')).toBe(true)
    expect(isShortcutPrefKey('hud')).toBe(false)
  })

  it('defaults: ações novas desligadas e auto-saída ligada', () => {
    expect(DEFAULT_SHORTCUT_PREFS).toEqual({ bigPicture: null, modoFoco: null })
    expect(DEFAULT_FOCUS_MODE).toEqual({ ativo: false, sairNoFimDoJogo: true })
  })
})

describe('normalizeShortcutPrefs', () => {
  it('entrada não-objeto volta ao default', () => {
    for (const input of [undefined, null, 'x', 42, [], true]) {
      expect(normalizeShortcutPrefs(input)).toEqual(DEFAULT_SHORTCUT_PREFS)
    }
  })

  it('normaliza aliases para a forma canônica e preserva null', () => {
    expect(
      normalizeShortcutPrefs({
        bigPicture: 'ctrl+alt+k',
        modoFoco: 'Meta + Shift + F9'
      })
    ).toEqual({ bigPicture: 'Control+Alt+K', modoFoco: 'Shift+Super+F9' })
    expect(normalizeShortcutPrefs({ bigPicture: null, modoFoco: null })).toEqual({
      bigPicture: null,
      modoFoco: null
    })
  })

  it('desativar e inválido viram null sem cair no default', () => {
    expect(normalizeShortcutPrefs({ bigPicture: '', modoFoco: 'sem-modificador' })).toEqual({
      bigPicture: null,
      modoFoco: null
    })
    expect(normalizeShortcutPrefs({ bigPicture: 123, modoFoco: {} })).toEqual({
      bigPicture: null,
      modoFoco: null
    })
  })

  it('preserva o atalho válido da chave irmã ao corrigir a outra', () => {
    expect(normalizeShortcutPrefs({ bigPicture: 'Control+Alt+B', modoFoco: 'lixo' })).toEqual({
      bigPicture: 'Control+Alt+B',
      modoFoco: null
    })
  })
})

describe('normalizeFocusModeConfig', () => {
  it('entrada não-objeto cai no default', () => {
    for (const input of [undefined, null, 'x', 42, []]) {
      expect(normalizeFocusModeConfig(input)).toEqual(DEFAULT_FOCUS_MODE)
    }
  })

  it('só aceita booleanos estritos; inválidos mantêm o default', () => {
    expect(normalizeFocusModeConfig({ ativo: true, sairNoFimDoJogo: false })).toEqual({
      ativo: true,
      sairNoFimDoJogo: false
    })
    expect(normalizeFocusModeConfig({ ativo: 'sim', sairNoFimDoJogo: 'não' })).toEqual({
      ativo: false,
      sairNoFimDoJogo: true
    })
    expect(normalizeFocusModeConfig({ ativo: 1, sairNoFimDoJogo: 0 })).toEqual({
      ativo: false,
      sairNoFimDoJogo: true
    })
    expect(normalizeFocusModeConfig({ ativo: false })).toEqual({
      ativo: false,
      sairNoFimDoJogo: true
    })
  })
})

describe('parseShortcutInput', () => {
  it('null e string vazia significam desativar', () => {
    expect(parseShortcutInput(null)).toEqual({ ok: true, value: null })
    expect(parseShortcutInput('')).toEqual({ ok: true, value: null })
    expect(parseShortcutInput('   ')).toEqual({ ok: true, value: null })
  })

  it('accelerator válido devolve a forma canônica', () => {
    expect(parseShortcutInput('ctrl+alt+k')).toEqual({ ok: true, value: 'Control+Alt+K' })
  })

  it('tipo/formato inválido é erro (não é desativar)', () => {
    expect(parseShortcutInput(42)).toEqual({ ok: false })
    expect(parseShortcutInput({})).toEqual({ ok: false })
    expect(parseShortcutInput('sem-modificador')).toEqual({ ok: false })
    expect(parseShortcutInput('Control+')).toEqual({ ok: false })
  })
})

describe('findShortcutConflict', () => {
  const current = {
    hud: 'Control+Alt+M',
    bigPicture: 'Control+Alt+B',
    focus: null as string | null
  }

  it('detecta conflito entre as três ações pela forma normalizada', () => {
    expect(findShortcutConflict('ctrl+alt+b', current, 'hud')).toBe('bigPicture')
    expect(findShortcutConflict('Control+Alt+M', current, 'focus')).toBe('hud')
    expect(findShortcutConflict('alt+ctrl+m', current, 'bigPicture')).toBe('hud')
  })

  it('ignora a própria ação e atalhos desativados', () => {
    expect(findShortcutConflict('Control+Alt+M', current, 'hud')).toBeNull()
    expect(findShortcutConflict('Control+Alt+X', current, 'hud')).toBeNull()
    expect(findShortcutConflict(null, current, 'hud')).toBeNull()
    expect(findShortcutConflict('', current, 'hud')).toBeNull()
  })

  it('candidato inválido não colide com nada', () => {
    expect(findShortcutConflict('lixo', current, 'hud')).toBeNull()
    expect(findShortcutConflict(123, current, 'hud')).toBeNull()
  })
})
