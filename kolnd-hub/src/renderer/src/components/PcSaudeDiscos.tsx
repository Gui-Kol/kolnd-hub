import { useCallback, useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import {
  AlertTriangle,
  ArrowDownUp,
  Clock,
  Gauge,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  Thermometer
} from 'lucide-react'
import { entranceProps, useReducedMotion } from '../lib/motion'
import { AnaliseEspacoModal } from './AnaliseEspacoModal'
import {
  buildSerieDisco,
  calcularFaixaY,
  construirPolilinha,
  resumirSerie,
  type SaudeAmostra,
  type SaudePonto
} from '../../../shared/saudeTendencia'
import type {
  SaudeDisco,
  SaudeDiscoNivel,
  SaudeDiscoTipo,
  SaudeDiscoValor,
  SaudeDiscoVolume,
  SaudeDiscosSnapshot
} from '../types'
import { Badge, Button, Card, EmptyState, LoadingState } from './ui'
import type { BadgeTone } from './ui'

const TIPO_LABEL: Record<SaudeDiscoTipo, string> = {
  ssd: 'SSD',
  hdd: 'HDD',
  nvme: 'NVMe',
  desconhecido: 'Desconhecido'
}

const SAUDE_META: Record<SaudeDiscoNivel, { label: string; tone: BadgeTone }> = {
  ok: { label: 'Saudável', tone: 'success' },
  atencao: { label: 'Atenção', tone: 'warning' },
  critico: { label: 'Crítico', tone: 'danger' },
  desconhecido: { label: 'Desconhecido', tone: 'neutral' }
}

const ORIGEM_LABEL: Record<SaudeDiscosSnapshot['source'], string> = {
  basic: 'Leitura básica (sem administrador)',
  admin: 'Detalhes com administrador (UAC)'
}

/** Bytes em pt-BR; null vira "—" (nunca inventar tamanho). */
function formatBytes(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let number = value
  let unit = 0
  while (number >= 1024 && unit < units.length - 1) {
    number /= 1024
    unit += 1
  }
  return `${number.toLocaleString('pt-BR', {
    maximumFractionDigits: unit === 0 ? 0 : 1
  })} ${units[unit]}`
}

function formatDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('pt-BR')
}

function formatNumber(value: number): string {
  return value.toLocaleString('pt-BR')
}

/** Valor + motivo curto quando indisponível. É o coração do fallback honesto. */
function Valor({
  field,
  format
}: {
  field: SaudeDiscoValor<number>
  format: (v: number) => string
}): JSX.Element {
  if (field.valor !== null) return <span>{format(field.valor)}</span>
  return (
    <span className="inline-flex flex-wrap items-baseline gap-1">
      <span>—</span>
      {field.motivo && (
        <span className="text-[10px] font-normal text-ink-tertiary">({field.motivo})</span>
      )}
    </span>
  )
}

function Stat({
  label,
  icon: Icon,
  children
}: {
  label: string
  icon: typeof HardDrive
  children: JSX.Element
}): JSX.Element {
  return (
    <div className="rounded-control border border-[var(--border-subtle)] bg-surface-2/60 px-3 py-2.5">
      <p className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
        <Icon size={11} aria-hidden="true" />
        {label}
      </p>
      <div className="mt-1 text-sm font-semibold text-ink-primary">{children}</div>
    </div>
  )
}

function freeTone(percent: number | null): BadgeTone {
  if (percent === null) return 'neutral'
  if (percent >= 20) return 'success'
  if (percent >= 10) return 'warning'
  return 'danger'
}

function VolumeLinha({ volume }: { volume: SaudeDiscoVolume }): JSX.Element {
  const percent = volume.livrePercent.valor
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-[var(--border-subtle)] bg-surface-2/50 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs font-semibold text-ink-primary">
          {volume.letra ?? 'Sem letra'}
        </span>
        {volume.rotulo && <span className="text-[11px] text-ink-secondary">{volume.rotulo}</span>}
        {volume.sistemaArquivos && <Badge tone="neutral">{volume.sistemaArquivos}</Badge>}
        {volume.tipoUnidade && (
          <span className="text-[10px] text-ink-tertiary">{volume.tipoUnidade}</span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-secondary">
        <span>
          {percent === null
            ? `Espaço livre indisponível${volume.livrePercent.motivo ? ` (${volume.livrePercent.motivo})` : ''}`
            : `${formatBytes(volume.livreBytes.valor)} livres de ${formatBytes(volume.tamanhoBytes.valor)}`}
        </span>
        <Badge tone={freeTone(percent)}>{percent === null ? '—' : `${percent}% livre`}</Badge>
      </div>
    </div>
  )
}

function MiniSerie({
  label,
  pontos,
  faixa,
  unidade,
  className
}: {
  label: string
  pontos: SaudePonto[]
  faixa: { min: number; max: number }
  unidade: string
  className: string
}): JSX.Element {
  const resumo = resumirSerie(pontos)
  const primeiro = pontos[0]?.valor
  const ultimo = pontos[pontos.length - 1]?.valor
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-1 text-[10px] text-ink-tertiary">
        <span className="font-semibold uppercase tracking-wider">{label}</span>
        {resumo && primeiro !== undefined && ultimo !== undefined && (
          <span>
            {formatNumber(primeiro)}
            {unidade} → {formatNumber(ultimo)}
            {unidade} em {resumo.total} {resumo.total === 1 ? 'leitura' : 'leituras'}
          </span>
        )}
      </div>
      <svg
        viewBox="0 0 240 48"
        role="img"
        aria-label={`${label}: ${resumo ? `${formatNumber(primeiro ?? 0)}${unidade} a ${formatNumber(ultimo ?? 0)}${unidade} em ${resumo.total} leituras` : 'sem leituras'}`}
        className="h-12 w-full text-ink-tertiary"
      >
        <title>{`Histórico de ${label.toLowerCase()}`}</title>
        <line
          x1={0}
          y1={47}
          x2={240}
          y2={47}
          stroke="currentColor"
          strokeWidth={1}
          opacity={0.35}
        />
        <polyline
          points={construirPolilinha(pontos, 240, 44, faixa)}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinejoin="round"
          strokeLinecap="round"
          className={className}
        />
      </svg>
    </div>
  )
}

function DiscoCard({
  disco,
  historico
}: {
  disco: SaudeDisco
  historico: SaudeAmostra[]
}): JSX.Element {
  const saude = SAUDE_META[disco.saude]
  const serie = buildSerieDisco(historico, disco.id)
  const temHistorico = serie.desgaste.length >= 2 || serie.temperatura.length >= 2
  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control border border-accent-border bg-accent-muted text-accent">
            <HardDrive size={20} aria-hidden="true" />
          </div>
          <div className="min-w-0 space-y-1">
            <h3 className="truncate text-sm font-semibold text-ink-primary">{disco.nome}</h3>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="neutral">{TIPO_LABEL[disco.tipo]}</Badge>
              {disco.tipo === 'desconhecido' && disco.tipoMotivo && (
                <span className="text-[10px] text-ink-tertiary">— {disco.tipoMotivo}</span>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1 text-right">
          <Badge tone={saude.tone}>{saude.label}</Badge>
          <span className="text-[10px] text-ink-tertiary">
            {disco.saudeDetalhe ?? disco.saudeMotivo ?? '—'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <Stat label="Tamanho" icon={HardDrive}>
          <Valor field={disco.tamanhoBytes} format={formatBytes} />
        </Stat>
        <Stat label="Desgaste" icon={Gauge}>
          <Valor field={disco.desgaste} format={(v) => `${v}%`} />
        </Stat>
        <Stat label="Horas ligado" icon={Clock}>
          <Valor field={disco.horasLigado} format={(v) => `${formatNumber(v)} h`} />
        </Stat>
        <Stat label="Temperatura" icon={Thermometer}>
          <Valor field={disco.temperaturaC} format={(v) => `${formatNumber(v)} °C`} />
        </Stat>
        <Stat label="Erros de leitura" icon={ArrowDownUp}>
          <Valor field={disco.errosLeitura} format={formatNumber} />
        </Stat>
        <Stat label="Erros de escrita" icon={ArrowDownUp}>
          <Valor field={disco.errosEscrita} format={formatNumber} />
        </Stat>
      </div>

      {temHistorico && (
        <div className="space-y-3 rounded-control border border-[var(--border-subtle)] bg-surface-2/40 p-3">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
            Histórico local (leituras autorizadas)
          </p>
          {serie.desgaste.length >= 2 && (
            <MiniSerie
              label="Desgaste"
              pontos={serie.desgaste}
              faixa={{ min: 0, max: 100 }}
              unidade="%"
              className="text-accent"
            />
          )}
          {serie.temperatura.length >= 2 && (
            <MiniSerie
              label="Temperatura"
              pontos={serie.temperatura}
              faixa={calcularFaixaY(serie.temperatura, { folga: 2 })}
              unidade=" °C"
              className="text-warn"
            />
          )}
        </div>
      )}

      <div className="space-y-2">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-tertiary">
          Volumes
        </p>
        {disco.volumes.length > 0 ? (
          <div className="space-y-2">
            {disco.volumes.map((volume, index) => (
              <VolumeLinha key={`${volume.letra ?? 'sem-letra'}-${index}`} volume={volume} />
            ))}
          </div>
        ) : (
          <p className="text-[11px] text-ink-tertiary">
            Nenhum volume com letra associado a este disco.
          </p>
        )}
      </div>
    </Card>
  )
}

export function PcSaudeDiscos(): JSX.Element {
  const reduced = useReducedMotion()
  const mountedRef = useRef(true)
  const [snapshot, setSnapshot] = useState<SaudeDiscosSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [elevating, setElevating] = useState(false)
  const [analiseAberta, setAnaliseAberta] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [historico, setHistorico] = useState<SaudeAmostra[]>([])

  const load = useCallback(async (): Promise<void> => {
    try {
      const next = await window.api.saudeDiscosGet()
      if (mountedRef.current) {
        setSnapshot(next)
        setError(null)
      }
    } catch {
      if (mountedRef.current) setError('Não foi possível ler a saúde dos discos agora.')
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [])

  const loadHistorico = useCallback(async (): Promise<void> => {
    try {
      const hist = await window.api.saudeTendenciaGetHistory()
      if (mountedRef.current) setHistorico(hist)
    } catch {
      // Histórico é complementar: falha não esconde a saúde atual dos discos.
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const initial = window.setTimeout(() => {
      void load()
      void loadHistorico()
    }, 0)
    return () => {
      mountedRef.current = false
      window.clearTimeout(initial)
    }
  }, [load, loadHistorico])

  const handleRefresh = async (): Promise<void> => {
    if (refreshing || elevating) return
    setRefreshing(true)
    setError(null)
    try {
      const next = await window.api.saudeDiscosRefresh()
      if (mountedRef.current) setSnapshot(next)
    } catch {
      if (mountedRef.current) setError('Não foi possível atualizar a saúde dos discos agora.')
    } finally {
      if (mountedRef.current) setRefreshing(false)
    }
  }

  const handleElevated = async (): Promise<void> => {
    if (elevating || refreshing) return
    setElevating(true)
    setError(null)
    try {
      const next = await window.api.saudeDiscosGet({ elevated: true })
      if (mountedRef.current) setSnapshot(next)
      // A leitura elevada (autorizada) grava uma amostra de disco no main;
      // recarrega o histórico para os mini-gráficos refletirem o novo ponto.
      void loadHistorico()
    } catch {
      if (mountedRef.current) {
        setError('Não foi possível concluir a leitura com administrador.')
      }
    } finally {
      if (mountedRef.current) setElevating(false)
    }
  }

  // Fora do Windows o painel não tenta nada: aviso honesto e nenhum botão ativo.
  if (snapshot && !snapshot.supported) {
    return (
      <Card data-testid="pc-saude-discos" className="flex items-start gap-3 p-6">
        <AlertTriangle size={20} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-ink-primary">Exclusivo do Windows</h3>
          <p className="text-[12px] leading-relaxed text-ink-secondary">
            A Saúde dos discos usa o Storage Management do Windows (Get-PhysicalDisk, Get-Disk e
            Get-Volume), que não existe neste sistema. Nada foi alterado.
          </p>
        </div>
      </Card>
    )
  }

  if (loading && !snapshot) {
    return (
      <Card data-testid="pc-saude-discos">
        <LoadingState
          label="Lendo a saúde dos discos…"
          hint="A leitura básica não pede administrador."
        />
      </Card>
    )
  }

  const disks = snapshot?.disks ?? []
  const suportado = snapshot?.supported !== false
  const semDisco = snapshot?.volumesSemDisco ?? []

  // Volumes analisáveis: os anexados a discos + os sem disco, só com letra e
  // deduplicados. A lista alimenta os chips do modal de análise de espaço.
  const volumesAnalisaveis: SaudeDiscoVolume[] = []
  const letrasVistas = new Set<string>()
  for (const volume of [...disks.flatMap((disco) => disco.volumes), ...semDisco]) {
    if (!volume.letra || letrasVistas.has(volume.letra)) continue
    letrasVistas.add(volume.letra)
    volumesAnalisaveis.push(volume)
  }

  return (
    <div data-testid="pc-saude-discos" className="space-y-4">
      <motion.div {...entranceProps(reduced, { y: 10 })}>
        <Card className="space-y-5 p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-accent-border bg-accent-muted">
                <HardDrive size={22} className="text-accent" aria-hidden="true" />
              </div>
              <div className="space-y-0.5">
                <h3 className="text-lg font-semibold tracking-tight text-ink-primary">
                  Saúde dos discos
                </h3>
                <p className="text-[12px] text-ink-secondary">
                  Tipo, saúde, desgaste, horas ligado, temperatura, erros e espaço livre.
                </p>
              </div>
            </div>
            {snapshot && (
              <Badge tone={snapshot.source === 'admin' ? 'accent' : 'neutral'}>
                {snapshot.source === 'admin' ? 'Administrador' : 'Leitura básica'}
              </Badge>
            )}
          </div>

          <div className="space-y-1.5">
            <p className="text-[11px] leading-relaxed text-ink-tertiary">
              Última leitura: {snapshot?.at ? formatDateTime(snapshot.at) : '—'} · Origem:{' '}
              {snapshot ? ORIGEM_LABEL[snapshot.source] : '—'}
            </p>
            <p className="text-[11px] leading-relaxed text-ink-tertiary">
              Os contadores SMART (desgaste, horas, temperatura e erros) só aparecem na leitura com
              administrador. Sem ela, o campo mostra “—” e o motivo.
            </p>
            <p className="text-[11px] leading-relaxed text-ink-tertiary">
              O histórico de desgaste/temperatura por disco só é gravado com leituras autorizadas
              com administrador. O amostrador nunca abre UAC sozinho.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="md"
              onClick={() => void handleRefresh()}
              disabled={!suportado || refreshing || elevating}
            >
              {refreshing ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw size={14} aria-hidden="true" />
              )}
              {refreshing ? 'Atualizando…' : 'Atualizar'}
            </Button>
            <Button
              variant="secondary"
              size="md"
              onClick={() => setAnaliseAberta(true)}
              disabled={!suportado}
            >
              <Search size={14} aria-hidden="true" />
              Analisar espaço
            </Button>
            <Button
              variant="secondary"
              size="md"
              onClick={() => void handleElevated()}
              disabled={!suportado || elevating || refreshing}
            >
              {elevating ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <ShieldAlert size={14} aria-hidden="true" />
              )}
              {elevating ? 'Aguardando UAC…' : 'Detalhes com administrador'}
            </Button>
            <span className="text-[10px] leading-relaxed text-ink-tertiary">
              O botão elevado abre UM pedido de administrador (UAC) e só lê os contadores; nada é
              alterado.
            </span>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-control border border-danger-border bg-danger-bg px-3 py-2"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
              <p className="text-[11px] leading-relaxed text-ink-secondary">{error}</p>
            </div>
          )}

          {snapshot?.error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-control border border-warn-border bg-warn-bg px-3 py-2"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
              <p className="text-[11px] leading-relaxed text-ink-secondary">{snapshot.error}</p>
            </div>
          )}
        </Card>
      </motion.div>

      {disks.length === 0 ? (
        <EmptyState
          icon={HardDrive}
          tone="muted"
          title="Nenhum disco encontrado"
          hint="O Windows não retornou discos físicos agora. Use Atualizar para tentar de novo."
        />
      ) : (
        <div className="space-y-3">
          {disks.map((disco) => (
            <motion.div key={disco.id} {...entranceProps(reduced, { y: 10 })}>
              <DiscoCard disco={disco} historico={historico} />
            </motion.div>
          ))}
        </div>
      )}

      {semDisco.length > 0 && (
        <motion.div {...entranceProps(reduced, { y: 10 })}>
          <Card className="space-y-3 p-5">
            <div className="flex items-center gap-2">
              <HardDrive size={16} className="shrink-0 text-ink-tertiary" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-ink-primary">
                Volumes sem disco associado
              </h3>
            </div>
            <p className="text-[11px] leading-relaxed text-ink-secondary">
              Estes volumes não têm letra associada a um disco físico na leitura atual. Nada foi
              escondido: os dados aparecem aqui como vieram do Windows.
            </p>
            <div className="space-y-2">
              {semDisco.map((volume, index) => (
                <VolumeLinha key={`${volume.letra ?? 'sem-letra'}-${index}`} volume={volume} />
              ))}
            </div>
          </Card>
        </motion.div>
      )}

      {analiseAberta && (
        <AnaliseEspacoModal volumes={volumesAnalisaveis} onClose={() => setAnaliseAberta(false)} />
      )}
    </div>
  )
}
