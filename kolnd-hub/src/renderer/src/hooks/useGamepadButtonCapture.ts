// useGamepadButtonCapture — captura de UM botão para o atalho do HUD.
//
// Usado pela tela de Configurações enquanto a captura está aberta. O primeiro
// botão 0–15 que passar de solto para pressionado chama `onCapture(index)` uma
// única vez. O estado inicial é registrado como baseline: o botão que abriu a
// captura (ou que já estava segurado) não é capturado. Guide/PS (16) é ignorado.
//
// O loop segue o mesmo desenho do useGamepad: rAF enquanto `enabled`, eventos de
// conexão adiantam o poll e o cleanup cancela tudo.

import { useEffect, useRef, useState } from 'react'
import { detectProfile, firstPressedButton, friendlyControllerName } from '../lib/gamepad'

const PRESS_THRESHOLD = 0.5

export interface UseGamepadButtonCaptureOptions {
  /** Liga a captura. Desligado, o hook não consulta a API. */
  enabled: boolean
  /** Recebe o índice do botão capturado (0–15) uma única vez. */
  onCapture: (index: number) => void
}

export interface UseGamepadButtonCaptureResult {
  connected: boolean
  controllerName: string | null
  /** `id` do pad conectado (útil para derivar o perfil/rótulo dos botões). */
  padId: string | null
}

const readPressed = (pad: Gamepad): boolean[] => {
  const states: boolean[] = []
  for (let i = 0; i < pad.buttons.length; i++) {
    const button = pad.buttons[i]
    states.push(!!button && (button.pressed || button.value > PRESS_THRESHOLD))
  }
  return states
}

export function useGamepadButtonCapture({
  enabled,
  onCapture
}: UseGamepadButtonCaptureOptions): UseGamepadButtonCaptureResult {
  const [connected, setConnected] = useState(false)
  const [controllerName, setControllerName] = useState<string | null>(null)
  const [padId, setPadId] = useState<string | null>(null)
  const onCaptureRef = useRef(onCapture)
  const published = useRef<{ connected: boolean; name: string | null; padId: string | null }>({
    connected: false,
    name: null,
    padId: null
  })

  useEffect(() => {
    onCaptureRef.current = onCapture
  }, [onCapture])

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
      publish(false, null, null)
      return
    }

    let rafId = 0
    // Estado do frame anterior; null força registrar uma nova baseline.
    let previous: boolean[] | null = null
    let padKey: string | null = null
    let captured = false

    const poll = (): void => {
      let pads: (Gamepad | null)[]
      try {
        pads = navigator.getGamepads()
      } catch {
        publish(false, null, null)
        previous = null
        padKey = null
        return
      }

      let pad: Gamepad | null = null
      for (let i = 0; i < pads.length; i++) {
        const candidate = pads[i]
        if (candidate && candidate.connected) {
          pad = candidate
          break
        }
      }

      if (!pad) {
        publish(false, null, null)
        previous = null
        padKey = null
        return
      }

      const nextPadKey = `${pad.index}:${pad.id}`
      if (nextPadKey !== padKey) {
        // Pad novo: registra a baseline antes de comparar qualquer botão.
        padKey = nextPadKey
        previous = null
      }

      const profile = detectProfile(pad.id, pad.mapping)
      publish(true, friendlyControllerName(pad.id, profile), pad.id)

      const current = readPressed(pad)
      // Primeiro frame (ou pad recém-trocado) só registra a baseline — é o que
      // impede capturar o botão que abriu a captura.
      if (previous && !captured) {
        const index = firstPressedButton(previous, current)
        if (index !== null) {
          captured = true
          onCaptureRef.current(index)
        }
      }
      previous = current
    }

    const tick = (): void => {
      rafId = requestAnimationFrame(tick)
      poll()
    }

    rafId = requestAnimationFrame(tick)

    const onConnectionEvent = (): void => poll()
    window.addEventListener('gamepadconnected', onConnectionEvent)
    window.addEventListener('gamepaddisconnected', onConnectionEvent)

    return (): void => {
      cancelAnimationFrame(rafId)
      window.removeEventListener('gamepadconnected', onConnectionEvent)
      window.removeEventListener('gamepaddisconnected', onConnectionEvent)
    }
  }, [enabled])

  return { connected, controllerName, padId }
}
