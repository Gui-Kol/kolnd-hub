import type { AppConfig } from '../types'
import { appHelpTips } from '../lib/appHelp'
import { AppIcon, Button, Modal } from './ui'

interface AppHelpModalProps {
  app: AppConfig
  onClose: () => void
}

/**
 * Modal dedicado do botão **?** do card: explica o que a ferramenta é e como
 * usá-la. Puro (sem estado, IPC ou `window.api`) — o clique no card continua
 * abrindo o AppDetailModal, que tem as ações e os logs.
 */
export function AppHelpModal({ app, onClose }: AppHelpModalProps): JSX.Element {
  const tips = appHelpTips(app)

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
