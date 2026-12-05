import { useCallback, useEffect, useState } from 'react'
import { Crosshair, Gamepad2, Keyboard } from 'lucide-react'
import { Card, Switch } from './ui'
import { ShortcutRecorder } from './ShortcutRecorder'
import {
  DEFAULT_FOCUS_MODE,
  type FocusModeConfig,
  type ShortcutAction,
  type ShortcutsStatus
} from '../../../shared/shortcuts'

export interface ShortcutsSettingsProps {
  onToast?: (msg: string, kind: 'success' | 'error' | 'info') => void
}

/** O renderer não confia no IPC: valida o status antes de usar. */
function isShortcutsStatus(value: unknown): value is ShortcutsStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const status = value as Record<string, unknown>
  for (const action of ['hud', 'bigPicture', 'focus'] as const) {
    const binding = status[action]
    if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return false
    const entry = binding as Record<string, unknown>
    if (entry.accelerator !== null && typeof entry.accelerator !== 'string') return false
    if (typeof entry.registered !== 'boolean') return false
    if (entry.error !== undefined && typeof entry.error !== 'string') return false
  }
  return true
}

function isFocusModeConfig(value: unknown): value is FocusModeConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const config = value as Record<string, unknown>
  return typeof config.ativo === 'boolean' && typeof config.sairNoFimDoJogo === 'boolean'
}

const ACTION_ROWS: Array<{ action: ShortcutAction; label: string }> = [
  { action: 'hud', label: 'Alternar a sobreposição (HUD)' },
  { action: 'bigPicture', label: 'Abrir Big Picture' },
  { action: 'focus', label: 'Alternar modo foco' }
]

/**
 * Seção "Atalhos e modo foco" em Configurações.
 *
 * Um único dono no main registra as três ações; aqui só coletamos o
 * accelerator, exibimos o status real e controlamos o modo foco. Erros do main
 * vêm em texto (ex.: "já está em uso por…") e o feedback local usa
 * `role="status"` para não depender de toast (que fica oculto no foco).
 */
export function ShortcutsSettings({ onToast }: ShortcutsSettingsProps): JSX.Element {
  const [status, setStatus] = useState<ShortcutsStatus | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionErrors, setActionErrors] = useState<
    Partial<Record<ShortcutAction, string | undefined>>
  >({})
  const [focus, setFocus] = useState<FocusModeConfig>(DEFAULT_FOCUS_MODE)
  const [focusBusy, setFocusBusy] = useState(false)
  const [focusFeedback, setFocusFeedback] = useState<string | null>(null)

  useEffect(() => {
    let mounted = true
    Promise.all([window.api.shortcutsGet(), window.api.focusGet()])
      .then(([shortcuts, focusConfig]) => {
        if (!mounted) return
        if (isShortcutsStatus(shortcuts)) setStatus(shortcuts)
        else setLoadError('Não foi possível ler os atalhos configurados.')
        if (isFocusModeConfig(focusConfig)) setFocus(focusConfig)
      })
      .catch(() => {
        if (mounted) setLoadError('Não foi possível carregar atalhos e modo foco.')
      })
    return (): void => {
      mounted = false
    }
  }, [])

  const saveShortcut = useCallback(
    async (action: ShortcutAction, accelerator: string | null): Promise<void> => {
      setActionErrors((current) => ({ ...current, [action]: undefined }))
      try {
        const result = await window.api.shortcutsSet(action, accelerator)
        if (isShortcutsStatus(result.status)) setStatus(result.status)
        if (!result.success) {
          const message = result.error ?? 'Não foi possível registrar o atalho.'
          setActionErrors((current) => ({ ...current, [action]: message }))
          onToast?.(message, 'error')
          return
        }
        onToast?.(accelerator ? 'Atalho registrado.' : 'Atalho desativado.', 'success')
      } catch {
        const message = 'Não foi possível salvar o atalho. Tente novamente.'
        setActionErrors((current) => ({ ...current, [action]: message }))
        onToast?.(message, 'error')
      }
    },
    [onToast]
  )

  const setFocusActive = useCallback(async (active: boolean): Promise<void> => {
    setFocusBusy(true)
    setFocusFeedback(null)
    try {
      const value = await window.api.focusSetActive(active)
      if (isFocusModeConfig(value)) setFocus(value)
      setFocusFeedback(active ? 'Modo foco ativado.' : 'Modo foco desativado.')
    } catch {
      setFocusFeedback('Não foi possível alterar o modo foco.')
    } finally {
      setFocusBusy(false)
    }
  }, [])

  const setFocusAutoExit = useCallback(async (value: boolean): Promise<void> => {
    setFocusBusy(true)
    setFocusFeedback(null)
    try {
      const next = await window.api.focusSetAutoExit(value)
      if (isFocusModeConfig(next)) setFocus(next)
      setFocusFeedback(
        value
          ? 'O foco será encerrado quando o jogo terminar.'
          : 'O foco não será encerrado automaticamente.'
      )
    } catch {
      setFocusFeedback('Não foi possível salvar a auto-saída do foco.')
    } finally {
      setFocusBusy(false)
    }
  }, [])

  if (!status) {
    return (
      <Card className="p-6">
        <p className="text-xs leading-relaxed text-ink-secondary">
          {loadError ?? 'Carregando atalhos…'}
        </p>
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      <Card className="p-6">
        <div className="flex items-start gap-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-accent-muted text-accent">
            <Keyboard size={20} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-ink-primary">Atalhos globais</h3>
            <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
              Funcionam com o Hub em segundo plano. Clique em <strong>Alterar</strong>, pressione a
              combinação com pelo menos um modificador (Ctrl, Alt, Shift ou Win) e use{' '}
              <strong>Desativar</strong> para deixar a ação sem atalho. Combinações em uso por outro
              programa são recusadas sem alterar o atalho anterior.
            </p>
          </div>
        </div>

        <div className="mt-5 space-y-2.5">
          {ACTION_ROWS.map(({ action, label }) => (
            <ShortcutRecorder
              key={action}
              label={label}
              value={status[action].accelerator}
              registered={status[action].registered}
              error={actionErrors[action] ?? status[action].error}
              onSave={(accelerator) => saveShortcut(action, accelerator)}
              onDisable={() => saveShortcut(action, null)}
            />
          ))}
        </div>
      </Card>

      <Card className="p-6">
        <div className="flex items-start gap-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-accent-muted text-accent">
            <Crosshair size={20} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-ink-primary">Modo foco</h3>
            <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
              Silencia as notificações do próprio Hub, esconde o badge de não lidas do Chat e os
              toasts, e reduz as animações decorativas. O <strong>Focus Assist do Windows</strong>{' '}
              não é alterado nesta versão, e notificações do site do Chat continuam fora do controle
              do Hub. O modo foco continua ativo depois de reiniciar o Hub.
            </p>
          </div>
        </div>

        <div className="mt-5 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <span className="text-xs font-semibold text-ink-primary">Modo foco ativo</span>
            <Switch
              aria-label="Modo foco ativo"
              checked={focus.ativo}
              disabled={focusBusy}
              onCheckedChange={(checked) => void setFocusActive(checked)}
            />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-ink-primary">
                Sair do modo foco quando o jogo terminar
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-ink-tertiary">
                Padrão ligado. Só age depois que um jogo foi visto em execução; espera um ciclo de
                10 s e cancela a saída se outro jogo aparecer.
              </p>
            </div>
            <Switch
              aria-label="Sair do modo foco quando o jogo terminar"
              checked={focus.sairNoFimDoJogo}
              disabled={focusBusy}
              onCheckedChange={(checked) => void setFocusAutoExit(checked)}
            />
          </div>
        </div>

        <p role="status" aria-live="polite" className="mt-3 text-[11px] text-ink-tertiary">
          {focusFeedback ?? ''}
        </p>
      </Card>

      <div className="flex items-center gap-2 px-1 text-[11px] text-ink-tertiary">
        <Gamepad2 size={13} aria-hidden="true" />
        <span>O atalho abre o Big Picture em tela cheia do mesmo jeito que o botão da topbar.</span>
      </div>
    </div>
  )
}
