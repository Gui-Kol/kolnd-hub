import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { PreJogoItem, PreJogoSettingsKey, PreJogoSnapshot, PreJogoStatus } from '../types'
import { Badge, Button, ErrorState, Modal, Select, Spinner } from './ui'
import type { BadgeTone } from './ui'

interface PreJogoModalProps {
  onClose: () => void
}

interface JogoOption {
  id: string
  name: string
}

const STATUS_META: Record<PreJogoStatus, { label: string; tone: BadgeTone }> = {
  ok: { label: 'OK', tone: 'success' },
  atencao: { label: 'Atenção', tone: 'warning' },
  desconhecido: { label: 'Desconhecido', tone: 'neutral' }
}

/**
 * Modal do checklist pré-jogo. Ao abrir, roda uma verificação sem parâmetro
 * (usa o cache de 30 s); trocar o jogo só atualiza a seleção e "Verificar de
 * novo" refaz a leitura ignorando o cache. Nenhum item aplica correção: o botão
 * apenas abre a tela nativa do Windows pela chave fixa.
 */
export function PreJogoModal({ onClose }: PreJogoModalProps): JSX.Element {
  const [snapshot, setSnapshot] = useState<PreJogoSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [games, setGames] = useState<JogoOption[]>([])
  const [gameId, setGameId] = useState('')
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const gameSelectId = useId()
  const alive = useRef(true)
  const requestIdRef = useRef(0)

  const runCheck = useCallback(async (force: boolean, selectedGameId: string): Promise<void> => {
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    const isCurrent = (): boolean => alive.current && requestIdRef.current === requestId
    setLoading(true)
    setError(null)
    try {
      const params =
        force || selectedGameId
          ? {
              ...(force ? { force: true } : {}),
              ...(selectedGameId ? { gameId: selectedGameId } : {})
            }
          : undefined
      const next = await window.api.preJogoCheck(params)
      // Resposta de uma verificação anterior não pode sobrescrever a atual.
      if (!isCurrent()) return
      setSnapshot(next)
      if (next.error) setError(next.error)
    } catch {
      if (!isCurrent()) return
      setError('Não foi possível executar o checklist. Tente novamente.')
    } finally {
      if (isCurrent()) setLoading(false)
    }
  }, [])

  useEffect(() => {
    alive.current = true
    let cancelled = false
    const loadGames = async (): Promise<void> => {
      try {
        const list = await window.api.getGames()
        if (!alive.current) return
        setGames(
          list
            .filter((game) => game.name.trim() !== '' && game.exePath.trim() !== '')
            .map((game) => ({ id: game.id, name: game.name }))
            .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
        )
      } catch {
        if (alive.current) setGames([])
      }
    }
    void loadGames()
    // Fora do corpo síncrono do effect: a verificação inicial atualiza estado
    // depois do primeiro frame (sem cascata de renders na abertura do modal).
    queueMicrotask(() => {
      if (!cancelled) void runCheck(false, '')
    })
    return () => {
      cancelled = true
      alive.current = false
    }
  }, [runCheck])

  const openSettings = useCallback(async (key: PreJogoSettingsKey): Promise<void> => {
    setSettingsError(null)
    try {
      const result = await window.api.preJogoOpenSettings(key)
      if (!result.ok) {
        setSettingsError(
          'Não foi possível abrir as Configurações do Windows. Abra manualmente pelo menu Iniciar.'
        )
      }
    } catch {
      setSettingsError(
        'Não foi possível abrir as Configurações do Windows. Abra manualmente pelo menu Iniciar.'
      )
    }
  }, [])

  const supported = snapshot?.supported !== false
  const busy = loading
  const items = snapshot?.items ?? []

  return (
    <Modal
      title="Checklist pré-jogo"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Fechar
          </Button>
          <Button
            variant="primary"
            onClick={() => void runCheck(true, gameId)}
            disabled={busy || !supported}
          >
            Verificar de novo
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <p className="text-xs leading-relaxed text-ink-secondary">
          Somente leitura: o Hub não altera nenhuma configuração. Os botões apenas abrem a tela
          correspondente do Windows para você conferir.
        </p>

        <div>
          <label
            htmlFor={gameSelectId}
            className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary"
          >
            Jogo (opcional)
          </label>
          <Select
            id={gameSelectId}
            value={gameId}
            onChange={(event) => setGameId(event.target.value)}
            disabled={busy || !supported}
          >
            <option value="">Nenhum jogo selecionado</option>
            {games.map((game) => (
              <option key={game.id} value={game.id}>
                {game.name}
              </option>
            ))}
          </Select>
          <p className="mt-1.5 text-[11px] text-ink-tertiary">
            O espaço em disco usa o jogo escolhido. Depois de trocar, clique em Verificar de novo.
          </p>
        </div>

        <div aria-live="polite" role="status">
          {busy && (
            <div className="flex items-center gap-2 py-2 text-xs text-ink-secondary">
              <Spinner size={16} label="Executando checklist" />
              Executando checklist…
            </div>
          )}

          {!busy && error && (
            <ErrorState
              title="Não foi possível executar o checklist"
              message={error}
              onRetry={() => void runCheck(true, gameId)}
            />
          )}

          {!busy && !error && !supported && (
            <p className="rounded-control border border-[var(--border-subtle)] bg-surface-sunken p-4 text-xs leading-relaxed text-ink-secondary">
              Exclusivo do Windows. Este checklist usa recursos que só existem no Windows.
            </p>
          )}

          {!busy && !error && supported && items.length > 0 && (
            <ul className="space-y-3">
              {items.map((item) => (
                <PreJogoItemRow key={item.id} item={item} onOpenSettings={openSettings} />
              ))}
            </ul>
          )}

          {!busy && !error && supported && items.length === 0 && !snapshot && (
            <p className="text-xs text-ink-secondary">Nenhuma verificação executada ainda.</p>
          )}
        </div>

        {settingsError && (
          <p role="status" className="text-[11px] leading-relaxed text-ink-tertiary">
            {settingsError}
          </p>
        )}

        {snapshot?.at && (
          <p className="text-[11px] text-ink-tertiary">
            Última verificação: {new Date(snapshot.at).toLocaleTimeString('pt-BR')}
          </p>
        )}
      </div>
    </Modal>
  )
}

interface PreJogoItemRowProps {
  item: PreJogoItem
  onOpenSettings: (key: PreJogoSettingsKey) => Promise<void>
}

function PreJogoItemRow({ item, onOpenSettings }: PreJogoItemRowProps): JSX.Element {
  const meta = STATUS_META[item.status]
  const settings = item.settings
  return (
    <li className="rounded-control border border-[var(--border-subtle)] bg-surface-sunken p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold tracking-tight text-ink-primary">{item.titulo}</h3>
        <Badge tone={meta.tone}>{meta.label}</Badge>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-ink-secondary">{item.motivo}</p>
      <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
          Como corrigir
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <p className="text-xs leading-relaxed text-ink-secondary">{item.comoCorrigir}</p>
          {settings && (
            <Button variant="ghost" size="sm" onClick={() => void onOpenSettings(settings)}>
              Abrir Configurações
            </Button>
          )}
        </div>
      </div>
    </li>
  )
}
