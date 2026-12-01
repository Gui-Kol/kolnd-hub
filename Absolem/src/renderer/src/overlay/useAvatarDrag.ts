import { useRef, type PointerEvent as ReactPointerEvent } from 'react'
import { setInteractive } from './overlayBridge'

export interface AvatarDragHandle {
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void
  onLostPointerCapture: (event: ReactPointerEvent<HTMLDivElement>) => void
  /** Um arrasto está em curso (o `pointerleave` não deve devolver o clique). */
  isDragging: () => boolean
  /**
   * Ao dispensar o cartão, o avatar aparece sob o ponteiro e o navegador
   * dispara um `pointerenter` sintético; ignoramos até o ponteiro sair.
   */
  isHoverSuppressed: () => boolean
  suppressHover: () => void
  clearHoverSuppression: () => void
}

/**
 * Arrasto do avatar com ponteiro. O main é quem amostra o cursor real
 * (`screen.getCursorScreenPoint`) e acompanha em ~16 ms; os pontos daqui são só
 * fallback. O main limita à tela.
 */
export function useAvatarDrag(getToggle: () => void): AvatarDragHandle {
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    dragging: boolean
  } | null>(null)
  const lastDragPointRef = useRef({ x: 0, y: 0 })
  const suppressAvatarHoverRef = useRef(false)

  function handleAvatarPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.screenX,
      startY: event.screenY,
      dragging: false
    }
    lastDragPointRef.current = { x: event.screenX, y: event.screenY }
    setInteractive(true)
    try {
      // Mantém os pointermove chegando mesmo quando o ponteiro alcança a borda
      // da tela e a janela para de acompanhar.
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Navegador de teste sem pointer capture: o arrasto ainda funciona.
    }
  }

  function handleAvatarPointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    // Segurança: se o `pointerup` se perdeu (captura liberada fora da janela),
    // o primeiro move sem botão pressionado encerra o arrasto.
    if (drag.dragging && event.buttons === 0) {
      finishAvatarPointer(event, false)
      return
    }
    lastDragPointRef.current = { x: event.screenX, y: event.screenY }
    if (!drag.dragging) {
      const distance = Math.hypot(event.screenX - drag.startX, event.screenY - drag.startY)
      if (distance < 4) return
      drag.dragging = true
      document.documentElement.dataset.avatarDragging = 'true'
      void window.absolem.overlayDragStart({ x: drag.startX, y: drag.startY })
    }
    window.absolem.overlayDragMove({ x: event.screenX, y: event.screenY })
  }

  function finishAvatarPointer(event: ReactPointerEvent<HTMLDivElement>, activate: boolean): void {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    delete document.documentElement.dataset.avatarDragging
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    } catch {
      // Captura já liberada pelo navegador.
    }

    if (drag.dragging) {
      // O ponto final vai no próprio evento; o main ainda prefere o cursor
      // real que ele amostra. `lastDragPointRef` é só para os moves.
      void window.absolem.overlayDragEnd({ x: event.screenX, y: event.screenY })
      // Se o arrasto terminou na borda da tela, o cursor pode estar fora da
      // janela; devolver o clique ao desktop evita um frame transparente preso.
      const overAvatar = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest('.overlay-avatar__hit')
      if (!overAvatar) setInteractive(false)
      return
    }
    // Clique curto (sem arrasto) mantém o comportamento original: alterna a voz.
    if (activate) getToggle()
  }

  return {
    onPointerDown: handleAvatarPointerDown,
    onPointerMove: handleAvatarPointerMove,
    onPointerUp: (event) => finishAvatarPointer(event, true),
    onPointerCancel: (event) => finishAvatarPointer(event, false),
    onLostPointerCapture: (event) => finishAvatarPointer(event, false),
    isDragging: () => dragRef.current?.dragging === true,
    isHoverSuppressed: () => suppressAvatarHoverRef.current,
    suppressHover: () => {
      suppressAvatarHoverRef.current = true
    },
    clearHoverSuppression: () => {
      suppressAvatarHoverRef.current = false
    }
  }
}
