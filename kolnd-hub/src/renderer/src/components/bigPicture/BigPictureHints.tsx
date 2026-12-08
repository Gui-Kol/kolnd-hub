// Rodapé de dicas do Big Picture e aviso de controle desconectado.
//
// As dicas refletem o par controle/preferência: o botão do HUD mostra o rótulo
// real do perfil (R3 no Xbox/PlayStation, Botão 12 no genérico) ou "HUD:
// desativado" com a dica de Configurações quando a pref está em null.
//
// O aviso de desconexão usa um subcomponente sem estado externo: ao reconectar
// ele desmonta e, numa próxima desconexão, volta com o botão "Continuar com
// teclado" disponível de novo. O aviso não bloqueia o mouse (pointer-events
// desligado no fundo), então a navegação por teclado/mouse continua.

import { useEffect, useState } from 'react'
import { Gamepad2, Keyboard } from 'lucide-react'
import type { GamepadProfile } from '../../lib/gamepad'
import { buttonLabel } from '../../lib/gamepad'
import { Button } from '../ui'

export interface BigPictureHintsProps {
  /** Há um controle presente agora. */
  connected: boolean
  /** Nome amigável do controle, quando conectado. */
  controllerName: string | null
  /** Índice configurado do atalho do HUD; null = desativado. */
  hudButton: number | null
  /** Perfil do controle para traduzir o índice no rótulo (R3 etc.). */
  profile: GamepadProfile
}

function Hint({ keyLabel, label }: { keyLabel: string; label: string }): JSX.Element {
  return (
    <span className="inline-flex items-center gap-1.5">
      <kbd className="rounded-sm border border-[var(--border-subtle)] bg-surface-2 px-1.5 py-0.5 text-[10px] font-bold text-ink-tertiary">
        {keyLabel}
      </kbd>
      {label}
    </span>
  )
}

/** Aviso central; o estado de "dispensado" vive só enquanto está desconectado. */
function DisconnectNotice({ controllerName }: { controllerName: string | null }): JSX.Element {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return <></>

  return (
    <div
      role="alertdialog"
      aria-label="Controle desconectado"
      className="pointer-events-none absolute inset-0 z-[55] flex items-center justify-center p-6"
    >
      <div className="pointer-events-auto flex max-w-lg flex-col items-center gap-4 rounded-card border border-[var(--border-strong)] bg-surface-sunken px-10 py-8 text-center shadow-elevation-3">
        <div className="flex h-14 w-14 items-center justify-center rounded-card border border-accent-border bg-accent-muted">
          <Gamepad2 size={28} aria-hidden="true" className="text-accent" />
        </div>
        <div className="space-y-1">
          <h2 className="text-xl font-black tracking-tight text-ink-primary">
            Controle desconectado
          </h2>
          <p className="text-sm leading-relaxed text-ink-secondary">
            Reconecte{controllerName ? ` o ${controllerName}` : ' o controle'} ou use o
            teclado/mouse.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => setDismissed(true)}>
          <Keyboard size={14} aria-hidden="true" />
          Continuar com teclado
        </Button>
      </div>
    </div>
  )
}

export function BigPictureHints({
  connected,
  controllerName,
  hudButton,
  profile
}: BigPictureHintsProps): JSX.Element {
  // Só avisa depois que um controle já apareceu nesta sessão: um usuário de
  // teclado/mouse não vê "desconectado" à toa no primeiro frame. O setState vai
  // num callback de timer (nunca síncrono no efeito) para não cascatear render.
  const [everConnected, setEverConnected] = useState(connected)
  useEffect(() => {
    if (!connected) return undefined
    const timer = window.setTimeout(() => setEverConnected(true), 0)
    return (): void => window.clearTimeout(timer)
  }, [connected])

  const hudLabel = hudButton === null ? null : buttonLabel(hudButton, profile)
  const connectionAnnouncement = connected
    ? `Controle conectado${controllerName ? `: ${controllerName}` : ''}`
    : everConnected
      ? 'Controle desconectado. Use o teclado ou o mouse.'
      : ''

  return (
    <>
      <p aria-live="polite" aria-atomic="true" className="sr-only">
        {connectionAnnouncement}
      </p>

      {everConnected && !connected && <DisconnectNotice controllerName={controllerName} />}

      <footer className="pointer-events-none absolute inset-x-0 bottom-6 z-30 flex justify-center px-4">
        <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 rounded-pill border border-[var(--border-subtle)] bg-surface-sunken px-5 py-2 text-[11px] text-ink-secondary backdrop-blur-sm">
          <Hint keyLabel="A" label="Jogar" />
          <Hint keyLabel="Esc / Menu" label="Opções" />
          <Hint keyLabel="B" label="Sair" />
          {hudLabel ? (
            <Hint keyLabel={hudLabel} label="HUD" />
          ) : (
            <span className="inline-flex items-center gap-1.5 text-ink-tertiary">
              HUD: desativado · configure em Configurações
            </span>
          )}
          <Hint keyLabel="← →" label="Navegar" />
        </div>
      </footer>
    </>
  )
}
