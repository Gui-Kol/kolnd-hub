import { describe, it, expect } from 'vitest'
import { createRepeatTracker, shouldFire, REPEAT_DELAY_MS, REPEAT_INTERVAL_MS } from './repeat'

describe('shouldFire — borda', () => {
  it('dispara na transição para pressionado e não dispara no tick seguinte sem repetição', () => {
    const tracker = createRepeatTracker()
    expect(shouldFire(tracker, true, 1000, false)).toBe(true)
    expect(shouldFire(tracker, true, 1016, false)).toBe(false)
    expect(shouldFire(tracker, true, 2000, false)).toBe(false)
  })

  it('soltar e pressionar de novo dispara uma nova borda', () => {
    const tracker = createRepeatTracker()
    expect(shouldFire(tracker, true, 1000, true)).toBe(true)
    expect(shouldFire(tracker, true, 1020, true)).toBe(false)
    expect(shouldFire(tracker, false, 1030, true)).toBe(false)
    expect(shouldFire(tracker, true, 1040, true)).toBe(true)
    expect(tracker.pressedAt).toBe(1040)
  })

  it('continua em repouso enquanto solto', () => {
    const tracker = createRepeatTracker()
    expect(shouldFire(tracker, false, 1000, true)).toBe(false)
    expect(tracker.down).toBe(false)
  })
})

describe('shouldFire — repetição de direções', () => {
  it('não repete antes de 380 ms', () => {
    const tracker = createRepeatTracker()
    expect(shouldFire(tracker, true, 1000, true)).toBe(true)
    expect(shouldFire(tracker, true, 1000 + REPEAT_DELAY_MS - 1, true)).toBe(false)
  })

  it('repete ao completar o delay e depois a cada 110 ms', () => {
    const tracker = createRepeatTracker()
    expect(shouldFire(tracker, true, 1000, true)).toBe(true)
    expect(shouldFire(tracker, true, 1380, true)).toBe(true)
    // Dentro da janela de 110 ms: não repete.
    expect(shouldFire(tracker, true, 1450, true)).toBe(false)
    expect(shouldFire(tracker, true, 1490, true)).toBe(true)
    expect(shouldFire(tracker, true, 1540, true)).toBe(false)
    expect(shouldFire(tracker, true, 1600, true)).toBe(true)
  })

  it('mantém o intervalo relativo ao último disparo, não à borda', () => {
    const tracker = createRepeatTracker()
    expect(shouldFire(tracker, true, 0, true)).toBe(true)
    expect(shouldFire(tracker, true, 380, true)).toBe(true)
    // 109 ms depois do disparo em 380: ainda não.
    expect(shouldFire(tracker, true, 489, true)).toBe(false)
    expect(shouldFire(tracker, true, 490, true)).toBe(true)
  })

  it('ações de borda não repetem, mesmo segurando além do delay', () => {
    const tracker = createRepeatTracker()
    expect(shouldFire(tracker, true, 1000, false)).toBe(true)
    expect(shouldFire(tracker, true, 1000 + REPEAT_DELAY_MS, false)).toBe(false)
    expect(shouldFire(tracker, true, 1000 + REPEAT_DELAY_MS + REPEAT_INTERVAL_MS, false)).toBe(
      false
    )
  })
})

describe('shouldFire — troca de pad', () => {
  it('um tracker novo dispara a borda mesmo com o botão fisicamente pressionado', () => {
    const oldPad = createRepeatTracker()
    expect(shouldFire(oldPad, true, 1000, true)).toBe(true)
    expect(shouldFire(oldPad, true, 1020, true)).toBe(false)

    // Troca de pad = descartar o tracker antigo; o novo não herda "pressionado".
    const newPad = createRepeatTracker()
    expect(shouldFire(newPad, true, 1030, true)).toBe(true)
    expect(newPad.pressedAt).toBe(1030)
  })
})
