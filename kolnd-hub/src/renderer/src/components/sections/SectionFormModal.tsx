import { useState } from 'react'
import { Check, Trash2 } from 'lucide-react'
import {
  MAX_SECTION_NAME_LENGTH,
  type AppSection,
  type SectionIconKey
} from '../../../../shared/sections'
import { Button, Input, Modal } from '../ui'
import { SECTION_ICONS, SECTION_ICON_OPTIONS } from './sectionIcons'

type SectionFormModalProps = {
  onClose: () => void
  onSave: (section: AppSection) => void
  onDelete?: () => void
} & ({ mode: 'create' } | { mode: 'edit'; section: AppSection })

/**
 * Gera o id de uma tabela nova no formato aceito pelo store (`custom-<base36>`).
 * `crypto.randomUUID` remove os hífens e é truncado para caber no padrão de 24
 * caracteres; o fallback cobre runtimes sem a API.
 */
function createSectionId(): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  const base36 = raw.toLowerCase().replace(/[^a-z0-9]/g, '')
  return `custom-${(base36 || Math.random().toString(36).slice(2)).slice(0, 24)}`
}

export function SectionFormModal(props: SectionFormModalProps): JSX.Element {
  const { onClose, onSave, onDelete } = props
  const isEdit = props.mode === 'edit'
  const [name, setName] = useState(isEdit ? props.section.name : '')
  const [icon, setIcon] = useState<SectionIconKey>(isEdit ? props.section.icon : 'layers')
  // Exclusão em dois passos: o primeiro clique apenas arma a confirmação, para
  // uma tabela com programas nunca sumir por clique acidental.
  const [confirmDelete, setConfirmDelete] = useState(false)

  const trimmed = name.trim()
  const canSave = trimmed.length > 0 && trimmed.length <= MAX_SECTION_NAME_LENGTH

  const handleSave = (): void => {
    if (!canSave) return
    onSave({
      id: isEdit ? props.section.id : createSectionId(),
      name: trimmed,
      icon
    })
  }

  return (
    <Modal
      title={isEdit ? 'Editar tabela' : 'Nova tabela'}
      onClose={onClose}
      closeLabel="Fechar formulário da tabela"
      footer={
        <>
          {isEdit && onDelete && (
            <Button
              variant={confirmDelete ? 'danger' : 'subtle-danger'}
              size="md"
              className="mr-auto"
              onClick={() => {
                if (!confirmDelete) {
                  setConfirmDelete(true)
                  return
                }
                onDelete()
              }}
            >
              <Trash2 size={14} aria-hidden="true" />
              {confirmDelete ? 'Confirmar exclusão' : 'Excluir tabela'}
            </Button>
          )}
          <Button variant="secondary" size="md" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" size="md" disabled={!canSave} onClick={handleSave}>
            <Check size={14} aria-hidden="true" />
            {isEdit ? 'Salvar alterações' : 'Criar tabela'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div>
          <label
            htmlFor="section-name"
            className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-ink-secondary"
          >
            Nome da tabela
          </label>
          <Input
            id="section-name"
            type="text"
            value={name}
            maxLength={MAX_SECTION_NAME_LENGTH}
            placeholder="ex.: Ferramentas de vídeo"
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && canSave) handleSave()
            }}
          />
          <p className="mt-1.5 text-[10px] text-ink-tertiary">
            Esse nome aparece no cabeçalho da tabela e no selo dos programas.
          </p>
        </div>

        <fieldset>
          <legend className="mb-2 text-[10px] font-bold uppercase tracking-wider text-ink-secondary">
            Ícone
          </legend>
          <div className="grid grid-cols-6 gap-2 sm:grid-cols-8">
            {SECTION_ICON_OPTIONS.map((option) => {
              const Icon = SECTION_ICONS[option.key]
              const selected = option.key === icon
              return (
                <button
                  key={option.key}
                  type="button"
                  aria-label={option.label}
                  aria-pressed={selected}
                  title={option.label}
                  onClick={() => setIcon(option.key)}
                  className={`flex h-10 w-10 items-center justify-center rounded-control border transition-colors duration-2 ease-standard ${
                    selected
                      ? 'border-[var(--accent-border)] bg-accent-muted text-accent ring-1 ring-[var(--accent-border)]'
                      : 'border-[var(--border-subtle)] bg-surface-2 text-ink-secondary hover:border-[var(--border-strong)] hover:text-ink-primary'
                  }`}
                >
                  <Icon size={18} aria-hidden="true" />
                </button>
              )
            })}
          </div>
        </fieldset>

        {isEdit && confirmDelete && (
          <p className="rounded-control border border-danger-border bg-danger-bg px-3 py-2 text-[11px] leading-relaxed text-danger">
            A tabela e todos os programas adicionados nela serão removidos. Para apenas renomear,
            clique em Cancelar.
          </p>
        )}
      </div>
    </Modal>
  )
}
