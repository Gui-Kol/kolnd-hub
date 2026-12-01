import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  dialog: { showMessageBox: async () => ({ response: 1 }) },
  session: { defaultSession: {} }
}))

vi.mock('./gemini/liveTransportFactory', () => ({
  createLiveTransport: () => ({}),
  getLiveApiKey: () => null
}))
vi.mock('./gemini/live', () => ({ LiveSession: class {} }))
vi.mock('./gemini/instance', () => ({
  getUsageMeter: () => ({ checkBudget: () => undefined })
}))
vi.mock('./ipc/avatar', () => ({ applyAvatarState: () => undefined }))
vi.mock('./ipc/voice', () => ({ registerVoiceIpc: () => undefined }))
vi.mock('./logger', () => ({
  logger: {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined
  }
}))
vi.mock('./permissions', () => ({ registerMediaPermissions: () => undefined }))
vi.mock('./secrets', () => ({ getApiKey: () => null }))
vi.mock('./store', () => ({
  getStoreSnapshot: () => ({
    ui: { language: 'pt-BR' },
    voice: {},
    memory: { enabled: true }
  }),
  getPersistentStore: () => ({
    get: <T>(_key: string, defaultValue: T): T => defaultValue,
    set: () => undefined
  }),
  setStoreValue: () => undefined
}))
vi.mock('./memory/instance', () => ({
  getMemoryBlock: () => '',
  getMemoryRuntime: () => null
}))
vi.mock('./shutdown', () => ({ registerShutdownHook: () => undefined }))
vi.mock('./overlay/controller', () => ({ showOverlay: () => undefined }))
vi.mock('./actions/instance', () => ({ getActionsRuntime: () => null }))
vi.mock('./search/instance', () => ({ getSearchRuntime: () => null }))
vi.mock('./capture/instance', () => ({ getCaptureRuntime: () => null }))
vi.mock('./gemini/tools/compose', () => ({
  deduplicateTools: <T>(tools: T[]): T[] => tools
}))
vi.mock('./voice/consent', () => ({
  isMicrophoneGranted: () => true,
  setMicrophoneConsent: () => ({ ok: true })
}))
vi.mock('./voice/greeting', () => ({
  createGreetingController: () => ({ speak: () => undefined, cancel: () => undefined }),
  GREETING_SYSTEM_INSTRUCTION: '',
  shouldSkipGreeting: () => false
}))
vi.mock('./voice/overlayEvents', () => ({
  onOverlayHidden: () => undefined,
  onOverlayShown: () => undefined
}))
vi.mock('./voice/shortcut', () => ({ registerVoiceShortcut: () => undefined }))

const { buildVoiceSystemInstruction } = await import('./voice/instance')
const { SCREEN_SYSTEM_RULES } = await import('./capture/ask')

const baseTools = [{ name: 'get_current_time', category: 'internal' }]

describe('instrução da sessão de voz', () => {
  it('inclui as regras de tela quando look_at_screen está registrado', () => {
    const instruction = buildVoiceSystemInstruction({
      defaultLanguage: 'pt-BR',
      tools: [...baseTools, { name: 'look_at_screen', category: 'screen' }],
      memoryText: 'Memória da sessão.'
    })

    expect(instruction).toContain(SCREEN_SYSTEM_RULES)
    expect(instruction).toContain('Memória da sessão.')
  })

  it('não inclui as regras de tela sem ferramenta de captura', () => {
    const instruction = buildVoiceSystemInstruction({
      defaultLanguage: 'pt-BR',
      tools: baseTools,
      memoryText: ''
    })

    expect(instruction).not.toContain(SCREEN_SYSTEM_RULES)
  })

  it('impõe resposta curta, sem markdown e sem ler URLs longas em voz alta', () => {
    const instruction = buildVoiceSystemInstruction({
      defaultLanguage: 'pt-BR',
      tools: baseTools,
      memoryText: ''
    })

    expect(instruction).toContain(
      'Em voz: frases curtas, sem markdown e sem ler URLs longas em voz alta'
    )
    expect(instruction).toContain('Em texto: passos curtos são permitidos')
  })
})
