import type { ReactNode } from 'react'
import { ExternalLink, Sparkles } from 'lucide-react'
import { Button, Modal } from './ui'
import { formatReleaseDate, parseReleaseNotes } from '../lib/releaseNotes'
import type { ReleaseInfo } from '../../../shared/updates'

interface WhatsNewModalProps {
  release: ReleaseInfo
  /**
   * `installed` = aberto sozinho depois de uma atualização; `latest` = aberto
   * pelo botão "Novidades" da barra superior (pode ser uma versão ainda não
   * instalada). Muda só o texto de contextualização.
   */
  source?: 'installed' | 'latest'
  /** Fecha o modal; a versão já foi registrada no main, então não volta a abrir. */
  onClose: () => void
}

/**
 * Modal central exibido uma vez depois de o Hub ser atualizado.
 *
 * Mostra as notas da versão instalada (não as da release mais nova do GitHub) e
 * é só informativo: o download/instalação continua na faixa de atualização. O
 * foco fica preso no painel (Modal), e as notas são renderizadas como texto —
 * sem `dangerouslySetInnerHTML`.
 */
export function WhatsNewModal({
  release,
  source = 'installed',
  onClose
}: WhatsNewModalProps): JSX.Element {
  const blocks = parseReleaseNotes(release.notes)
  const published = formatReleaseDate(release.publishedAt)
  const displayVersion = release.tag.replace(/^v/i, '')
  const isLatest = source === 'latest'
  const releaseName =
    release.name && release.name.trim() && release.name.trim() !== release.tag
      ? release.name.trim()
      : null

  const openReleasePage = (): void => {
    void window.api.openExternal(release.pageUrl)
  }

  return (
    <Modal
      title="O que há de novo"
      onClose={onClose}
      closeLabel="Fechar novidades"
      className="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={openReleasePage}>
            <ExternalLink size={13} aria-hidden="true" />
            Ver no GitHub
          </Button>
          <Button variant="primary" size="sm" onClick={onClose}>
            {isLatest ? 'Fechar' : 'Entendi'}
          </Button>
        </>
      }
    >
      <div data-testid="whats-new-modal">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-pill border border-accent-border bg-accent-muted px-2.5 py-1 font-mono text-[11px] font-bold text-accent">
            <Sparkles size={12} aria-hidden="true" />v{displayVersion}
          </span>
          <span className="text-[13px] font-semibold text-ink-primary">
            {isLatest ? 'Release mais recente' : 'Kolnd Hub foi atualizado'}
          </span>
        </div>

        {(releaseName || published) && (
          <p className="mt-2 text-[11.5px] leading-relaxed text-ink-tertiary">
            {releaseName}
            {releaseName && published ? ' · ' : ''}
            {published ? `Publicado em ${published}` : ''}
          </p>
        )}

        <div className="mt-4 space-y-2.5">
          {blocks.length > 0 ? (
            blocks.map((block, index) => {
              const key = `${block.kind}-${index}`

              if (block.kind === 'heading') {
                return (
                  <h3
                    key={key}
                    className="pt-2 text-[12px] font-semibold uppercase tracking-wide text-ink-primary first:pt-0"
                  >
                    {block.text}
                  </h3>
                )
              }

              if (block.kind === 'bullet') {
                return (
                  <div key={key} className="flex gap-2.5">
                    <span
                      className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-accent"
                      aria-hidden="true"
                    />
                    <p className="text-[12.5px] leading-relaxed text-ink-secondary">
                      {renderInline(block.text)}
                    </p>
                  </div>
                )
              }

              if (block.kind === 'code') {
                return (
                  <pre
                    key={key}
                    className="overflow-x-auto rounded-md border border-[var(--border-subtle)] bg-surface-1 px-3 py-2 font-mono text-[11px] leading-relaxed text-ink-secondary"
                  >
                    {block.text}
                  </pre>
                )
              }

              return (
                <p key={key} className="text-[12.5px] leading-relaxed text-ink-secondary">
                  {renderInline(block.text)}
                </p>
              )
            })
          ) : (
            <p className="text-[12.5px] leading-relaxed text-ink-secondary">
              Esta versão não trouxe uma descrição das novidades.
            </p>
          )}
        </div>
      </div>
    </Modal>
  )
}

/** `**negrito**`, `*itálico*` e `` `código` ``; links viram só o texto. */
const INLINE_PATTERN = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g
const LINK_PATTERN = /\[([^\]]+)\]\([^)]*\)/g

function renderInline(text: string): ReactNode[] {
  return text
    .split(INLINE_PATTERN)
    .filter((part) => part.length > 0)
    .map((part, index) => {
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        return (
          <strong key={index} className="font-semibold text-ink-primary">
            {part.slice(2, -2)}
          </strong>
        )
      }
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
        return (
          <code
            key={index}
            className="rounded-sm bg-surface-1 px-1 py-0.5 font-mono text-[11px] text-ink-primary"
          >
            {part.slice(1, -1)}
          </code>
        )
      }
      if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
        return <em key={index}>{part.slice(1, -1)}</em>
      }
      const plain = part.replace(LINK_PATTERN, '$1')
      return plain === part ? part : <span key={index}>{plain}</span>
    })
}

export default WhatsNewModal
