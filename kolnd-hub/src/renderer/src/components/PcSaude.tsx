import { lazy, Suspense, useRef, useState, type KeyboardEvent } from 'react'
import { motion } from 'framer-motion'
import {
  Activity,
  ArrowUpCircle,
  Gauge,
  Globe,
  HardDrive,
  HeartPulse,
  MemoryStick,
  ShieldCheck,
  Trash2
} from 'lucide-react'
import { entranceProps, useReducedMotion } from '../lib/motion'
import { Card } from './ui'

// Cada seção só baixa e monta quando fica ativa: abrir o menu Saúde não pode
// disparar a leitura de discos (Get-PhysicalDisk/Get-Volume) nem o painel do
// DISM/SFC antes do clique. As seções de diagnóstico, uma vez visitadas, seguem
// montadas (ocultas) para não reler disco/processos a cada troca de aba; as
// ferramentas de manutenção continuam montando só quando ativas.
const PcSaudeVisaoGeral = lazy(() =>
  import('./PcSaudeVisaoGeral').then((m) => ({ default: m.PcSaudeVisaoGeral }))
)
const PcSaudeDiscos = lazy(() =>
  import('./PcSaudeDiscos').then((m) => ({ default: m.PcSaudeDiscos }))
)
const PcSaudeWindows = lazy(() =>
  import('./PcSaudeWindows').then((m) => ({ default: m.PcSaudeWindows }))
)
const PcUpdates = lazy(() => import('./PcUpdates').then((m) => ({ default: m.PcUpdates })))
const PcMemory = lazy(() => import('./PcMemory').then((m) => ({ default: m.PcMemory })))
const PcCleanup = lazy(() => import('./PcCleanup').then((m) => ({ default: m.PcCleanup })))
const PcBenchmark = lazy(() => import('./PcBenchmark').then((m) => ({ default: m.PcBenchmark })))
const PcRedeDns = lazy(() => import('./PcRedeDns').then((m) => ({ default: m.PcRedeDns })))

type SaudeSectionId =
  'visao' | 'discos' | 'integridade' | 'atualizacoes' | 'memoria' | 'limpeza' | 'benchmark' | 'rede'

/** Aba de Meu PC fora de Saúde para onde a Visão geral ainda aponta. */
export type PcSaudeTab = 'monitor'

interface SaudeSection {
  id: SaudeSectionId
  label: string
  icon: typeof HeartPulse
  render: (
    onNavigateSection: (id: SaudeSectionId) => void,
    onNavigateTab: (tab: PcSaudeTab) => void
  ) => JSX.Element | null
}

// A "Visão geral" é a primeira seção e o padrão ao abrir Saúde. As seções
// seguintes montam na primeira visita; as de diagnóstico então permanecem
// montadas, e as demais voltam a desmontar ao sair.
const SAUDE_SECTIONS: SaudeSection[] = [
  {
    id: 'visao',
    label: 'Visão geral',
    icon: Activity,
    render: (onNavigateSection, onNavigateTab) => (
      <PcSaudeVisaoGeral onNavigateSection={onNavigateSection} onNavigateTab={onNavigateTab} />
    )
  },
  {
    id: 'discos',
    label: 'Discos',
    icon: HardDrive,
    render: () => <PcSaudeDiscos />
  },
  {
    id: 'integridade',
    label: 'Integridade do Windows',
    icon: ShieldCheck,
    render: () => <PcSaudeWindows />
  },
  {
    id: 'atualizacoes',
    label: 'Atualizações',
    icon: ArrowUpCircle,
    render: () => <PcUpdates />
  },
  {
    id: 'memoria',
    label: 'Memória',
    icon: MemoryStick,
    render: () => <PcMemory />
  },
  {
    id: 'limpeza',
    label: 'Limpeza',
    icon: Trash2,
    render: () => <PcCleanup />
  },
  {
    id: 'benchmark',
    label: 'Benchmark',
    icon: Gauge,
    render: () => <PcBenchmark />
  },
  {
    id: 'rede',
    label: 'Rede e DNS',
    icon: Globe,
    render: () => <PcRedeDns />
  }
]

// Diagnóstico sem polling: depois da primeira visita esses painéis continuam
// montados (ocultos) para não refazer Get-PhysicalDisk/Get-Process a cada volta.
const SAUDE_DIAGNOSTICO = new Set<SaudeSectionId>(['visao', 'discos', 'integridade'])

interface PcSaudeProps {
  /** Leva a uma aba de Meu PC fora de Saúde (Monitor). */
  onNavigateTab: (tab: PcSaudeTab) => void
  /** Seção inicial vinda do clique da notificação de saúde. */
  initialSection?: 'visao' | 'discos'
  /** Muda a cada pedido; reaplica a seção mesmo sendo a mesma. */
  sectionRequestKey?: number
}

export function PcSaude({
  onNavigateTab,
  initialSection,
  sectionRequestKey
}: PcSaudeProps): JSX.Element {
  const reduced = useReducedMotion()
  const [activeSection, setActiveSection] = useState<SaudeSectionId>(initialSection ?? 'visao')
  // Pedido de notificação: derivamos a seção em vez de setar estado num efeito.
  // `requestHandledKey` guarda a última chave aplicada; assim o usuário pode
  // trocar de seção manualmente sem ser puxado de volta pelo mesmo pedido.
  const [requestHandledKey, setRequestHandledKey] = useState<number | undefined>(undefined)
  const selectedSection: SaudeSectionId =
    sectionRequestKey !== undefined && sectionRequestKey !== requestHandledKey && initialSection
      ? initialSection
      : activeSection
  // Seções já visitadas. Guardar o conjunto permite decidir no render quais
  // permanecem montadas: as de diagnóstico não têm polling e releem disco e
  // saúde só no mount (ou no botão Atualizar), então remontá-las a cada troca
  // de aba custa Get-PhysicalDisk/processos sem necessidade.
  const [mountedSections, setMountedSections] = useState<Set<SaudeSectionId>>(
    () => new Set<SaudeSectionId>([initialSection ?? 'visao'])
  )
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const goToSection = (id: SaudeSectionId): void => {
    if (sectionRequestKey !== undefined) setRequestHandledKey(sectionRequestKey)
    // Mantém o conjunto estável quando a seção já foi visitada, para não
    // provocar render extra a cada clique na mesma aba.
    setMountedSections((current) =>
      current.has(id) ? current : new Set<SaudeSectionId>([...current, id])
    )
    setActiveSection(id)
  }

  const activateAt = (index: number): void => {
    const total = SAUDE_SECTIONS.length
    const nextIndex = (index + total) % total
    goToSection(SAUDE_SECTIONS[nextIndex].id)
    tabRefs.current[nextIndex]?.focus()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault()
        activateAt(index + 1)
        break
      case 'ArrowLeft':
        event.preventDefault()
        activateAt(index - 1)
        break
      case 'Home':
        event.preventDefault()
        activateAt(0)
        break
      case 'End':
        event.preventDefault()
        activateAt(SAUDE_SECTIONS.length - 1)
        break
    }
  }

  // Painéis presentes no render: diagnóstico fica montado depois da visita,
  // Atualizações também (para não interromper a fila) e as demais seções
  // montam apenas enquanto estão ativas. `id === selectedSection` garante a
  // seção pedida pela notificação, que entra em `selectedSection` via
  // `initialSection`/`sectionRequestKey` sem passar por `goToSection`.
  const visibleSections = SAUDE_SECTIONS.filter(({ id }) => {
    if (id === 'atualizacoes') return mountedSections.has(id)
    if (SAUDE_DIAGNOSTICO.has(id)) return mountedSections.has(id) || id === selectedSection
    return id === selectedSection
  })

  return (
    <div className="space-y-4">
      <motion.div {...entranceProps(reduced, { y: 10 })}>
        <Card className="space-y-4 p-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control border border-accent-border bg-accent-muted text-accent">
              <HeartPulse size={20} aria-hidden="true" />
            </div>
            <div className="space-y-0.5">
              <h3 className="text-lg font-semibold tracking-tight text-ink-primary">Saúde</h3>
              <p className="text-[12px] text-ink-secondary">
                Diagnóstico, desempenho, rede e manutenção do PC
              </p>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Seções de saúde"
            className="grid grid-cols-2 gap-1 rounded-control border border-[var(--border-subtle)] bg-surface-2 p-1 sm:grid-cols-3 xl:grid-cols-4"
          >
            {SAUDE_SECTIONS.map(({ id, label, icon: Icon }, index) => {
              const selected = selectedSection === id
              return (
                <button
                  key={id}
                  ref={(node) => {
                    tabRefs.current[index] = node
                  }}
                  role="tab"
                  id={`saude-tab-${id}`}
                  aria-selected={selected}
                  aria-controls={`saude-panel-${id}`}
                  onClick={() => goToSection(id)}
                  onKeyDown={(event) => handleKeyDown(event, index)}
                  className={`flex items-center justify-center gap-2 rounded-control border px-3 py-2 text-xs font-semibold transition-colors duration-2 ${
                    selected
                      ? 'border-accent-border bg-accent-muted text-accent'
                      : 'border-transparent text-ink-secondary hover:bg-surface-1 hover:text-ink-primary'
                  }`}
                >
                  <Icon size={16} className="shrink-0" aria-hidden="true" />
                  <span className="min-w-0 text-center leading-snug">{label}</span>
                </button>
              )
            })}
          </div>
        </Card>
      </motion.div>

      {visibleSections.map((section) => {
        const selected = selectedSection === section.id
        return (
          <section
            key={section.id}
            role="tabpanel"
            id={`saude-panel-${section.id}`}
            aria-labelledby={`saude-tab-${section.id}`}
            // Painel inativo usa `hidden` (display: none), que também o tira da
            // árvore de acessibilidade — mesmo padrão da fila de Atualizações.
            className={selected ? 'space-y-4' : 'hidden'}
          >
            <Suspense fallback={null}>{section.render(goToSection, onNavigateTab)}</Suspense>
          </section>
        )
      })}
    </div>
  )
}
