import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Copy,
  HardDrive,
  ImageOff,
  Info,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Wrench
} from 'lucide-react'
import type { Game } from '../../types'
import type { SaudeDiscosSnapshot } from '../../../../shared/saude-discos'
import {
  buildBibliotecaSaude,
  type BibliotecaSaudeCheckId,
  type BibliotecaSaudeIssue,
  type BibliotecaSaudeResumo,
  type BibliotecaSaudeSeveridade
} from '../../../../shared/bibliotecaSaude'
import { Badge, Button, Card } from '../ui'

export interface SaudeBibliotecaProps {
  games: Game[]
  covers: Record<string, string | null>
  missingExes: ReadonlySet<string>
  runningIds: ReadonlySet<string>
  /** Verificação de executáveis do pai em andamento. */
  exesChecking: boolean
  /** Dispara a checagem de executáveis no pai (token de refresh). */
  onRefreshExes: () => void
  onEdit: (game: Game) => void
  onDefineCover: (game: Game) => void
  onRemove: (games: Game[]) => void
  onFindGames: () => void
}

interface CheckMeta {
  label: string
  icon: typeof AlertTriangle
}

const CHECK_META: Record<BibliotecaSaudeCheckId, CheckMeta> = {
  'exe-ausente': { label: 'Executável ausente', icon: AlertTriangle },
  'pouco-espaco': { label: 'Pouco espaço em disco', icon: HardDrive },
  'arte-ausente': { label: 'Capa ausente', icon: ImageOff },
  duplicado: { label: 'Entradas duplicadas', icon: Copy }
}

const SEVERIDADE_META: Record<
  BibliotecaSaudeSeveridade,
  { label: string; tone: 'danger' | 'warning' | 'neutral'; icon: typeof AlertTriangle }
> = {
  critico: { label: 'Crítico', tone: 'danger', icon: AlertTriangle },
  atencao: { label: 'Atenção', tone: 'warning', icon: AlertTriangle },
  info: { label: 'Informativo', tone: 'neutral', icon: Info }
}

function estadoMeta(
  resumo: BibliotecaSaudeResumo,
  discoParcial: boolean
): {
  label: string
  tone: 'success' | 'warning' | 'danger'
  icon: typeof ShieldCheck
} {
  if (resumo.estado === 'critico') {
    return { label: 'Problemas críticos', tone: 'danger', icon: ShieldAlert }
  }
  // Sem a leitura de discos a verificação está incompleta: nunca exibir o
  // selo verde de "saudável" enquanto o check de espaço ficou de fora.
  if (discoParcial) {
    return { label: 'Parcial', tone: 'warning', icon: AlertTriangle }
  }
  if (resumo.estado === 'atencao') {
    return { label: 'Atenção', tone: 'warning', icon: AlertTriangle }
  }
  return { label: 'Biblioteca saudável', tone: 'success', icon: ShieldCheck }
}

/** Uma linha de jogo dentro de um item (duplicatas precisam de ação por jogo). */
function GameRow({
  game,
  running,
  onEdit,
  onRemove
}: {
  game: Game
  running: boolean
  onEdit: (game: Game) => void
  onRemove: (games: Game[]) => void
}): JSX.Element {
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-control border border-[var(--border-subtle)] bg-surface-sunken px-3 py-2">
      <span className="min-w-0 flex-1 truncate text-xs font-semibold text-ink-primary">
        {game.name}
      </span>
      {running && (
        <Badge tone="warning" className="shrink-0">
          Em execução
        </Badge>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onEdit(game)}
        aria-label={`Editar ${game.name}`}
      >
        <Wrench size={12} aria-hidden="true" />
        Editar
      </Button>
      <Button
        variant="subtle-danger"
        size="sm"
        onClick={() => onRemove([game])}
        aria-label={`Remover ${game.name}`}
      >
        <Trash2 size={12} aria-hidden="true" />
        Remover
      </Button>
    </li>
  )
}

/** Ações de um item — nunca destrutivas sem passar pelo modal do pai. */
function IssueActions({
  issue,
  games,
  runningIds,
  onEdit,
  onDefineCover,
  onRemove
}: {
  issue: BibliotecaSaudeIssue
  games: Map<string, Game>
  runningIds: ReadonlySet<string>
  onEdit: (game: Game) => void
  onDefineCover: (game: Game) => void
  onRemove: (games: Game[]) => void
}): JSX.Element | null {
  if (issue.check === 'duplicado') {
    const rows = issue.gameIds
      .map((id) => games.get(id))
      .filter((game): game is Game => game !== undefined)
    if (rows.length === 0) return null
    return (
      <ul className="mt-2 space-y-1.5">
        {rows.map((game) => (
          <GameRow
            key={game.id}
            game={game}
            running={runningIds.has(game.id)}
            onEdit={onEdit}
            onRemove={onRemove}
          />
        ))}
      </ul>
    )
  }

  const game = games.get(issue.gameIds[0] ?? '')
  if (!game) return null

  if (issue.check === 'exe-ausente') {
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onEdit(game)}
          aria-label={`Corrigir ${game.name}`}
        >
          <Wrench size={12} aria-hidden="true" />
          Corrigir
        </Button>
        <Button
          variant="subtle-danger"
          size="sm"
          onClick={() => onRemove([game])}
          aria-label={`Remover ${game.name}`}
        >
          <Trash2 size={12} aria-hidden="true" />
          Remover
        </Button>
      </div>
    )
  }

  if (issue.check === 'arte-ausente') {
    return (
      <div className="mt-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onDefineCover(game)}
          aria-label={`Definir capa de ${game.name}`}
        >
          <ImageOff size={12} aria-hidden="true" />
          Definir capa
        </Button>
      </div>
    )
  }

  return null
}

/** Resumo por tipo — só os checks com problema (info fica no grupo à parte). */
function ProblemCounts({ issues }: { issues: BibliotecaSaudeIssue[] }): JSX.Element | null {
  const counts = new Map<BibliotecaSaudeCheckId, number>()
  for (const issue of issues) counts.set(issue.check, (counts.get(issue.check) ?? 0) + 1)
  if (counts.size === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-2">
      {[...counts.entries()].map(([check, count]) => {
        const meta = CHECK_META[check]
        const Icon = meta.icon
        return (
          <Badge key={check} tone="neutral" className="normal-case tracking-normal">
            <Icon size={11} aria-hidden="true" />
            {meta.label}: {count}
          </Badge>
        )
      })}
    </div>
  )
}

function IssueCard({
  issue,
  games,
  runningIds,
  onEdit,
  onDefineCover,
  onRemove
}: {
  issue: BibliotecaSaudeIssue
  games: Map<string, Game>
  runningIds: ReadonlySet<string>
  onEdit: (game: Game) => void
  onDefineCover: (game: Game) => void
  onRemove: (games: Game[]) => void
}): JSX.Element {
  const meta = SEVERIDADE_META[issue.severidade]
  const Icon = meta.icon
  return (
    <li className="rounded-control border border-[var(--border-subtle)] bg-surface-1 p-3">
      <div className="flex flex-wrap items-start gap-2">
        <Badge tone={meta.tone} className="shrink-0">
          <Icon size={11} aria-hidden="true" />
          {meta.label}
        </Badge>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink-primary">{issue.titulo}</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-ink-secondary">{issue.detalhe}</p>
        </div>
      </div>
      <IssueActions
        issue={issue}
        games={games}
        runningIds={runningIds}
        onEdit={onEdit}
        onDefineCover={onDefineCover}
        onRemove={onRemove}
      />
    </li>
  )
}

/**
 * Painel "Saúde da biblioteca" — somente leitura por padrão.
 *
 * Dados: `games`, o cache de capas e `missingExes` já calculados pela
 * Biblioteca + snapshot local de discos (sem UAC). "Verificar de novo" apenas
 * recalcula; toda correção/remoção passa pelos modais do pai.
 */
export function SaudeBiblioteca({
  games,
  covers,
  missingExes,
  runningIds,
  exesChecking,
  onRefreshExes,
  onEdit,
  onDefineCover,
  onRemove,
  onFindGames
}: SaudeBibliotecaProps): JSX.Element {
  const [snapshot, setSnapshot] = useState<SaudeDiscosSnapshot | null>(null)
  const [discosBusy, setDiscosBusy] = useState(true)
  const [discosError, setDiscosError] = useState<string | null>(null)
  // null = padrão (abre sozinho só quando há crítico); true/false = escolha do usuário.
  const [listOpenChoice, setListOpenChoice] = useState<boolean | null>(null)
  const [infoOpen, setInfoOpen] = useState(false)
  const mountedRef = useRef(true)
  const requestRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return (): void => {
      mountedRef.current = false
    }
  }, [])

  const loadDisks = useCallback(async (refresh: boolean): Promise<void> => {
    const requestId = requestRef.current + 1
    requestRef.current = requestId
    setDiscosBusy(true)
    setDiscosError(null)
    try {
      const result = refresh
        ? await window.api.saudeDiscosRefresh()
        : await window.api.saudeDiscosGet()
      // Resposta antiga (ou componente desmontado) não pode sobrescrever a atual.
      if (!mountedRef.current || requestId !== requestRef.current) return
      if (!result.supported) {
        setSnapshot(null)
        setDiscosError('Leitura de discos não está disponível neste sistema.')
      } else if (result.error) {
        setSnapshot(null)
        setDiscosError(result.error)
      } else {
        setSnapshot(result)
      }
    } catch {
      if (!mountedRef.current || requestId !== requestRef.current) return
      setSnapshot(null)
      setDiscosError('Espaço em disco indisponível agora.')
    } finally {
      if (mountedRef.current && requestId === requestRef.current) setDiscosBusy(false)
    }
  }, [])

  // Montagem e refresh usam a mesma função; o estado nasce "ocupado" e só é
  // atualizado quando a resposta chega.
  useEffect(() => {
    // Fora do corpo síncrono: a função atualiza estado só quando a resposta
    // chega (mesmo padrão do modal pré-jogo).
    queueMicrotask(() => {
      if (mountedRef.current) void loadDisks(false)
    })
  }, [loadDisks])

  const handleRefresh = useCallback((): void => {
    onRefreshExes()
    void loadDisks(true)
  }, [loadDisks, onRefreshExes])

  const volumes = useMemo(() => {
    if (!snapshot) return []
    return [...snapshot.disks.flatMap((disk) => disk.volumes), ...(snapshot.volumesSemDisco ?? [])]
  }, [snapshot])

  const result = useMemo(
    () =>
      buildBibliotecaSaude({
        games: games.map((game) => ({
          id: game.id,
          name: game.name,
          exePath: game.exePath,
          steamAppId: game.steamAppId,
          origin: game.origin
        })),
        missingExeIds: missingExes,
        covers,
        volumes
      }),
    [games, missingExes, covers, volumes]
  )

  const gamesById = useMemo(() => new Map(games.map((game) => [game.id, game])), [games])
  const problemas = useMemo(
    () => result.itens.filter((item) => item.severidade !== 'info'),
    [result.itens]
  )
  const informativos = useMemo(
    () => result.itens.filter((item) => item.severidade === 'info'),
    [result.itens]
  )
  const hasCritical = result.resumo.estado === 'critico'
  const listOpen = listOpenChoice ?? hasCritical
  const returning = exesChecking || discosBusy
  // Sem snapshot não há leitura de disco (carregando, erro ou não suportado):
  // o selo verde só aparece depois de uma leitura concluída.
  const estado = estadoMeta(result.resumo, discosError !== null || snapshot === null)
  const EstadoIcon = estado.icon

  const statusMessage = returning
    ? 'Verificando executáveis e espaço em disco…'
    : discosError
      ? `Verificação concluída com aviso: ${discosError}`
      : result.resumo.totalProblemas === 0
        ? 'Verificação concluída: nenhum problema encontrado.'
        : `Verificação concluída: ${result.resumo.totalProblemas} ${
            result.resumo.totalProblemas === 1 ? 'problema encontrado' : 'problemas encontrados'
          }.`

  return (
    <Card className="p-4 sm:p-5" data-testid="biblioteca-saude">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={estado.tone}>
              <EstadoIcon size={11} aria-hidden="true" />
              {estado.label}
            </Badge>
            <span className="text-[11px] text-ink-tertiary">
              {result.resumo.totalJogos}{' '}
              {result.resumo.totalJogos === 1 ? 'jogo verificado' : 'jogos verificados'}
            </span>
            {result.resumo.totalProblemas > 0 && (
              <span className="text-[11px] font-semibold text-ink-secondary">
                {result.resumo.totalProblemas}{' '}
                {result.resumo.totalProblemas === 1 ? 'problema' : 'problemas'}
              </span>
            )}
            {result.resumo.totalInformativos > 0 && (
              <span className="text-[11px] text-ink-tertiary">
                {result.resumo.totalInformativos} informativo
                {result.resumo.totalInformativos === 1 ? '' : 's'}
              </span>
            )}
          </div>
          <h3 className="mt-2 text-sm font-bold text-ink-primary">Saúde da biblioteca</h3>
          <p className="mt-0.5 text-[11px] text-ink-secondary">
            Verificação local dos executáveis, do espaço em disco e das capas. Nada é alterado sem
            confirmação.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onFindGames}>
            <Search size={13} aria-hidden="true" />
            Buscar jogos
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleRefresh}
            disabled={returning}
            data-testid="biblioteca-saude-refresh"
          >
            {returning ? (
              <Loader2 size={13} aria-hidden="true" className="animate-spin" />
            ) : (
              <RefreshCw size={13} aria-hidden="true" />
            )}
            {returning ? 'Verificando…' : 'Verificar de novo'}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setListOpenChoice(!listOpen)}
            aria-expanded={listOpen}
            aria-controls="biblioteca-saude-lista"
          >
            <ChevronDown
              size={13}
              aria-hidden="true"
              className={`transition-transform duration-2 ease-standard ${listOpen ? 'rotate-180' : ''}`}
            />
            {listOpen ? 'Ocultar detalhes' : 'Ver detalhes'}
          </Button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <ProblemCounts issues={problemas} />
        <span role="status" aria-live="polite" className="text-[11px] text-ink-tertiary">
          {statusMessage}
        </span>
      </div>

      {discosError && (
        <p className="mt-3 flex items-start gap-2 rounded-control border border-warn-border bg-warn-bg px-3 py-2 text-[11px] leading-relaxed text-warn">
          <AlertTriangle size={14} aria-hidden="true" className="mt-px shrink-0" />
          <span>
            {discosError} O check de espaço fica de fora nesta verificação; os demais continuam
            valendo.
          </span>
        </p>
      )}

      {listOpen && (
        <div id="biblioteca-saude-lista" className="mt-4 space-y-4">
          {problemas.length === 0 ? (
            <p className="flex items-center gap-2 rounded-control border border-success-border bg-success-bg px-3 py-2.5 text-xs text-success">
              <CheckCircle2 size={15} aria-hidden="true" />
              Nenhum problema acionável encontrado.
            </p>
          ) : (
            (Object.keys(CHECK_META) as BibliotecaSaudeCheckId[]).map((check) => {
              const items = problemas.filter((item) => item.check === check)
              if (items.length === 0) return null
              const meta = CHECK_META[check]
              const Icon = meta.icon
              return (
                <section key={check} aria-label={meta.label}>
                  <h4 className="mb-2 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-ink-tertiary">
                    <Icon size={12} aria-hidden="true" />
                    {meta.label}
                    <span className="tnum text-ink-tertiary">({items.length})</span>
                  </h4>
                  <ul className="space-y-2">
                    {items.map((issue) => (
                      <IssueCard
                        key={issue.id}
                        issue={issue}
                        games={gamesById}
                        runningIds={runningIds}
                        onEdit={onEdit}
                        onDefineCover={onDefineCover}
                        onRemove={onRemove}
                      />
                    ))}
                  </ul>
                </section>
              )
            })
          )}
        </div>
      )}

      {informativos.length > 0 && (
        <div className="mt-4 border-t border-[var(--border-subtle)] pt-3">
          <button
            type="button"
            onClick={() => setInfoOpen((open) => !open)}
            aria-expanded={infoOpen}
            aria-controls="biblioteca-saude-info"
            className="flex w-full items-center gap-2 text-left text-[11px] font-semibold text-ink-secondary transition-colors duration-1 ease-standard hover:text-ink-primary"
          >
            <Info size={12} aria-hidden="true" className="shrink-0" />
            <span className="min-w-0 flex-1">
              {informativos.length}{' '}
              {informativos.length === 1 ? 'aviso informativo' : 'avisos informativos'} de
              capa/banner (não contam como problema)
            </span>
            <ChevronDown
              size={13}
              aria-hidden="true"
              className={`shrink-0 transition-transform duration-2 ease-standard ${infoOpen ? 'rotate-180' : ''}`}
            />
          </button>
          {infoOpen && (
            <ul id="biblioteca-saude-info" className="mt-2 space-y-2">
              {informativos.map((issue) => (
                <IssueCard
                  key={issue.id}
                  issue={issue}
                  games={gamesById}
                  runningIds={runningIds}
                  onEdit={onEdit}
                  onDefineCover={onDefineCover}
                  onRemove={onRemove}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  )
}
