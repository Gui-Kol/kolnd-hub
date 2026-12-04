import { describe, expect, it } from 'vitest'
import { actionToIntent } from './bigPictureControls'
import type { ControlsContext } from './bigPictureControls'

const closed: ControlsContext = { optionsOpen: false, index: 3, length: 10 }
const open: ControlsContext = { ...closed, optionsOpen: true }

describe('actionToIntent', () => {
  it('move o carrossel com left/right quando as opções estão fechadas', () => {
    expect(actionToIntent('left', closed)).toEqual({ type: 'move', delta: -1 })
    expect(actionToIntent('right', closed)).toEqual({ type: 'move', delta: 1 })
  })

  it('pula cinco itens com tab_prev/tab_next', () => {
    expect(actionToIntent('tab_prev', closed)).toEqual({ type: 'move', delta: -5 })
    expect(actionToIntent('tab_next', closed)).toEqual({ type: 'move', delta: 5 })
  })

  it('com as opções abertas o D-pad navega os itens em qualquer eixo', () => {
    expect(actionToIntent('left', open)).toEqual({ type: 'move-option', delta: -1 })
    expect(actionToIntent('right', open)).toEqual({ type: 'move-option', delta: 1 })
    // tab_prev/tab_next continuam sendo atalho do carrossel, não do menu.
    expect(actionToIntent('tab_prev', open)).toEqual({ type: 'none' })
    expect(actionToIntent('tab_next', open)).toEqual({ type: 'none' })
  })

  it('não navega o carrossel com up/down fora das opções', () => {
    expect(actionToIntent('up', closed)).toEqual({ type: 'none' })
    expect(actionToIntent('down', closed)).toEqual({ type: 'none' })
  })

  it('navega as opções com up/down quando o overlay está aberto', () => {
    expect(actionToIntent('up', open)).toEqual({ type: 'move-option', delta: -1 })
    expect(actionToIntent('down', open)).toEqual({ type: 'move-option', delta: 1 })
  })

  it('lança o jogo focado com confirm e prende o índice à lista', () => {
    expect(actionToIntent('confirm', closed)).toEqual({ type: 'launch', index: 3 })
    expect(actionToIntent('confirm', { ...closed, index: 99 })).toEqual({
      type: 'launch',
      index: 9
    })
    expect(actionToIntent('confirm', { ...closed, index: -4 })).toEqual({
      type: 'launch',
      index: 0
    })
  })

  it('não lança nada com a biblioteca vazia', () => {
    expect(actionToIntent('confirm', { ...closed, length: 0 })).toEqual({ type: 'none' })
    expect(actionToIntent('left', { ...closed, length: 0 })).toEqual({ type: 'none' })
    expect(actionToIntent('tab_next', { ...closed, length: 0 })).toEqual({ type: 'none' })
  })

  it('confirmar com as opções abertas ativa o item atual', () => {
    expect(actionToIntent('confirm', open)).toEqual({ type: 'confirm-option' })
  })

  it('back volta um nível nas opções abertas antes de sair', () => {
    expect(actionToIntent('back', open)).toEqual({ type: 'back-options' })
    expect(actionToIntent('back', closed)).toEqual({ type: 'exit' })
  })

  it('menu alterna as opções em qualquer estado', () => {
    expect(actionToIntent('menu', open)).toEqual({ type: 'toggle-options' })
    expect(actionToIntent('menu', closed)).toEqual({ type: 'toggle-options' })
  })

  it('options alterna o HUD como cortesia', () => {
    expect(actionToIntent('options', open)).toEqual({ type: 'toggle-hud' })
    expect(actionToIntent('options', closed)).toEqual({ type: 'toggle-hud' })
  })

  it('cliques dos analógicos não colidem com a navegação', () => {
    expect(actionToIntent('stick_left', closed)).toEqual({ type: 'none' })
    expect(actionToIntent('stick_right', closed)).toEqual({ type: 'none' })
  })
})
