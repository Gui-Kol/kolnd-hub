// Seletor de compartilhamento de tela do Chat (getDisplayMedia).
//
// O main lista telas/janelas com `desktopCapturer` e envia o pedido; nada é
// capturado até o usuário escolher e confirmar. Cancelar/Esc responde
// `sourceId: null` (o main chama `callback({})`). A lista chega normalizada do
// main (id/nome/miniatura) e o renderer só devolve o id escolhido — nunca uma
// fonte arbitrária. Áudio do sistema (loopback) só aparece quando o main diz
// que está disponível (Windows).
import { useState, type KeyboardEvent } from 'react'
import { AppWindow, Monitor, Volume2 } from 'lucide-react'
import { Button, Modal } from './ui'
import type { ChatDisplayRequestPayload, ChatDisplaySource } from '../../../shared/chat'

interface ChatScreenShareModalProps {
  request: ChatDisplayRequestPayload
  /** Responde `sourceId: null` ao main. */
  onCancel: () => void
  /** Confirma a escolha; `audio` só é `true` se o loopback estiver disponível. */
  onShare: (sourceId: string, audio: boolean) => void
}

/** Preferência inicial: a primeira tela (equivale à tela primária) e, sem telas, a primeira janela. */
function pickDefaultSource(sources: readonly ChatDisplaySource[]): ChatDisplaySource | null {
  return sources.find((source) => source.isScreen) ?? sources[0] ?? null
}

interface SourceSectionProps {
  title: string
  sources: ChatDisplaySource[]
  selectedId: string | null
  autofocusId: string | null
  onSelect: (id: string) => void
}

function SourceSection({
  title,
  sources,
  selectedId,
  autofocusId,
  onSelect
}: SourceSectionProps): JSX.Element {
  // Grupo de rádio com foco "roving": só a fonte marcada (ou a primeira, se
  // nenhuma estiver marcada) entra na ordem de Tab; setas/Home/End movem a
  // seleção e o foco. Enter/Espaço continuam selecionando pelo botão nativo.
  const groupHasSelection = sources.some((source) => source.id === selectedId)

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End']
    if (!keys.includes(event.key)) return
    const group = event.currentTarget.closest('[role="radiogroup"]')
    if (!group) return
    const radios = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
    if (radios.length === 0) return
    event.preventDefault()

    let next: number
    if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = radios.length - 1
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      next = (index + 1) % radios.length
    } else {
      next = (index - 1 + radios.length) % radios.length
    }

    const nextSource = sources[next]
    if (!nextSource) return
    onSelect(nextSource.id)
    radios[next]?.focus()
  }

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink-tertiary">
        {title}
      </h3>
      <div role="radiogroup" aria-label={title} className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {sources.map((source, index) => {
          const checked = source.id === selectedId
          const tabbable = checked || (!groupHasSelection && index === 0)
          return (
            <button
              key={source.id}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={source.name}
              tabIndex={tabbable ? 0 : -1}
              data-testid={`chat-share-source-${source.id}`}
              data-autofocus={source.id === autofocusId ? '' : undefined}
              onClick={() => onSelect(source.id)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              className={`flex min-w-0 flex-col gap-2 rounded-card border p-2 text-left transition-all duration-2 ease-standard ${
                checked
                  ? 'border-accent-border bg-accent-muted ring-2 ring-accent-border'
                  : 'border-[var(--border-subtle)] bg-surface-1 hover:border-[var(--border-strong)] hover:bg-surface-2'
              }`}
            >
              <span className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-control bg-surface-sunken">
                {source.thumbnailDataUrl ? (
                  <img
                    src={source.thumbnailDataUrl}
                    alt=""
                    draggable={false}
                    className="h-full w-full object-contain"
                  />
                ) : source.isScreen ? (
                  <Monitor size={28} aria-hidden="true" className="text-ink-tertiary" />
                ) : (
                  <AppWindow size={28} aria-hidden="true" className="text-ink-tertiary" />
                )}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-ink-secondary">
                {source.isScreen ? (
                  <Monitor size={12} aria-hidden="true" className="shrink-0" />
                ) : (
                  <AppWindow size={12} aria-hidden="true" className="shrink-0" />
                )}
                <span className="truncate" title={source.name}>
                  {source.name}
                </span>
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}

export function ChatScreenShareModal({
  request,
  onCancel,
  onShare
}: ChatScreenShareModalProps): JSX.Element {
  const initial = pickDefaultSource(request.sources)
  const [selectedId, setSelectedId] = useState<string | null>(initial?.id ?? null)
  const [audio, setAudio] = useState(request.audioAvailable)

  const screens = request.sources.filter((source) => source.isScreen)
  const windows = request.sources.filter((source) => !source.isScreen)
  const selected = request.sources.find((source) => source.id === selectedId) ?? null
  const empty = request.sources.length === 0

  const share = (): void => {
    if (!selected) return
    onShare(selected.id, request.audioAvailable && audio)
  }

  return (
    <Modal
      title="Compartilhar tela"
      onClose={onCancel}
      className="sm:max-w-3xl"
      footer={
        <>
          <Button
            variant="secondary"
            data-autofocus={empty ? '' : undefined}
            data-testid="chat-share-cancel"
            onClick={onCancel}
          >
            {empty ? 'Fechar' : 'Cancelar'}
          </Button>
          {!empty && (
            <Button
              variant="primary"
              data-testid="chat-share-confirm"
              onClick={share}
              disabled={!selected}
            >
              Compartilhar
            </Button>
          )}
        </>
      }
    >
      <div data-testid="chat-share-modal" className="flex flex-col gap-5">
        <p id="chat-share-description" data-chat-modal-description className="sr-only">
          Escolha uma tela ou janela para compartilhar e confirme.
        </p>
        {empty ? (
          <p role="alert" data-testid="chat-share-empty" className="text-sm text-ink-secondary">
            {request.error ?? 'Nenhuma tela disponível para compartilhar.'}
          </p>
        ) : (
          <>
            {screens.length > 0 && (
              <SourceSection
                title="Telas"
                sources={screens}
                selectedId={selectedId}
                autofocusId={initial?.isScreen ? initial.id : null}
                onSelect={setSelectedId}
              />
            )}
            {windows.length > 0 && (
              <SourceSection
                title="Janelas"
                sources={windows}
                selectedId={selectedId}
                autofocusId={initial && !initial.isScreen ? initial.id : null}
                onSelect={setSelectedId}
              />
            )}

            {request.audioAvailable && (
              <label
                htmlFor="chat-share-audio"
                className="flex cursor-pointer select-none items-start gap-2.5"
              >
                <input
                  id="chat-share-audio"
                  type="checkbox"
                  checked={audio}
                  onChange={(event) => setAudio(event.target.checked)}
                  aria-label="Compartilhar áudio do sistema"
                  data-testid="chat-share-audio"
                  className="mt-0.5 h-4 w-4 accent-accent"
                />
                <span className="text-xs leading-relaxed text-ink-secondary">
                  <span className="flex items-center gap-1.5 font-medium text-ink-primary">
                    <Volume2 size={13} aria-hidden="true" />
                    Compartilhar áudio do sistema
                  </span>
                  <span className="mt-0.5 block text-[10px] text-ink-tertiary">
                    Envia o som do PC junto com a tela. Desmarque para compartilhar só a imagem.
                  </span>
                </span>
              </label>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
