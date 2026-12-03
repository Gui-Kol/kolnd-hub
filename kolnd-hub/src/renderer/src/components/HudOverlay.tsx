import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  HUD_DEFAULT_WIDTH,
  normalizeHudBackgroundOpacity,
  normalizeHudItems
} from '../../../shared/hud'
import { normalizeHudFpsReading, type HudFpsReason, type HudFpsReading } from '../../../shared/fps'
import { hudColumnCount } from '../lib/hudLayout'
import type { HudScale, HudUpdate } from '../types'

/**
 * Rota `#hud` do renderer — conteúdo da janela transparente de sobreposição.
 *
 * Sem interação de propósito: a janela usa `focusable: false` e clique
 * atravessando, então não existem botões, links ou drag aqui. Os dados chegam
 * somente por push (`hud:update`, ~1 Hz) do main — o overlay não faz polling
 * próprio nem acessa Node.
 *
 * Sem título/cabeçalho (pedido do usuário): o painel começa direto no CPU.
 * A altura é automática — este componente mede o conteúdo com `ResizeObserver`
 * e informa o main (`hud:report-size`), que aplica `setBounds`. Nada de
 * `overflow: hidden`: nomes longos quebram linha em vez de serem cortados.
 */

const DASH = '—'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isHudScaleValue(value: unknown): value is HudScale {
  return value === 'compacta' || value === 'normal' || value === 'grande'
}

/** O renderer não confia no IPC: valida a forma antes de renderizar qualquer número. */
function isHudUpdate(value: unknown): value is HudUpdate {
  if (!isRecord(value)) return false
  if (typeof value.capturedAt !== 'string') return false
  if (!isRecord(value.snapshot)) return false
  const snapshot = value.snapshot
  if (!isRecord(snapshot.power) || !isRecord(snapshot.cpu) || !isRecord(snapshot.ram)) return false
  if (!isRecord(snapshot.gpu)) return false
  if (typeof snapshot.capturedAt !== 'string') return false
  if (!isRecord(value.size)) return false
  if (typeof value.size.width !== 'number' || !Number.isFinite(value.size.width)) return false
  if (!isHudScaleValue(value.size.scale)) return false
  return true
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function formatDecimal(value: number, digits = 1): string {
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  })
}

function formatInt(value: number): string {
  return value.toLocaleString('pt-BR', { maximumFractionDigits: 0 })
}

function formatGhz(mhz: number): string {
  return formatDecimal(mhz / 1000, 2)
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return DASH
  return date.toLocaleTimeString('pt-BR')
}

interface Typography {
  label: string
  value: string
  unit: string
}

/**
 * Escalas tipográficas (persistidas em `hud.scale`). Classes estáticas para o
 * Tailwind as encontrar no build; a largura é livre (180–560) e o grid quebra
 * o texto quando falta espaço.
 */
const TYPOGRAPHY: Record<HudScale, Typography> = {
  compacta: {
    label: 'text-[10px]',
    value: 'text-[15px]',
    unit: 'text-[11px]'
  },
  normal: {
    label: 'text-[11px]',
    value: 'text-[17px]',
    unit: 'text-[12px]'
  },
  grande: {
    label: 'text-[12px]',
    value: 'text-[20px]',
    unit: 'text-[13px]'
  }
}

/** Cores por seção (nunca por limiar de uso/temperatura). */
interface HudTone {
  title: string
  label: string
  value: string
  unit: string
}

const TONES: Record<'fps' | 'cpu' | 'gpu' | 'ram' | 'energy', HudTone> = {
  fps: {
    title: 'text-emerald-300/90',
    label: 'text-emerald-300/90',
    value: 'text-emerald-200',
    unit: 'text-emerald-300/75'
  },
  cpu: {
    title: 'text-orange-300',
    label: 'text-orange-300/90',
    value: 'text-orange-200',
    unit: 'text-orange-300/75'
  },
  gpu: {
    title: 'text-yellow-300',
    label: 'text-yellow-300/90',
    value: 'text-yellow-200',
    unit: 'text-yellow-300/75'
  },
  ram: {
    title: 'text-green-300',
    label: 'text-green-300/90',
    value: 'text-green-200',
    unit: 'text-green-300/75'
  },
  energy: {
    title: 'text-cyan-300',
    label: 'text-cyan-300/90',
    value: 'text-cyan-200',
    unit: 'text-cyan-300/75'
  }
}

function Dash(): JSX.Element {
  return <span className="hud-text-outline opacity-60">{DASH}</span>
}

/**
 * Motivo curto do "—" (≤ 40 caracteres). A UI traduz a whitelist; o texto
 * nunca carrega número e nunca reaproveita o último valor medido.
 */
const FPS_REASON_TEXT: Record<HudFpsReason, string> = {
  'self-focus': 'Abra o jogo e volte a apertar o atalho',
  'foreground-ignored': 'Sem jogo em primeiro plano',
  'no-foreground': 'Sem app em primeiro plano',
  'no-presents': 'Em primeiro plano não apresenta',
  stale: 'Sem leitura recente',
  'engine-missing': 'Captura indisponível',
  outdated: 'Captura desatualizada',
  'not-activated': 'Captura não ativada',
  warming: 'Medindo…'
}

function fpsStateText(reading: HudFpsReading | null): string {
  if (!reading) return 'Aguardando leitura'
  if (reading.state === 'live') return 'ao vivo'
  return reading.reason ? FPS_REASON_TEXT[reading.reason] : 'Sem medição'
}

interface MetricProps {
  label: string
  value: ReactNode
  unit?: string
  testId?: string
  typography: Typography
  tone: HudTone
}

function Metric({ label, value, unit, testId, typography, tone }: MetricProps): JSX.Element {
  // Linha normal: rótulo à esquerda e valor à direita. `flex-wrap` + `ml-auto`
  // garantem que, quando o valor não couber ao lado do rótulo, ele desça para
  // a linha de baixo continuando alinhado à direita — nunca cortado. O
  // `whitespace-nowrap` impede que o número quebre no meio (ex.: `3.200` em
  // duas linhas), que é o que deixava dígitos fora do painel em 180 px.
  return (
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
      <dt
        className={`${typography.label} hud-text-outline whitespace-nowrap font-medium uppercase tracking-[0.12em] ${tone.label}`}
      >
        {label}
      </dt>
      <dd
        className={`${typography.value} hud-text-outline ml-auto whitespace-nowrap text-right font-semibold tabular-nums ${tone.value}`}
        data-testid={testId}
      >
        {value}
        {unit && (
          <span className={`${typography.unit} hud-text-outline ml-1 font-normal ${tone.unit}`}>
            {unit}
          </span>
        )}
      </dd>
    </div>
  )
}

interface SectionProps {
  title: string
  testId: string
  typography: Typography
  tone: HudTone
  /** Nome longo (ex.: GPU) que quebra linha em vez de ser truncado. */
  subtitle?: string | null
  children: ReactNode
}

function Section({
  title,
  testId,
  typography,
  tone,
  subtitle,
  children
}: SectionProps): JSX.Element {
  return (
    <section data-testid={testId} className="min-w-0 px-1.5 pb-1.5 pt-1">
      <p
        className={`${typography.label} hud-text-outline pb-1 font-semibold uppercase tracking-[0.18em] ${tone.title}`}
      >
        {title}
      </p>
      {subtitle && (
        <p className={`hud-text-outline mt-1 break-words text-[12px] leading-snug ${tone.unit}`}>
          {subtitle}
        </p>
      )}
      <dl className="mt-1 space-y-0.5">{children}</dl>
    </section>
  )
}

interface FpsStripProps {
  reading: HudFpsReading | null
  typography: Typography
  tone: HudTone
}

/**
 * Faixa de FPS no topo. Número grande + frametime + processo em `live`; em
 * qualquer outro estado, "—" e o motivo curto. Nada de largura fixa: o nome
 * quebra linha e a altura automática do overlay resolve (matriz 180–560).
 */
function FpsStrip({ reading, typography, tone }: FpsStripProps): JSX.Element {
  const live = reading?.state === 'live' ? reading : null
  const fps = live?.fps ?? null
  const frametime = live?.frametimeMs ?? null
  const processName = live?.processName ?? null
  const stateTone = reading?.state === 'live' ? 'text-emerald-300/90' : 'text-amber-200/90'

  return (
    <section data-testid="hud-fps" className="min-w-0 px-2 pb-1.5 pt-1">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span
          className={`${typography.label} hud-text-outline font-semibold uppercase tracking-[0.18em] ${tone.label}`}
        >
          FPS
        </span>
        <span
          className={`hud-text-outline-strong whitespace-nowrap text-[26px] font-bold leading-none tabular-nums ${tone.value}`}
          data-testid="hud-fps-value"
        >
          {fps === null ? <Dash /> : formatInt(fps)}
        </span>
        <span
          className={`${typography.unit} hud-text-outline whitespace-nowrap ${tone.unit}`}
          data-testid="hud-fps-frametime"
        >
          {frametime === null ? <Dash /> : `${formatDecimal(frametime, 1)} ms`}
        </span>
      </div>
      <div className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span
          className={`hud-text-outline min-w-0 break-words text-[11px] leading-snug ${tone.value}`}
          data-testid="hud-fps-process"
        >
          {processName ?? DASH}
        </span>
        <span
          className={`hud-text-outline min-w-0 break-words text-[10px] leading-snug ${stateTone}`}
          data-testid="hud-fps-state"
        >
          {fpsStateText(reading)}
        </span>
      </div>
    </section>
  )
}

export function HudOverlay(): JSX.Element {
  const [update, setUpdate] = useState<HudUpdate | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // Assinatura única: o main só envia enquanto a janela está visível.
    return window.api.onHudUpdate((value) => {
      if (isHudUpdate(value)) setUpdate(value)
    })
  }, [])

  // Mede o conteúdo e pede a altura ao main. O `ResizeObserver` reage a fonte,
  // escala e nomes longos; o filtro de 1 px evita loop de resize quando o
  // Chromium arredonda a borda.
  useEffect(() => {
    const element = rootRef.current
    if (!element) return
    let lastHeight = 0

    const report = (): void => {
      const height = Math.ceil(element.getBoundingClientRect().height)
      if (height <= 0 || Math.abs(height - lastHeight) < 1) return
      lastHeight = height
      void window.api.hudReportSize(height).catch(() => undefined)
    }

    const observer = new ResizeObserver(() => report())
    observer.observe(element)
    report()
    return () => observer.disconnect()
  }, [])

  const typography = TYPOGRAPHY[update?.size.scale ?? 'normal']
  const snapshot = update?.snapshot ?? null
  // Valida de novo: um `fps` ausente/inválido vira null e a faixa mostra "—".
  const fpsReading = normalizeHudFpsReading(update?.fps)

  const cpu = snapshot?.cpu ?? null
  const gpu = snapshot?.gpu ?? null
  const ram = snapshot?.ram ?? null
  const power = snapshot?.power ?? null

  const cpuUsage = finite(cpu?.usagePercent)
  const cpuClock = finite(cpu?.clockMhz)
  const cpuTemp = finite(cpu?.tempC)
  // Vcore só existe quando a leitura elevada (SVI2/IA32_PERF_STATUS) responde;
  // `null` continua "—" para não exibir estimativa como medição.
  const cpuVoltage = finite(cpu?.voltageV)
  const cpuWatts = finite(power?.cpuW) ?? finite(cpu?.watts) ?? finite(power?.cpuEstimatedW)

  const gpuUsage = finite(gpu?.usagePercent)
  const gpuCoreClock = finite(gpu?.coreClockMhz)
  const gpuTemp = finite(gpu?.tempC)
  const gpuWatts = finite(power?.gpuW) ?? finite(gpu?.watts)
  const vramUsed = finite(gpu?.vramUsedMb)
  const vramTotal = finite(gpu?.vramTotalMb)
  // VRAM em GB (1 casa) cabe com a fonte maior no layout de 300 px.
  const vramUsedGb = vramUsed === null ? null : vramUsed / 1024
  const vramTotalGb = vramTotal === null ? null : vramTotal / 1024
  const gpuMemClock = finite(gpu?.memClockMhz)
  const gpuFan = finite(gpu?.fanPercent)

  const ramUsed = finite(ram?.usedGb)
  const ramTotal = finite(ram?.installedGb)
  const ramPercent = finite(ram?.usedPercent)
  const ramSpeed = finite(ram?.speedMhz)
  const ramVoltage = finite(ram?.voltageV)

  const measuredTotal = finite(power?.totalMeasuredW)
  const estimatedTotal = finite(power?.totalEstimatedW)
  const platformW = finite(power?.platformEstimatedW)
  const totalW = measuredTotal ?? estimatedTotal
  const totalSource =
    measuredTotal !== null ? 'medido' : estimatedTotal !== null ? 'estimado' : null

  // D1: 1 coluna abaixo de 300 px (180–290); 2 colunas de 300 a 560 — o padrão
  // 300 usa o layout compacto, que cabe na altura de uma área de trabalho 720p.
  // Antes do primeiro push usamos o padrão 300, que já é 2 colunas.
  const columns = hudColumnCount(update?.size.width ?? HUD_DEFAULT_WIDTH)
  // Tolerante a build antigo: ausente/inválido → default de HUD_DEFAULT_ITEMS.
  const items = normalizeHudItems(update?.items)
  // Também aditivo: ausente/inválido → 60% (default).
  const backgroundOpacity = normalizeHudBackgroundOpacity(update?.backgroundOpacity)
  const showCpu =
    items['cpu.model'] ||
    items['cpu.usage'] ||
    items['cpu.clock'] ||
    items['cpu.temp'] ||
    items['cpu.voltage'] ||
    items['cpu.power']
  const showGpu =
    items['gpu.model'] ||
    items['gpu.usage'] ||
    items['gpu.clock'] ||
    items['gpu.temp'] ||
    items['gpu.power'] ||
    items['gpu.vram'] ||
    items['gpu.memClock'] ||
    items['gpu.fan']
  const showRam =
    items['ram.usage'] || items['ram.percent'] || items['ram.clock'] || items['ram.voltage']
  const showEnergy =
    items['energy.total'] || items['energy.cpu'] || items['energy.gpu'] || items['energy.platform']
  const showSections = showCpu || showGpu || showRam || showEnergy

  return (
    <div
      ref={rootRef}
      data-testid="hud-overlay"
      className="flex w-full flex-col gap-2 overflow-visible rounded-[12px] p-1.5 text-white"
      style={{
        backgroundColor:
          backgroundOpacity === 0 ? 'transparent' : `rgba(8, 12, 17, ${backgroundOpacity / 100})`
      }}
    >
      {items.fps && <FpsStrip reading={fpsReading} typography={typography} tone={TONES.fps} />}

      {showSections && (
        <div className={`grid gap-2 ${columns === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {showCpu && (
            <Section
              title="CPU"
              testId="hud-cpu"
              typography={typography}
              tone={TONES.cpu}
              subtitle={items['cpu.model'] ? (cpu?.model ?? null) : null}
            >
              {items['cpu.usage'] && (
                <Metric
                  label="Uso"
                  value={cpuUsage === null ? <Dash /> : formatDecimal(cpuUsage, 1)}
                  unit="%"
                  testId="hud-cpu-usage"
                  typography={typography}
                  tone={TONES.cpu}
                />
              )}
              {items['cpu.clock'] && (
                <Metric
                  label="Clock"
                  value={cpuClock === null ? <Dash /> : formatGhz(cpuClock)}
                  unit="GHz"
                  testId="hud-cpu-clock"
                  typography={typography}
                  tone={TONES.cpu}
                />
              )}
              {items['cpu.temp'] && (
                <Metric
                  label="Temp."
                  value={cpuTemp === null ? <Dash /> : formatDecimal(cpuTemp, 1)}
                  unit="°C"
                  testId="hud-cpu-temp"
                  typography={typography}
                  tone={TONES.cpu}
                />
              )}
              {items['cpu.voltage'] && (
                <Metric
                  label="Vcore"
                  value={cpuVoltage === null ? <Dash /> : formatDecimal(cpuVoltage, 3)}
                  unit="V"
                  testId="hud-cpu-voltage"
                  typography={typography}
                  tone={TONES.cpu}
                />
              )}
              {items['cpu.power'] && (
                <Metric
                  label="Potência"
                  value={cpuWatts === null ? <Dash /> : formatDecimal(cpuWatts, 1)}
                  unit="W"
                  testId="hud-cpu-power"
                  typography={typography}
                  tone={TONES.cpu}
                />
              )}
            </Section>
          )}

          {showGpu && (
            <Section
              title="GPU"
              testId="hud-gpu"
              typography={typography}
              tone={TONES.gpu}
              subtitle={items['gpu.model'] ? (gpu?.model ?? null) : null}
            >
              {items['gpu.usage'] && (
                <Metric
                  label="Uso"
                  value={gpuUsage === null ? <Dash /> : formatInt(gpuUsage)}
                  unit="%"
                  testId="hud-gpu-usage"
                  typography={typography}
                  tone={TONES.gpu}
                />
              )}
              {items['gpu.clock'] && (
                <Metric
                  label="Clock"
                  value={gpuCoreClock === null ? <Dash /> : formatInt(gpuCoreClock)}
                  unit="MHz"
                  testId="hud-gpu-clock"
                  typography={typography}
                  tone={TONES.gpu}
                />
              )}
              {items['gpu.temp'] && (
                <Metric
                  label="Temp."
                  value={gpuTemp === null ? <Dash /> : formatDecimal(gpuTemp, 1)}
                  unit="°C"
                  testId="hud-gpu-temp"
                  typography={typography}
                  tone={TONES.gpu}
                />
              )}
              {items['gpu.power'] && (
                <Metric
                  label="Potência"
                  value={gpuWatts === null ? <Dash /> : formatDecimal(gpuWatts, 1)}
                  unit="W"
                  testId="hud-gpu-power"
                  typography={typography}
                  tone={TONES.gpu}
                />
              )}
              {items['gpu.vram'] && (
                <Metric
                  label="VRAM"
                  value={
                    vramUsedGb === null ? (
                      <Dash />
                    ) : vramTotalGb === null ? (
                      formatDecimal(vramUsedGb, 1)
                    ) : (
                      `${formatDecimal(vramUsedGb, 1)}/${formatDecimal(vramTotalGb, 1)}`
                    )
                  }
                  unit="GB"
                  testId="hud-gpu-vram"
                  typography={typography}
                  tone={TONES.gpu}
                />
              )}
              {items['gpu.memClock'] && (
                <Metric
                  label="VRAM clock"
                  value={gpuMemClock === null ? <Dash /> : formatInt(gpuMemClock)}
                  unit="MHz"
                  testId="hud-gpu-mem-clock"
                  typography={typography}
                  tone={TONES.gpu}
                />
              )}
              {items['gpu.fan'] && (
                <Metric
                  label="Ventoinha"
                  value={gpuFan === null ? <Dash /> : formatInt(gpuFan)}
                  unit="%"
                  testId="hud-gpu-fan"
                  typography={typography}
                  tone={TONES.gpu}
                />
              )}
            </Section>
          )}

          {showRam && (
            <Section title="RAM" testId="hud-ram" typography={typography} tone={TONES.ram}>
              {items['ram.usage'] && (
                <Metric
                  label="Uso"
                  value={
                    ramUsed === null ? (
                      <Dash />
                    ) : ramTotal === null ? (
                      `${formatDecimal(ramUsed, 1)} GB`
                    ) : (
                      `${formatDecimal(ramUsed, 1)}/${formatDecimal(ramTotal, 1)}`
                    )
                  }
                  unit="GB"
                  testId="hud-ram-usage"
                  typography={typography}
                  tone={TONES.ram}
                />
              )}
              {items['ram.percent'] && (
                <Metric
                  label="Ocupação"
                  value={ramPercent === null ? <Dash /> : formatDecimal(ramPercent, 1)}
                  unit="%"
                  testId="hud-ram-percent"
                  typography={typography}
                  tone={TONES.ram}
                />
              )}
              {items['ram.clock'] && (
                <Metric
                  label="Clock"
                  value={ramSpeed === null ? <Dash /> : formatInt(ramSpeed)}
                  unit="MHz"
                  testId="hud-ram-clock"
                  typography={typography}
                  tone={TONES.ram}
                />
              )}
              {items['ram.voltage'] && (
                <Metric
                  label="Tensão"
                  value={ramVoltage === null ? <Dash /> : formatDecimal(ramVoltage, 2)}
                  unit="V"
                  testId="hud-ram-voltage"
                  typography={typography}
                  tone={TONES.ram}
                />
              )}
            </Section>
          )}

          {showEnergy && (
            <Section
              title="Energia"
              testId="hud-energy"
              typography={typography}
              tone={TONES.energy}
            >
              {items['energy.total'] && (
                <Metric
                  label="Total"
                  value={
                    totalW === null ? (
                      <Dash />
                    ) : (
                      <>
                        {formatDecimal(totalW, 1)}
                        {totalSource && (
                          <span
                            className={`${typography.unit} hud-text-outline ml-1 font-normal ${TONES.energy.unit}`}
                          >
                            {totalSource}
                          </span>
                        )}
                      </>
                    )
                  }
                  unit="W"
                  testId="hud-energy-total"
                  typography={typography}
                  tone={TONES.energy}
                />
              )}
              {items['energy.cpu'] && (
                <Metric
                  label="CPU"
                  value={cpuWatts === null ? <Dash /> : formatDecimal(cpuWatts, 1)}
                  unit="W"
                  testId="hud-energy-cpu"
                  typography={typography}
                  tone={TONES.energy}
                />
              )}
              {items['energy.gpu'] && (
                <Metric
                  label="GPU"
                  value={gpuWatts === null ? <Dash /> : formatDecimal(gpuWatts, 1)}
                  unit="W"
                  testId="hud-energy-gpu"
                  typography={typography}
                  tone={TONES.energy}
                />
              )}
              {items['energy.platform'] && (
                <Metric
                  label="Plataforma"
                  value={platformW === null ? <Dash /> : formatDecimal(platformW, 1)}
                  unit="W"
                  testId="hud-energy-platform"
                  typography={typography}
                  tone={TONES.energy}
                />
              )}
            </Section>
          )}
        </div>
      )}

      {items.updated && (
        <div className="flex items-center pt-1">
          <span
            className={`${typography.label} hud-text-outline whitespace-nowrap text-white/70`}
            data-testid="hud-updated"
          >
            {update ? formatTime(update.capturedAt) : 'aguardando…'}
          </span>
        </div>
      )}
    </div>
  )
}
