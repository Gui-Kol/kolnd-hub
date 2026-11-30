import { useRef, useState } from 'react'
import { AlertTriangle, Check, FolderSearch, Loader2 } from 'lucide-react'
import type { AppConfig } from '../../types'
import type { AppSection } from '../../../../shared/sections'
import { AppIcon, Button, Input, Modal } from '../ui'

interface AddProgramModalProps {
  section: AppSection
  onClose: () => void
  onCreate: (app: AppConfig) => void
}

/** Ícone neutro quando o .exe não tem ícone extraível (ou o preview falha). */
const FALLBACK_ICON = '🧩'

/** Caminho absoluto do Windows (drive `C:\` ou UNC `\\servidor`). */
function isAbsolutePath(path: string): boolean {
  return /^(?:[a-zA-Z]:[\\/]|\\\\)/.test(path) || /^[\\/]/.test(path)
}

/** Último segmento do caminho, sem separadores. */
function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? ''
}

/** Nome amigável a partir do .exe: sem extensão, separadores viram espaços. */
function deriveProgramName(path: string): string {
  const raw = baseName(path)
    .replace(/\.exe$/i, '')
    .replace(/[-_.]+/g, ' ')
    .trim()
  if (!raw) return 'Novo programa'
  return raw
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/** Diretório do executável (aceita `\` e `/`). */
function directoryOf(path: string): string {
  return path.replace(/[\\/][^\\/]*$/, '')
}

/**
 * Id novo de programa personalizado. `custom-app-` mantém a origem legível no
 * config e o total fica bem abaixo do limite do schema (100 chars).
 */
function createAppId(): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  const base36 = raw.toLowerCase().replace(/[^a-z0-9]/g, '')
  // `custom-app-` (11) + 89 = 100 caracteres no máximo.
  return `custom-app-${(base36 || Math.random().toString(36).slice(2)).slice(0, 89)}`
}

export function AddProgramModal({ section, onClose, onCreate }: AddProgramModalProps): JSX.Element {
  const [exePath, setExePath] = useState('')
  const [name, setName] = useState('')
  // `nameTouched` evita sobrescrever um nome digitado pelo usuário quando ele
  // troca o executável para corrigir o caminho.
  const [nameTouched, setNameTouched] = useState(false)
  const [icon, setIcon] = useState(FALLBACK_ICON)
  const [iconWarning, setIconWarning] = useState(false)
  const [pathError, setPathError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [saving, setSaving] = useState(false)
  // Respostas de preview fora de ordem não podem sobrescrever a última escolha.
  const previewRequest = useRef(0)

  const loadIcon = async (path: string): Promise<void> => {
    const requestId = previewRequest.current + 1
    previewRequest.current = requestId
    setIcon(FALLBACK_ICON)
    setIconWarning(false)
    try {
      const preview = await window.api.previewGameIcon(path)
      if (previewRequest.current !== requestId) return
      if (preview.success && preview.dataUrl) {
        setIcon(preview.dataUrl)
        return
      }
      // Falha na extração não impede cadastrar: o programa funciona sem ícone.
      setIconWarning(true)
    } catch {
      if (previewRequest.current !== requestId) return
      setIconWarning(true)
    }
  }

  const handlePick = async (): Promise<void> => {
    if (picking) return
    setPicking(true)
    setPathError(null)
    try {
      const result = await window.api.pickAppPath(
        'file',
        exePath || undefined,
        'Selecionar o executável do programa'
      )
      if (result.canceled) return
      if (!result.success || !result.path) {
        setPathError(result.error ?? 'Não foi possível selecionar o arquivo.')
        return
      }
      const path = result.path
      if (!isAbsolutePath(path)) {
        setPathError('Selecione um arquivo em uma pasta absoluta (ex.: C:\\Programas\\app.exe).')
        return
      }
      setExePath(path)
      if (!nameTouched) setName(deriveProgramName(path))
      await loadIcon(path)
    } catch (err) {
      setPathError(
        err instanceof Error ? err.message : 'Não foi possível abrir o seletor de arquivos.'
      )
    } finally {
      setPicking(false)
    }
  }

  const notExe = exePath.length > 0 && !/\.exe$/i.test(exePath)
  // `picking` também cobre a extração do ícone: sem isso o programa poderia ser
  // salvo com o ícone genérico antes do preview terminar.
  const canSubmit = exePath.length > 0 && isAbsolutePath(exePath) && !saving && !picking

  const handleSubmit = (): void => {
    if (!canSubmit) {
      if (!exePath) setPathError('Selecione o executável do programa.')
      return
    }
    if (!isAbsolutePath(exePath)) {
      setPathError('O caminho do executável precisa ser absoluto.')
      return
    }
    setSaving(true)
    onCreate({
      id: createAppId(),
      name: (name.trim() || deriveProgramName(exePath)).slice(0, 80),
      description: '',
      icon,
      color: '#8B5CF6',
      gradient: 'from-violet-500 to-fuchsia-500',
      command: `"${exePath}"`,
      cwd: directoryOf(exePath),
      category: section.id,
      tags: [],
      useShell: true
    })
  }

  return (
    <Modal
      title={`Adicionar programa — ${section.name}`}
      onClose={onClose}
      closeLabel="Fechar formulário de programa"
      footer={
        <>
          <Button variant="secondary" size="md" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" size="md" disabled={!canSubmit} onClick={handleSubmit}>
            <Check size={14} aria-hidden="true" />
            Adicionar programa
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div>
          <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-ink-secondary">
            Executável
          </span>
          <div className="flex items-start gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-control border border-[var(--border-subtle)] bg-surface-2 text-2xl">
              <AppIcon
                icon={icon}
                alt={name.trim() ? `Ícone de ${name.trim()}` : 'Ícone do programa'}
                imgClassName="h-full w-full object-contain"
              />
            </div>
            <div className="min-w-0 flex-1">
              <Button
                variant="secondary"
                size="md"
                className="w-full justify-start"
                disabled={picking}
                onClick={() => void handlePick()}
              >
                {picking ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <FolderSearch size={14} aria-hidden="true" />
                )}
                Selecionar executável…
              </Button>
              <code
                className="mt-2 block truncate rounded-sm border border-[var(--border-subtle)] bg-surface-sunken px-3 py-2 font-mono text-[11px] text-ink-secondary"
                title={exePath || undefined}
              >
                {exePath || 'Nenhum executável selecionado'}
              </code>
            </div>
          </div>
          <p className="mt-1.5 text-[10px] text-ink-tertiary">
            O ícone é lido do próprio arquivo .exe, como na Biblioteca.
          </p>
          {pathError && (
            <p role="alert" className="mt-2 flex items-start gap-1.5 text-[11px] text-danger">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
              {pathError}
            </p>
          )}
          {notExe && (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] text-warn">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />O arquivo
              não termina em .exe — o ícone pode não ser extraído.
            </p>
          )}
          {iconWarning && (
            <p className="mt-2 flex items-start gap-1.5 text-[11px] text-warn">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
              Não foi possível extrair o ícone; será usado um ícone genérico.
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="program-name"
            className="mb-1.5 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-ink-secondary"
          >
            Nome do programa
          </label>
          <Input
            id="program-name"
            type="text"
            value={name}
            placeholder="Preenchido pelo nome do executável"
            onChange={(event) => {
              setNameTouched(true)
              setName(event.target.value)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && canSubmit) handleSubmit()
            }}
          />
        </div>
      </div>
    </Modal>
  )
}
