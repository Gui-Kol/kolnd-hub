import {
  PCM_WORKLET_NAME,
  createPcmCapture,
  type AudioContextLike,
  type AudioWorkletNodeLike,
  type PcmCapture
} from '../audio/capture'
import { createPlayback, type Playback, type PlaybackAudioContextLike } from '../audio/playback'
import { createVad, type Vad } from '../audio/vad'
import { pcm16BytesToFloat, pcm16Rms } from '../audio/pcm'
import type { VoiceState } from '../../../shared/voice'
import workletUrl from '../audio/pcm-worklet.js?url'

/**
 * Estado do áudio do overlay (captura PCM, reprodução e VAD).
 *
 * O main é o dono do estado de voz; aqui só vive o que precisa sobreviver entre
 * os eventos do mount (contexto de reprodução, stream de microfone e nível).
 */
export interface AudioRuntime {
  playback: Playback | null
  playbackContext: AudioContext | null
  capture: PcmCapture | null
  vad: Vad
  lastMicLevel: number
}

export interface AudioPipelineOptions {
  isDisposed: () => boolean
  getInputDeviceId: () => string | null
  getOutputDeviceId: () => string | null
  getOutputVolume: () => number
  getBargeInEnabled: () => boolean
  getVoiceState: () => VoiceState
  sendAudioChunk: (chunk: Uint8Array) => void
  sendBargeIn: () => void
  sendSilence: () => void
  /** Microfone sumiu ou falhou: a sessão do main não pode continuar "ouvindo". */
  stopVoice: () => void
}

export interface AudioPipeline {
  ensurePlayback: () => Promise<boolean>
  startCapture: () => Promise<void>
  handleMicChunk: (chunk: Uint8Array) => void
  /** Interrupção/parada: corta captura e reprodução e recria o VAD. */
  reset: () => void
  dispose: () => void
}

export function createAudioRuntime(): AudioRuntime {
  return {
    playback: null,
    playbackContext: null,
    capture: null,
    vad: createVad(),
    lastMicLevel: 0
  }
}

/**
 * Fábrica das operações de áudio. Recebe o estado mutável `runtime` e getters
 * para o estado de voz/config, mantendo a ordem exata dos eventos originais.
 */
export function createAudioPipeline(
  runtime: AudioRuntime,
  options: AudioPipelineOptions
): AudioPipeline {
  const ensurePlayback = async (): Promise<boolean> => {
    if (options.isDisposed()) return false
    if (!runtime.playbackContext) {
      try {
        runtime.playbackContext = new AudioContext({ sampleRate: 48_000 })
      } catch {
        try {
          runtime.playbackContext = new AudioContext()
        } catch {
          return false
        }
      }
      runtime.playback = createPlayback({
        context: runtime.playbackContext as unknown as PlaybackAudioContextLike,
        getVolume: () => options.getOutputVolume(),
        logger: { warn: (scope, message) => console.warn(scope, message) }
      })
      const outputDeviceId = options.getOutputDeviceId()
      if (outputDeviceId) void runtime.playback.setOutputDevice(outputDeviceId)
    }
    if (runtime.playbackContext.state === 'suspended') {
      try {
        await runtime.playbackContext.resume()
      } catch {
        // Sem gesto: o próximo clique tenta de novo.
      }
    }
    return true
  }

  const handleMicChunk = (chunk: Uint8Array): void => {
    options.sendAudioChunk(chunk)
    runtime.lastMicLevel = pcm16Rms(chunk)
    const events = runtime.vad.process(pcm16BytesToFloat(chunk), performance.now())
    for (const event of events) {
      if (event.type === 'speech-start') {
        // Barge-in só durante a fala do modelo e se o usuário não desligou;
        // em `listening` o VAD só alimenta o indicador.
        if (options.getVoiceState() === 'speaking' && options.getBargeInEnabled()) {
          runtime.playback?.flush()
          options.sendBargeIn()
        }
      } else {
        options.sendSilence()
      }
    }
  }

  const startCapture = async (): Promise<void> => {
    if (options.isDisposed()) return
    if (!(await ensurePlayback())) return
    if (!runtime.capture) {
      runtime.capture = createPcmCapture({
        // Contexto próprio da captura: fechá-lo no stop não derruba o
        // contexto de reprodução.
        createContext: () => {
          try {
            return new AudioContext({ sampleRate: 48_000 }) as unknown as AudioContextLike
          } catch {
            return new AudioContext() as unknown as AudioContextLike
          }
        },
        getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
        createWorkletNode: (context) =>
          new AudioWorkletNode(
            context as unknown as BaseAudioContext,
            PCM_WORKLET_NAME
          ) as unknown as AudioWorkletNodeLike,
        workletUrl,
        getDeviceId: () => options.getInputDeviceId(),
        onChunk: handleMicChunk,
        // Microfone sumiu ou falhou: a sessão do main não pode continuar
        // "ouvindo" sem stream local.
        onTrackEnded: () => {
          console.warn('voice', 'microfone desconectado; encerrando a sessão')
          options.stopVoice()
        },
        onError: (err) => {
          console.warn('voice', 'falha na captura de microfone', err)
          options.stopVoice()
        },
        logger: { warn: (scope, message) => console.warn(scope, message) }
      })
    }
    await runtime.capture.start()
  }

  return {
    ensurePlayback,
    startCapture,
    handleMicChunk,
    reset: () => {
      runtime.capture?.stop()
      runtime.playback?.flush()
      runtime.vad = createVad()
      runtime.lastMicLevel = 0
    },
    dispose: () => {
      runtime.capture?.stop()
      runtime.playback?.dispose()
      if (runtime.playbackContext) {
        void runtime.playbackContext.close().catch(() => undefined)
      }
    }
  }
}
