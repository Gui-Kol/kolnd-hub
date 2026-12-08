// Card **Big Picture** da página Configurações: monitor, atalho do HUD, sons e
// entrada no modo. Segue o padrão dos cards de preferência do Settings —
// feedback "Salvo"/erro por seção com timer curto, sem toast global.
//
// Os monitores vêm de `bigPictureGetMonitors` (ids do Electron), nunca de
// `display:get` (ids GDI). A falha da lista de monitores não impede ajustar o
// atalho nem os sons; a falha das preferências, sim.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { AlertCircle, Check, Gamepad2, Loader2, Monitor, RefreshCw, Volume2 } from 'lucide-react'
import {
  isValidHudButton,
  type BigPictureMonitor,
  type BigPicturePrefs
} from '../../../../shared/bigPicture'
import { detectProfile, type GamepadProfile } from '../../lib/gamepad'
import { describeHudShortcut, monitorOptions } from '../../lib/bigPictureSettings'
import { useGamepadButtonCapture } from '../../hooks/useGamepadButtonCapture'
import { Badge, Button, Card, Select, Switch } from '../ui'

export interface BigPictureSettingsCardProps {
  onToast?: (msg: string, kind: 'success' | 'error' | 'info') => void
  onEnter: () => void
}

type SectionName = 'monitor' | 'shortcut' | 'sounds'
type SectionFeedback = 'saved' | 'error' | null

const FEEDBACK_MS = 2500

export function BigPictureSettingsCard({ onEnter }: BigPictureSettingsCardProps): JSX.Element {
  const [prefs, setPrefs] = useState<BigPicturePrefs | null>(null)
  const [monitors, setMonitors] = useState<BigPictureMonitor[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [prefsError, setPrefsError] = useState<string | null>(null)
  const [monitorsError, setMonitorsError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [monitorFeedback, setMonitorFeedback] = useState<SectionFeedback>(null)
  const [shortcutFeedback, setShortcutFeedback] = useState<SectionFeedback>(null)
  const [soundsFeedback, setSoundsFeedback] = useState<SectionFeedback>(null)
  const [capturing, setCapturing] = useState(false)
  // Perfil do último controle usado na captura; sem controle conhecido, os
  // rótulos caem no layout Xbox (R3/L3 são iguais em todos os perfis).
  const [profile, setProfile] = useState<GamepadProfile>('xbox')

  // Espelhos síncronos: salvamentos concorrentes (monitor + som) não podem
  // reverter um ao outro nem depender do próximo render.
  const prefsRef = useRef<BigPicturePrefs | null>(null)
  const mountedRef = useRef(true)
  // StrictMode (dev) roda o efeito duas vezes; uma carga só por montagem.
  const startedRef = useRef(false)
  const feedbackTimers = useRef<Record<SectionName, number | null>>({
    monitor: null,
    shortcut: null,
    sounds: null
  })

  const applyPrefs = (next: BigPicturePrefs): void => {
    prefsRef.current = next
    setPrefs(next)
  }

  const showFeedback = (section: SectionName, value: Exclude<SectionFeedback, null>): void => {
    if (!mountedRef.current) return
    if (section === 'monitor') setMonitorFeedback(value)
    else if (section === 'shortcut') setShortcutFeedback(value)
    else setSoundsFeedback(value)

    const previous = feedbackTimers.current[section]
    if (previous) window.clearTimeout(previous)
    feedbackTimers.current[section] = window.setTimeout(() => {
      if (section === 'monitor') setMonitorFeedback(null)
      else if (section === 'shortcut') setShortcutFeedback(null)
      else setSoundsFeedback(null)
    }, FEEDBACK_MS)
  }

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setPrefsError(null)
    setMonitorsError(null)

    const [prefsResult, monitorsResult] = await Promise.allSettled([
      window.api.bigPictureGetPrefs(),
      window.api.bigPictureGetMonitors()
    ])
    if (!mountedRef.current) return

    if (prefsResult.status === 'fulfilled') {
      applyPrefs(prefsResult.value)
    } else {
      setPrefsError('Não foi possível carregar as preferências do Big Picture. Tente de novo.')
    }

    if (monitorsResult.status === 'fulfilled') {
      setMonitors(monitorsResult.value)
    } else {
      // Sem a lista, o seletor ainda oferece "automático" (o resto do card
      // continua editável).
      setMonitors([])
      setMonitorsError(
        'Não foi possível listar os monitores. Você ainda pode ajustar o atalho e os sons.'
      )
    }

    setLoading(false)
  }, [])

  const refreshMonitors = async (): Promise<void> => {
    if (refreshing) return
    setRefreshing(true)
    setMonitorsError(null)
    try {
      const list = await window.api.bigPictureGetMonitors()
      if (mountedRef.current) setMonitors(list)
    } catch {
      if (mountedRef.current) {
        setMonitorsError('Não foi possível listar os monitores. Tente de novo.')
      }
    } finally {
      if (mountedRef.current) setRefreshing(false)
    }
  }

  /** Salva um campo com atualização otimista e rollback só daquele campo. */
  const savePref = async <K extends keyof BigPicturePrefs>(
    key: K,
    value: BigPicturePrefs[K],
    section: SectionName
  ): Promise<void> => {
    const current = prefsRef.current
    if (!current) return
    const previous = current[key]
    applyPrefs({ ...current, [key]: value })

    try {
      const result = await window.api.bigPictureSetPrefs({
        [key]: value
      } as Partial<BigPicturePrefs>)
      if (!result.success) throw new Error(result.error ?? 'erro desconhecido')
      if (!mountedRef.current) return
      const latest = prefsRef.current
      // Aplica só o campo salvo: outro salvamento otimista em andamento não é
      // sobrescrito pelo retrato completo devolvido pelo main.
      if (latest) applyPrefs({ ...latest, [key]: result.prefs[key] })
      showFeedback(section, 'saved')
    } catch {
      if (!mountedRef.current) return
      const latest = prefsRef.current
      if (latest) applyPrefs({ ...latest, [key]: previous })
      showFeedback(section, 'error')
    }
  }

  const handleMonitorChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const value = event.target.value
    void savePref('monitorId', value === '' ? null : value, 'monitor')
  }

  const handleSoundsChange = (checked: boolean): void => {
    void savePref('sounds', checked, 'sounds')
  }

  const handleCapture = (index: number): void => {
    if (!isValidHudButton(index)) return
    setCapturing(false)
    if (padId) setProfile(detectProfile(padId, 'standard'))
    void savePref('hudButton', index, 'shortcut')
  }

  const {
    connected: captureConnected,
    controllerName,
    padId
  } = useGamepadButtonCapture({
    enabled: capturing,
    onCapture: handleCapture
  })

  // Esc cancela a captura sem gravar nada.
  useEffect(() => {
    if (!capturing) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setCapturing(false)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return (): void => window.removeEventListener('keydown', onKeyDown, true)
  }, [capturing])

  useEffect(() => {
    mountedRef.current = true
    if (!startedRef.current) {
      startedRef.current = true
      // Fora do corpo do efeito: a carga começa com setState (loading/erro), e
      // a regra de hooks evita cascata síncrona de renders na montagem.
      queueMicrotask(() => {
        void load()
      })
    }
    return (): void => {
      mountedRef.current = false
    }
  }, [load])

  // Timers de feedback não podem sobreviver ao card (troca de página).
  useEffect(
    () => (): void => {
      for (const timer of Object.values(feedbackTimers.current)) {
        if (timer) window.clearTimeout(timer)
      }
    },
    []
  )

  if (loading) {
    return (
      <Card className="p-6">
        <div className="flex items-center gap-3 text-xs text-ink-secondary" role="status">
          <Loader2 size={16} className="animate-spin text-accent" aria-hidden="true" />
          Carregando configurações do Big Picture…
        </div>
      </Card>
    )
  }

  if (!prefs) {
    return (
      <Card className="p-6">
        <div className="flex items-start gap-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-accent-muted text-accent">
            <Gamepad2 size={20} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-ink-primary">Big Picture</h3>
            <p className="mt-1 flex items-start gap-1.5 text-xs leading-relaxed text-danger">
              <AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
              {prefsError ?? 'Não foi possível carregar as configurações do Big Picture.'}
            </p>
            <Button variant="secondary" size="sm" className="mt-3" onClick={() => void load()}>
              <RefreshCw size={12} aria-hidden="true" /> Tentar de novo
            </Button>
          </div>
        </div>
      </Card>
    )
  }

  const { options, savedMissing } = monitorOptions(monitors ?? [], prefs.monitorId)
  const shortcutLabel = describeHudShortcut(prefs.hudButton, profile)

  return (
    <Card className="p-6">
      <div className="flex items-start gap-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-accent-muted text-accent">
          <Gamepad2 size={20} aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-ink-primary">Big Picture</h3>
          <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
            Modo em tela cheia para navegar pela Biblioteca com o controle.
          </p>
        </div>
      </div>

      <div className="mt-5 space-y-5">
        {/* ── Monitor ─────────────────────────────────── */}
        <div>
          <div className="flex items-center justify-between gap-3">
            <span className="label-panel">
              <Monitor size={12} aria-hidden="true" /> Monitor do Big Picture
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void refreshMonitors()}
              disabled={refreshing}
              className="disabled:cursor-wait"
            >
              {refreshing ? (
                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw size={12} aria-hidden="true" />
              )}
              Atualizar
            </Button>
          </div>
          <Select
            aria-label="Monitor do Big Picture"
            className="mt-1.5"
            value={prefs.monitorId ?? ''}
            onChange={handleMonitorChange}
            disabled={monitors === null}
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>

          {savedMissing && (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-warn">
              <AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />O monitor
              salvo não está conectado; o Big Picture abrirá no principal.
            </p>
          )}
          {monitorsError && (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-warn">
              <AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
              {monitorsError}
            </p>
          )}
          {monitorFeedback === 'saved' && (
            <Badge tone="success" className="mt-2">
              <Check size={12} aria-hidden="true" /> Salvo
            </Badge>
          )}
          {monitorFeedback === 'error' && (
            <p className="mt-2 text-[11px] font-semibold text-danger">
              Não foi possível salvar o monitor. Tente de novo.
            </p>
          )}
        </div>

        {/* ── Botão do controle que alterna o HUD ──────── */}
        <div>
          <span className="label-panel">
            <Gamepad2 size={12} aria-hidden="true" /> Botão do controle (HUD)
          </span>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Badge tone="accent" className="normal-case tracking-normal text-[11px]">
              {shortcutLabel}
            </Badge>
            {capturing ? (
              <Button variant="secondary" size="sm" onClick={() => setCapturing(false)}>
                Cancelar
              </Button>
            ) : (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setShortcutFeedback(null)
                    setCapturing(true)
                  }}
                >
                  Alterar
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void savePref('hudButton', null, 'shortcut')}
                  disabled={prefs.hudButton === null}
                >
                  Desativar
                </Button>
              </>
            )}
          </div>

          {capturing && (
            <p
              className="mt-2 flex items-center gap-1.5 text-[11px] leading-relaxed text-accent"
              role="status"
            >
              <Gamepad2 size={12} className="shrink-0" aria-hidden="true" />
              {captureConnected
                ? `Pressione um botão do controle${controllerName ? ` (${controllerName})` : ''}…`
                : 'Conecte um controle e pressione um botão.'}
            </p>
          )}
          {shortcutFeedback === 'saved' && (
            <Badge tone="success" className="mt-2">
              <Check size={12} aria-hidden="true" /> Salvo
            </Badge>
          )}
          {shortcutFeedback === 'error' && (
            <p className="mt-2 text-[11px] font-semibold text-danger">
              Não foi possível salvar o atalho. Tente de novo.
            </p>
          )}
          <p className="mt-2 text-[11px] leading-relaxed text-ink-tertiary">
            O botão do controle alterna o HUD de desempenho durante o Big Picture.
          </p>
        </div>

        {/* ── Sons ────────────────────────────────────── */}
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="min-w-0">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
              <Volume2 size={12} aria-hidden="true" /> Sons de navegação
            </span>
            <span className="mt-0.5 block text-[11px] leading-relaxed text-ink-tertiary">
              Efeitos ao navegar, confirmar e voltar no Big Picture.
            </span>
            {soundsFeedback === 'saved' && (
              <Badge tone="success" className="mt-2">
                <Check size={12} aria-hidden="true" /> Salvo
              </Badge>
            )}
            {soundsFeedback === 'error' && (
              <p className="mt-2 text-[11px] font-semibold text-danger">
                Não foi possível salvar os sons. Tente de novo.
              </p>
            )}
          </div>
          <Switch
            aria-label="Sons de navegação"
            checked={prefs.sounds}
            onCheckedChange={handleSoundsChange}
            className="shrink-0"
          />
        </div>
      </div>

      {/* ── Rodapé: abrir o modo ─────────────────────── */}
      <div className="mt-5 flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-5 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-md text-[11px] leading-relaxed text-ink-tertiary">
          Abre em tela cheia no monitor escolhido. Use o controle para navegar; o botão acima
          mostra/oculta o HUD.
        </p>
        <Button variant="primary" onClick={onEnter} className="shrink-0">
          <Gamepad2 size={14} aria-hidden="true" /> Abrir Big Picture
        </Button>
      </div>
    </Card>
  )
}
