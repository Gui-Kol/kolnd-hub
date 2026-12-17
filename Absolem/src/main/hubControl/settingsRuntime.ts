import {
  ABSOLEM_CONTROL_PIPE_PREFIX,
  HUB_CONTROL_ENV_KEYS,
  type AbsolemSettingsKey
} from '../../shared/hubControl'
import { logger } from '../logger'
import { hasApiKey, setApiKey } from '../secrets'
import { getStoreSnapshot, setRoutines, setStoreValue } from '../store'
import { startAbsolemSettingsServer, type AbsolemSettingsServerHandle } from './settingsServer'

/**
 * Ligação do servidor reverso de configurações ao processo real (task 03/T7).
 *
 * Só sobe quando o Hub lançou este Absolem com `ABSOLEM_CONTROL_PIPE` e
 * `ABSOLEM_CONTROL_TOKEN`. Fora desse fluxo não existe pipe, porta nem token:
 * o app aberto direto continua sem expor configuração alguma.
 *
 * Os segredos não são logados; o logger recebe apenas o escopo e mensagens
 * fixas do servidor.
 */

export interface AbsolemSettingsTarget {
  pipeName: string
  token: string
}

export function readAbsolemSettingsTarget(
  env: Record<string, string | undefined> = process.env
): AbsolemSettingsTarget | null {
  const pipeName = env[HUB_CONTROL_ENV_KEYS.absolemPipe]?.trim() ?? ''
  const token = env[HUB_CONTROL_ENV_KEYS.absolemToken]?.trim() ?? ''
  if (!pipeName || !token) return null
  if (!pipeName.startsWith(ABSOLEM_CONTROL_PIPE_PREFIX)) return null
  if (token.length > 256) return null
  return { pipeName, token }
}

let handle: AbsolemSettingsServerHandle | null = null

function setSettings(
  key: AbsolemSettingsKey,
  value: unknown
): { success: boolean; error?: string } {
  // `routines` é coleção própria e usa o setter dedicado (normaliza ids e
  // descarta entradas inválidas); as demais chaves passam pelo store genérico,
  // que já aplica `normalizeStoreValue`.
  if (key === 'routines') {
    if (!Array.isArray(value)) {
      return { success: false, error: 'Rotinas precisam ser uma lista.' }
    }
    return setRoutines(value as Parameters<typeof setRoutines>[0])
  }
  return setStoreValue(key, value)
}

export async function startAbsolemSettingsFromEnv(
  env: Record<string, string | undefined> = process.env
): Promise<AbsolemSettingsServerHandle | null> {
  if (handle) return handle
  const target = readAbsolemSettingsTarget(env)
  if (!target) {
    // Diagnóstico de boot: sem isto o log fica mudo justamente no cenário em
    // que o canal não chegou (abertura fora do Hub ou env perdido na elevação).
    logger.warn(
      'hubControl',
      'canal de configurações não iniciado: ABSOLEM_CONTROL_PIPE/TOKEN ausentes ou inválidos ' +
        'neste processo (fora do launch do Hub ou env descartado na elevação UAC)'
    )
    return null
  }

  const started = await startAbsolemSettingsServer({
    pipeName: target.pipeName,
    token: target.token,
    logger: {
      info: (scope, message) => logger.info(scope, message),
      warn: (scope, message) => logger.warn(scope, message),
      error: (scope, message) => logger.error(scope, message)
    },
    deps: {
      getSettings: () => getStoreSnapshot() as unknown as Record<string, unknown>,
      setSettings,
      setGeminiKey: (value) => setApiKey(value),
      hasGeminiKey: () => hasApiKey()
    }
  })
  // `startAbsolemSettingsServer` já registra a falha sem derrubar o app; aqui
  // só guardamos o handle quando ele realmente subiu.
  if (started) handle = started
  return started
}

export async function stopAbsolemSettings(): Promise<void> {
  const current = handle
  handle = null
  await current?.close()
}
