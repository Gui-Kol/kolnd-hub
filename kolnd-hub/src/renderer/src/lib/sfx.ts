// Sons do Big Picture via Web Audio API — gerados na hora, sem assets.
//
// O contexto é criado sob demanda, na primeira ação do usuário (tecla, clique
// ou botão do controle). Nunca no boot: navegadores/Electron bloqueiam áudio
// antes de um gesto e um contexto criado cedo demais fica suspenso.
//
// Quem chama espelha a preferência `bigPicture.sounds` com `setSfxEnabled`.
// Qualquer falha de áudio é silenciosa: som é enfeite e nunca pode quebrar a
// navegação. O volume é baixo por padrão (picos ≤ 0,08).

export type SfxKind = 'focus' | 'confirm' | 'back' | 'error'

export const SFX_KINDS: readonly SfxKind[] = ['focus', 'confirm', 'back', 'error']

let audioContext: AudioContext | null = null
let enabled = true

/** Liga/desliga todos os efeitos (espelha `bigPicture.sounds`). */
export function setSfxEnabled(value: boolean): void {
  enabled = value === true
}

export function isSfxEnabled(): boolean {
  return enabled
}

/**
 * `true` quando o som deve tocar para a preferência e o tipo dados. A checagem
 * do tipo protege chamadas vindas de JS não tipado; a preferência manda.
 */
export function shouldPlaySfx(sounds: boolean, kind: SfxKind): boolean {
  return sounds === true && (SFX_KINDS as readonly string[]).includes(kind)
}

/** Volume sempre em 0–1; valores inválidos (NaN/Infinity) viram silêncio. */
export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  if (audioContext) return audioContext
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return null
    audioContext = new Ctor()
  } catch {
    audioContext = null
  }
  return audioContext
}

interface ToneNote {
  freq: number
  type: OscillatorType
  /** Início relativo ao `currentTime`, em segundos. */
  at: number
  duration: number
  /** Volume de pico (0–1). */
  peak: number
}

function tone(
  freq: number,
  type: OscillatorType,
  at: number,
  duration: number,
  peak: number
): ToneNote {
  return { freq, type, at, duration, peak }
}

const NOTES: Record<SfxKind, readonly ToneNote[]> = {
  // Foco: blip curtíssimo, quase inaudível sob o som do jogo.
  focus: [tone(880, 'triangle', 0, 0.045, 0.04)],
  // Confirmar: dois tons ascendentes.
  confirm: [tone(523.25, 'triangle', 0, 0.08, 0.07), tone(783.99, 'triangle', 0.07, 0.12, 0.07)],
  // Voltar: dois tons descendentes.
  back: [tone(392, 'triangle', 0, 0.07, 0.06), tone(261.63, 'triangle', 0.06, 0.1, 0.05)],
  // Erro: tom grave curto e discreto.
  error: [tone(146.83, 'sawtooth', 0, 0.16, 0.06)]
}

/**
 * Toca um efeito curto. O primeiro gesto cria/retoma o contexto; depois disso
 * as notas são agendadas no relógio do áudio. Nunca lança.
 */
export function playSfx(kind: SfxKind): void {
  if (!enabled || !shouldPlaySfx(true, kind)) return
  try {
    const ctx = getContext()
    if (!ctx) return
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)

    const now = ctx.currentTime
    for (const note of NOTES[kind]) {
      const gain = ctx.createGain()
      const peak = clampVolume(note.peak)
      if (peak === 0) continue
      const osc = ctx.createOscillator()
      osc.type = note.type
      osc.frequency.setValueAtTime(note.freq, now + note.at)
      gain.gain.setValueAtTime(0.0001, now + note.at)
      gain.gain.exponentialRampToValueAtTime(peak, now + note.at + 0.012)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.at + note.duration)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + note.at)
      osc.stop(now + note.at + note.duration + 0.03)
    }
  } catch {
    // Áudio indisponível/limitado: a navegação continua normalmente.
  }
}
