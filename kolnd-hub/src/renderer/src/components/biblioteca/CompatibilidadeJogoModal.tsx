import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Gauge, Info, Search } from 'lucide-react'
import {
  evaluateCompatibility,
  matchGames,
  normalizeGameName,
  type CompatibilityBenchmark,
  type CompatibilityBottleneck,
  type CompatibilityComponent,
  type CompatibilityConfidence,
  type CompatibilityLevel,
  type CompatibilityResult,
  type CompatibilidadeHardware
} from '../../../../shared/compatibilidade'
import { AVISO_REQUISITOS, DB_VERSION, JOGOS_REQUISITOS } from '../../data/jogosRequisitos'
import type { SystemCpuCores } from '../../types'
import { Badge, Button, Input, Modal, Spinner, type BadgeTone } from '../ui'

export interface CompatibilidadeJogoModalProps {
  onClose: () => void
}

/** Tempo máximo para ler hardware/histórico — depois disso a análise segue sem o dado. */
const HARDWARE_TIMEOUT_MS = 15_000

interface HardwareInfo {
  cpuModel: string | null
  cpuCores: SystemCpuCores
  gpuModel: string | null
  vramGb: number | null
  ramGb: number | null
  storageGb: number | null
}

interface BenchmarkSummary {
  at: string | null
  single: number
  multi: number
  cores: number
  gpuScore: number | null
}

const LEVEL_META: Readonly<
  Record<CompatibilityLevel, { label: string; tone: BadgeTone; description: string }>
> = {
  'nao-roda': {
    label: 'Não roda',
    tone: 'danger',
    description: 'O PC fica abaixo dos requisitos mínimos informados para este jogo.'
  },
  minimo: {
    label: 'Mínimo',
    tone: 'warning',
    description: 'O PC atende o mínimo, mas não chega ao preset recomendado.'
  },
  recomendado: {
    label: 'Recomendado',
    tone: 'success',
    description: 'O PC atende os requisitos recomendados para este jogo.'
  },
  ultra: {
    label: 'Ultra',
    tone: 'accent',
    description: 'Há folga de CPU/GPU para jogar acima do preset recomendado.'
  }
}

const BOTTLENECK_LABELS: Readonly<Record<Exclude<CompatibilityBottleneck, null>, string>> = {
  cpu: 'CPU',
  gpu: 'GPU',
  vram: 'VRAM',
  ram: 'RAM',
  storage: 'Armazenamento'
}

const CONFIDENCE_META: Readonly<
  Record<CompatibilityConfidence, { label: string; tone: BadgeTone }>
> = {
  alta: { label: 'Confiança alta', tone: 'success' },
  media: { label: 'Confiança média', tone: 'neutral' },
  baixa: { label: 'Confiança baixa', tone: 'warning' }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Tempo esgotado')), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

function componentStatus(component: CompatibilityComponent): { label: string; tone: BadgeTone } {
  if (component.meetsMin === false) return { label: 'Abaixo do mínimo', tone: 'danger' }
  if (component.meetsRecommended === false) {
    return { label: 'Abaixo do recomendado', tone: 'warning' }
  }
  if (component.unknown) return { label: 'Desconhecido', tone: 'neutral' }
  return { label: 'Atende', tone: 'success' }
}

function bottleneckTitle(result: CompatibilityResult): string {
  // Dado de hardware faltando: melhor não eleger um componente do que inventar um gargalo.
  if (result.indeterminate) return 'Não foi possível identificar o gargalo'
  if (!result.bottleneck) return 'Nenhum gargalo identificado'
  return `Gargalo provável: ${BOTTLENECK_LABELS[result.bottleneck]}`
}

function bottleneckDescription(result: CompatibilityResult): string {
  if (result.indeterminate) {
    return 'Faltam dados de hardware para confirmar qual componente limita o desempenho.'
  }
  if (!result.bottleneck) return 'Todos os componentes têm folga para o preset recomendado.'
  if (result.level === 'nao-roda') return 'Este componente está abaixo do mínimo exigido pelo jogo.'
  if (result.level === 'minimo') return 'Este componente impede alcançar o preset recomendado.'
  return 'Este é o componente com menor folga em relação ao preset recomendado.'
}

function formatScore(value: number): string {
  return Math.round(value).toLocaleString('pt-BR')
}

function benchmarkDate(at: string | null): string {
  if (!at) return 'data não registrada'
  const parsed = new Date(at)
  return Number.isNaN(parsed.getTime()) ? 'data não registrada' : parsed.toLocaleDateString('pt-BR')
}

function benchmarkUsage(result: CompatibilityResult): string | null {
  const used = result.benchmark
  if (!used) return null
  const parts: string[] = []
  if (used.cpu) parts.push('CPU')
  if (used.gpu) parts.push('GPU')
  if (used.cores) parts.push('núcleos')
  return `Benchmark de ${benchmarkDate(used.at)} usado para ${parts.join(' e ')}.`
}

/**
 * Modal "I CAN RUN?" (feature 12).
 *
 * A consulta é 100% local: o nome digitado só é comparado com
 * `JOGOS_REQUISITOS` em memória e nada é enviado ou persistido. O hardware vem
 * do `hwmonSnapshot`/`ramInfo`/`systemCpuCores` (com timeout); o histórico do
 * benchmark é opcional e, quando existe, infere o tier de modelos desconhecidos
 * e desempata discordâncias. Quando um dado falta, a linha fica "Desconhecido"
 * e o nível é conservador — nunca inventamos GPU/VRAM.
 */
export function CompatibilidadeJogoModal({ onClose }: CompatibilidadeJogoModalProps): JSX.Element {
  const [query, setQuery] = useState('')
  const [hardware, setHardware] = useState<HardwareInfo | null>(null)
  const [hardwareError, setHardwareError] = useState<string | null>(null)
  const [benchmark, setBenchmark] = useState<BenchmarkSummary | null>(null)

  // Hardware, RAM, núcleos e espaço livre em paralelo: uma falha não impede
  // usar os demais dados. Núcleos vêm do main mesmo sem benchmark.
  useEffect(() => {
    let cancelled = false
    const loadHardware = async (): Promise<void> => {
      const [hwResult, ramResult, coresResult, disksResult] = await Promise.allSettled([
        withTimeout(window.api.hwmonSnapshot(), HARDWARE_TIMEOUT_MS),
        withTimeout(window.api.ramInfo(), HARDWARE_TIMEOUT_MS),
        withTimeout(window.api.systemCpuCores(), HARDWARE_TIMEOUT_MS),
        withTimeout(window.api.saudeDiscosGet(), HARDWARE_TIMEOUT_MS)
      ])
      if (cancelled) return

      const snapshot = hwResult.status === 'fulfilled' ? hwResult.value : null
      const ramSnapshot = ramResult.status === 'fulfilled' ? ramResult.value : null
      const cpuCores = coresResult.status === 'fulfilled' ? coresResult.value : null
      const vramMb = snapshot?.gpu.vramTotalMb ?? null
      const totalBytes = ramSnapshot && ramSnapshot.totalBytes > 0 ? ramSnapshot.totalBytes : null

      // Storage é opcional: usa o maior espaço livre entre volumes com letra e
      // deixa "não verificado" quando a leitura falha.
      const disksSnapshot = disksResult.status === 'fulfilled' ? disksResult.value : null
      const volumes = disksSnapshot
        ? [
            ...disksSnapshot.disks.flatMap((disk) => disk.volumes),
            ...(disksSnapshot.volumesSemDisco ?? [])
          ]
        : []
      const freeBytes = volumes
        .filter((volume) => volume.letra !== null)
        .map((volume) => volume.livreBytes.valor)
        .filter(
          (value): value is number =>
            typeof value === 'number' && Number.isFinite(value) && value > 0
        )

      setHardware({
        cpuModel: snapshot?.cpu.model ?? snapshot?.specs.cpu ?? null,
        cpuCores: typeof cpuCores === 'number' && cpuCores > 0 ? cpuCores : null,
        gpuModel: snapshot?.gpu.model ?? snapshot?.specs.gpu ?? null,
        vramGb: typeof vramMb === 'number' && vramMb > 0 ? vramMb / 1024 : null,
        ramGb: totalBytes !== null ? totalBytes / 1024 ** 3 : (snapshot?.ram.installedGb ?? null),
        storageGb: freeBytes.length > 0 ? Math.max(...freeBytes) / 1024 ** 3 : null
      })
      if (!snapshot && !ramSnapshot) {
        setHardwareError('Não foi possível ler o hardware deste PC.')
      }
    }
    void loadHardware()
    return (): void => {
      cancelled = true
    }
  }, [])

  // Histórico é opcional: não bloqueia a análise e não impede o modal de abrir.
  useEffect(() => {
    let cancelled = false
    const loadBenchmark = async (): Promise<void> => {
      try {
        const history = await withTimeout(window.api.benchmarkHistory(), HARDWARE_TIMEOUT_MS)
        if (cancelled) return
        const last = history[0]
        if (!last) return
        setBenchmark({
          at: typeof last.at === 'string' ? last.at : null,
          single: last.single,
          multi: last.multi,
          cores: last.cores,
          gpuScore: last.gpu?.supported ? last.gpu.score : null
        })
      } catch {
        // Sem histórico, a análise continua só com os dados do monitor.
      }
    }
    void loadBenchmark()
    return (): void => {
      cancelled = true
    }
  }, [])

  const effectiveHardware = useMemo<CompatibilidadeHardware | null>(() => {
    if (!hardware) return null
    return {
      cpuModel: hardware.cpuModel,
      // Núcleos reais do main; o avaliador usa o benchmark só como fallback.
      cpuCores: hardware.cpuCores,
      gpuModel: hardware.gpuModel,
      vramGb: hardware.vramGb,
      ramGb: hardware.ramGb,
      storageGb: hardware.storageGb
    }
  }, [hardware])

  const benchmarkInput = useMemo<CompatibilityBenchmark | null>(() => {
    if (!benchmark) return null
    return {
      at: benchmark.at,
      single: benchmark.single,
      multi: benchmark.multi,
      cores: benchmark.cores,
      gpuScore: benchmark.gpuScore
    }
  }, [benchmark])

  const matches = useMemo(() => matchGames(query, JOGOS_REQUISITOS), [query])
  const normalizedQuery = normalizeGameName(query)
  // Nome exato vence a ambiguidade; sem exato, só seleciona quando há um único candidato.
  const selectedGame =
    matches.find((item) => normalizeGameName(item.nome) === normalizedQuery) ??
    (matches.length === 1 ? matches[0] : null)
  const hasQuery = query.trim().length > 0

  const result = useMemo(() => {
    if (!selectedGame || !effectiveHardware) return null
    return evaluateCompatibility({
      game: selectedGame,
      hardware: effectiveHardware,
      benchmark: benchmarkInput
    })
  }, [selectedGame, effectiveHardware, benchmarkInput])

  const levelInfo = result ? LEVEL_META[result.level] : null
  const confidenceInfo = result ? CONFIDENCE_META[result.confidence] : null
  const levelTone = result?.indeterminate ? 'warning' : (levelInfo?.tone ?? 'neutral')
  const levelLabel = result
    ? result.indeterminate
      ? result.level === 'nao-roda'
        ? 'Não confirmado'
        : `${levelInfo?.label ?? result.level} (parcial)`
      : (levelInfo?.label ?? result.level)
    : ''
  const levelDescription = result
    ? result.indeterminate
      ? 'Faltam dados de hardware para confirmar o resultado. As linhas marcadas como “Desconhecido” não contam como aprovadas — nada foi inventado.'
      : (levelInfo?.description ?? '')
    : ''
  const usedBenchmark = result ? benchmarkUsage(result) : null

  return (
    <Modal
      ariaLabel="I CAN RUN?"
      onClose={onClose}
      className="max-w-3xl"
      footer={
        <>
          <span className="mr-auto text-[10px] text-ink-tertiary">
            Base local v{DB_VERSION} · {JOGOS_REQUISITOS.jogos.length} jogos · sem consulta à
            internet
          </span>
          <Button variant="primary" onClick={onClose}>
            Fechar
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {/* ── Cabeçalho ─────────────────────────────── */}
        {/* “I CAN RUN?” é o nome do recurso na UI; o arquivo/rota seguem iguais. */}
        <div className="flex items-start gap-3 border-b border-[var(--border-subtle)] pb-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-accent-border bg-accent-muted">
            <Gauge size={18} aria-hidden="true" className="text-accent" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-bold text-ink-primary">I CAN RUN?</h3>
            <p className="mt-0.5 text-[11px] leading-snug text-ink-secondary">
              Digite o nome de um jogo e veja se este PC roda, em qual preset e qual componente
              limita.
            </p>
          </div>
        </div>

        {/* ── Busca local ───────────────────────────── */}
        <div>
          <label
            htmlFor="compatibilidade-jogo"
            className="mb-2 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-ink-tertiary"
          >
            Nome do jogo
          </label>
          <Input
            id="compatibilidade-jogo"
            type="text"
            list="compatibilidade-jogos"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Ex.: Cyberpunk 2077, GTA 5, RDR2…"
            icon={Search}
            autoComplete="off"
            data-autofocus
          />
          <datalist id="compatibilidade-jogos">
            {JOGOS_REQUISITOS.jogos.map((item) => (
              <option key={item.id} value={item.nome} />
            ))}
          </datalist>
          <p className="mt-1.5 text-[10px] leading-snug text-ink-tertiary">
            A busca é feita só na base local do Hub — o nome do jogo não é enviado para nenhum
            serviço.
          </p>
        </div>

        {/* ── Hardware ──────────────────────────────── */}
        {!hardware && !hardwareError && (
          <div className="flex items-center gap-2 text-[11px] text-ink-tertiary">
            <Spinner size={14} label="Lendo o hardware deste PC" />
            Lendo o hardware deste PC…
          </div>
        )}
        {hardwareError && (
          <p className="flex items-start gap-2 rounded-control border border-warn-border bg-warn-bg px-3 py-2 text-[11px] text-warn">
            <AlertTriangle size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>{hardwareError} A análise fica marcada como desconhecida.</span>
          </p>
        )}

        {/* ── Mais de um candidato ──────────────────── */}
        {hasQuery && !selectedGame && matches.length > 1 && (
          <div className="rounded-control border border-[var(--border-subtle)] bg-surface-2 p-3">
            <p className="mb-2 text-xs text-ink-secondary">
              Encontramos mais de um jogo. Escolha qual você quer analisar:
            </p>
            <div className="flex flex-wrap gap-2">
              {matches.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setQuery(item.nome)}
                  className="rounded-pill border border-[var(--border-subtle)] bg-surface-1 px-3 py-1.5 text-xs font-medium text-ink-primary transition-colors duration-1 ease-standard hover:border-[var(--accent-border)] hover:text-accent"
                >
                  {item.nome}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ── Sem dados ─────────────────────────────── */}
        {hasQuery && matches.length === 0 && (
          <div className="flex items-start gap-2 rounded-control border border-warn-border bg-warn-bg px-3 py-2.5">
            <AlertTriangle size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-warn" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-ink-primary">Sem dados para este jogo</p>
              <p className="mt-0.5 text-[11px] leading-snug text-ink-secondary">
                Tente o nome oficial ou um alias conhecido (ex.: “RDR2”, “GTA 5”, “LoL”). A base
                local cobre {JOGOS_REQUISITOS.jogos.length} jogos populares e não consulta a
                internet.
              </p>
            </div>
          </div>
        )}

        {/* ── Resultado ─────────────────────────────── */}
        {selectedGame && result && (
          <div className="space-y-4 rounded-card border border-[var(--border-subtle)] bg-surface-1 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-ink-tertiary">
                  Resultado para
                </p>
                <h4 className="truncate text-base font-bold text-ink-primary">
                  {selectedGame.nome}
                </h4>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={levelTone}>{levelLabel}</Badge>
                {confidenceInfo && <Badge tone={confidenceInfo.tone}>{confidenceInfo.label}</Badge>}
                <span className="rounded-pill border border-[var(--border-subtle)] bg-surface-2 px-3 py-1 text-[11px] text-ink-secondary">
                  Preset:{' '}
                  <strong className="text-ink-primary">
                    {result.indeterminate ? 'não confirmado' : result.preset}
                  </strong>
                </span>
              </div>
            </div>

            <p className="text-xs leading-relaxed text-ink-secondary">{levelDescription}</p>

            {/* ── Tabela requisitos × hardware ──────── */}
            <div className="overflow-x-auto rounded-control border border-[var(--border-subtle)]">
              <table className="w-full min-w-[560px] text-left text-xs">
                <thead className="bg-surface-2 text-[10px] uppercase tracking-wider text-ink-tertiary">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-bold">
                      Componente
                    </th>
                    <th scope="col" className="px-3 py-2 font-bold">
                      Mínimo
                    </th>
                    <th scope="col" className="px-3 py-2 font-bold">
                      Recomendado
                    </th>
                    <th scope="col" className="px-3 py-2 font-bold">
                      Seu PC
                    </th>
                    <th scope="col" className="px-3 py-2 font-bold">
                      Situação
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {result.components.map((component) => {
                    const status = componentStatus(component)
                    return (
                      <tr
                        key={component.id}
                        className="border-t border-[var(--border-subtle)] align-top"
                      >
                        <th
                          scope="row"
                          className="whitespace-nowrap px-3 py-2 font-semibold text-ink-primary"
                        >
                          {component.label}
                        </th>
                        <td className="px-3 py-2 text-ink-secondary">{component.min}</td>
                        <td className="px-3 py-2 text-ink-secondary">{component.recommended}</td>
                        <td className="px-3 py-2 text-ink-secondary">{component.actual}</td>
                        <td className="px-3 py-2">
                          <Badge tone={status.tone}>{status.label}</Badge>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* ── Gargalo ───────────────────────────── */}
            <div className="flex items-start gap-2 rounded-control border border-[var(--border-subtle)] bg-surface-2 px-3 py-2">
              <Gauge size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-accent" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-ink-primary">{bottleneckTitle(result)}</p>
                <p className="mt-0.5 text-[11px] leading-snug text-ink-secondary">
                  {bottleneckDescription(result)}
                </p>
                {usedBenchmark && (
                  <p className="mt-1 text-[11px] leading-snug text-ink-tertiary">{usedBenchmark}</p>
                )}
              </div>
            </div>

            {benchmark && (
              <p className="text-[11px] text-ink-tertiary">
                Último benchmark (indicativo): single {formatScore(benchmark.single)} · multi{' '}
                {formatScore(benchmark.multi)}
                {benchmark.gpuScore !== null
                  ? ` · GPU ${formatScore(benchmark.gpuScore)}`
                  : ' · GPU não medida'}
                {benchmark.at ? ` · ${benchmarkDate(benchmark.at)}` : ''}
              </p>
            )}

            <div className="flex items-start gap-2 rounded-control bg-surface-2 px-3 py-2 text-[11px] text-ink-tertiary">
              <Info size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>{AVISO_REQUISITOS}</span>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
