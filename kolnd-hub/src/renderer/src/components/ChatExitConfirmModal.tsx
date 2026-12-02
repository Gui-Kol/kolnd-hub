// Confirmação antes de uma ação do cabeçalho do Chat derrubar a sala/chamada.
//
// Reutiliza o Modal do Hub (foco preso, Esc, retorno de foco ao gatilho) e
// mantém o "Não perguntar nesta sessão" só em memória: ao desmontar, o estado
// some e nada vai para o store. O foco inicial fica no Cancelar (ação segura).
import { useState } from 'react'
import { Button, Modal } from './ui'

export type ChatExitAction = 'reload' | 'home' | 'back' | 'forward'

interface ChatExitCopy {
  title: string
  body: string
  confirm: string
}

const COPY: Record<ChatExitAction, ChatExitCopy> = {
  reload: {
    title: 'Recarregar o Chat?',
    body: 'Você pode estar em uma chamada. Recarregar o Chat vai sair dela.',
    confirm: 'Recarregar mesmo assim'
  },
  home: {
    title: 'Sair da sala?',
    body: 'Você pode estar em uma chamada. Voltar ao início vai sair dela.',
    confirm: 'Ir para o início'
  },
  back: {
    title: 'Sair da sala?',
    body: 'Você pode estar em uma chamada. Voltar pode sair dela.',
    confirm: 'Voltar mesmo assim'
  },
  forward: {
    title: 'Sair da sala?',
    body: 'Você pode estar em uma chamada. Avançar pode sair dela.',
    confirm: 'Avançar mesmo assim'
  }
}

interface ChatExitConfirmModalProps {
  action: ChatExitAction
  onCancel: () => void
  /** Recebe o estado do checkbox no momento da confirmação. */
  onConfirm: (dontAskAgain: boolean) => void
}

export function ChatExitConfirmModal({
  action,
  onCancel,
  onConfirm
}: ChatExitConfirmModalProps): JSX.Element {
  const [dontAsk, setDontAsk] = useState(false)
  const copy = COPY[action]

  return (
    <Modal
      title={copy.title}
      onClose={onCancel}
      footer={
        <>
          <Button
            variant="secondary"
            data-autofocus
            data-testid="chat-exit-cancel"
            onClick={onCancel}
          >
            Cancelar
          </Button>
          <Button
            variant="danger"
            data-testid="chat-exit-confirm-action"
            onClick={() => onConfirm(dontAsk)}
          >
            {copy.confirm}
          </Button>
        </>
      }
    >
      <div data-testid="chat-exit-confirm">
        <p
          id="chat-exit-description"
          data-chat-modal-description
          className="text-sm leading-relaxed text-ink-secondary"
        >
          {copy.body}
        </p>
        <label className="mt-4 flex cursor-pointer select-none items-start gap-2.5">
          <input
            type="checkbox"
            checked={dontAsk}
            onChange={(event) => setDontAsk(event.target.checked)}
            data-testid="chat-exit-dismiss"
            className="mt-0.5 h-4 w-4 accent-accent"
          />
          <span className="text-xs leading-relaxed text-ink-secondary">
            Não perguntar nesta sessão
            <span className="mt-0.5 block text-[10px] text-ink-tertiary">
              Vale só até fechar o Hub; não é salvo.
            </span>
          </span>
        </label>
      </div>
    </Modal>
  )
}
