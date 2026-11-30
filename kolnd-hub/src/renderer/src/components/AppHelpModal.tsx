import { ExternalLink, KeyRound } from 'lucide-react'
import type { AppConfig } from '../types'
import { appHelpTips } from '../lib/appHelp'
import { GEMINI_API_KEY_URL, geminiKeySteps } from '../lib/geminiKey'
import { AppIcon, Button, Modal } from './ui'

interface AppHelpModalProps {
  app: AppConfig
  onClose: () => void
}

/**
 * Modal dedicado do botão **?** do card: explica o que a ferramenta é e como
 * usá-la. Sem estado e sem IPC, exceto o atalho da chave do Gemini (Absolem),
 * que usa `window.api.openExternal` como o restante da UI. O clique no card
 * continua abrindo o AppDetailModal, que tem as ações e os logs.
 */
export function AppHelpModal({ app, onClose }: AppHelpModalProps): JSX.Element {
  const tips = appHelpTips(app)
  const isAbsolem = app.id === 'absolem'

  return (
    <Modal
      ariaLabel={`Sobre ${app.name}`}
      onClose={onClose}
      closeLabel={`Fechar ajuda de ${app.name}`}
      footer={
        <Button variant="secondary" size="md" onClick={onClose}>
          Fechar
        </Button>
      }
    >
      <div>
        {/* ── Cabeçalho: ícone + nome ─────────────────── */}
        <div className="mb-6 flex items-center gap-4">
          <div className="flex h-[72px] w-[72px] shrink-0 items-center justify-center overflow-hidden rounded-control border border-[var(--border-subtle)] bg-surface-2 text-4xl">
            <AppIcon
              icon={app.icon}
              alt={`Ícone de ${app.name}`}
              imgClassName="h-full w-full object-contain"
            />
          </div>
          <div className="min-w-0">
            <h2 className="text-[10px] font-bold uppercase tracking-wider text-accent">
              Sobre a ferramenta
            </h2>
            <h3 className="text-2xl font-bold tracking-tight text-ink-primary">{app.name}</h3>
          </div>
        </div>

        {/* ── O que é ─────────────────────────────────── */}
        <section className="mb-6">
          <h4 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-ink-secondary">
            O que é
          </h4>
          <p className="text-sm leading-relaxed text-ink-secondary">{app.description}</p>
        </section>

        {/* ── Chave do Gemini (só Absolem) ──────────────── */}
        {isAbsolem && (
          <section className="mb-6 rounded-control border border-[var(--border-subtle)] bg-surface-2 p-4">
            <div className="mb-2 flex items-center gap-2">
              <KeyRound size={14} className="shrink-0 text-accent" aria-hidden="true" />
              <h4 className="text-[10px] font-bold uppercase tracking-wider text-ink-secondary">
                Chave do Gemini
              </h4>
            </div>
            <p className="mb-3 text-sm leading-relaxed text-ink-secondary">
              O Absolem precisa de uma chave da API do Gemini para conversar por voz e texto. A
              chave é gratuita dentro da cota do Google e fica cifrada no seu PC — cada usuário usa
              a própria conta.
            </p>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void window.api.openExternal(GEMINI_API_KEY_URL)}
            >
              <ExternalLink size={12} aria-hidden="true" /> Abrir Google AI Studio
            </Button>
            <p className="mt-4 mb-2 text-[10px] font-bold uppercase tracking-wider text-ink-secondary">
              Como obter a chave
            </p>
            <ol className="space-y-2">
              {geminiKeySteps.map((step, index) => (
                <li key={step} className="flex gap-2 text-sm leading-relaxed text-ink-secondary">
                  <span
                    aria-hidden="true"
                    className="tnum mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-pill border border-[var(--border-subtle)] bg-surface-3 text-[10px] font-bold text-accent"
                  >
                    {index + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          </section>
        )}

        {/* ── Como usar ───────────────────────────────── */}
        <section className="mb-6">
          <h4 className="mb-2 text-[10px] font-bold uppercase tracking-wider text-ink-secondary">
            Como usar
          </h4>
          <ul className="space-y-2">
            {tips.map((tip) => (
              <li key={tip} className="flex gap-2 text-sm leading-relaxed text-ink-secondary">
                <span
                  aria-hidden="true"
                  className="mt-[7px] h-1 w-1 shrink-0 rounded-pill bg-accent"
                />
                <span>{tip}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* ── Tags (mesmo estilo do detalhe) ──────────── */}
        <div className="flex flex-wrap gap-2">
          {app.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-pill border border-[var(--border-subtle)] px-3 py-1 text-[10px] font-semibold text-ink-secondary"
            >
              {tag}
            </span>
          ))}
        </div>
      </div>
    </Modal>
  )
}
