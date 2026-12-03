// useGamepad — leitura contínua do controle enquanto o Big Picture está ativo.
//
// A Gamepad API é poll-based: tudo sai de um loop em requestAnimationFrame.
// Os eventos `gamepadconnected`/`gamepaddisconnected` (quando o driver os
// dispara) adiantam o mesmo poll; o rAF continua como rede de segurança para
// drivers silenciosos. Um controle que some da lista é detectado no próximo tick.
//
// O loop resolve as ações semânticas pelo mapeamento padrão (D-pad nos índices
// 12–15) e pelos eixos do stick esquerdo (deadzone 0,5). Repetição ao segurar:
// disparo imediato na borda; após 380 ms segurando, repete a cada 110 ms —
// somente direções (confirm/back/menu/options/tab_* só na borda).
//
// Trocar de controle zera os tracks para não herdar um botão "preso" do pad
// anterior. Um único rAF e um único par de listeners por montagem; os callbacks
// vivem em refs para o loop nunca reiniciar a cada render.

import { useEffect, useRef, useState } from 'react'
import {
  GAMEPAD_PROFILES,
  STANDARD_MAPPING,
  axisToDirection,
  createRepeatTracker,
  detectProfile,
  friendlyControllerName,
  shouldFire,
  type GamepadAction
} from '../lib/gamepad'

const PRESS_THRESHOLD = 0.5
const HUD_GUARD_MS = 300
const DIRECTION_ACTIONS: ReadonlySet<GamepadAction> = new Set(['up', 'down', 'left', 'right'])

// Ordem estável de avaliação (segue as chaves do mapeamento padrão).
const ACTION_ORDER = Object.keys(STANDARD_MAPPING) as GamepadAction[]

interface HudTrack {
  down: boolean
  lastFiredAt: number
}

function createHudTrack(): HudTrack {
  return { down: false, lastFiredAt: Number.NEGATIVE_INFINITY }
}

function isPressed(pad: Gamepad, index: number | null): boolean {
  if (typeof index !== 'number') return false
  const button = pad.buttons[index]
  if (!button) return false
  return button.pressed || button.value > PRESS_THRESHOLD
}

export interface UseGamepadOptions {
  /** Liga o loop (o Big Picture ativo). Desligado, o hook não consulta a API. */
  enabled: boolean
  /** Chamado a cada disparo de ação (borda + repetição das direções). */
  onAction: (action: GamepadAction) => void
  /** Índice configurado para alternar o HUD; null = desativado. */
  hudButton?: number | null
  /** Chamada uma vez por pressão do botão do HUD. */
  onHudToggle?: () => void
}

export interface UseGamepadResult {
  /** Há um controle presente no momento. */
  connected: boolean
  /** Nome amigável do controle conectado. */
  controllerName: string | null
  /** `id` bruto do Gamepad em uso (para a UI comparar/reconectar). */
  padId: string | null
}

export function useGamepad({
  enabled,
  onAction,
  hudButton = null,
  onHudToggle
}: UseGamepadOptions): UseGamepadResult {
  const [connected, setConnected] = useState(false)
  const [controllerName, setControllerName] = useState<string | null>(null)
  const [padId, setPadId] = useState<string | null>(null)

  const onActionRef = useRef(onAction)
  const onHudToggleRef = useRef(onHudToggle)
  const hudButtonRef = useRef<number | null>(hudButton ?? null)

  // Último estado publicado — setState só quando algo muda (nunca por frame).
  const published = useRef<{
    connected: boolean
    name: string | null
    padId: string | null
  }>({ connected: false, name: null, padId: null })

  useEffect(() => {
    onActionRef.current = onAction
  }, [onAction])

  useEffect(() => {
    onHudToggleRef.current = onHudToggle
  }, [onHudToggle])

  useEffect(() => {
    hudButtonRef.current = hudButton ?? null
  }, [hudButton])

  useEffect(() => {
    const publish = (
      nextConnected: boolean,
      nextName: string | null,
      nextPadId: string | null
    ): void => {
      if (
        published.current.connected === nextConnected &&
        published.current.name === nextName &&
        published.current.padId === nextPadId
      ) {
        return
      }
      published.current = { connected: nextConnected, name: nextName, padId: nextPadId }
      setConnected(nextConnected)
      setControllerName(nextName)
      setPadId(nextPadId)
    }

    if (!enabled) {
      publish(false, null, null)
      return
    }

    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      // Ambiente sem Gamepad API: comportamento de "desconectado", sem quebrar.
      publish(false, null, null)
      return
    }

    let rafId = 0
    const tracks = new Map<GamepadAction, ReturnType<typeof createRepeatTracker>>()
    // Chave do pad do poll anterior — troca zera tracks e o atalho do HUD.
    let padKey: string | null = null
    let hudTrack = createHudTrack()

    const findFirstPad = (): Gamepad | null => {
      try {
        const pads = navigator.getGamepads()
        for (let i = 0; i < pads.length; i++) {
          const pad = pads[i]
          if (pad && pad.connected) return pad
        }
      } catch {
        // Alguns contextos bloqueiam getGamepads até o primeiro toque no controle.
      }
      return null
    }

    const poll = (): void => {
      const pad = findFirstPad()

      if (!pad) {
        publish(false, null, null)
        padKey = null
        tracks.clear()
        hudTrack = createHudTrack()
        return
      }

      const nextPadKey = `${pad.index}:${pad.id}`
      if (nextPadKey !== padKey) {
        // Controle trocado: não herdar botão pressionado do pad anterior.
        padKey = nextPadKey
        tracks.clear()
        hudTrack = createHudTrack()
      }

      const profile = detectProfile(pad.id, pad.mapping)
      publish(true, friendlyControllerName(pad.id, profile), pad.id)

      const mapping = GAMEPAD_PROFILES[profile].mapping
      const axisX = axisToDirection(pad.axes[0] ?? 0)
      const axisY = axisToDirection(pad.axes[1] ?? 0)
      const now = performance.now()

      for (const action of ACTION_ORDER) {
        let down = isPressed(pad, mapping[action])

        // Stick esquerdo alimenta as direções junto com o D-pad; como o estado
        // é por ação, D-pad + stick no mesmo lado geram um único disparo.
        if (action === 'up') down = down || axisY === -1
        else if (action === 'down') down = down || axisY === 1
        else if (action === 'left') down = down || axisX === -1
        else if (action === 'right') down = down || axisX === 1

        let track = tracks.get(action)
        if (!track) {
          track = createRepeatTracker()
          tracks.set(action, track)
        }

        if (shouldFire(track, down, now, DIRECTION_ACTIONS.has(action))) {
          onActionRef.current(action)
        }
      }

      const hudIndex = hudButtonRef.current
      if (typeof hudIndex === 'number') {
        const down = isPressed(pad, hudIndex)
        if (down && !hudTrack.down) {
          // Borda + guarda curta contra repique do mesmo botão.
          if (now - hudTrack.lastFiredAt >= HUD_GUARD_MS) {
            hudTrack.lastFiredAt = now
            onHudToggleRef.current?.()
          }
          hudTrack.down = true
        } else if (!down) {
          hudTrack.down = false
        }
      }
    }

    const tick = (): void => {
      rafId = requestAnimationFrame(tick)
      poll()
    }

    rafId = requestAnimationFrame(tick)

    // Eventos do driver adiantam o poll na hora; o rAF cobre os silenciosos.
    const onConnectionEvent = (): void => poll()
    window.addEventListener('gamepadconnected', onConnectionEvent)
    window.addEventListener('gamepaddisconnected', onConnectionEvent)

    return (): void => {
      cancelAnimationFrame(rafId)
      window.removeEventListener('gamepadconnected', onConnectionEvent)
      window.removeEventListener('gamepaddisconnected', onConnectionEvent)
      tracks.clear()
    }
  }, [enabled])

  return { connected, controllerName, padId }
}
