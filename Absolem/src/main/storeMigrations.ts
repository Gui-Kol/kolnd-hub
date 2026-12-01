import type { StoreSchemaVersion } from '../shared/configSchema'
import {
  normalizeOverlayConfig,
  OVERLAY_HEIGHT_DEFAULT,
  OVERLAY_WIDTH_DEFAULT
} from '../shared/overlay'
import { normalizeTheme } from '../shared/theme'
import { normalizeChatState } from './gemini/history'
import { normalizeUsageState } from './gemini/usage'
import { invalidateStoreCache } from './storeCache'
import {
  asRecord,
  defaultChatConfig,
  defaultGeminiConfig,
  defaultMemoryConfig,
  defaultOverlayConfig,
  defaultPermissionsConfig,
  defaultPrivacyConfig,
  defaultRoutinesConfig,
  defaultThemeConfig,
  defaultUiConfig,
  defaultUsageConfig,
  defaultVoiceConfig,
  defaultWebConfig,
  normalizeGeminiConfig,
  normalizeMemoryConfig,
  normalizePermissionsConfig,
  normalizePrivacyConfig,
  normalizeRoutinesConfig,
  normalizeUiConfig,
  normalizeVoiceConfig,
  normalizeWebConfig,
  type StoreLike
} from './storeConfig'

/**
 * Migrações de schema do config.json, uma por versão declarada em
 * `shared/configSchema.ts`. Cada migração é idempotente e só toca no que a
 * versão dela introduziu.
 */

/** Baseline: nada a fazer; os defaults já vêm do schema. */
export function migrate100(_store: StoreLike): void {
  // Intencionalmente vazio: 1.0.0 é a baseline do formato atual.
}

/** 1.1.0: garante as chaves da 1.1.0, preservando valores válidos da 1.0.0. */
export function migrate110(store: StoreLike): void {
  // `overlay` NÃO é tocada aqui: a 1.2.0 converte o formato legado
  // (`enabled`/`scale`) que já está no disco e descarta os campos antigos.
  // `theme` também fica intacta: a 1.3.0 lê o `accent` legado antes de
  // normalizar (normalizar aqui perderia a cor antes da migração certa).
  store.set('theme', store.get('theme', defaultThemeConfig()))
  store.set('voice', normalizeVoiceConfig(store.get('voice', defaultVoiceConfig())))
  store.set('gemini', normalizeGeminiConfig(store.get('gemini', defaultGeminiConfig())))
  store.set('privacy', normalizePrivacyConfig(store.get('privacy', defaultPrivacyConfig())))
  store.set(
    'permissions',
    normalizePermissionsConfig(store.get('permissions', defaultPermissionsConfig()))
  )
  store.set('ui', normalizeUiConfig(store.get('ui', defaultUiConfig())))
  store.set('usage', normalizeUsageState(store.get('usage', defaultUsageConfig())))
  store.set('chat', normalizeChatState(store.get('chat', defaultChatConfig())))
}

/**
 * 1.2.0: `{ enabled, position, scale }` -> `{ visible, position, offsetX,
 * offsetY, width, height, shortcut, hideOnFullscreen }`.
 *
 * `enabled` vira `visible`, `scale` é descartado (o tamanho passa a ser em
 * DIPs) e os campos novos recebem os defaults. É idempotente: rodar de novo
 * sobre o formato atual devolve o mesmo objeto normalizado.
 */
export function migrate120(store: StoreLike): void {
  const raw = asRecord(store.get('overlay', defaultOverlayConfig()))
  const visible = typeof raw.visible === 'boolean' ? raw.visible : raw.enabled === true
  store.set('overlay', normalizeOverlayConfig({ ...raw, visible }))
}

/**
 * 1.3.0: `{ mode, accent }` -> `ThemeConfig` completo.
 *
 * `accent` vira `primaryColor`, `mode` é descartado (a v1 não tem tema claro) e
 * os campos novos recebem os defaults. Idempotente: um tema já no formato atual
 * passa pelo normalizador e volta igual.
 */
export function migrate130(store: StoreLike): void {
  const raw = asRecord(store.get('theme', defaultThemeConfig()))
  const accent = typeof raw.accent === 'string' ? raw.accent : undefined
  const input: Record<string, unknown> = { ...raw }
  if (input.primaryColor === undefined && accent !== undefined) {
    input.primaryColor = accent
  }
  store.set('theme', normalizeTheme(input))
}

/**
 * 1.4.0: aditiva. Garante `gemini.monthlyTokenCap` (teto aprovado no gate de
 * custo), `usage` (consumo diário + avisos de 80%) e `chat` (histórico da
 * conversa). Nada do formato anterior é descartado; idempotente.
 */
export function migrate140(store: StoreLike): void {
  store.set('gemini', normalizeGeminiConfig(store.get('gemini', defaultGeminiConfig())))
  store.set('usage', normalizeUsageState(store.get('usage', defaultUsageConfig())))
  store.set('chat', normalizeChatState(store.get('chat', defaultChatConfig())))
}

/**
 * 1.5.0: aditiva. Preserva `voice.enabled`/`inputDeviceId`/`outputVolume` e
 * acrescenta `outputDeviceId`, `maxSessionMinutes` (15) e
 * `silenceTimeoutSeconds` (20). Idempotente.
 */
export function migrate150(store: StoreLike): void {
  store.set('voice', normalizeVoiceConfig(store.get('voice', defaultVoiceConfig())))
}

/**
 * 1.6.0: `privacy.screenCapture` (boolean) vira `privacy.screen`.
 *
 * `true` -> `{ mode:'on', proactive:false }`; `false` -> `{ mode:'off',
 * proactive:false }`. Uma configuração já no formato novo é apenas normalizada
 * (blocklist/default inclusos). `telemetry` fica intacto e o campo legado é
 * descartado. Idempotente.
 */
export function migrate160(store: StoreLike): void {
  const raw = asRecord(store.get('privacy', defaultPrivacyConfig()))
  const input: Record<string, unknown> = { telemetry: raw.telemetry === true }
  if (raw.screen && typeof raw.screen === 'object' && !Array.isArray(raw.screen)) {
    input.screen = raw.screen
  } else if (typeof raw.screenCapture === 'boolean') {
    input.screen = {
      mode: raw.screenCapture === true ? 'on' : 'off',
      proactive: false
    }
  }
  store.set('privacy', normalizePrivacyConfig(input))
}

/**
 * 1.7.0: permissões por categoria (task 08).
 *
 * `microphone` e `paused` são preservados; as categorias novas recebem os
 * defaults aprovados. Os booleanos legados `screenVision`, `computerControl` e
 * `fileAccess` são descartados de propósito: eles davam consentimento amplo e
 * não podem virar `allow` para energia/UIA. Idempotente.
 */
export function migrate170(store: StoreLike): void {
  store.set(
    'permissions',
    normalizePermissionsConfig(store.get('permissions', defaultPermissionsConfig()))
  )
  store.set('routines', normalizeRoutinesConfig(store.get('routines', defaultRoutinesConfig())))
}

/**
 * 1.8.0: aditiva. Acrescenta `memory` (task 09) com extração e recuperação
 * ligadas por padrão. Nada do formato anterior é descartado; idempotente.
 */
export function migrate180(store: StoreLike): void {
  store.set('memory', normalizeMemoryConfig(store.get('memory', defaultMemoryConfig())))
}

/**
 * 1.9.0: aditiva. Acrescenta `web` (task 10) com pesquisa ligada por padrão.
 * Nada do formato anterior é descartado; idempotente.
 */
export function migrate190(store: StoreLike): void {
  store.set('web', normalizeWebConfig(store.get('web', defaultWebConfig())))
}

/**
 * 1.10.0: aditiva. Acrescenta `ui.lastSettingsTab` (aba ativa do painel), os
 * campos de voz `bargeIn`/`shortcut` e a marca `interrupted` nos turnos do
 * histórico. Nada do formato anterior é descartado; idempotente.
 */
export function migrate1100(store: StoreLike): void {
  store.set('ui', normalizeUiConfig(store.get('ui', defaultUiConfig())))
  store.set('voice', normalizeVoiceConfig(store.get('voice', defaultVoiceConfig())))
  store.set('chat', normalizeChatState(store.get('chat', defaultChatConfig())))
}

/**
 * 1.11.0: aditiva (task 21). Normaliza `theme` no schema v2: preserva cores e
 * `presetId` do usuário e preenche `look`, `bellyColor`, `detailColor` e
 * `outlineStrength` só quando ausentes. Um tema v1 abre sem perda e sem aviso
 * de erro; a migração é idempotente.
 */
export function migrate1110(store: StoreLike): void {
  store.set('theme', normalizeTheme(store.get('theme', defaultThemeConfig())))
}

/**
 * 1.12.0+: normaliza configurações legadas de modelos para o único modelo Live.
 * O formato antigo continua aceito pelo schema para que a migração não quebre
 * instalações existentes, mas valores antigos nunca chegam ao runtime.
 */
export function migrate1120(store: StoreLike): void {
  store.set('gemini', normalizeGeminiConfig(store.get('gemini', defaultGeminiConfig())))
}

/**
 * 1.13.0: o overlay deixa de sumir em tela cheia (task 29). O valor existente
 * `hideOnFullscreen` é zerado; o auto-hide passa a ser opt-in explícito.
 * Idempotente: rodar de novo sobre o formato atual devolve o mesmo objeto.
 */
export function migrate1130(store: StoreLike): void {
  const raw = asRecord(store.get('overlay', defaultOverlayConfig()))
  store.set('overlay', normalizeOverlayConfig({ ...raw, hideOnFullscreen: false }))
}

/**
 * 1.14.0: memória em texto (task 30). Aditiva: preenche `note` vazio quando
 * ausente e preserva o restante da configuração. Idempotente.
 */
export function migrate1140(store: StoreLike): void {
  store.set('memory', normalizeMemoryConfig(store.get('memory', defaultMemoryConfig())))
}

/**
 * 1.16.0: aditiva. Acrescenta `gemini.unlimitedUsage` como controle explícito
 * do teto mensal interno; ausente ou inválido permanece desligado. O campo não
 * altera quotas, rate limits ou disponibilidade do provedor Google.
 */
export function migrate1160(store: StoreLike): void {
  store.set('gemini', normalizeGeminiConfig(store.get('gemini', defaultGeminiConfig())))
}

/**
 * 1.17.0: novo tamanho padrão do avatar. O frame passa a nascer em 120x120 e
 * esse valor vira o 100% do controle de tamanho. A migração aplica o novo
 * padrão uma única vez, preservando posição, atalho e visibilidade.
 */
export function migrate1170(store: StoreLike): void {
  const raw = asRecord(store.get('overlay', defaultOverlayConfig()))
  store.set(
    'overlay',
    normalizeOverlayConfig({
      ...raw,
      width: OVERLAY_WIDTH_DEFAULT,
      height: OVERLAY_HEIGHT_DEFAULT
    })
  )
}

/**
 * 1.15.0: defaults de consentimento solicitados pelo usuário. A normalização
 * preenche somente campos ausentes; decisões válidas já persistidas (inclusive
 * `off`, `deny`, `false` e `paused`) permanecem intactas.
 */
export function migrate1150(store: StoreLike): void {
  store.set('privacy', normalizePrivacyConfig(store.get('privacy', defaultPrivacyConfig())))
  store.set(
    'permissions',
    normalizePermissionsConfig(store.get('permissions', defaultPermissionsConfig()))
  )
}

/**
 * Uma migração por versão declarada em `shared/configSchema.ts`.
 *
 * O tipo `Record<StoreSchemaVersion, ...>` falha em compilação se uma versão do
 * schema ficar sem migração (ou se sobrar uma versão que o schema não declara).
 */
const MIGRATION_FNS: Record<StoreSchemaVersion, (store: StoreLike) => void> = {
  '1.0.0': migrate100,
  '1.1.0': migrate110,
  '1.2.0': migrate120,
  '1.3.0': migrate130,
  '1.4.0': migrate140,
  '1.5.0': migrate150,
  '1.6.0': migrate160,
  '1.7.0': migrate170,
  '1.8.0': migrate180,
  '1.9.0': migrate190,
  '1.10.0': migrate1100,
  '1.11.0': migrate1110,
  '1.12.0': migrate1120,
  '1.13.0': migrate1130,
  '1.14.0': migrate1140,
  '1.15.0': migrate1150,
  '1.16.0': migrate1160,
  '1.17.0': migrate1170
}

/**
 * Mapa consumido pelo `electron-store`. Cada migração invalida o cache do
 * snapshot: ela escreve direto no store base (fora do `BatchedStore`), então
 * um valor normalizado antes da migração não pode continuar valendo.
 */
export const STORE_MIGRATIONS: Record<string, (store: StoreLike) => void> = Object.fromEntries(
  Object.entries(MIGRATION_FNS).map(([version, migrate]) => [
    version,
    (target: StoreLike) => {
      migrate(target)
      invalidateStoreCache()
    }
  ])
)
