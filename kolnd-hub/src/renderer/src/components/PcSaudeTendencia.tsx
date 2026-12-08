import { useCallback, useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { Activity, AlertTriangle, ArrowRight, Trash2 } from 'lucide-react'
import {
  buildSerieDisco,
  buildSerieTemperatura,
  calcularFaixaY,
  construirPolilinha,
  descreverDias,
  reduzirPontos,
  resumirSerie,
  type SaudeAmostra,
  type SaudeAlertasPrefs,
  type SaudePonto,
  type SaudeSerieResumo
} from '../../../shared/saudeTendencia'
import { entranceProps, useReducedMotion } from '../lib/motion'
import { Badge, Button, Card, Switch } from './ui'

const LARGURA = 588
const ALTURA = 156
const MARGEM_X = 36
const MARGEM_Y = 12

function formatDateTime(value: number | string): string {
  const date = typeof value === 'number' ? new Date(value) : new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function formatNumero(value: number, casas = 0): string {
  return value.toLocaleString('pt-BR', { maximumFractionDigits: casas })
}

function resumoTexto(resumo: SaudeSerieResumo | null, unidade: string): string {
  if (!resumo) return 'sem leituras'
  return `mín ${formatNumero(resumo.minimo, 1)}${unidade} · média ${formatNumero(
    resumo.media,
    1
  )}${unidade} · máx ${formatNumero(resumo.maximo, 1)}${unidade} · última ${formatNumero(
    resumo.ultimo,
    1
  )}${unidade} (${resumo.total} ${resumo.total === 1 ? 'leitura' : 'leituras'})`
}

interface SerieLinha {
  id: string
  label: string
  pontos: SaudePonto[]
  className: string
  dash?: string
}

function GraficoLinhas({
  titulo,
  descricao,
  series,
  faixa,
  linhasGuia,
  unidade
}: {
  titulo: string
  descricao: string
  series: SerieLinha[]
  faixa: { min: number; max: number }
  linhasGuia: Array<{ valor: number; label: string }>
  unidade: string
}): JSX.Element {
  const amplitude = faixa.max - faixa.min || 1
  const valorY = (valor: number): number =>
    MARGEM_Y + (1 - (valor - faixa.min) / amplitude) * ALTURA

  return (
    <div className="space-y-2">
      <svg
        viewBox={`0 0 640 190`}
        role="img"
        aria-label={titulo}
        className="w-full text-ink-tertiary"
      >
        <title>{titulo}</title>
        <desc>{descricao}</desc>
        <line
          x1={MARGEM_X}
          y1={MARGEM_Y + ALTURA}
          x2={MARGEM_X + LARGURA}
          y2={MARGEM_Y + ALTURA}
          stroke="currentColor"
          strokeWidth={1}
          opacity={0.4}
        />
        <line
          x1={MARGEM_X}
          y1={MARGEM_Y}
          x2={MARGEM_X}
          y2={MARGEM_Y + ALTURA}
          stroke="currentColor"
          strokeWidth={1}
          opacity={0.4}
        />
        {linhasGuia.map((linha) => {
          if (linha.valor < faixa.min || linha.valor > faixa.max) return null
          const y = valorY(linha.valor)
          return (
            <g key={linha.valor}>
              <line
                x1={MARGEM_X}
                y1={y}
                x2={MARGEM_X + LARGURA}
                y2={y}
                stroke="currentColor"
                strokeWidth={1}
                strokeDasharray="4 4"
                opacity={0.45}
              />
              <text x={2} y={y + 3} fontSize={10} fill="currentColor">
                {linha.label}
              </text>
            </g>
          )
        })}
        <text x={2} y={MARGEM_Y + 8} fontSize={10} fill="currentColor">
          {formatNumero(faixa.max)} {unidade}
        </text>
        <text x={2} y={MARGEM_Y + ALTURA} fontSize={10} fill="currentColor">
          {formatNumero(faixa.min)} {unidade}
        </text>
        <g transform={`translate(${MARGEM_X},${MARGEM_Y})`}>
          {series.map((serie) => (
            <polyline
              key={serie.id}
              points={construirPolilinha(serie.pontos, LARGURA, ALTURA, faixa)}
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              strokeDasharray={serie.dash}
              className={serie.className}
            />
          ))}
        </g>
      </svg>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-secondary">
        {series.map((serie) => (
          <li key={serie.id} className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`h-0.5 w-4 rounded-full bg-current ${serie.className}`}
            />
            {serie.label}
          </li>
        ))}
      </ul>
    </div>
  )
}

function TabelaAmostras({
  amostras,
  mostrarDesgaste
}: {
  amostras: SaudeAmostra[]
  mostrarDesgaste: boolean
}): JSX.Element {
  const comTemperatura = [...amostras]
    .filter((amostra) => amostra.cpuTempC !== null || amostra.gpuTempC !== null)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const indices = reduzirPontos(
    comTemperatura.map((amostra) => ({ at: Date.parse(amostra.at), valor: 0 })),
    12
  ).map((ponto) => ponto.at)
  const linhas = comTemperatura.filter((amostra) => indices.includes(Date.parse(amostra.at)))

  return (
    <details className="rounded-control border border-[var(--border-subtle)] bg-surface-2/40 px-3 py-2">
      <summary className="cursor-pointer text-[11px] font-semibold text-ink-secondary">
        Ver dados ({linhas.length} {linhas.length === 1 ? 'linha' : 'linhas'})
      </summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-left text-[11px] text-ink-secondary">
          <caption className="sr-only">
            Amostras de temperatura de CPU/GPU{mostrarDesgaste ? ' e desgaste' : ''} do histórico
            local
          </caption>
          <thead>
            <tr className="text-ink-tertiary">
              <th scope="col" className="py-1 pr-3 font-medium">
                Data
              </th>
              <th scope="col" className="py-1 pr-3 font-medium">
                CPU
              </th>
              <th scope="col" className="py-1 pr-3 font-medium">
                GPU
              </th>
              {mostrarDesgaste && (
                <th scope="col" className="py-1 font-medium">
                  Desgaste máx.
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {linhas.map((amostra) => {
              const desgastes = amostra.discos
                .map((disco) => disco.desgaste)
                .filter((valor): valor is number => valor !== null)
              return (
                <tr key={amostra.at} className="border-t border-[var(--border-subtle)]">
                  <td className="py-1 pr-3 font-mono">{formatDateTime(amostra.at)}</td>
                  <td className="py-1 pr-3">
                    {amostra.cpuTempC === null ? '—' : `${formatNumero(amostra.cpuTempC, 1)} °C`}
                  </td>
                  <td className="py-1 pr-3">
                    {amostra.gpuTempC === null ? '—' : `${formatNumero(amostra.gpuTempC, 1)} °C`}
                  </td>
                  {mostrarDesgaste && (
                    <td className="py-1">
                      {desgastes.length === 0 ? '—' : `${formatNumero(Math.max(...desgastes))}%`}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </details>
  )
}

export interface PcSaudeTendenciaProps {
  onNavigateSection: (id: 'discos' | 'integridade' | 'memoria' | 'atualizacoes') => void
  /** Muda a cada atualização da Visão geral; força recarregar o histórico. */
  reloadKey?: number
}

export function PcSaudeTendencia({
  onNavigateSection,
  reloadKey
}: PcSaudeTendenciaProps): JSX.Element {
  const reduced = useReducedMotion()
  const mountedRef = useRef(true)
  const [historico, setHistorico] = useState<SaudeAmostra[] | null>(null)
  const [alertas, setAlertas] = useState<SaudeAlertasPrefs | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [alertError, setAlertError] = useState<string | null>(null)
  const [savingAlerts, setSavingAlerts] = useState(false)
  const [clearStep, setClearStep] = useState<'idle' | 'confirm'>('idle')
  const [clearing, setClearing] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(false)
    try {
      const [hist, prefs] = await Promise.all([
        window.api.saudeTendenciaGetHistory(),
        window.api.saudeTendenciaGetAlertas()
      ])
      if (!mountedRef.current) return
      setHistorico(hist)
      setAlertas(prefs)
      setError(false)
    } catch {
      if (mountedRef.current) setError(true)
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const initial = window.setTimeout(() => {
      void load()
    }, 0)
    return () => {
      mountedRef.current = false
      window.clearTimeout(initial)
    }
  }, [load, reloadKey])

  const handleToggleAlertas = async (next: boolean): Promise<void> => {
    if (savingAlerts) return
    setSavingAlerts(true)
    setAlertError(null)
    try {
      const result = await window.api.saudeTendenciaSetAlertas(next)
      if (!result.success) {
        setAlertError(result.error ?? 'Não foi possível salvar a preferência de alertas.')
        return
      }
      const prefs = await window.api.saudeTendenciaGetAlertas()
      if (mountedRef.current) setAlertas(prefs)
    } catch {
      if (mountedRef.current) {
        setAlertError('Não foi possível salvar a preferência de alertas agora.')
      }
    } finally {
      if (mountedRef.current) setSavingAlerts(false)
    }
  }

  const handleClear = async (): Promise<void> => {
    if (clearStep === 'idle') {
      setClearStep('confirm')
      return
    }
    if (clearing) return
    setClearing(true)
    setAlertError(null)
    try {
      const result = await window.api.saudeTendenciaClearHistory()
      if (!mountedRef.current) return
      if (result.success) {
        setHistorico([])
      } else {
        // Antes a falha do main era descartada e o usuário não sabia que nada foi limpo.
        setAlertError('Não foi possível limpar o histórico agora.')
      }
    } catch {
      if (mountedRef.current) setAlertError('Não foi possível limpar o histórico agora.')
    } finally {
      if (mountedRef.current) {
        setClearing(false)
        setClearStep('idle')
      }
    }
  }

  const amostras = historico ?? []
  const serieTemperatura = buildSerieTemperatura(amostras)
  const faixaTemperatura = calcularFaixaY([...serieTemperatura.cpu, ...serieTemperatura.gpu], {
    minimo: 0,
    maximo: 100
  })
  const resumoCpu = resumirSerie(serieTemperatura.cpu)
  const resumoGpu = resumirSerie(serieTemperatura.gpu)
  const temTemperatura = serieTemperatura.cpu.length > 0 || serieTemperatura.gpu.length > 0

  const idsComDesgaste = Array.from(
    new Set(
      amostras.flatMap((amostra) =>
        amostra.discos.filter((disco) => disco.desgaste !== null).map((disco) => disco.id)
      )
    )
  )
  const seriesDesgaste: SerieLinha[] = []
  const dashPorDisco = [undefined, '6 4', '2 3', '8 3 2 3']
  const corPorDisco = ['text-accent', 'text-success', 'text-warn', 'text-danger']
  for (const [index, id] of idsComDesgaste.slice(0, 4).entries()) {
    const pontos = buildSerieDisco(amostras, id).desgaste
    if (pontos.length < 2) continue
    seriesDesgaste.push({
      id,
      label: `Disco ${id}`,
      pontos,
      className: corPorDisco[index % corPorDisco.length],
      dash: dashPorDisco[index % dashPorDisco.length]
    })
  }

  const amostrasNoPeriodo = amostras.length
  const ultima = amostras[0]
  const diasCobertos =
    amostras.length > 1
      ? (Date.parse(amostras[0].at) - Date.parse(amostras[amostras.length - 1].at)) /
        (24 * 60 * 60_000)
      : 0

  return (
    <motion.div {...entranceProps(reduced, { y: 10 })}>
      <Card className="space-y-5 p-6" data-testid="pc-saude-tendencia">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-accent-border bg-accent-muted">
              <Activity size={22} className="text-accent" aria-hidden="true" />
            </div>
            <div className="space-y-0.5">
              <h3 className="text-lg font-semibold tracking-tight text-ink-primary">Tendência</h3>
              <p className="text-[12px] text-ink-secondary">
                Histórico local, coletado enquanto o Hub está aberto. Nada sai deste PC.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral">
              {amostrasNoPeriodo} {amostrasNoPeriodo === 1 ? 'amostra' : 'amostras'}
            </Badge>
            {ultima && (
              <span className="text-[10px] text-ink-tertiary">
                última coleta: {formatDateTime(ultima.at)}
              </span>
            )}
          </div>
        </div>

        {loading && (
          <p role="status" className="text-[12px] text-ink-secondary">
            Carregando o histórico de saúde…
          </p>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-control border border-danger-border bg-danger-bg px-3 py-2"
          >
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
            <p className="text-[11px] leading-relaxed text-ink-secondary">
              Não foi possível ler o histórico de saúde agora.
            </p>
          </div>
        )}

        {!loading && !error && amostrasNoPeriodo === 0 && (
          <p className="rounded-control border border-[var(--border-subtle)] bg-surface-2/50 px-3 py-2 text-[12px] text-ink-secondary">
            Ainda não há amostras. O Hub coleta uma a cada 30 minutos enquanto estiver aberto — a
            primeira é feita ao abrir.
          </p>
        )}

        {!loading && !error && amostrasNoPeriodo === 1 && (
          <p className="text-[11px] text-ink-tertiary">
            Aguardando mais amostras para desenhar a tendência. A próxima coleta acontece em até 30
            minutos.
          </p>
        )}

        {amostrasNoPeriodo > 0 && (
          <div className="space-y-5">
            <div className="space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h4 className="text-sm font-semibold text-ink-primary">Temperatura (CPU/GPU)</h4>
                {diasCobertos >= 1 && (
                  <span className="text-[10px] text-ink-tertiary">
                    período de {descreverDias(diasCobertos)}
                  </span>
                )}
              </div>
              {temTemperatura ? (
                <>
                  <GraficoLinhas
                    titulo="Temperatura de CPU e GPU ao longo do tempo"
                    descricao={`Linhas de temperatura em graus Celsius. Alerta a partir de 85 °C. ${resumoTexto(
                      resumoCpu,
                      ' °C'
                    )} para a CPU e ${resumoTexto(resumoGpu, ' °C')} para a GPU.`}
                    series={[
                      {
                        id: 'cpu',
                        label: `CPU — ${resumoTexto(resumoCpu, ' °C')}`,
                        pontos: serieTemperatura.cpu,
                        className: 'text-accent'
                      },
                      {
                        id: 'gpu',
                        label: `GPU — ${resumoTexto(resumoGpu, ' °C')}`,
                        pontos: serieTemperatura.gpu,
                        className: 'text-warn',
                        dash: '6 4'
                      }
                    ]}
                    faixa={faixaTemperatura}
                    linhasGuia={[{ valor: 85, label: '85 °C' }]}
                    unidade="°C"
                  />
                  <TabelaAmostras amostras={amostras} mostrarDesgaste={seriesDesgaste.length > 0} />
                </>
              ) : (
                <p className="text-[11px] text-ink-tertiary">
                  Os sensores de temperatura não estão disponíveis neste PC. O Hub não estima
                  valores: o gráfico volta a aparecer quando houver leitura real.
                </p>
              )}
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h4 className="text-sm font-semibold text-ink-primary">Desgaste dos discos</h4>
                {idsComDesgaste.length > 4 && (
                  <span className="text-[10px] text-ink-tertiary">
                    mostrando 4 de {idsComDesgaste.length} discos
                  </span>
                )}
              </div>
              {seriesDesgaste.length > 0 ? (
                <GraficoLinhas
                  titulo="Desgaste dos discos ao longo do tempo"
                  descricao="Linhas de desgaste em percentual. Linhas tracejadas em 80% (alto) e 90% (crítico)."
                  series={seriesDesgaste}
                  faixa={{ min: 0, max: 100 }}
                  linhasGuia={[
                    { valor: 80, label: '80%' },
                    { valor: 90, label: '90%' }
                  ]}
                  unidade="%"
                />
              ) : (
                <div className="space-y-2 rounded-control border border-[var(--border-subtle)] bg-surface-2/50 px-3 py-2">
                  <p className="text-[11px] leading-relaxed text-ink-secondary">
                    O histórico de desgaste e temperatura por disco só existe com leituras
                    autorizadas com administrador. O amostrador nunca abre UAC sozinho.
                  </p>
                  <Button variant="secondary" size="sm" onClick={() => onNavigateSection('discos')}>
                    Abrir Discos <ArrowRight size={12} aria-hidden="true" />
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="text-[12px] font-semibold text-ink-primary">
                Alertas de saúde (notificação do Windows)
              </p>
              <p className="text-[11px] leading-relaxed text-ink-secondary">
                CPU/GPU ≥ 85 °C, desgaste ≥ 80% (crítico ≥ 90%) e volume com menos de 10% livre. No
                máximo 1 aviso por dia por tipo. Nada é enviado para fora da máquina.
              </p>
            </div>
            <Switch
              checked={alertas?.habilitado === true}
              onCheckedChange={(next) => void handleToggleAlertas(next)}
              disabled={loading || savingAlerts || alertas === null}
              aria-label="Ativar alertas de saúde por notificação do Windows"
            />
          </div>
          {alertError && (
            <p role="alert" className="text-[11px] text-danger">
              {alertError}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-4">
          <span className="text-[10px] text-ink-tertiary">
            O histórico é agregado e limitado (até 500 amostras ou 30 dias).
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {clearStep === 'confirm' && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setClearStep('idle')}
                disabled={clearing}
              >
                Cancelar
              </Button>
            )}
            <Button
              variant={clearStep === 'confirm' ? 'danger' : 'secondary'}
              size="sm"
              onClick={() => void handleClear()}
              disabled={clearing || amostrasNoPeriodo === 0}
            >
              <Trash2 size={12} aria-hidden="true" />
              {clearing
                ? 'Limpando…'
                : clearStep === 'confirm'
                  ? 'Confirmar limpeza'
                  : 'Limpar histórico'}
            </Button>
          </div>
        </div>
      </Card>
    </motion.div>
  )
}
