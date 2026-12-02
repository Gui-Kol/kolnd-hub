// Modal de confirmação da limpeza da sessão do Chat (Go Live).
//
// A ação apaga cookies/cache/storage APENAS da partição `persist:golive`, o que
// derruba o login do site e a sala atual. Por isso o texto é explícito e o foco
// inicial fica em Cancelar; durante a operação o modal não fecha e os botões
// ficam desabilitados (sem duplo clique).
import { Button, Modal, Spinner } from './ui'

interface ChatClearSessionModalProps {
  busy: boolean
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}

export function ChatClearSessionModal({
  busy,
  error,
  onCancel,
  onConfirm
}: ChatClearSessionModalProps): JSX.Element {
  return (
    <Modal
      title="Limpar sessão do Chat?"
      onClose={onCancel}
      disableClose={busy}
      closeOnEsc={!busy}
      footer={
        <>
          <Button
            variant="secondary"
            data-autofocus
            data-testid="chat-clear-session-cancel"
            disabled={busy}
            onClick={onCancel}
          >
            Cancelar
          </Button>
          <Button
            variant="danger"
            data-testid="chat-clear-session-confirm"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? (
              <>
                <Spinner size={14} label="Limpando a sessão do Chat" />
                Limpando…
              </>
            ) : (
              'Limpar sessão'
            )}
          </Button>
        </>
      }
    >
      <div data-testid="chat-clear-session-modal" className="space-y-3">
        <p
          id="chat-clear-description"
          data-chat-modal-description
          className="text-sm leading-relaxed text-ink-secondary"
        >
          Você vai <strong className="text-ink-primary">sair da conta do Go Live</strong> neste
          computador e perder a sala atual. Será preciso entrar de novo pelo Discord.
        </p>
        <p className="text-xs leading-relaxed text-ink-tertiary">
          Somente os cookies, o cache e os dados locais da sessão do Chat serão apagados. O resto do
          Hub não é afetado. Esta ação não pode ser desfeita.
        </p>
        {error && (
          <p
            role="alert"
            data-testid="chat-clear-session-error"
            className="rounded-control border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger"
          >
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
