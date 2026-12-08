import { useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { Button, Card } from './ui'
import { PreJogoModal } from './PreJogoModal'

/**
 * Card do checklist pré-jogo no Dashboard.
 *
 * O card em si não executa probe nenhum: abrir o modal é o gatilho da leitura.
 * Assim a tela inicial não paga o custo de `powercfg`/`reg`/hwmon.
 */
export function PreJogoCard(): JSX.Element {
  const [open, setOpen] = useState(false)

  return (
    <>
      <Card className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control border border-[var(--border-subtle)] bg-surface-2 text-accent">
            <ShieldCheck size={20} aria-hidden="true" />
          </span>
          <div>
            <h3 className="text-sm font-semibold tracking-tight text-ink-primary">
              Checklist pré-jogo
            </h3>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-ink-secondary">
              Confira monitor, energia e ajustes do Windows antes de jogar. O Hub só mostra o que
              encontrou — nada é alterado.
            </p>
          </div>
        </div>
        <Button variant="secondary" onClick={() => setOpen(true)} className="shrink-0">
          Verificar agora
        </Button>
      </Card>

      {open && <PreJogoModal onClose={() => setOpen(false)} />}
    </>
  )
}
