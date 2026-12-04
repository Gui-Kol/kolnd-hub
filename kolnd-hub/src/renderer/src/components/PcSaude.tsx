import { lazy, Suspense, useRef, useState, type KeyboardEvent } from 'react'
import { motion } from 'framer-motion'
import { HardDrive, HeartPulse, ShieldCheck } from 'lucide-react'
import { entranceProps, useReducedMotion } from '../lib/motion'
import { Card } from './ui'

// Cada seção só baixa e monta quando fica ativa: abrir o menu Saúde não pode
// disparar a leitura de discos (Get-PhysicalDisk/Get-Volume) nem o painel do
// DISM/SFC antes do clique.
const PcSaudeDiscos = lazy(() =>
  import('./PcSaudeDiscos').then((m) => ({ default: m.PcSaudeDiscos }))
)
const PcSaudeWindows = lazy(() =>
  import('./PcSaudeWindows').then((m) => ({ default: m.PcSaudeWindows }))
)

type SaudeSectionId = 'discos' | 'integridade'

interface SaudeSection {
  id: SaudeSectionId
  label: string
  icon: typeof HeartPulse
  render: () => JSX.Element
}

// A "Visão geral" da feature 10 entra aqui como primeira seção, sem refatorar o
// container: basta acrescentar o item na lista e o painel correspondente.
const SAUDE_SECTIONS: SaudeSection[] = [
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
  }
]

export function PcSaude(): JSX.Element {
  const reduced = useReducedMotion()
  // Começa na primeira seção visível ("Discos"): a leitura básica é sem UAC e
  // cacheada, então abrir "Saúde" mostra o conteúdo esperado. Quando a "Visão
  // geral" da feature 10 entrar como primeira seção, ela assume o padrão.
  const [activeSection, setActiveSection] = useState<SaudeSectionId>('discos')
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const active = SAUDE_SECTIONS.find((section) => section.id === activeSection) ?? SAUDE_SECTIONS[0]

  const activateAt = (index: number): void => {
    const total = SAUDE_SECTIONS.length
    const nextIndex = (index + total) % total
    setActiveSection(SAUDE_SECTIONS[nextIndex].id)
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
              <p className="text-[12px] text-ink-secondary">Discos e integridade do Windows</p>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Seções de saúde"
            className="flex flex-col gap-1 rounded-control border border-[var(--border-subtle)] bg-surface-2 p-1 sm:flex-row"
          >
            {SAUDE_SECTIONS.map(({ id, label, icon: Icon }, index) => {
              const selected = activeSection === id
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
                  onClick={() => setActiveSection(id)}
                  onKeyDown={(event) => handleKeyDown(event, index)}
                  className={`flex flex-1 items-center justify-center gap-2 rounded-control border px-4 py-2 text-xs font-semibold transition-colors duration-2 ${
                    selected
                      ? 'border-accent-border bg-accent-muted text-accent'
                      : 'border-transparent text-ink-secondary hover:bg-surface-1 hover:text-ink-primary'
                  }`}
                >
                  <Icon size={16} className="shrink-0" aria-hidden="true" />
                  {label}
                </button>
              )
            })}
          </div>
        </Card>
      </motion.div>

      <section
        role="tabpanel"
        id={`saude-panel-${active.id}`}
        aria-labelledby={`saude-tab-${active.id}`}
        className="space-y-4"
      >
        <Suspense fallback={null}>{active.render()}</Suspense>
      </section>
    </div>
  )
}
