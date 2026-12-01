/** Cartão de primeira execução: pede a chave do Gemini e pode ser dispensado. */
export interface FirstRunCardProps {
  onPointerEnter: () => void
  onPointerLeave: () => void
  onConfigure: () => void
  onDismiss: () => void
}

export function FirstRunCard({
  onPointerEnter,
  onPointerLeave,
  onConfigure,
  onDismiss
}: FirstRunCardProps) {
  return (
    <div
      className="first-run-card"
      role="status"
      aria-live="polite"
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <p>Configure sua chave do Gemini para começar.</p>
      <p className="text-xs">
        Sem a chave, o avatar e a aparência continuam funcionando; a conversa por voz fica
        indisponível.
      </p>
      <div className="conversation-actions">
        <button type="button" onClick={onConfigure}>
          Configurar agora
        </button>
        <button type="button" onClick={onDismiss}>
          Agora não
        </button>
      </div>
    </div>
  )
}
