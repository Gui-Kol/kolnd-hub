import { useCallback, useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import {
  Activity,
  ArrowRight,
  ArrowUpCircle,
  HardDrive,
  Loader2,
  MemoryStick,
  RefreshCw,
  ShieldCheck,
  Thermometer
} from 'lucide-react'
import { entranceProps, useReducedMotion } from '../lib/motion'
import {
  computeSaudeOverview,
  type SaudeOverviewItem,
  type SaudeOverviewItemId,
  type SaudeOverviewStatus
} from '../lib/saudeVisaoGeral'
import type {
  HwSnapshot,
  RamSnapshot,
  SaudeDiscosSnapshot,
  SaudeWindowsProgress,
  WingetListResult
} from '../types'
import { Badge, Button, Card } from './ui'
import type { BadgeTone } from './ui'
import { PcSaudeTendencia } from './PcSaudeTendencia'

/** Tempo máximo por fonte: as atualizações (winget) podem demorar, mas não travam o resto. */
const FONTE_TIMEOUT_MS = 20_000

const STATUS_META: Record<
  SaudeOverviewStatus,
  { label: string; tone: BadgeTone; descricao: string }
> = {
  bom: {
    label: 'Bom',
    tone: 'success',
    descricao: 'Nenhum ponto de atenção encontrado nas leituras atuais.'
  },
  atencao: {
    label: 'Atenção',
    tone: 'warning',
    descricao: 'Há itens que merecem sua atenção antes de virarem problema.'
  },
  critico: {
    label: 'Crítico',
    tone: 'danger',
    descricao: 'Há um problema que pede ação. Abra o item para ver os detalhes.'
  },
  desconhecido: {
    label: 'Desconhecido',
    tone: 'neutral',
    descricao: 'Ainda não há leituras suficientes para avaliar a saúde do PC.'
  }
}

const STATUS_BANNER: Record<SaudeOverviewStatus, string> = {
  bom: 'border-success-border bg-success-bg',
  atencao: 'border-warn-border bg-warn-bg',
  critico: 'border-danger-border bg-danger-bg',
  desconhecido: 'border-[var(--border-subtle)] bg-surface-2/60'
}

const ITEM_ICON: Record<SaudeOverviewItemId, typeof HardDrive> = {
  discos: HardDrive,
  integridade: ShieldCheck,
  ram: MemoryStick,
  temperaturas: Thermometer,
  atualizacoes: ArrowUpCircle
}

const ITEM_FONTE: Record<SaudeOverviewItemId, FonteId> = {
  discos: 'discos',
  integridade: 'windows',
  ram: 'ram',
  temperaturas: 'hwmon',
  atualizacoes: 'updates'
}

/** Cada fonte tem seu próprio estado: uma falha não esconde o que as outras leram. */
interface FonteMap {
  discos: SaudeDiscosSnapshot
  windows: SaudeWindowsProgress
  ram: RamSnapshot
  hwmon: HwSnapshot
  updates: WingetListResult
}

type FonteId = keyof FonteMap

type FonteState<K extends FonteId> = {
  data: FonteMap[K] | null
  loading: boolean
  error: boolean
}

type Fontes = { [K in FonteId]: FonteState<K> }

const FONTES_INICIAIS: Fontes = {
  discos: { data: null, loading: true, error: false },
  windows: { data: null, loading: true, error: false },
  ram: { data: null, loading: true, error: false },
  hwmon: { data: null, loading: true, error: false },
  updates: { data: null, loading: true, error: false }
}

/** Corrida curta para uma fonte lenta não segurar as demais indefinidamente. */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('timeout')), timeoutMs)
    promise.then(
      (value) => {
        window.clearTimeout(timer)
        resolve(value)
      },
      (reason: unknown) => {
        window.clearTimeout(timer)
        reject(reason)
      }
    )
  })
}

export interface PcSaudeVisaoGeralProps {
  onNavigateSection: (id: 'discos' | 'integridade' | 'memoria' | 'atualizacoes') => void
  onNavigateTab: (tab: 'monitor') => void
}

export function PcSaudeVisaoGeral({
  onNavigateSection,
  onNavigateTab
}: PcSaudeVisaoGeralProps): JSX.Element {
  const reduced = useReducedMotion()
  const mountedRef = useRef(true)
  const [fontes, setFontes] = useState<Fontes>(FONTES_INICIAIS)
  // Incrementa a cada atualização para a seção Tendência recarregar o histórico.
  const [refreshKey, setRefreshKey] = useState(0)

  const updateFonte = useCallback(
    <K extends FonteId>(id: K, patch: Partial<FonteState<K>>): void => {
      setFontes((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }))
    },
    []
  )

  // Registra o resultado de UMA fonte assim que ela responde; as demais seguem
  // carregando. O erro vira estado do card, nunca um valor inventado.
  const carregarFonte = useCallback(
    <K extends FonteId>(id: K, fetcher: () => Promise<FonteMap[K]>): Promise<void> =>
      withTimeout(fetcher(), FONTE_TIMEOUT_MS).then(
        (data) => {
          if (!mountedRef.current) return
          updateFonte(id, { data, loading: false, error: false })
        },
        () => {
          if (!mountedRef.current) return
          updateFonte(id, { data: null, loading: false, error: true })
        }
      ),
    [updateFonte]
  )

  const loadAll = useCallback((): void => {
    setRefreshKey((prev) => prev + 1)
    setFontes((prev) => ({
      discos: { ...prev.discos, loading: true, error: false },
      windows: { ...prev.windows, loading: true, error: false },
      ram: { ...prev.ram, loading: true, error: false },
      hwmon: { ...prev.hwmon, loading: true, error: false },
      updates: { ...prev.updates, loading: true, error: false }
    }))

    // As cinco leituras começam juntas. A básica dos discos é sem UAC e as
    // atualizações usam o cache de 10 min do main (nenhum force aqui).
    void Promise.allSettled([
      carregarFonte('discos', () => window.api.saudeDiscosGet()),
      carregarFonte('windows', () => window.api.saudeWindowsStatus()),
      carregarFonte('ram', () => window.api.ramInfo()),
      carregarFonte('hwmon', () => window.api.hwmonSnapshot()),
      carregarFonte('updates', () => window.api.listUpgradableUpdates())
    ])
  }, [carregarFonte])

  useEffect(() => {
    mountedRef.current = true
    const initial = window.setTimeout(() => loadAll(), 0)
    return () => {
      mountedRef.current = false
      window.clearTimeout(initial)
    }
  }, [loadAll])

  const carregando = Object.values(fontes).some((fonte) => fonte.loading)
  const overview = computeSaudeOverview({
    discos: fontes.discos.data,
    windows: fontes.windows.data,
    ram: fontes.ram.data,
    hwmon: fontes.hwmon.data,
    updates: fontes.updates.data
  })
  const geral = STATUS_META[overview.geral]

  const abrir = (item: SaudeOverviewItem): void => {
    if (!item.acao) return
    if (item.acao.type === 'section') onNavigateSection(item.acao.target)
    else onNavigateTab(item.acao.target)
  }

  return (
    <div data-testid="pc-saude-visao-geral" className="space-y-4">
      <motion.div {...entranceProps(reduced, { y: 10 })}>
        <Card className="space-y-4 p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-accent-border bg-accent-muted">
                <Activity size={22} className="text-accent" aria-hidden="true" />
              </div>
              <div className="space-y-0.5">
                <h3 className="text-lg font-semibold tracking-tight text-ink-primary">
                  Visão geral
                </h3>
                <p className="text-[12px] text-ink-secondary">
                  Discos, integridade do Windows, memória, temperaturas e atualizações em um só
                  lugar.
                </p>
              </div>
            </div>
            <Button
              variant="secondary"
              size="md"
              onClick={loadAll}
              disabled={carregando}
              title="Refaz as cinco leituras"
            >
              {carregando ? (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw size={14} aria-hidden="true" />
              )}
              {carregando ? 'Atualizando…' : 'Atualizar'}
            </Button>
          </div>

          <div
            role="status"
            aria-live="polite"
            className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control border px-3 py-2.5 ${STATUS_BANNER[overview.geral]}`}
          >
            <Badge tone={geral.tone}>{geral.label}</Badge>
            <p className="min-w-0 flex-1 text-[12px] leading-relaxed text-ink-secondary">
              {carregando ? 'Lendo as fontes em paralelo…' : geral.descricao}
            </p>
          </div>

          <p className="text-[10px] leading-relaxed text-ink-tertiary">
            Nada é alterado ao abrir esta seção: a leitura dos discos é a básica (sem UAC) e as
            atualizações vêm do cache de 10 minutos do Hub quando disponível.
          </p>
        </Card>
      </motion.div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {overview.itens.map((item) => {
          const Icon = ITEM_ICON[item.id]
          const meta = STATUS_META[item.status]
          const fonte = fontes[ITEM_FONTE[item.id]]
          const detalhe = fonte.loading
            ? 'Lendo…'
            : fonte.error
              ? 'Não foi possível ler agora.'
              : item.detalhe

          return (
            <motion.div key={item.id} {...entranceProps(reduced, { y: 10 })}>
              <Card className="flex h-full flex-col gap-3 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control border border-[var(--border-subtle)] bg-surface-2 text-ink-secondary">
                      <Icon size={18} aria-hidden="true" />
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <h4 className="truncate text-sm font-semibold text-ink-primary">
                        {item.label}
                      </h4>
                      <p className="text-[11px] leading-relaxed text-ink-secondary">{detalhe}</p>
                    </div>
                  </div>
                  <Badge tone={meta.tone}>{meta.label}</Badge>
                </div>

                <div className="mt-auto flex justify-end">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => abrir(item)}
                    aria-label={`Abrir ${item.label}`}
                  >
                    Abrir
                    <ArrowRight size={12} aria-hidden="true" />
                  </Button>
                </div>
              </Card>
            </motion.div>
          )
        })}
      </div>

      <PcSaudeTendencia onNavigateSection={onNavigateSection} reloadKey={refreshKey} />
    </div>
  )
}
