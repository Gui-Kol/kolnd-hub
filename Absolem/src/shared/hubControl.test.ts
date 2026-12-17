import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CONTROL_PAGE_IDS,
  HUB_CONTROL_ACTIONS,
  HUB_CONTROL_PROTOCOL_VERSION,
  isControlAction,
  isControlPage,
  isHubUiCommand
} from './hubControl'

// O contrato é espelhado porque os dois apps são builds separados. Qualquer
// edição em uma cópia precisa ser replicada na outra; este teste falha no
// primeiro sinal de drift (inclusive comentários e constantes de sessão).
const absolemContractPath = fileURLToPath(new URL('./hubControl.ts', import.meta.url))
const hubContractPath = fileURLToPath(
  new URL('../../../kolnd-hub/src/shared/hubControl.ts', import.meta.url)
)

function readNormalized(path: string): string {
  return readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
}

describe('contrato de controle do Hub', () => {
  it('mantém a cópia do Hub idêntica à do Absolem', () => {
    expect(readNormalized(hubContractPath)).toBe(readNormalized(absolemContractPath))
  })

  it('não expõe chat, desinstalação ou execução arbitrária', () => {
    const actions: readonly string[] = HUB_CONTROL_ACTIONS
    expect(actions.some((action) => action.startsWith('chat.'))).toBe(false)
    expect(actions.some((action) => action.startsWith('uninstall.'))).toBe(false)
    expect(actions.some((action) => action.startsWith('shell.'))).toBe(false)
    expect(isControlAction('chat.open')).toBe(false)
    expect(isControlAction('uninstall.run')).toBe(false)
    expect(isControlAction('shell.exec')).toBe(false)
  })

  it('mantém o catálogo sem duplicatas e a versão do protocolo estável', () => {
    expect(new Set(HUB_CONTROL_ACTIONS).size).toBe(HUB_CONTROL_ACTIONS.length)
    expect(HUB_CONTROL_PROTOCOL_VERSION).toBe(1)
  })

  it('recusa páginas e comandos de UI fora do enum', () => {
    const pages: readonly string[] = CONTROL_PAGE_IDS
    expect(pages).not.toContain('chat')
    expect(isControlPage('chat')).toBe(false)
    expect(isHubUiCommand({ kind: 'page.open', page: 'chat' })).toBe(false)
    expect(isHubUiCommand({ kind: 'settings.open', section: 'chat' })).toBe(false)
    expect(isHubUiCommand({ kind: 'page.open', page: 'biblioteca' })).toBe(true)
    expect(isHubUiCommand({ kind: 'library.canRun' })).toBe(true)
  })
})
